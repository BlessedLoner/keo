import { useSyncExternalStore } from 'react';
import type { Attachment } from './lib/chatController';
import type { Given } from './reelFiles';

/** Something one part of the app passes to another (what was shared to Keo, a clip to edit). */
export type Handoff =
  | { to: 'chat'; text: string; pics: Attachment[] }
  | { to: 'pc'; text: string }
  | { to: 'video'; frame: { url: string; preview: string; aspect: '9:16' | '4:5' | '1:1' | '16:9' } }
  | { to: 'reel'; files: Given[] };

let waiting: Handoff | null = null;
const heard = new Set<() => void>();
const tell = () => heard.forEach((f) => f());

export function hand(h: Handoff): void {
  waiting = h;
  tell();
}

/** Takes what is waiting for this screen (once). */
export function take<T extends Handoff['to']>(to: T): Extract<Handoff, { to: T }> | null {
  if (waiting?.to !== to) return null;
  const h = waiting as Extract<Handoff, { to: T }>;
  waiting = null;
  tell();
  return h;
}

/** Who the waiting thing is for (null: nothing waits). */
export const useWaiting = (): Handoff['to'] | null =>
  useSyncExternalStore(
    (f) => (heard.add(f), () => void heard.delete(f)),
    () => waiting?.to ?? null,
  );
