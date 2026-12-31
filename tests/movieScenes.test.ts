import { describe, expect, it } from 'vitest';
import { CAPTION_LOOKS } from '../src/shared/studioCaptionLooks';
import { ClipOptions, readPicks, settlePicks, type FoundClip, type Sentence } from '../src/shared/studioClips';
import { FEELING_IDS } from '../src/shared/studioFeelings';
import { glowingCaptions, isSilent, joinScenes, lineColours, offWords, placeBeat, planScene, quietOn, readLook, sceneLines, scenePrompt, twoRows, zoomsOn } from '../src/shared/studioMovieScenes';
import { captionLines } from '../src/main/studio/captions';
import { applyEdits, newProject, type TextClip } from '../src/shared/studio';

const S = (text: string, start: number, end: number) => ({ text, start, end }) as Sentence;
const say = (text: string, at: number, each = 0.3) => text.split(' ').map((w, i) => ({ text: w, start: at + i * each, end: at + i * each + each * 0.9 }));

describe('movie scenes: finding them', () => {
  it('stretches without talking are lines too, with how loud they are', () => {
    const loud = Array.from({ length: 60 }, (_, s) => (s >= 20 && s < 40 ? -12 : -30));
    const lines = sceneLines([S('You came back.', 2, 4), S('I told you I would.', 5, 7), S('It is over.', 45, 47)], loud, { seconds: 60 });
    const silent = lines.filter(isSilent);
    // 7–45 s in pieces a scene can take one by one, and the end.
    expect(silent.length).toBe(4);
    expect(silent[1]!.text).toMatch(/very loud: action/);
    expect(silent[0]!.start).toBeGreaterThan(7);
    expect(lines.map((l) => l.start)).toEqual([...lines.map((l) => l.start)].sort((a, b) => a - b));
    // Only what was listened to.
    expect(sceneLines([S('Hi there.', 2, 4)], loud, { seconds: 60, heard: [{ from: 0, to: 10 }] }).filter(isSilent)).toEqual([]);
  });

  it('asks for the chosen kinds only, and reads the scene with its key moments', () => {
    const o = ClipOptions.parse({ mode: 'scenes', feelings: ['funny'], describe: 'only the brothers' });
    const text = scenePrompt({ options: o, want: 4, videoName: 'Film', joined: false });
    expect(text).toContain('funny (');
    expect(text).not.toContain('emotional (');
    expect(text).toContain('only the brothers');
    const answer = JSON.stringify({ clips: [{ from: 0, to: 4, title: 'Locked in', pov: 'POV: he picked the wrong man', why: 'A turn', feeling: 'tense', moments: [{ line: 2, kind: 'bigline', words: 'locked in here' }, { line: 9, kind: 'funny' }, { line: 3, kind: 'nonsense' }], hook_score: 9, value: 9, feeling_score: 9, whole: 9 }] });
    const picks = readPicks(answer, { first: 0, last: 5 })!;
    expect(picks[0]).toMatchObject({ feeling: 'tense', hook: 'POV: he picked the wrong man', moments: [{ line: 2, kind: 'bigline', words: 'locked in here' }] });
    const lines = [0, 1, 2, 3, 4, 5].map((i) => S(`Sentence number ${i} is said.`, i * 6, i * 6 + 5));
    const [f] = settlePicks(picks, lines, { length: 'auto', count: 3, seconds: 40 });
    expect(f).toMatchObject({ scene: true, feeling: 'tense', beats: [{ from: 12, to: 17, kind: 'bigline', words: 'locked in here' }] });
    // Clips of the other kinds stay as they were.
    expect(settlePicks([{ first: 0, last: 4, title: 'x', hook: '', why: '', score: 5 }], lines, { length: 'auto', count: 3, seconds: 40 })[0]).not.toHaveProperty('scene');
  });

  it('what is seen in the pictures becomes moments, and nonsense is left out', () => {
    const times = [10, 15, 20, 25];
    expect(readLook('Sure: {"feeling":"action","moments":[{"picture":3,"kind":"action"},{"picture":9,"kind":"funny"}],"title":"The rooftop <b>","pov":"POV: no way out"}', times)).toEqual({ feeling: 'action', beats: [{ from: 19, to: 21.5, kind: 'action' }], title: 'The rooftop b', pov: 'POV: no way out' });
    expect(readLook('I cannot help with that.', times)).toBeNull();
    expect(readLook('{"feeling":"boring"}', times)).toEqual({ beats: [], title: '', pov: '' });
  });

  it('action never starts or ends in the middle of a sentence', () => {
    const talk = [S('Get down now.', 9, 11), S('Go go go.', 30, 33)];
    const r = offWords({ from: 10, to: 31 }, talk, 100);
    expect(r.from).toBeLessThanOrEqual(9);
    expect(r.to).toBeGreaterThanOrEqual(33);
  });

  it('joins the strongest scenes that fit, in the order of the film', () => {
    const f = (from: number, to: number, score: number): FoundClip => ({ from, to, title: `t${from}`, hook: `h${from}`, why: '', score, scene: true, feeling: 'tense', beats: [] });
    const j = joinScenes([f(500, 560, 90), f(100, 160, 80), f(300, 360, 70), f(700, 730, 60)], 175)!;
    expect(j.parts!.map((p) => p.from)).toEqual([100, 500, 700]);
    expect(j).toMatchObject({ title: 't500', hook: 'h500', from: 100, to: 730 });
    expect(joinScenes([f(1, 30, 5)], 175)).not.toHaveProperty('parts');
  });
});

describe('movie scenes: the edit', () => {
  it('finds where the key words are really said', () => {
    const words = say('no you are locked in here with me', 20);
    expect(placeBeat({ from: 21.5, to: 23, kind: 'bigline', words: 'Locked in here' }, words)).toMatchObject({ from: 20.9, words: 'Locked in here' });
    // Not said there: the moment stays, without words to enlarge.
    expect(placeBeat({ from: 21, to: 23, kind: 'bigline', words: 'something else' }, words)).toEqual({ from: 21, to: 23, kind: 'bigline' });
  });

  it('slows, silences and drains colour only on hits where nobody speaks', () => {
    const words = say('put the gun down right now', 10);
    const o = { from: 0, to: 40, feeling: 'action' as const, beats: [], words };
    const p = planScene({ ...o, hits: [{ at: 10.8, jump: 30 }, { at: 25, jump: 20 }] });
    expect(p.slow).toEqual([{ from: 24.9, to: 25.65, speed: 0.45 }]);
    expect(p.mono.map((m) => m.from)).toEqual([25]);
    expect(p.quiet).toEqual([{ from: 24.5, to: 24.96 }]);
    expect(p.moves.filter((m) => m.kind === 'kick')).toHaveLength(2);
    // A tender scene keeps its peace, whatever is loud in it.
    const soft = planScene({ ...o, feeling: 'emotional', beats: [{ from: 10, to: 12, kind: 'emotional' }], hits: [{ at: 25, jump: 20 }] });
    expect([soft.slow, soft.mono, soft.quiet, soft.split, soft.sounds]).toEqual([[], [], [], [], []]);
    expect(soft.moves).toEqual([expect.objectContaining({ kind: 'push', scale: 1.1 })]);
  });

  it('moves never overlap, and a funny line is met on its punchline', () => {
    const p = planScene({ from: 0, to: 40, feeling: 'tense', words: [], hits: [{ at: 12.2, jump: 20 }, { at: 30, jump: 10 }], beats: [{ from: 10, to: 12, kind: 'bigline' }, { from: 18, to: 20, kind: 'funny' }] });
    for (let i = 1; i < p.moves.length; i++) expect(p.moves[i]!.from).toBeGreaterThanOrEqual(p.moves[i - 1]!.to);
    expect(p.moves.find((m) => m.kind === 'snap')!.from).toBeCloseTo(19.88, 2);
    expect(p.sounds.map((s) => s.effect)).toEqual(['impactDeep', 'funnyBoing']);
  });

  it('a slow push goes on across a cut and slow motion without jumping back', () => {
    const moves = [{ from: 10, to: 14, kind: 'push' as const, scale: 1.2 }];
    const a = zoomsOn({ in: 8, duration: 4, speed: 1 }, moves, 0.4)!;
    const b = zoomsOn({ in: 12, duration: 4, speed: 0.5 }, moves, 0.4)!;
    expect(a.at(-1)).toMatchObject({ at: 4, scale: 1.1, ease: 'ramp' });
    expect(b[0]).toMatchObject({ at: 0, scale: 1.1, ease: 'cut' });
    expect(b.at(-1)).toMatchObject({ at: 4, scale: 1.2 });
    expect(zoomsOn({ in: 20, duration: 4, speed: 1 }, moves, 0.4)).toBeUndefined();
    for (const l of [a, b]) for (let i = 1; i < l.length; i++) expect(l[i]!.at).toBeGreaterThan(l[i - 1]!.at);
  });

  it('the sound drops away before the hit and is back on it', () => {
    const k = quietOn({ in: 20, duration: 10, speed: 1 }, [{ from: 24.5, to: 24.96 }], 1)!;
    expect(k[0]).toMatchObject({ at: 0, value: 1 });
    expect(k.find((x) => x.at === 4.5)!.value).toBeCloseTo(0.12, 2);
    expect(k.find((x) => x.at === 4.99)!.value).toBeCloseTo(1, 1);
    expect(k.at(-1)).toMatchObject({ at: 10, value: 1 });
    expect(quietOn({ in: 0, duration: 10, speed: 1 }, [{ from: 24.5, to: 24.96 }], 1)).toBeUndefined();
  });
});

describe('movie captions', () => {
  it('two rows, the lower one bigger, key words bigger still, every word kept', () => {
    const words = say('you are locked in here with me', 1);
    const l = twoRows({ text: '', start: 1, end: 4, words }, (w) => w.start >= 1.5 && w.start < 2.4);
    const rows = l.text.split('\n');
    expect(rows).toHaveLength(2);
    expect(rows.join(' ')).toBe('you are locked in here with me');
    const scale = (i: number) => l.marks!.find((m) => i >= m.from! && i < m.to!)?.scale ?? 1;
    expect(scale(0)).toBeLessThan(scale(6));
    expect(scale(2)).toBeGreaterThan(scale(0));
    expect(twoRows({ text: 'Okay.', start: 0, end: 1 }).text).toBe('Okay.');
  });

  it('no word is left alone on a line, and lines do not break off on a small word', () => {
    const text = (t: string) => captionLines(say(t, 1), { maxWords: 7, maxChars: 32, even: true }).map((l) => l.text);
    expect(text("Hi, I'm Emmanuel, the founder of Keo.")).toEqual(["Hi, I'm Emmanuel,", 'the founder of Keo.']);
    const long = text("So what is it for those of you that don't know what this is?");
    expect(long.join(' ')).toBe("So what is it for those of you that don't know what this is?");
    expect(long.every((l) => l.split(' ').length > 1 && l.length <= 32)).toBe(true);
    // Sentences and pauses still end a line, and a word too long for any line is kept whole.
    expect(text('No. You are locked in here with me.')).toEqual(['No.', 'You are locked in here with me.']);
    expect(text('Pneumonoultramicroscopicsilicovolcanoconiosis kills')).toHaveLength(2);
    expect(captionLines([], { even: true })).toEqual([]);
  });

  it('every line has its own colour: never the same twice in turn, red for a threat, yellow for a joke', () => {
    const lines = Array.from({ length: 9 }, (_, i) => ({ start: i * 2, end: i * 2 + 2 }));
    const c = lineColours(lines, [{ from: 4.2, to: 5, kind: 'bigline' }, { from: 10.2, to: 11, kind: 'funny' }]);
    expect([c[2], c[5]]).toEqual([1, 4]);
    const plain = lineColours(lines);
    for (let i = 1; i < plain.length; i++) expect(plain[i]).not.toBe(plain[i - 1]);
  });

  it('become ordinary captions on one track, all lines there, letters lit by the voice', () => {
    const look = CAPTION_LOOKS.find((l) => l.glowing)!;
    const lines = [0, 1, 2, 3, 4].map((i) => twoRows({ text: `line number ${i}`, start: i * 2, end: i * 2 + 1.8, words: say(`line number ${i}`, i * 2) }));
    const { project: p } = applyEdits(newProject({ name: 'x' }), glowingCaptions(look, lines, lineColours(lines), { style: look.style }));
    const caps = p.tracks.find((t) => t.name === 'Captions')!.clips as TextClip[];
    expect(caps.map((c) => c.start)).toEqual([0, 2, 4, 6, 8]);
    expect(caps.every((c) => c.animIn === 'spoken' && c.animOut === 'crumble' && c.style.glow > 0 && c.words!.length === 3)).toBe(true);
    expect(new Set(caps.map((c) => c.style.glowColor)).size).toBeGreaterThan(2);
  });

  it('every kind of scene has a name', () => expect(FEELING_IDS).toEqual(['action', 'funny', 'emotional', 'motivation', 'tense', 'bigline']));
});
