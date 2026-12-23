import type { BackgroundJob } from '../../shared/domain';
import type { DnaJob } from '../../shared/editDna';
import { TERMINAL_REMOTE_TASK, type RemoteTask } from '../../shared/remoteProtocol';

/**
 * Keo's long work outside a chat turn, as the phone shows it: Studio exports, videos and pictures
 * being made step by step, Edit DNA and background jobs. A percentage is given only where something
 * is counted (an export's frames, a render's seconds); the rest says which step it is on. Pure; tested.
 */
export type WorkTask = Omit<RemoteTask, 'deviceId'>;

export interface CheckStep {
  label: string;
  status: 'pending' | 'running' | 'done' | 'skipped' | 'failed';
  note?: string | undefined;
}
export type ExportEvent = { exportId: string; projectId: string; name: string } & ({ phase: 'started' } | { phase: 'stopped' } | { phase: 'done'; file: string } | { phase: 'failed'; error: string });

export interface LiveWorkDeps {
  /** Something to show; `now`: at once (a start, an end, a new step), not with the next second's updates. */
  changed(t: WorkTask, now: boolean): void;
  jobs(): BackgroundJob[];
  cancelJob(id: string): boolean;
  cancelExport(projectId: string): boolean;
  cancelDna(id: string): boolean;
  projectName(projectId: string): string | null;
  /** A chat turn is running: its reply notifies the user, so what it made does not do so too. */
  chatting(): boolean;
  now?(): number;
  setTimer?(fn: () => void, ms: number): unknown;
}

/** A checklist whose steps all ended is over (the next step of one going on starts sooner than this). */
const SETTLE_MS = 5000;
/** No word from a checklist for this long: it is not shown as running any more. */
const SILENT_MS = 60 * 60_000;
const KEEP = 40;

const cut = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);
const over = (t: WorkTask | undefined) => !t || TERMINAL_REMOTE_TASK.has(t.state);

/** "About 6 min left", from the speed so far (null: too early to say). */
export function timeLeft(done: number, total: number, from: { at: number; done: number }, now: number): string | null {
  const spent = now - from.at;
  const made = done - from.done;
  if (spent < 20_000 || made <= 0 || made / total < 0.02) return null;
  const min = ((total - done) * spent) / made / 60_000;
  if (min < 1) return 'Less than a minute left';
  if (min < 60) return `About ${Math.round(min)} min left`;
  return `About ${Math.floor(min / 60)} h ${Math.round(min % 60)} min left`;
}

export class LiveWork {
  private readonly tasks = new Map<string, WorkTask>();
  /** The export running for each project, and where its frames started being counted. */
  private readonly exporting = new Map<string, { id: string; from: { at: number; done: number } | null }>();
  private readonly checklists = new Map<string, { id: string; at: number }>();
  private readonly videos = new Map<string, string>();
  private readonly sentAt = new Map<string, number>();
  private n = 0;

  constructor(private readonly d: LiveWorkDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }
  private iso(): string {
    return new Date(this.now()).toISOString();
  }
  private timer(fn: () => void, ms: number): void {
    if (this.d.setTimer) this.d.setTimer(fn, ms);
    else setTimeout(fn, ms).unref?.();
  }

  private start(id: string, kind: WorkTask['kind'], title: string, stage: string | null, o: Partial<WorkTask> = {}): WorkTask {
    const at = this.iso();
    return { taskId: id, kind, title: cut(title, 300) || 'Keo is working', state: 'running', stage, latest: null, progress: null, conversationId: null, projectId: null, startedAt: at, updatedAt: at, outputs: [], error: null, ...o };
  }

  private put(t: WorkTask, now: boolean): void {
    const before = this.tasks.get(t.taskId);
    const next: WorkTask = { ...t, updatedAt: this.iso() };
    if (TERMINAL_REMOTE_TASK.has(next.state) && this.d.chatting()) next.quiet = true;
    this.tasks.delete(t.taskId);
    this.tasks.set(t.taskId, next);
    if (this.tasks.size > KEEP) {
      const old = [...this.tasks.values()].find((x) => over(x));
      if (old) this.tasks.delete(old.taskId);
    }
    const said = this.sentAt.get(t.taskId) ?? 0;
    // A percentage that did not move is not sent again for a while (an export can last hours).
    const moved = !before || before.state !== next.state || before.stage !== next.stage || Math.floor((before.progress ?? -1) * 100) !== Math.floor((next.progress ?? -1) * 100);
    if (!now && !moved && this.now() - said < 15_000) return;
    this.sentAt.set(t.taskId, this.now());
    if (over(next)) this.sentAt.delete(t.taskId);
    this.d.changed(next, now);
  }

  /** Everything going on now. */
  list(): WorkTask[] {
    return [...this.tasks.values()].filter((t) => !over(t));
  }

  // -- Studio exports: frames are counted -------------------------------------------------------------

  exportEvent(e: ExportEvent): void {
    const id = `export_${e.exportId}`;
    if (e.phase === 'started') {
      this.exporting.set(e.projectId, { id, from: null });
      return this.put(this.start(id, 'studio', `Exporting “${cut(e.name, 200)}”`, 'Getting ready', { canStop: true }), true);
    }
    if (this.exporting.get(e.projectId)?.id === id) this.exporting.delete(e.projectId);
    const t = this.tasks.get(id);
    if (!t || over(t)) return;
    if (e.phase === 'done') {
      const file = e.file.split(/[\\/]/).at(-1) ?? 'video';
      this.put({ ...t, state: 'completed', stage: null, progress: null, latest: `Saved as ${cut(file, 200)}`, outputs: [{ name: cut(file, 200), kind: 'video' }] }, true);
    } else if (e.phase === 'stopped') this.put({ ...t, state: 'cancelled', stage: null, progress: null, latest: 'Stopped.' }, true);
    else this.put({ ...t, state: 'failed', stage: null, progress: null, latest: null, error: cut(e.error, 1000) || 'The export failed.' }, true);
  }

  exportProgress(p: { projectId: string; stage: string; done?: number | undefined; total?: number | undefined }): void {
    const x = this.exporting.get(p.projectId);
    const t = x && this.tasks.get(x.id);
    // Keo's own working copies (a preview, a reversed clip) are not the user's exports.
    if (!x || !t || over(t)) return;
    if (p.stage === 'sound') return this.put({ ...t, stage: 'Mixing the sound' }, false);
    if (p.stage === 'saving') return this.put({ ...t, stage: 'Saving the file', progress: 1, latest: null }, false);
    const [done, total] = [p.done ?? 0, p.total ?? 0];
    if (p.stage !== 'video' || !(total > 0)) return;
    x.from ??= { at: this.now(), done };
    this.put({ ...t, stage: 'Making the video', progress: Math.min(1, Math.max(0, done / total)), latest: timeLeft(done, total, x.from, this.now()) }, false);
  }

  // -- things made step by step (AI videos, faceless videos, clones, pictures) ---------------------------

  checklist(projectId: string, steps: CheckStep[]): void {
    const name = this.d.projectName(projectId);
    if (!steps.length || !name) return;
    const cur = this.checklists.get(projectId);
    let t = cur && this.tasks.get(cur.id);
    const now = this.now();
    const running = steps.findIndex((s) => s.status === 'running');
    if (over(t)) {
      // The last word of one that is over already.
      if (running < 0) return;
      t = this.start(`steps_${now.toString(36)}_${++this.n}`, 'studio', `Making “${cut(name, 200)}”`, null, { canStop: false });
    }
    const id = t!.taskId;
    this.checklists.set(projectId, { id, at: now });
    const s = steps[running];
    if (s) {
      this.put({ ...t!, stage: `Step ${running + 1} of ${steps.length}`, latest: cut(s.note ? `${s.label}: ${s.note}` : s.label, 500) }, false);
      this.timer(() => {
        const c = this.checklists.get(projectId);
        const last = this.tasks.get(id);
        if (c?.id === id && c.at === now && last && !over(last)) this.put({ ...last, state: 'cancelled', stage: null, latest: 'Keo has had no news of it for an hour. Look in Studio on your PC.' }, true);
      }, SILENT_MS);
      return;
    }
    // Between two steps nothing runs for a moment: it is over only if nothing starts.
    this.timer(() => {
      const c = this.checklists.get(projectId);
      const last = this.tasks.get(id);
      if (c?.id !== id || c.at !== now || !last || over(last)) return;
      this.checklists.delete(projectId);
      const bad = steps.find((x) => x.status === 'failed');
      const next = steps.find((x) => x.status === 'pending');
      if (bad) this.put({ ...last, state: 'failed', stage: null, latest: null, error: cut(bad.note ? `${bad.label}: ${bad.note}` : `${bad.label} did not work.`, 1000) }, true);
      // What is left is the user's own step ("Check the frames"): said, not hidden.
      else this.put({ ...last, state: 'completed', stage: null, latest: next ? `Next for you: ${cut(next.label, 300)}` : 'Ready in Studio.' }, true);
    }, SETTLE_MS);
  }

  // -- Edit DNA -----------------------------------------------------------------------------------------

  dna(j: DnaJob): void {
    const id = `dna_${j.id}`.replace(/[^\w.:-]/g, '_').slice(0, 80);
    const known = this.tasks.get(id);
    if (over(known) && j.status !== 'running') return;
    const t = over(known) ? this.start(id, 'studio', `Learning the edit of “${cut(j.name, 200)}”`, null, { canStop: true }) : known!;
    if (j.status === 'running') {
      const i = j.stages.findIndex((s) => s.state === 'running');
      if (i >= 0) this.put({ ...t, stage: `Step ${i + 1} of ${j.stages.length}`, latest: cut(j.stages[i]!.label, 500) }, false);
      else if (!known) this.put(t, true);
    } else if (j.status === 'done') this.put({ ...t, state: 'completed', stage: null, latest: 'Saved in your Edit DNA library.' }, true);
    else if (j.status === 'failed') this.put({ ...t, state: 'failed', stage: null, latest: null, error: cut(j.error ?? 'It could not be read.', 1000) }, true);
    else this.put({ ...t, state: 'cancelled', stage: null, latest: 'Stopped.' }, true);
  }

  // -- the video editor (template edits): its render is measured ---------------------------------------------

  video(v: { id: string; title: string; status: string; progress: number | null; message: string | null }): void {
    const busy = v.status === 'analyzing' || v.status === 'rendering';
    const known = this.videos.get(v.id);
    let t = known ? this.tasks.get(known) : undefined;
    if (over(t)) {
      if (!busy) return;
      t = this.start(`video_${this.now().toString(36)}_${++this.n}`, 'studio', `Editing “${cut(v.title, 200)}”`, null, { canStop: false });
      this.videos.set(v.id, t.taskId);
    }
    const said = v.message ? cut(v.message, 500) : null;
    if (busy) return this.put({ ...t!, stage: v.status === 'rendering' ? 'Making the video' : 'Looking at the clips', latest: said, progress: v.progress === null ? null : Math.min(1, Math.max(0, v.progress / 100)) }, false);
    this.videos.delete(v.id);
    if (v.status === 'error') this.put({ ...t!, state: 'failed', stage: null, progress: null, latest: null, error: said ?? 'The video could not be made.' }, true);
    else this.put({ ...t!, state: 'completed', stage: null, progress: null, latest: said }, true);
  }

  // -- background jobs and helpers --------------------------------------------------------------------------

  /** The task of the job this (hidden) conversation belongs to. */
  jobOf(conversationId: string): string | null {
    return this.d.jobs().find((j) => j.conversationId === conversationId)?.id ?? null;
  }

  jobsChanged(): void {
    for (const j of this.d.jobs()) {
      const known = this.tasks.get(j.id);
      const ended = j.state === 'completed' || j.state === 'failed' || j.state === 'cancelled' || j.state === 'interrupted';
      if (ended && over(known)) continue;
      const until = j.resumeAt ? new Date(j.resumeAt) : null;
      const stage =
        j.state === 'queued'
          ? 'Waiting for its turn'
          : j.state === 'paused'
            ? `Paused: the AI allowance is used up${until && !Number.isNaN(until.getTime()) ? `. It carries on around ${until.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}`
            : j.waitingForDesktop
              ? 'Waiting for the mouse and keyboard'
              : 'Working';
      const state: WorkTask['state'] = j.state === 'completed' ? 'completed' : j.state === 'failed' ? 'failed' : ended ? 'cancelled' : j.state === 'running' ? 'running' : 'queued';
      if (known && known.state === state && known.stage === (ended ? null : stage)) continue;
      const base = known ?? this.start(j.id, 'job', j.title, null, { startedAt: j.startedAt ?? j.createdAt, conversationId: j.parentConversationId, canStop: true });
      this.put(
        {
          ...base,
          state,
          stage: ended ? null : stage,
          latest: state === 'completed' ? cut(j.result ?? 'Done.', 500) : state === 'cancelled' ? (j.state === 'interrupted' ? 'Keo was closed while it ran.' : 'Stopped.') : null,
          error: state === 'failed' ? cut(j.error ?? 'It stopped without a result.', 1000) : null,
        },
        true,
      );
    }
  }

  // -- stopping --------------------------------------------------------------------------------------------

  /** Stops one of these from the phone; says what happened (null: not one of them). */
  stop(taskId: string): string | null {
    const t = this.tasks.get(taskId);
    if (!t) return null;
    if (over(t)) return `“${t.title}” had already ended.`;
    if (t.kind === 'job') return this.d.cancelJob(taskId) ? `Stopped: ${t.title}.` : `“${t.title}” had already ended.`;
    const project = [...this.exporting].find(([, x]) => x.id === taskId)?.[0];
    if (project) return this.d.cancelExport(project) ? `Stopping: ${t.title}.` : `Keo could not stop “${t.title}”. Stop it in Studio on your PC.`;
    if (taskId.startsWith('dna_')) return this.d.cancelDna(taskId.slice(4)) ? `Stopped: ${t.title}.` : `“${t.title}” had already ended.`;
    return `“${t.title}” cannot be stopped from the phone.`;
  }

  stopAll(): { stopped: string[]; notStopped: string[] } {
    const out = { stopped: [] as string[], notStopped: [] as string[] };
    for (const t of this.list()) (t.canStop && /^Stopp/.test(this.stop(t.taskId) ?? '') ? out.stopped : out.notStopped).push(t.title);
    return out;
  }
}
