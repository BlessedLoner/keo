import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandlers } from '../src/main/ipc/handlers';
import { makeHarness, tempDir, type Harness } from './helpers';

/** Exporting asks where to save first: a name for one video, a folder for several clips. */
let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

describe('Where to save a video', () => {
  it('asks first, saves exactly there, opens there the next time, and closing the question exports nothing', async () => {
    h = await makeHarness();
    const s = h.services;
    const mine = tempDir('keo-mine-');
    const p = s.studio.create('My: first video?', 'vertical');
    const asked: string[] = [];
    let answer: string | null = null;
    const saved = vi.spyOn(s.studio, 'exportVideo').mockResolvedValue({ file: 'x.mp4', durationSec: 1, frames: 1, bytes: 1 });
    const handlers = createHandlers(s, {
      appInfo: () => ({}) as never,
      openPath: async () => true,
      pickExecutable: async () => null,
      relaunch: () => undefined,
      pickVideoFile: async (at) => {
        asked.push(at);
        return answer;
      },
      pickFolder: async (_title, startIn) => {
        asked.push(startIn ?? '');
        return answer;
      },
    });
    // Closed: nothing is exported.
    expect(await handlers['studio:export']({ id: p.id })).toEqual({ started: false });
    expect(saved).not.toHaveBeenCalled();
    // The name is ready to use, without the characters Windows does not allow.
    expect(path.basename(asked[0]!)).toBe('My first video.mp4');
    // A name typed without its ending still gets it.
    answer = path.join(mine, 'Party');
    expect(await handlers['studio:export']({ id: p.id, options: { name: 'Party', format: 'mov' } })).toEqual({ started: true });
    expect(saved).toHaveBeenLastCalledWith(p.id, { name: 'Party', format: 'mov' }, { file: path.join(mine, 'Party.mov') });
    // The next question opens in the folder used last.
    answer = null;
    await handlers['studio:export']({ id: p.id });
    expect(path.dirname(asked.at(-1)!)).toBe(mine);

    // Clips: one by name, several in a folder.
    const job = { id: 'cj_1', clips: [{ id: 'a', title: 'Best part' }, { id: 'b', title: 'Second' }] } as never;
    vi.spyOn(s.clips, 'get').mockReturnValue(job);
    const clips = vi.spyOn(s.clips, 'exportClips').mockReturnValue(job);
    await handlers['clips:export']({ id: 'cj_1', clips: ['a'] });
    expect(asked.at(-1)).toBe(path.join(mine, 'Best part.mp4'));
    expect(clips).not.toHaveBeenCalled();
    answer = mine;
    await handlers['clips:export']({ id: 'cj_1', clips: ['a', 'b'] });
    expect(asked.at(-1)).toBe(mine);
    expect(clips).toHaveBeenLastCalledWith('cj_1', ['a', 'b'], { dir: mine });
  });
});
