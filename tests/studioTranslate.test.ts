import { afterEach, describe, expect, it } from 'vitest';
import type { ChatRequest, ChatResult } from '../src/main/providers/types';
import type { TextClip } from '../src/shared/studio';
import { makeHarness, type Harness } from './helpers';

const reply = (text: string): ChatResult => ({ text, toolCalls: [], stopReason: 'end', usage: null, model: 'keo-test-1', native: undefined });
let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

describe('Captions in another language', () => {
  it('translates every caption in one edit, keeping its timing; titles stay unless asked', async () => {
    const asked: string[] = [];
    h = makeHarness({
      script: (req: ChatRequest) => {
        asked.push(req.system ?? '');
        const lines = JSON.parse((req.messages[0]!.content[0] as { text: string }).text) as string[];
        return reply(`Here: ${JSON.stringify(lines.map((l) => `FR ${l}`))}`);
      },
    });
    const s = h.services.studio;
    const p = s.create('Talk', 'vertical');
    s.edit(p.id, [
      { op: 'add_captions', replace: true, lines: [{ text: 'hello friends', start: 1, end: 2 }, { text: 'welcome back', start: 2, end: 3 }] },
      { op: 'add_text', text: 'My title', start: 0, duration: 1 },
    ]);
    const cap = h.services.registry.get('studio.translate_captions')!;
    const r = (await cap.execute(cap.input.parse({ projectId: p.id, language: 'French' }) as never, { signal: new AbortController().signal } as never)) as { lines: number };
    expect(r.lines).toBe(2);
    expect(asked.at(-1)).toMatch(/into French/);
    const after = s.get(p.id);
    const caps = after.tracks.find((t) => t.name === 'Captions')!.clips as TextClip[];
    expect(caps.map((c) => [c.text, c.start])).toEqual([['FR hello friends', 1], ['FR welcome back', 2]]);
    expect(after.tracks.flatMap((t) => t.clips).some((c) => c.type === 'text' && c.text === 'My title')).toBe(true);
  });
});
