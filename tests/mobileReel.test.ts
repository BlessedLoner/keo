import { describe, expect, it } from 'vitest';
import {
  addClips,
  addText,
  at,
  captionLines,
  cardsAt,
  cardsOf,
  clipOf,
  exportSpec,
  fixLine,
  listen,
  moveClip,
  newReel,
  parseReels,
  pieces,
  removeClip,
  setClip,
  setHeard,
  setText,
  split,
  totalSeconds,
  trim,
  unheard,
  type Clip,
  type Reel,
  type Word,
} from '../mobile/src/lib/reel';
import { actionsFor, describe as say, hasFiles, sharedOf } from '../mobile/src/lib/share';

const video = (name: string, seconds: number, hasSound = true) => clipOf({ kind: 'video', uri: `file:///${name}.mp4`, name, seconds, hasSound });
const photo = () => clipOf({ kind: 'photo', uri: 'file:///p.jpg', name: 'p', seconds: 0, hasSound: false });
const reelOf = (...clips: Clip[]): Reel => addClips(newReel(), clips);
const said = (text: string, from = 0, each = 0.5): Word[] => text.split(' ').map((t, i) => ({ t, s: from + i * each, e: from + i * each + each - 0.05 }));

describe('The quick video editor on the phone', () => {
  it('clips one after another: trimmed, faster, cut in two, moved, removed', () => {
    let r = reelOf(video('a', 10), photo(), video('b', 6));
    const [a, p, b] = r.clips.map((c) => c.id) as [string, string, string];
    expect(totalSeconds(r)).toBe(19);
    r = trim(trim(r, a, 'from', 2), a, 'to', 6);
    r = setClip(r, b, { speed: 2 });
    expect(totalSeconds(r)).toBe(4 + 3 + 3);
    // The moment on the screen is the right moment of the right file.
    expect(at(r, 1)).toMatchObject({ index: 0, source: 3 });
    expect(at(r, 5)).toMatchObject({ index: 1 });
    expect(at(r, 8)).toMatchObject({ index: 2, source: 2 });
    expect(at(r, 99)).toMatchObject({ index: 2, source: 6 });
    // A trim cannot cross over, or leave the file.
    expect(trim(r, a, 'from', 9).clips[0]!.from).toBeCloseTo(5.7);
    expect(trim(r, a, 'to', 99).clips[0]!.to).toBe(10);
    // Cutting changes nothing in what plays.
    const cut = split(r, 8)!;
    expect(cut.clips.map((c) => [c.from, c.to])).toEqual([[2, 6], [0, 3], [0, 2], [2, 6]]);
    expect(totalSeconds(cut)).toBe(totalSeconds(r));
    expect(new Set(cut.clips.map((c) => c.id)).size).toBe(4);
    expect(split(r, 7.1)).toBeNull();
    const photoCut = split(r, 5)!;
    expect(totalSeconds(photoCut)).toBe(10);
    expect(moveClip(r, b, -1).clips.map((c) => c.id)).toEqual([a, b, p]);
    expect(moveClip(r, a, -1)).toBe(r);
    expect(removeClip(r, p).clips).toHaveLength(2);
    expect(() => addClips(r, [video('long', 700)])).toThrow(/up to 10 minutes/);
    expect(() => clipOf({ kind: 'video', uri: 'x', name: 'x', seconds: 0, hasSound: false })).toThrow(/could not be read/);
  });

  it('words on the picture stay inside the video when it gets shorter', () => {
    let r = addText(reelOf(video('a', 10)), ' Hello ', 8);
    const id = r.texts[0]!.id;
    expect(r.texts[0]).toMatchObject({ text: 'Hello', start: 8, end: 10 });
    r = trim(r, r.clips[0]!.id, 'to', 5);
    expect(r.texts[0]!.end).toBe(5);
    expect(r.texts[0]!.start).toBeLessThan(5);
    r = setText(r, id, { start: 1, end: 99, y: 2 });
    expect(r.texts[0]).toMatchObject({ start: 1, end: 5, y: 0.95 });
    expect(cardsAt(cardsOf(r), 0.5)).toEqual([]);
    expect(cardsAt(cardsOf(r), 1)).toHaveLength(1);
    expect(cardsAt(cardsOf(r), 5)).toEqual([]);
  });

  it('captions follow the words through trims, speed and order, and light up one word at a time', () => {
    let r = reelOf(video('a', 10), video('b', 4));
    const [a, b] = r.clips as [Clip, Clip];
    r = setHeard(r, a, { from: 0, to: 10, words: said('one two three four. five six') });
    r = setHeard(r, b, { from: 0, to: 4, words: said('last words', 1) });
    expect(captionLines(r)).toEqual([]);
    r = { ...r, captions: { style: 'bold', y: 0.7 } };
    expect(captionLines(r).map((l) => l.words.map((w) => w.t).join(' '))).toEqual(['one two three', 'four.', 'five six', 'last words']);
    const cards = cardsOf(r);
    // One card at a time, each with its own word lit.
    for (let t = 0; t < 14; t += 0.05) expect(cardsAt(cards, t).length).toBeLessThanOrEqual(1);
    const two = cardsAt(cards, 0.6)[0]!;
    expect(two.text).toBe('ONE TWO THREE');
    expect(two.text.slice(two.hlFrom, two.hlTo)).toBe('TWO');
    expect(cardsAt(cards, 11.1)[0]!.text).toBe('LAST WORDS');
    // Trimmed away words are gone; twice as fast is half the time.
    r = setClip(trim(r, a.id, 'from', 1), a.id, { speed: 2 });
    expect(captionLines(r)[0]).toMatchObject({ start: 0 });
    expect(captionLines(r)[0]!.words.map((w) => w.t)).toEqual(['three', 'four.']);
    expect(captionLines(r)[1]!.start).toBeCloseTo(0.5);
    expect(captionLines(r).at(-1)!.start).toBeCloseTo(4.5 + 1);
    // A muted clip has no captions.
    expect(captionLines(setClip(r, b.id, { volume: 0 })).some((l) => l.clipId === b.id)).toBe(false);
  });

  it('a corrected line keeps its times, in both halves of a cut clip', () => {
    let r = reelOf(video('a', 4));
    r = { ...setHeard(r, r.clips[0]!, { from: 0, to: 4, words: said('keyo makes videos now') }), captions: { style: 'clean', y: 0.7 } };
    r = split(r, 1.5)!;
    const [line] = captionLines(r);
    expect(line!.words.map((w) => w.t)).toEqual(['keyo', 'makes', 'videos']);
    const fixed = fixLine(r, line!, 'Keo makes videos');
    expect(captionLines(fixed)[0]!.at).toEqual(line!.at);
    expect(fixed.clips[1]!.heard!.words[0]!.t).toBe('Keo');
    const longer = fixLine(r, line!, 'Keo makes really good videos');
    const l = captionLines(longer)[0]!;
    expect(l.words).toHaveLength(5);
    expect(l.start).toBeCloseTo(line!.start);
    expect(captionLines(longer).at(-1)!.words[0]!.t).toBe('now');
    expect(fixLine(r, line!, '  ')).toBe(r);
  });

  it('listens once to each part, in pieces it can send; silent clips cost nothing; Stop keeps what is done', async () => {
    let r = reelOf(video('a', 400), video('mute', 5, false), photo(), video('b', 4));
    expect(unheard(r).map((c) => c.name)).toEqual(['a', 'b']);
    expect(pieces(r.clips[0]!).map((p) => p.to - p.from).every((s) => s <= 180)).toBe(true);
    expect(pieces(r.clips[0]!).at(-1)!.to).toBe(400);
    const asked: string[] = [];
    let sent = 0;
    const deps = {
      sound: async (uri: string, from: number) => (asked.push(`${uri}@${Math.round(from)}`), uri.includes('b.mp4') ? null : 'wav'),
      words: async () => (sent++, { text: 'hello there', words: sent === 1 ? [{ text: 'hello', start: 1, end: 1.4 }] : null }),
      heard: (c: Clip, h: NonNullable<Clip['heard']>) => void (r = setHeard(r, c, h)),
    };
    await listen(r, deps);
    expect(asked).toHaveLength(4);
    expect(sent).toBe(3);
    const words = r.clips[0]!.heard!.words;
    expect(words[0]).toEqual({ t: 'hello', s: 1, e: 1.4 });
    // Without exact times, the words are spread over their own piece.
    expect(words[1]!.s).toBeCloseTo(133.333, 2);
    expect(r.clips[3]!.heard!.words).toEqual([]);
    expect(unheard(r)).toEqual([]);
    // Cut in two: known. Made longer than what was heard: asked again.
    expect(unheard(split(r, 50)!)).toEqual([]);
    const short = setHeard(r, r.clips[0]!, { from: 0, to: 100, words: [] });
    expect(unheard(short).map((c) => c.name)).toEqual(['a']);

    r = reelOf(video('a', 5), video('b', 5));
    let calls = 0;
    await listen(r, { ...deps, sound: async () => (calls++, 'wav'), stopped: () => calls > 0 && r.clips[0]!.heard !== null });
    expect(calls).toBe(1);
    expect([!!r.clips[0]!.heard, !!r.clips[1]!.heard]).toEqual([true, false]);
  });

  it('what the phone’s video maker is told, in 1080p and smaller', () => {
    let r = reelOf(video('a', 10), photo(), video('mute', 3, false));
    r = trim(r, r.clips[0]!.id, 'from', 1.5);
    r = { ...r, music: { uri: 'file:///m.mp3', name: 'm', length: 60, from: 12.5, volume: 0.3 } };
    const spec = exportSpec(r, { out: 'file:///o.mp4', font: null });
    expect(spec).toMatchObject({ width: 1080, height: 1920, music: { fromMs: 12500, volume: 0.3 } });
    expect(spec.clips).toMatchObject([
      { photo: false, fromMs: 1500, toMs: 10000, speed: 1, volume: 1, fill: true },
      { photo: true, fromMs: 0, toMs: 3000, volume: 0 },
      { photo: false, volume: 0 },
    ]);
    // Video hardware needs even sizes.
    for (const shape of ['9:16', '1:1', '16:9'] as const) {
      const s = exportSpec({ ...r, shape }, { out: 'o', font: null, smaller: true });
      expect([s.width % 2, s.height % 2, Math.min(s.width, s.height)]).toEqual([0, 0, 720]);
    }
    expect(() => exportSpec(newReel(), { out: 'o', font: null })).toThrow(/Add a clip/);
    expect(parseReels(JSON.stringify([r, { id: 'broken' }]))).toEqual([r]);
    expect(parseReels('nonsense')).toEqual([]);
  });
});

describe('Shared to Keo from another app', () => {
  const file = (mime: string, name: string | null = null) => ({ value: 'content://x', shareType: 'file', mimeType: mime, contentUri: 'file:///cache/My%20pic', contentMimeType: mime, originalName: name });
  const can = { edit: true, pc: true };

  it('words and links are kept once; files get a real name and kind', () => {
    const text = [{ value: 'Nice shoes https://a.com/x', shareType: 'text' }, { value: 'https://a.com/x', shareType: 'url' }];
    expect(hasFiles(text)).toBe(false);
    expect(sharedOf(text)).toEqual({ text: 'Nice shoes https://a.com/x', files: [] });
    expect(say(sharedOf([text[1]!]))).toBe('a link');
    const s = sharedOf([], [file('image/jpeg'), file('video/mp4', 'trip.mp4'), { ...file('image/*'), contentMimeType: 'image/png' }]);
    expect(s.files.map((f) => [f.name, f.kind])).toEqual([['My pic.jpg', 'picture'], ['trip.mp4', 'video'], ['My pic.png', 'picture']]);
    expect(say(s)).toBe('2 photos and a video');
    // One that could not be read is not offered.
    expect(sharedOf([], [{ ...file('image/png'), contentUri: null }]).files).toEqual([]);
  });

  it('offers only what works for it', () => {
    const of = (...mimes: string[]) => sharedOf([], mimes.map((m) => file(m)));
    expect(actionsFor({ text: 'hi', files: [] }, can)).toEqual(['chat', 'pc-ask']);
    expect(actionsFor({ text: 'hi', files: [] }, { edit: true, pc: false })).toEqual(['chat']);
    expect(actionsFor(of('image/png'), can)).toEqual(['chat', 'video', 'reel', 'pc-send']);
    expect(actionsFor(of('video/mp4', 'image/png'), can)).toEqual(['reel', 'pc-send']);
    expect(actionsFor(of('image/png', 'image/png', 'image/png', 'image/png', 'image/png'), can)).toEqual(['reel', 'pc-send']);
    expect(actionsFor(of('application/pdf'), can)).toEqual(['pc-send']);
    expect(actionsFor(of('application/pdf'), { edit: true, pc: false })).toEqual([]);
  });
});
