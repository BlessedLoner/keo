import { TERMINAL_REMOTE_TASK, type RemoteTask } from '../../../src/shared/remoteProtocol';

/** One piece of the PC's work as My PC shows it. Only what the PC reported: a percentage only when it counts one. */
export interface WorkRow {
  title: string;
  /** "Making the video" / "Waiting for your approval" / "Done". */
  line: string;
  /** The step it is on, or how it ended. */
  detail: string | null;
  bad: boolean;
  percent: number | null;
  when: string;
  canStop: boolean;
}

export function ago(iso: string, now: number): string {
  const min = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (Number.isNaN(min)) return '';
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h ago`;
  return `${Math.floor(min / 1440)} day${min < 2880 ? '' : 's'} ago`;
}

const ENDED: Partial<Record<RemoteTask['state'], string>> = { completed: 'Done', failed: 'Didn’t finish', cancelled: 'Stopped' };
const WAITS: Partial<Record<RemoteTask['state'], string>> = { waiting_approval: 'Waiting for your approval', waiting_input: 'Waiting for your answer', cancelling: 'Stopping…' };

export function workRow(t: RemoteTask, online: boolean, now: number): WorkRow {
  const over = TERMINAL_REMOTE_TASK.has(t.state);
  const line = ENDED[t.state] ?? WAITS[t.state] ?? t.stage ?? (t.state === 'queued' ? 'Waiting for its turn' : 'Working');
  return {
    title: t.title,
    // Offline, the phone knows only how it was.
    line: !over && !online ? `PC offline · last seen: ${line}` : line,
    detail: t.error ?? t.latest,
    bad: !!t.error,
    percent: over || t.progress === null ? null : Math.floor(t.progress * 100),
    when: over ? ago(t.updatedAt, now) : `Started ${ago(t.startedAt, now)}`,
    canStop: !over && online && t.state !== 'cancelling' && t.canStop !== false,
  };
}

/** What is going on now: what needs the user first, then what started last; and what ended lately. */
export function workOf(tasks: RemoteTask[], pcId: string): { live: RemoteTask[]; ended: RemoteTask[] } {
  const mine = tasks.filter((t) => t.deviceId === pcId);
  const waits = (t: RemoteTask) => Number(t.state === 'waiting_approval' || t.state === 'waiting_input');
  return {
    live: mine.filter((t) => !TERMINAL_REMOTE_TASK.has(t.state)).sort((a, b) => waits(b) - waits(a) || b.startedAt.localeCompare(a.startedAt)),
    ended: mine.filter((t) => TERMINAL_REMOTE_TASK.has(t.state)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  };
}
