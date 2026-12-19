/**
 * Knowing when a long task is getting somewhere, like an expert would: trying again and trying
 * something different are fine (never a stop after one or two failures); only many rounds that
 * bring nothing new — looking again, small variations of the same move — mean being stuck. Then
 * Keo first steps back and rethinks; only if that brings nothing either does it stop and say
 * plainly what it tried and what it needs.
 */

export interface RoundAction {
  capabilityId: string;
  outcome: 'rejected' | 'executed' | 'failed' | 'awaiting_authorization' | 'denied' | 'uncertain' | 'proposed';
  /** Only looks (reads, lists, screenshots): never progress on its own. */
  readOnly: boolean;
  /** The capability confirmed the action did what was asked. */
  verified: boolean;
  /** What it acted on (a file, a window, a chat…), when the input says. */
  target: string | null;
  /** The error code when it failed. */
  errorCode: string | null;
}

export type Verdict = { kind: 'ok' } | { kind: 'reflect'; note: string } | { kind: 'stop'; tried: string[] };

/** What an action acted on: the usual fields of a capability's input, never coordinates or text. */
export function targetOf(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const o = input as Record<string, unknown>;
  const t = o.target as Record<string, unknown> | undefined;
  // A part of a file, a folder of a project or a search is its own thing to look at.
  const part = [o.startLine, o.dir, o.query, o.kind, o.action, o.ref, Array.isArray(o.paths) ? o.paths.join(',') : undefined].filter((v) => (typeof v === 'string' && v.trim()) || typeof v === 'number').join('|');
  for (const v of [o.path, o.file, o.to, o.chat, o.contact, o.url, o.name, o.id, o.projectId, t?.hwnd]) if (typeof v === 'string' && v.trim()) return `${v.trim().slice(0, 200)}${part ? `#${part.slice(0, 120)}` : ''}`;
  return part ? part.slice(0, 200) : null;
}

/** Looks that teach something new each time they look at something new (not screen looks, which can circle). */
const LEARNING = /^(files\.|build\.(read|list|check)|research\.|web\.|project\.|email\.read|calendar\.list)/;

export class ProgressTracker {
  private stepsDone = 0;
  private readonly done = new Set<string>();
  /** What was looked at: looking at something new (another file, another part of it, another search) is learning. */
  private readonly seen = new Set<string>();
  private readonly failures = new Map<string, number>();
  private quiet = 0;
  private reflected = false;
  private readonly tried = new Set<string>();
  /** Real progress so far (checklist steps finished, new or confirmed actions). */
  progress = 0;

  constructor(private readonly o: { stallRounds?: number } = {}) {}

  private get stall(): number {
    return this.o.stallRounds ?? 8;
  }

  /**
   * One round of work: the checklist's finished steps now and the actions of this round. Rounds
   * that only update the checklist or load tools are not passed in (they are not work).
   */
  round(stepsDone: number, actions: RoundAction[]): Verdict {
    let moved = stepsDone > this.stepsDone;
    this.stepsDone = Math.max(this.stepsDone, stepsDone);
    for (const a of actions) {
      this.tried.add(a.capabilityId);
      if (a.outcome === 'failed' || a.outcome === 'uncertain') {
        const k = `${a.capabilityId}|${a.errorCode ?? 'failed'}`;
        this.failures.set(k, (this.failures.get(k) ?? 0) + 1);
      }
      if (a.outcome === 'executed' && a.readOnly) {
        // Reading a new file or section, mapping a new folder, a new search: understanding moves on
        // (a code review is almost all reading). Looking again at the same thing does not.
        if (a.target && LEARNING.test(a.capabilityId) && !this.seen.has(`${a.capabilityId}|${a.target}`)) moved = true;
        if (a.target) this.seen.add(`${a.capabilityId}|${a.target}`);
        continue;
      }
      if (a.outcome !== 'executed' || a.readOnly) continue;
      // A new action (a different capability, or the same one on a different thing) or a confirmed one moves things on.
      const key = `${a.capabilityId}|${a.target ?? ''}`;
      if (a.verified || !this.done.has(key)) moved = true;
      this.done.add(key);
    }
    if (moved) {
      this.progress++;
      this.quiet = 0;
      this.reflected = false;
      return { kind: 'ok' };
    }
    this.quiet++;
    if (this.quiet < this.stall) return { kind: 'ok' };
    if (!this.reflected) {
      this.reflected = true;
      this.quiet = 0;
      return { kind: 'reflect', note: this.reflectNote() };
    }
    return { kind: 'stop', tried: [...this.tried] };
  }

  private reflectNote(): string {
    const blocked = [...this.failures.entries()].filter(([, n]) => n >= 2).map(([k, n]) => `${k.split('|')[0]} failed ${n}× (${k.split('|')[1]})`);
    return [
      `[Keo, to itself: the last ${this.stall} rounds brought nothing new — no step finished, no action confirmed.`,
      'Step back before acting again, as an expert would: in one or two sentences, what have you tried, and why did each attempt not work?',
      blocked.length ? `Paths that keep failing (do not try them again the same way): ${blocked.join('; ')}.` : '',
      'Then choose a genuinely different approach (another tool, another way into the app, a simpler version of the goal) — not a small variation of the same move.',
      'If it truly needs the user (information only they have, a permission, a service that is down, an account action), stop and ask them plainly instead.]',
    ]
      .filter(Boolean)
      .join(' ');
  }
}

/** What the user is told when Keo stops a task that stopped moving. */
export function stoppedNote(tried: string[], label: (capabilityId: string) => string): string {
  const what = [...new Set(tried.map(label))].slice(0, 6);
  return `_Keo stopped here: it tried${what.length ? ` ${what.join(', ')}` : ' several approaches'}, and even after stepping back to rethink, the last rounds got no closer. Nothing more was spent on it. Say “continue” to keep going, or tell it what to change._`;
}
