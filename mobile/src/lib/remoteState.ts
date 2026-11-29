import type { RemoteEvent, RemoteSnapshot } from '../../../src/shared/remoteProtocol';

/**
 * The phone's copy of Keo Remote's state: the cloud's snapshot on connect, then each live event
 * applied on top. Pure (no React Native), so it is tested on its own.
 */
export const EMPTY_SNAPSHOT: RemoteSnapshot = { devices: [], tasks: [], approvals: [], commands: [], activity: [], files: [], pinSet: false };

const upsert = <T>(list: T[], item: T, key: (x: T) => string, newerFirst: (a: T, b: T) => number): T[] => {
  const k = key(item);
  return [item, ...list.filter((x) => key(x) !== k)].sort(newerFirst);
};

export function applyEvent(s: RemoteSnapshot, e: RemoteEvent): RemoteSnapshot {
  switch (e.kind) {
    case 'device':
      // A removed device leaves the list.
      return { ...s, devices: e.device.revokedAt ? s.devices.filter((d) => d.id !== e.device.id) : upsert(s.devices, e.device, (d) => d.id, (a, b) => a.createdAt.localeCompare(b.createdAt)) };
    case 'task':
      return { ...s, tasks: upsert(s.tasks, e.task, (t) => t.taskId, (a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 100) };
    case 'approval':
      return { ...s, approvals: upsert(s.approvals, e.approval, (a) => a.approvalId, (a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100) };
    case 'command':
      return { ...s, commands: upsert(s.commands, e.command, (c) => c.commandId, (a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 200) };
    case 'activity':
      return s.activity.some((a) => a.id === e.activity.id) ? s : { ...s, activity: [e.activity, ...s.activity].slice(0, 200) };
    case 'file':
      return { ...s, files: upsert(s.files ?? [], e.file, (f) => f.transferId, (a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50) };
    case 'sync':
      return s;
  }
}

/** The PC the phone talks to: the one online and most recently seen, else any. */
export function primaryPc(s: RemoteSnapshot): RemoteSnapshot['devices'][number] | null {
  const pcs = s.devices.filter((d) => d.kind === 'desktop' && !d.revokedAt);
  return pcs.sort((a, b) => Number(b.online) - Number(a.online) || (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''))[0] ?? null;
}

/** What waits for the user: approvals still open and not expired. */
export function pendingApprovals(s: RemoteSnapshot, now = Date.now()): RemoteSnapshot['approvals'] {
  return s.approvals.filter((a) => a.status === 'pending' && Date.parse(a.expiresAt) > now);
}
