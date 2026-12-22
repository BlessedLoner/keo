/**
 * Live mode's reflexes: short phrases Keo learned in an app ("turn right" in a racing game → hold D),
 * kept between sessions. When the user says one again Keo acts on it straight from the words as they
 * are heard — no model, no waiting for the end of the sentence.
 */
import fs from 'node:fs';
import type { BrainAction } from './liveBrain';

interface Store {
  /** App (process name, lower case) → phrase → actions. */
  apps: Record<string, Record<string, { actions: BrainAction[]; used: number; at: number }>>;
}

const MAX_PER_APP = 60;

/** Words of a phrase as matched: lower case, letters and digits only. */
export function words(s: string): string[] {
  return s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
}

export class LiveReflexes {
  private s: Store = { apps: {} };

  constructor(private readonly file: string | null) {
    try {
      if (file && fs.existsSync(file)) this.s = JSON.parse(fs.readFileSync(file, 'utf8')) as Store;
    } catch {
      this.s = { apps: {} };
    }
    this.s.apps ??= {};
  }

  private save(): void {
    if (!this.file) return;
    try {
      fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.s));
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch {
      /* not saved: still works this session */
    }
  }

  learn(app: string, phrase: string, actions: BrainAction[]): void {
    const p = words(phrase).join(' ');
    if (!p || !actions.length || words(phrase).length > 6) return;
    const key = app.toLowerCase();
    const list = (this.s.apps[key] ??= {});
    list[p] = { actions, used: list[p]?.used ?? 0, at: Date.now() };
    // The least used go first when an app has too many.
    const names = Object.keys(list);
    if (names.length > MAX_PER_APP) for (const n of names.sort((a, b) => list[a]!.used - list[b]!.used).slice(0, names.length - MAX_PER_APP)) delete list[n];
    this.save();
  }

  forget(app: string, phrase: string): boolean {
    const list = this.s.apps[app.toLowerCase()];
    const p = words(phrase).join(' ');
    if (!list?.[p]) return false;
    delete list[p];
    this.save();
    return true;
  }

  /** Phrases learned in an app. */
  phrases(app: string): string[] {
    return Object.keys(this.s.apps[app.toLowerCase()] ?? {});
  }

  /**
   * The learned phrase the heard words END with (the newest words), longest first: "and now turn
   * right" → "turn right". Null when none.
   */
  match(app: string, heard: string[]): { phrase: string; actions: BrainAction[]; length: number } | null {
    const list = this.s.apps[app.toLowerCase()];
    if (!list || !heard.length) return null;
    let best: { phrase: string; actions: BrainAction[]; length: number } | null = null;
    for (const [phrase, r] of Object.entries(list)) {
      const w = phrase.split(' ');
      if (w.length > heard.length) continue;
      const tail = heard.slice(heard.length - w.length);
      if (tail.every((x, i) => x === w[i]) && (!best || w.length > best.length)) best = { phrase, actions: r.actions, length: w.length };
    }
    if (best) {
      const r = list[best.phrase]!;
      r.used++;
    }
    return best;
  }
}
