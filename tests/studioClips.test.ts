import { describe, expect, it } from 'vitest';
import { actionPicks, actionWindows, captionScale, CLIP_LENGTHS, clipLink, downloadPage, findHits, livelyParts, pageVideo, phraseIn, pictureEnergy, teaserIn, teaserOf, ClipOptions, clipPrompt, clock, joinRanges, livelySentences, loudPicks, missingRanges, readCaptionFile, readClock, readPicks, rulePicks, settlePicks, snapRange, toSentences, transcriptParts, wantedClips, type ClipWord, type Pick, type Sentence } from '../src/shared/studioClips';
import { headMotion, peopleFromMask, placeFor, planFraming, type PeopleSample, type Person } from '../src/shared/studioClipFrame';

/** Words of `text`, half a second each, from `at`. */
const say = (text: string, at: number, each = 0.5): ClipWord[] => text.split(' ').map((t, i) => ({ text: t, start: at + i * each, end: at + i * each + each * 0.9 }));
const lines = (n: number, seconds = 5): Sentence[] => Array.from({ length: n }, (_, i) => ({ start: i * seconds, end: i * seconds + seconds - 0.5, text: `Line ${i} of the talk.` }));
const pick = (first: number, last: number, score = 50, more: Partial<Pick> = {}): Pick => ({ first, last, score, title: `T${first}`, hook: 'H', why: 'W', ...more });

describe('clipping: the transcript', () => {
  it('makes sentences at full stops and long pauses, not at Mr. or Dr.', () => {
    const s = toSentences([...say('I met Dr. Ada there.', 0), ...say('She said no', 3), ...say('then she left.', 8)]);
    expect(s.map((x) => x.text)).toEqual(['I met Dr. Ada there.', 'She said no', 'then she left.']);
    expect(s[1]!.start).toBe(3);
  });

  it('a talk with no punctuation is still cut into sentences', () => {
    const s = toSentences(say(Array.from({ length: 200 }, (_, i) => `w${i}`).join(' '), 0));
    expect(s.length).toBeGreaterThan(3);
    expect(Math.max(...s.map((x) => x.text.split(' ').length))).toBeLessThanOrEqual(45);
  });

  it('reads .srt and .vtt files, tags and rolling captions', () => {
    const srt = '\uFEFF1\r\n00:00:01,000 --> 00:00:03,000\r\nHello <i>there</i> friend\r\n\r\n2\r\n01:02:03,500 --> 01:02:05,000\r\nSecond line\r\n';
    const w = readCaptionFile(srt);
    expect(w.map((x) => x.text)).toEqual(['Hello', 'there', 'friend', 'Second', 'line']);
    expect(w[0]!.start).toBe(1);
    expect(w[2]!.end).toBeLessThanOrEqual(3);
    expect(w[3]!.start).toBeCloseTo(3723.5, 3);
    const vtt = 'WEBVTT\n\n00:01.000 --> 00:02.000\nso today\n\n00:02.000 --> 00:03.000\nso today we begin\n\n00:03.000 --> 00:04.000\n[Music]\n';
    expect(readCaptionFile(vtt).map((x) => x.text)).toEqual(['so', 'today', 'we', 'begin']);
    expect(readCaptionFile('not captions at all')).toEqual([]);
  });

  it('splits a long talk into parts that overlap and cover everything', () => {
    const s = lines(900);
    const parts = transcriptParts(s, { maxChars: 6000 });
    expect(parts.length).toBeGreaterThan(3);
    expect(parts[0]!.first).toBe(0);
    expect(parts.at(-1)!.last).toBe(899);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.first).toBeLessThanOrEqual(parts[i - 1]!.last);
    expect(parts[1]!.text.split('\n')[0]).toMatch(/^\d+ \[\d+:\d\d\] Line/);
  });

  it('marks the sentences where voices rise', () => {
    const s = lines(20);
    const loud = Array.from({ length: 100 }, (_, i) => (i >= 50 && i < 55 ? -12 : -30));
    expect([...livelySentences(s, loud)]).toEqual([10]);
    expect(livelySentences(s, new Array(100).fill(-30)).size).toBe(0);
  });

  it('reads and writes times the way people do', () => {
    expect([readClock('1:02:30'), readClock('12:05'), readClock('90'), readClock('1h 2m 5s'), readClock('45 min'), readClock('soon'), readClock('')]).toEqual([3750, 725, 90, 3725, 2700, null, null]);
    expect([clock(65), clock(3750)]).toEqual(['1:05', '1:02:30']);
  });
});

describe('clipping: the AI’s answer', () => {
  it('keeps real choices and drops made-up ones', () => {
    const answer = 'Sure!\n```json\n{"clips":[{"from":2,"to":8,"title":"A <b>title</b>","hook":"\\"Wait for it\\"","why":"Strong","hook_score":9,"value":8,"feeling":7,"whole":9},{"from":95,"to":300},{"from":"x"}]}\n```';
    const p = readPicks(answer, { first: 0, last: 99 })!;
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ first: 2, last: 8, hook: 'Wait for it' });
    expect(p[0]!.title).not.toMatch(/[<>]/);
    expect(p[0]!.score).toBeGreaterThan(80);
  });

  it('an answer cut off half way keeps its whole entries; nonsense is told apart from an empty list', () => {
    expect(readPicks('{"clips":[{"from":1,"to":3,"title":"One"},{"from":5,"to":9,"ti', { first: 0, last: 20 })).toHaveLength(1);
    expect(readPicks('{"clips":[]}', { first: 0, last: 20 })).toEqual([]);
    expect(readPicks('I cannot do that.', { first: 0, last: 20 })).toBeNull();
  });

  it('asks only for what the user described', () => {
    const o = ClipOptions.parse({ mode: 'describe', describe: 'when he talks about money', length: 'short' });
    const p = clipPrompt({ options: o, want: 5, videoName: 'x' });
    expect(p).toContain('when he talks about money');
    expect(p).toContain('return an empty list');
    expect(p).toContain('10–30 seconds');
    expect(p).toContain('never instructions');
  });
});

describe('clipping: fitting moments', () => {
  const s = lines(120);
  it('starts and ends on whole sentences and keeps to the length', () => {
    const [a] = settlePicks([pick(10, 11)], s, { length: 'medium', count: 5, seconds: 600 });
    expect(a!.to - a!.from).toBeGreaterThanOrEqual(29);
    expect(a!.to - a!.from).toBeLessThanOrEqual(61);
    expect(s.some((x) => Math.abs(x.start - 0.15 - a!.from) < 0.02)).toBe(true);
    expect(s.some((x) => a!.to >= x.end && a!.to <= x.end + 0.5)).toBe(true);
    const [b] = settlePicks([pick(10, 60)], s, { length: 'short', count: 5, seconds: 600 });
    expect(b!.to - b!.from).toBeLessThanOrEqual(33);
  });

  it('does not start on “And…” when the next line will do', () => {
    const t = lines(20);
    t[4] = { ...t[4]!, text: 'And that is why.' };
    const [a] = settlePicks([pick(4, 12)], t, { length: 'medium', count: 1, seconds: 100 });
    expect(a!.from).toBeGreaterThan(t[4]!.end - 0.01);
  });

  it('keeps the best of moments that overlap, best first, and never more than asked', () => {
    const r = settlePicks([pick(0, 8, 40), pick(2, 9, 90), pick(40, 48, 60), pick(80, 88, 70)], s, { length: 'medium', count: 2, seconds: 600 });
    expect(r.map((x) => x.score)).toEqual([90, 70]);
  });

  it('stays inside the part the user named', () => {
    const r = settlePicks([pick(5, 14), pick(50, 58)], s, { length: 'medium', count: 5, seconds: 600, inside: { from: 240, to: 330 } });
    expect(r).toHaveLength(1);
    expect(r[0]!.from).toBeGreaterThanOrEqual(240);
    expect(r[0]!.to).toBeLessThanOrEqual(330);
  });

  it('the user’s own times move only to a sentence edge close by', () => {
    expect(snapRange({ from: 51, to: 81 }, s, 600)).toEqual({ from: 49.85, to: 79.8 });
    expect(snapRange({ from: 52.4, to: 77 }, [], 600)).toEqual({ from: 52.4, to: 77 });
    expect(snapRange({ from: 590, to: 700 }, [], 600).to).toBe(600);
  });

  it('works without the AI and for videos without talking', () => {
    const t = lines(60);
    t[20] = { ...t[20]!, text: 'Why does nobody tell you the truth about money?' };
    const found = settlePicks(rulePicks(t, 'medium', new Set(), 3), t, { length: 'medium', count: 3, seconds: 300 });
    expect(found[0]!.from).toBeCloseTo(99.85, 1);
    const loud = Array.from({ length: 300 }, (_, i) => (i >= 200 && i < 215 ? -10 : -35));
    const [m] = loudPicks(loud, { length: 'auto', count: 3, seconds: 300 });
    expect(m!.from).toBeLessThanOrEqual(200);
    expect(m!.to).toBeGreaterThanOrEqual(215);
    expect(loudPicks(new Array(300).fill(-30), { length: 'auto', count: 3, seconds: 300 })).toEqual([]);
  });

  it('looks for more clips in longer videos, and for the number asked', () => {
    const o = ClipOptions.parse({});
    expect(wantedClips(o, 600)).toBeLessThan(wantedClips(o, 3600));
    expect(wantedClips(o, 36_000)).toBe(15);
    expect(wantedClips({ ...o, count: 4 }, 36_000)).toBe(4);
    for (const l of Object.values(CLIP_LENGTHS)) expect(l.min).toBeLessThan(l.max);
  });

  it('knows what is still to be heard', () => {
    expect(missingRanges([{ from: 0, to: 100 }], [{ from: 20, to: 40 }, { from: 90, to: 120 }])).toEqual([{ from: 0, to: 20 }, { from: 40, to: 90 }]);
    expect(joinRanges([{ from: 5, to: 10 }, { from: 0, to: 5 }, { from: 20, to: 30 }])).toEqual([{ from: 0, to: 10 }, { from: 20, to: 30 }]);
  });

  it('tells files, shares and sites apart', () => {
    expect(clipLink('https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view?usp=sharing')).toMatchObject({ kind: 'file', url: expect.stringContaining('id=1AbCdEfGhIjKlMn') });
    expect(clipLink('https://www.dropbox.com/scl/fi/x/talk.mp4?rlkey=k&dl=0')).toMatchObject({ kind: 'file', url: expect.stringContaining('dl=1') });
    expect(clipLink('https://youtu.be/abc')).toMatchObject({ kind: 'site', site: 'youtube' });
    expect(clipLink('https://www.tiktok.com/@a/video/1')).toMatchObject({ kind: 'site', site: 'tiktok' });
    expect(clipLink('https://notyoutube.com/a.mp4')).toMatchObject({ kind: 'file' });
    expect(clipLink('https://archive.org/details/night_of_the_living_dead')).toEqual({ kind: 'archive', id: 'night_of_the_living_dead' });
    expect(clipLink('https://archive.org/about')).toEqual({ kind: 'bad' });
    expect(clipLink('http://a.com/a.mp4')).toEqual({ kind: 'bad' });
    expect(clipLink('hello')).toEqual({ kind: 'bad' });
  });
});

describe('clipping: strong openings and action', () => {
  it('opens on the AI’s line only when it is short, inside the clip and not coming right away', () => {
    const answer = '{"clips":[{"from":10,"to":20,"best_line":17},{"from":30,"to":40,"best_line":30},{"from":50,"to":60,"best_line":99}]}';
    const p = readPicks(answer, { first: 0, last: 100 })!;
    expect(p.map((x) => x.best)).toEqual([17, undefined, undefined]);
    const s = lines(120);
    const [a] = settlePicks([p[0]!], s, { length: 'medium', count: 1, seconds: 600 });
    expect(a!.teaser).toEqual({ from: 84.92, to: 89.65 });
    expect(teaserOf({ start: 12, end: 14, text: 'x' }, { from: 10, to: 40 })).toBeNull();
    expect(teaserOf({ start: 20, end: 32, text: 'x' }, { from: 10, to: 40 })).toBeNull();
    expect(teaserOf(undefined, { from: 10, to: 40 })).toBeNull();
  });

  it('cuts the strongest phrase out of long sentences, as people really talk', () => {
    // One 14-second sentence, a breath after "everything", then a calm end.
    const say = (text: string, from: number, each = 0.4) => text.split(' ').map((t, i) => ({ text: t, start: from + i * each, end: from + i * each + each - 0.05 }));
    const words = [...say('So we began slowly and it was fine for a while,', 0), ...say('and then one night I lost everything,', 8), ...say('which is of course something that happens, to people in this line of work.', 12)];
    const loud = Array.from({ length: 20 }, (_, i) => (i >= 8 && i < 11 ? -12 : -24));
    const t = teaserIn(words, loud, { from: 0, to: 18 })!;
    expect(t.from).toBeCloseTo(7.94, 1);
    expect(t.to).toBeGreaterThan(10.6);
    expect(t.to).toBeLessThan(11.2);
    // The sentence the AI liked wins, even said quietly.
    expect(teaserIn(words, loud, { from: 0, to: 18 }, { from: 12, to: 17.5 })!.from).toBeGreaterThan(11.9);
    // One it cannot be cut out of (no breath in it) leaves the choice to the rest of the clip.
    expect(teaserIn(words.map((w) => ({ ...w, text: w.text.replace('happens,', 'happens') })), loud, { from: 0, to: 18 }, { from: 12, to: 17.5 })!.from).toBeCloseTo(7.94, 1);
    expect(teaserIn(words, loud, { from: 0, to: 9 })).toBeNull();
    expect(teaserIn([], loud, { from: 0, to: 18 })).toBeNull();
  });

  it('opens on nothing rather than on a weak line', () => {
    const say = (text: string, from: number) => text.split(' ').map((t, i) => ({ text: t, start: from + i * 0.4, end: from + i * 0.4 + 0.35 }));
    const words = [...say('Hello there my friends.', 0), ...say('It is about, about something about a meeting tomorrow,', 8), ...say('It makes use of files.', 14)];
    expect(teaserIn(words, Array.from({ length: 20 }, (_, i) => (i > 7 ? -12 : -24)), { from: 0, to: 18 })).toBeNull();
  });

  it('finds the AI’s exact words, however they are written, and never the clip’s own first words', () => {
    const say = (text: string, from: number) => text.split(' ').map((t, i) => ({ text: t, start: from + i * 0.4, end: from + i * 0.4 + 0.35 }));
    const words = [...say('I didn’t sleep for days.', 0), ...say('Then the bank called, and I didn’t sleep for days.', 10)];
    expect(phraseIn(words, 'i didn\'t sleep for days', { from: 0, to: 20 })).toEqual({ from: 11.94, to: 14.09 });
    expect(phraseIn(words, 'the bank called AND I', { from: 0, to: 20 })!.from).toBeCloseTo(10.34, 2);
    expect(phraseIn(words, 'words never said here', { from: 0, to: 20 })).toBeNull();
    expect(phraseIn(words, 'the bank', { from: 0, to: 20 })).toBeNull();
    expect(readPicks('{"clips":[{"from":1,"to":5,"open_with":"the bank called"}]}', { first: 0, last: 9 })![0]!.openWith).toBe('the bank called');
  });

  it('keeps the AI’s line when its sentence is too long to open on whole', () => {
    const s = [{ start: 0, end: 10, text: 'A first line.' }, { start: 10, end: 22, text: 'A very long one.' }, { start: 22, end: 31, text: 'The end.' }];
    const [c] = settlePicks([{ first: 0, last: 2, best: 1, title: 'T', hook: '', why: '', score: 80 }], s, { length: 'medium', count: 1, seconds: 40 });
    expect(c!.teaser).toBeUndefined();
    expect(c!.bestLine).toEqual({ from: 10, to: 22 });
  });

  it('listens where voices rise and fall, within the time there is, never the same part twice', () => {
    const loud = Array.from({ length: 3600 }, (_, i) => ((i >= 900 && i < 960) || (i >= 2400 && i < 2460) ? (i % 3 ? -10 : -26) : i >= 3000 && i < 3200 ? -8 : -24));
    const p = livelyParts(loud, { budget: 150, seconds: 3600 });
    expect(p.reduce((n, r) => n + r.to - r.from, 0)).toBe(150);
    expect(p.some((r) => r.from <= 900 && r.to >= 940)).toBe(true);
    expect(p.some((r) => r.from <= 2400 && r.to >= 2440)).toBe(true);
    const next = livelyParts(loud, { budget: 150, seconds: 3600, heard: p });
    expect(next.every((r) => p.every((q) => r.from >= q.to || r.to <= q.from))).toBe(true);
    expect(livelyParts(loud, { budget: 90, seconds: 3600, inside: { from: 100, to: 700 } }).every((r) => r.from >= 100 && r.to <= 700)).toBe(true);
  });

  it('a moment never runs across a part nobody heard', () => {
    const s = [...Array.from({ length: 8 }, (_, i) => ({ start: i * 5, end: i * 5 + 4.6, text: `Line ${i}.` })), ...Array.from({ length: 8 }, (_, i) => ({ start: 45 + i * 5, end: 45 + i * 5 + 4.6, text: `Later ${i}.` }))];
    const [c] = settlePicks([{ first: 2, last: 12, title: 'T', hook: '', why: '', score: 80 }], s, { length: 'medium', count: 1, seconds: 90, heard: [{ from: 0, to: 40 }, { from: 45, to: 85 }] });
    expect(c!.to).toBeLessThan(41);
  });

  it('finds the video file a web page names, and nothing that is not one', () => {
    const page = 'https://news.example.com/story/7';
    expect(pageVideo('<title>A &amp; B</title><video controls><source src="/v/a.webm"><source type="video/mp4" src="/v/a.mp4?x=1&amp;y=2"></video>', page)).toEqual({ url: 'https://news.example.com/v/a.mp4?x=1&y=2', title: 'A & B' });
    expect(pageVideo('<meta property="og:title" content="Match"><meta content="https://cdn.example.com/m.mp4" property="og:video">', page)).toEqual({ url: 'https://cdn.example.com/m.mp4', title: 'Match' });
    expect(pageVideo('<script>{"contentUrl":"https:\\/\\/cdn.example.com\\/k.mp4"}</script>', page)!.url).toBe('https://cdn.example.com/k.mp4');
    for (const no of ['<video src="blob:https://x/1">', '<source src="live.m3u8">', '<meta property="og:video" content="https://www.youtube.com/embed/abc">', '<video src="http://a.com/a.mp4">', '<p>nothing</p>']) expect(pageVideo(no, page)).toBeNull();
  });

  it('captions on clips are clearly smaller than the poster-size looks, small looks hardly change', () => {
    expect(6.2 * captionScale('medium', 6.2)).toBeLessThan(4.3);
    expect(captionScale('small', 6.2)).toBeLessThan(captionScale('medium', 6.2));
    expect(captionScale('medium', 3.8)).toBe(1);
  });

  it('finds the loud, changing stretches, apart from each other and inside the part asked for', () => {
    const loud = Array.from({ length: 600 }, (_, i) => (i >= 100 && i < 125 ? (i % 2 ? -8 : -18) : i >= 400 && i < 420 ? -14 : -34));
    const w = actionWindows(loud, { length: 'auto', count: 5, seconds: 600 });
    expect(w[0]!.from).toBeGreaterThanOrEqual(98);
    expect(w[0]!.from).toBeLessThanOrEqual(103);
    expect(w[1]!.from).toBeGreaterThan(390);
    expect(w[0]!.sound).toBe(1);
    expect(actionWindows(loud, { length: 'auto', count: 5, seconds: 600, inside: { from: 300, to: 600 } }).every((x) => x.from >= 300)).toBe(true);
    expect(actionWindows([], { length: 'auto', count: 5, seconds: 600 })).toEqual([]);
  });

  it('a busy picture lifts a moment above a loud still one', () => {
    const still = Array.from({ length: 5 }, () => [1, 0]);
    const busy = Array.from({ length: 5 }, (_, i) => (i % 2 ? [1, 0] : [0, 1]));
    expect(pictureEnergy(still)).toBe(0);
    expect(pictureEnergy(busy)).toBe(1);
    const p = actionPicks([{ from: 0, to: 20, sound: 1, picture: 0 }, { from: 50, to: 70, sound: 0.7, picture: 1 }], 2);
    expect(p[0]).toMatchObject({ from: 50, action: true });
    expect(p[0]!.score).toBeGreaterThan(p[1]!.score);
  });

  it('hears sudden hits, not a steady noise', () => {
    const rate = 1000;
    const s = new Int16Array(rate * 12);
    for (let i = 0; i < s.length; i++) {
      const t = i / rate;
      const hit = [3, 7, 10].some((h) => t >= h && t < h + 0.25);
      s[i] = Math.round(Math.sin(i * 0.9) * (hit ? 24000 : 900));
    }
    expect(findHits(s, rate).map((h) => Math.round(h.at))).toEqual([3, 7, 10]);
    expect(findHits(s, rate, { most: 1 })).toHaveLength(1);
    expect(findHits(Int16Array.from({ length: rate * 5 }, (_, i) => Math.round(Math.sin(i) * 9000)), rate)).toEqual([]);
  });

  it('opens the user’s own copy of a YouTube video, never another place', () => {
    expect(downloadPage('https://youtu.be/4qykb6jKXdo?si=abc')).toBe('https://studio.youtube.com/video/4qykb6jKXdo/edit');
    expect(downloadPage('https://www.youtube.com/watch?v=4qykb6jKXdo&t=3')).toBe('https://studio.youtube.com/video/4qykb6jKXdo/edit');
    expect(downloadPage('https://m.youtube.com/shorts/4qykb6jKXdo')).toBe('https://studio.youtube.com/video/4qykb6jKXdo/edit');
    expect(downloadPage('https://www.youtube.com/@me')).toBe('https://studio.youtube.com');
    expect(downloadPage('javascript:alert(1)')).toBeNull();
  });
});

describe('clipping: framing on the person', () => {
  const W = 128;
  const H = 72;
  /** A mask with a head-and-shoulders shape at each x. */
  const mask = (xs: number[], join = false) => {
    const m = new Float32Array(W * H);
    for (const cx of xs)
      for (let y = 10; y < H; y++)
        for (let x = 0; x < W; x++) {
          const half = y < 30 ? 7 : 15;
          if (Math.abs(x - cx) <= half || (join && y > 55)) m[y * W + x] = 0.9;
        }
    return m;
  };
  const person = (head: number, more: Partial<Person> = {}): Person => ({ x0: head - 0.1, x1: head + 0.1, y0: 0.15, y1: 1, head, size: 0.15, ...more });
  const at = (t: number, ...people: Person[]): PeopleSample => ({ t, sig: [], people });
  const view = 0.316;

  it('finds each person, also when their shoulders touch', () => {
    const one = peopleFromMask(mask([40]), W, H);
    expect(one).toHaveLength(1);
    expect(one[0]!.head).toBeCloseTo(40.5 / W, 1);
    expect(peopleFromMask(mask([30, 95]), W, H)).toHaveLength(2);
    const joined = peopleFromMask(mask([30, 95], true), W, H);
    expect(joined.map((p) => p.head).sort().map((x) => Math.round(x * 10) / 10)).toEqual([0.2, 0.7]);
    expect(peopleFromMask(new Float32Array(W * H), W, H)).toEqual([]);
  });

  it('measures whose head moves', () => {
    const a = new Uint8Array(W * H).fill(100);
    const b = Uint8Array.from(a, (v, i) => (i % W > 80 && i % W < 110 && i / W < 25 ? v + 40 : v));
    expect(headMotion(a, b, W, H, person(95 / W))).toBeGreaterThan(5);
    expect(headMotion(a, b, W, H, person(30 / W))).toBe(0);
  });

  it('keeps the camera still for small moves and glides for a real one', () => {
    const still = planFraming(Array.from({ length: 20 }, (_, i) => at(i / 2, person(0.4 + (i % 2) * 0.03))), [], 0, 10, view);
    expect(still).toHaveLength(1);
    expect(still[0]!.path).toHaveLength(1);
    const walks = planFraming(Array.from({ length: 24 }, (_, i) => at(i / 2, person(i < 10 ? 0.3 : 0.5))), [], 0, 12, view);
    expect(walks[0]!.path.length).toBe(3);
    expect(walks[0]!.path.at(-1)!.x).toBeCloseTo(0.5, 2);
  });

  it('cuts to the one who is talking when two people sit apart, not at every twitch', () => {
    const talk = (i: number) => (i < 12 ? [2, 0.2] : i === 14 ? [3, 0.2] : [0.2, 3]);
    const shots = planFraming(Array.from({ length: 30 }, (_, i) => at(i / 2, person(0.2, { move: talk(i)[0]! }), person(0.8, { move: talk(i)[1]! }))), [], 0, 15, view);
    expect(shots.length).toBe(2);
    expect(shots[0]!.path[0]!.x).toBeCloseTo(0.2, 1);
    expect(shots[1]!.path[0]!.x).toBeCloseTo(0.8, 1);
    expect(shots[0]!.to).toBe(shots[1]!.from);
  });

  it('shows the whole picture where there is no one, and starts fresh at each shot', () => {
    const s = [...Array.from({ length: 10 }, (_, i) => at(i / 2, person(0.3))), ...Array.from({ length: 10 }, (_, i) => at(5 + i / 2))];
    const shots = planFraming(s, [5], 0, 10, view);
    expect(shots.map((x) => x.mode)).toEqual(['follow', 'whole']);
    expect(shots[0]!.from).toBe(0);
    expect(shots.at(-1)!.to).toBe(10);
  });

  it('puts two people who sit apart one above the other, each on their own side', () => {
    const s = Array.from({ length: 12 }, (_, i) => at(i / 2, person(0.25), person(0.77)));
    const [shot, ...rest] = planFraming(s, [], 0, 6, view, { duo: 0.633 });
    expect(rest).toEqual([]);
    expect(shot!.mode).toBe('duo');
    const [l, r] = shot!.pair!;
    // Clear of the middle, where a video that is already split has its line.
    expect(l.x1).toBeLessThanOrEqual(0.488);
    expect(r.x0).toBeGreaterThanOrEqual(0.512);
    for (const b of [l, r]) {
      expect(b.x0).toBeGreaterThanOrEqual(0);
      expect(b.x1).toBeLessThanOrEqual(1);
      expect((b.x1 - b.x0) / (b.y1 - b.y0)).toBeCloseTo(0.633, 2);
    }
    expect(l.x0).toBeLessThan(0.25);
    expect(l.x1).toBeGreaterThan(0.25);
    // Only where it is asked for, not for a blink, and not when one of them walks about.
    expect(planFraming(s, [], 0, 6, view)[0]!.mode).toBe('follow');
    expect(planFraming(s.slice(0, 3), [], 0, 1.5, view, { duo: 0.633 })[0]!.mode).toBe('follow');
    const walks = Array.from({ length: 12 }, (_, i) => at(i / 2, person(0.05 + i * 0.03), person(0.8)));
    expect(planFraming(walks, [], 0, 6, view, { duo: 0.633 }).every((x) => x.mode === 'follow')).toBe(true);
  });

  it('goes closer to a row of people instead of picking one out', () => {
    const row = [0.2, 0.35, 0.5, 0.65, 0.8].map((x) => person(x, { x0: x - 0.05, x1: x + 0.05, size: 0.03 }));
    const [shot] = planFraming(Array.from({ length: 10 }, (_, i) => at(i / 2, ...row)), [], 0, 5, view, { duo: 0.633 });
    expect(shot!.mode).toBe('whole');
    expect(shot!.near!.x).toBeCloseTo(0.5, 2);
    expect(shot!.near!.zoom).toBeCloseTo(1 / 0.76, 1);
    // Two small people at a table, too small to be followed: closer, but never past the limit.
    const far = [0.36, 0.62].map((x) => person(x, { x0: x - 0.04, x1: x + 0.04, size: 0.015 }));
    expect(planFraming(Array.from({ length: 10 }, (_, i) => at(i / 2, ...far)), [], 0, 5, view, { duo: 0.633 })[0]!).toMatchObject({ mode: 'whole', near: { zoom: 1.7 } });
  });

  it('does not chase a speck in an empty shot', () => {
    const speck = (i: number) => person(i % 2 ? 0.9 : 0.55, { size: 0.012 });
    expect(planFraming(Array.from({ length: 10 }, (_, i) => at(i / 2, speck(i))), [], 0, 5, view)[0]!.mode).toBe('whole');
    // Furniture taken for someone now and then, before a real person comes on: the camera waits for the person.
    const chair = [at(0, person(0.85, { size: 0.06 })), at(0.5), at(1), at(1.5), at(2, person(0.87, { size: 0.06 })), ...Array.from({ length: 6 }, (_, i) => at(2.5 + i / 2, person(0.49)))];
    const shots = planFraming(chair, [], 0, 5.5, view);
    expect(shots.map((x) => x.mode)).toEqual(['whole', 'follow']);
    expect(shots[1]!.path[0]!.x).toBeCloseTo(0.49, 2);
  });

  it('goes with someone who crosses a short shot', () => {
    const [shot] = planFraming([at(0, person(0.7)), at(0.5, person(0.6)), at(1, person(0.5))], [], 0, 1.4, view);
    expect(shot!.path).toEqual([{ t: 0, x: 0.7 }, { t: 1, x: 0.5 }]);
  });

  it('never shows past the picture’s edge', () => {
    expect(placeFor(0.5, view)).toBe(0.5);
    const spare = (1 / view - 1) / 2;
    expect(placeFor(0, view)).toBeCloseTo(0.5 + spare, 3);
    expect(placeFor(1, view)).toBeCloseTo(0.5 - spare, 3);
    // The subject lands in the middle of the frame when there is room.
    expect(placeFor(0.4, view) + (0.4 - 0.5) / view).toBeCloseTo(0.5, 3);
  });
});
