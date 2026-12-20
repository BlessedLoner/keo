import fs from 'node:fs';
import path from 'node:path';
import { FILE_MAX_BYTES_PIECES, type SendItem, type SendOutcome } from '../../shared/remoteProtocol';

export type { SendItem, SendOutcome };

/**
 * Settings → Phone → "Send to your phone": the files the user picked (or dropped), checked before
 * anything leaves the PC, then sent one at a time. A folder adds the files directly inside it.
 */

/** Most files one pick, drop or folder adds. */
export const SEND_MAX_FILES = 50;

const SKIP = /^(\.|~\$)|^(desktop\.ini|thumbs\.db)$/i;

/** The files directly inside a folder (not its sub-folders), by name, skipping hidden and system files. */
export function filesInFolder(dir: string, max = SEND_MAX_FILES): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    if (!e.isFile() || SKIP.test(e.name)) continue;
    out.push(path.join(dir, e.name));
    if (out.length >= max) break;
  }
  return out;
}

/** Each path checked; folders become the files inside them. Duplicates are dropped. */
export function describeForSending(paths: string[], max = SEND_MAX_FILES): SendItem[] {
  const seen = new Set<string>();
  const items: SendItem[] = [];
  const add = (p: string) => {
    const full = path.resolve(p);
    const key = full.toLowerCase();
    if (seen.has(key) || items.length >= max) return;
    seen.add(key);
    const name = path.basename(full);
    let st: fs.Stats;
    try {
      st = fs.statSync(full);
    } catch {
      items.push({ path: full, name, size: 0, problem: 'It no longer exists.' });
      return;
    }
    if (st.isDirectory()) {
      for (const f of filesInFolder(full, max)) add(f);
      return;
    }
    if (!st.isFile()) return;
    const problem = st.size === 0 ? 'The file is empty.' : st.size > FILE_MAX_BYTES_PIECES ? `Too big: files up to ${FILE_MAX_BYTES_PIECES / 1024 / 1024} MB can go to the phone.` : undefined;
    items.push(problem ? { path: full, name, size: st.size, problem } : { path: full, name, size: st.size });
  };
  for (const p of paths) add(p);
  return items;
}

export interface BatchProgress {
  /** 1-based number of the file being sent. */
  n: number;
  of: number;
  name: string;
  /** Bytes of this file already sent. */
  done: number;
  size: number;
}

/** Sends the files one after another; one failure does not stop the rest. Files with a problem are reported, not sent. */
export async function sendBatch(
  paths: string[],
  send: (file: string, onProgress: (done: number) => void) => Promise<{ name: string; size: number; phone: string }>,
  onProgress: (p: BatchProgress) => void = () => undefined,
): Promise<SendOutcome> {
  const items = describeForSending(paths);
  const out: SendOutcome = { sent: [], failed: [], phone: null };
  const ready = items.filter((i) => !i.problem);
  for (const i of items) if (i.problem) out.failed.push({ name: i.name, error: i.problem });
  for (const [k, item] of ready.entries()) {
    const report = (done: number) => onProgress({ n: k + 1, of: ready.length, name: item.name, done, size: item.size });
    report(0);
    try {
      const r = await send(item.path, report);
      out.sent.push({ name: r.name, size: r.size });
      out.phone = r.phone;
      report(item.size);
    } catch (e) {
      out.failed.push({ name: item.name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
