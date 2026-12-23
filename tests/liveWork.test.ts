import { describe, expect, it } from 'vitest';
import { workOf, workRow } from '../mobile/src/lib/work';
import { LiveWork, timeLeft, type CheckStep, type WorkTask } from '../src/main/remote/liveWork';
import type { BackgroundJob } from '../src/shared/domain';
import type { DnaJob } from '../src/shared/editDna';
import type { RemoteTask } from '../src/shared/remoteProtocol';

/** A PC's work with a fake clock: nothing is exported, filmed or stopped for real. */
function world() {
  const w = {
    now: Date.parse('2026-12-23T10:00:00Z'),
    sent: [] as WorkTask[],
    jobs: [] as BackgroundJob[],
    stopped: [] as string[],
    chatting: false,
    timers: [] as Array<{ at: number; fn: () => void }>,
    pass(s: number) {
      w.now += s * 1000;
      const due = w.timers.filter((t) => t.at <= w.now);
      w.timers = w.timers.filter((t) => t.at > w.now);
      for (const t of due) t.fn();
    },
    last: () => w.sent.at(-1)!,
  };
  const work = new LiveWork({
    changed: (t) => void w.sent.push(t),
    jobs: () => w.jobs,
    cancelJob: (id) => (w.stopped.push(id), true),
    cancelExport: (id) => (w.stopped.push(id), true),
    cancelDna: (id) => (w.stopped.push(id), true),
    projectName: (id) => (id === 'pr_1' ? 'Bakery ad' : null),
    chatting: () => w.chatting,
    now: () => w.now,
    setTimer: (fn, ms) => void w.timers.push({ at: w.now + ms, fn }),
  });
  return { w, work };
}
const job = (o: Partial<BackgroundJob> = {}): BackgroundJob => ({ id: 'job_1', title: 'Find 20 cafes', kind: 'research', parentConversationId: 'c1', conversationId: 'hidden1', state: 'queued', waitingForDesktop: false, createdAt: '2026-12-23T09:59:00Z', startedAt: null, finishedAt: null, result: null, error: null, ...o });

describe('The PC’s long work, for the phone', () => {
  it('an export: its frames are counted, the time left comes from its real speed, and it ends as it ended', () => {
    const { w, work } = world();
    const about = { exportId: 'ex_1', projectId: 'pr_1', name: 'Bakery ad' };
    work.exportEvent({ ...about, phase: 'started' });
    expect(w.last()).toMatchObject({ taskId: 'export_ex_1', kind: 'studio', title: 'Exporting “Bakery ad”', state: 'running', progress: null, canStop: true });
    work.exportProgress({ projectId: 'pr_1', stage: 'sound', done: 0, total: 1000 });
    expect(w.last()).toMatchObject({ stage: 'Mixing the sound', progress: null });
    work.exportProgress({ projectId: 'pr_1', stage: 'video', done: 0, total: 1000 });
    w.pass(60);
    work.exportProgress({ projectId: 'pr_1', stage: 'video', done: 250, total: 1000 });
    expect(w.last()).toMatchObject({ stage: 'Making the video', progress: 0.25, latest: 'About 3 min left' });
    // The same percentage again is not sent again.
    const n = w.sent.length;
    work.exportProgress({ projectId: 'pr_1', stage: 'video', done: 251, total: 1000 });
    expect(w.sent.length).toBe(n);
    // Keo's own working copies are not the user's exports.
    work.exportProgress({ projectId: 'tmp', stage: 'video', done: 1, total: 2 });
    expect(w.sent.length).toBe(n);
    work.exportEvent({ ...about, phase: 'done', file: 'C:\\Videos\\Keo\\Bakery ad.mp4' });
    expect(w.last()).toMatchObject({ state: 'completed', progress: null, latest: 'Saved as Bakery ad.mp4', outputs: [{ name: 'Bakery ad.mp4', kind: 'video' }] });
    expect(work.list()).toEqual([]);
    expect(timeLeft(10, 1000, { at: 0, done: 0 }, 5000)).toBeNull();
    expect(timeLeft(500, 1000, { at: 0, done: 400 }, 1_440_000)).toBe('About 2 h 0 min left');
  });

  it('an export stopped from the phone, and one that failed', () => {
    const { w, work } = world();
    const about = { exportId: 'ex_1', projectId: 'pr_1', name: 'Bakery ad' };
    work.exportEvent({ ...about, phase: 'started' });
    expect(work.stop('export_ex_1')).toBe('Stopping: Exporting “Bakery ad”.');
    expect(w.stopped).toEqual(['pr_1']);
    work.exportEvent({ ...about, phase: 'stopped' });
    expect(w.last()).toMatchObject({ state: 'cancelled', error: null });
    expect(work.stop('export_ex_1')).toContain('already ended');
    expect(work.stop('something-else')).toBeNull();
    work.exportEvent({ ...about, exportId: 'ex_2', phase: 'started' });
    work.exportEvent({ ...about, exportId: 'ex_2', phase: 'failed', error: 'The disk is full.' });
    expect(w.last()).toMatchObject({ taskId: 'export_ex_2', state: 'failed', error: 'The disk is full.' });
  });

  it('things made step by step: which step, never a made-up percentage; over only when nothing goes on', () => {
    const { w, work } = world();
    const s = (...st: Array<CheckStep['status']>): CheckStep[] => st.map((status, i) => ({ label: ['Make the frames', 'Film each shot', 'Check the frames'][i]!, status, ...(status === 'running' ? { note: '2 of 5' } : {}) }));
    work.checklist('pr_1', s('running', 'pending'));
    expect(w.last()).toMatchObject({ title: 'Making “Bakery ad”', stage: 'Step 1 of 2', latest: 'Make the frames: 2 of 5', progress: null, canStop: false });
    // A moment between two steps is not the end.
    work.checklist('pr_1', s('done', 'pending'));
    w.pass(2);
    work.checklist('pr_1', s('done', 'running'));
    w.pass(10);
    expect(w.last()).toMatchObject({ state: 'running', stage: 'Step 2 of 2' });
    work.checklist('pr_1', s('done', 'done'));
    w.pass(6);
    expect(w.last()).toMatchObject({ state: 'completed', latest: 'Ready in Studio.' });
    // The next one is a new piece of work; it fails, and says why.
    work.checklist('pr_1', s('running', 'pending'));
    work.checklist('pr_1', [{ label: 'Film each shot', status: 'failed', note: 'No credits left' }]);
    w.pass(6);
    expect(w.last()).toMatchObject({ state: 'failed', error: 'Film each shot: No credits left' });
    expect(new Set(w.sent.map((t) => t.taskId)).size).toBe(2);
    // What is left is the user's own step; one with no news for an hour is not shown as running.
    work.checklist('pr_1', s('running', 'pending', 'pending'));
    work.checklist('pr_1', s('done', 'done', 'pending'));
    w.pass(6);
    expect(w.last().latest).toBe('Next for you: Check the frames');
    work.checklist('pr_1', s('running'));
    w.pass(3601);
    expect(w.last()).toMatchObject({ state: 'cancelled', latest: expect.stringContaining('no news') });
    work.checklist('unknown', s('running'));
    expect(work.list()).toEqual([]);
  });

  it('background jobs: waiting, working, paused, done; one that ended before Keo started is not told', () => {
    const { w, work } = world();
    w.jobs = [job({ id: 'job_old', conversationId: 'hidden0', state: 'completed' }), job()];
    work.jobsChanged();
    expect(w.sent).toHaveLength(1);
    expect(w.last()).toMatchObject({ taskId: 'job_1', kind: 'job', title: 'Find 20 cafes', state: 'queued', stage: 'Waiting for its turn', conversationId: 'c1' });
    expect(work.jobOf('hidden1')).toBe('job_1');
    w.jobs = [job({ state: 'running' })];
    work.jobsChanged();
    work.jobsChanged();
    expect(w.sent).toHaveLength(2);
    w.jobs = [job({ state: 'paused', resumeAt: '2026-12-23T12:00:00Z' })];
    work.jobsChanged();
    expect(w.last()).toMatchObject({ state: 'queued', stage: expect.stringContaining('carries on around') });
    expect(work.stop('job_1')).toBe('Stopped: Find 20 cafes.');
    w.jobs = [job({ state: 'completed', result: 'Found\n20 cafes.' })];
    work.jobsChanged();
    expect(w.last()).toMatchObject({ state: 'completed', stage: null, latest: 'Found 20 cafes.' });
  });

  it('Edit DNA and the video editor; what a chat asked for ends quietly (its reply tells the user)', () => {
    const { w, work } = world();
    const dna = (status: DnaJob['status'], state: 'running' | 'done') => ({ id: 'dj_1', name: 'reel.mp4', status, error: null, stages: [{ id: 'ingest', label: 'Read the video', state, detail: '' }, { id: 'x', label: 'Read the cuts', state: 'waiting', detail: '' }] }) as unknown as DnaJob;
    work.dna(dna('running', 'running'));
    expect(w.last()).toMatchObject({ title: 'Learning the edit of “reel.mp4”', stage: 'Step 1 of 2', latest: 'Read the video', progress: null });
    expect(work.stopAll()).toEqual({ stopped: ['Learning the edit of “reel.mp4”'], notStopped: [] });
    expect(w.stopped).toEqual(['dj_1']);
    w.chatting = true;
    work.dna(dna('done', 'done'));
    expect(w.last()).toMatchObject({ state: 'completed', quiet: true });

    work.video({ id: 'v', title: 'Trip', status: 'idle', progress: null, message: null });
    expect(w.last().kind).toBe('studio');
    work.video({ id: 'v', title: 'Trip', status: 'rendering', progress: 42, message: 'Making the preview…' });
    expect(w.last()).toMatchObject({ title: 'Editing “Trip”', progress: 0.42, canStop: false });
    expect(work.stop(w.last().taskId)).toContain('cannot be stopped from the phone');
    work.video({ id: 'v', title: 'Trip', status: 'error', progress: null, message: 'No space left.' });
    expect(w.last()).toMatchObject({ state: 'failed', error: 'No space left.' });
  });
});

describe('My PC on the phone', () => {
  const now = Date.parse('2026-12-23T10:05:00Z');
  const t = (o: Partial<RemoteTask> = {}): RemoteTask => ({ taskId: 't', deviceId: 'pc', kind: 'studio', title: 'Exporting', state: 'running', stage: 'Making the video', latest: 'About 3 min left', progress: 0.429, conversationId: null, projectId: null, startedAt: '2026-12-23T10:00:00Z', updatedAt: '2026-12-23T10:04:59Z', outputs: [], error: null, ...o });

  it('shows the real step and percentage, never “running” for a PC that is offline, and Stop only when it can', () => {
    expect(workRow(t(), true, now)).toEqual({ title: 'Exporting', line: 'Making the video', detail: 'About 3 min left', bad: false, percent: 42, when: 'Started 5 min ago', canStop: true });
    expect(workRow(t(), false, now)).toMatchObject({ line: 'PC offline · last seen: Making the video', canStop: false });
    expect(workRow(t({ canStop: false, progress: null }), true, now)).toMatchObject({ percent: null, canStop: false });
    expect(workRow(t({ state: 'failed', error: 'The disk is full.' }), true, now)).toMatchObject({ line: 'Didn’t finish', detail: 'The disk is full.', bad: true, percent: null, when: 'just now' });
    // Not rounded up: 99.9% is not done.
    expect(workRow(t({ progress: 0.999 }), true, now).percent).toBe(99);
    const w = workOf([t({ taskId: 'a' }), t({ taskId: 'b', state: 'waiting_approval', startedAt: '2026-12-23T09:00:00Z' }), t({ taskId: 'c', state: 'completed' }), t({ taskId: 'd', deviceId: 'other' })], 'pc');
    expect([w.live.map((x) => x.taskId), w.ended.map((x) => x.taskId)]).toEqual([['b', 'a'], ['c']]);
  });
});
