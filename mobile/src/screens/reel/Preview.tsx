import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Image, StyleSheet, Text, View, type FilterFunction } from 'react-native';
import { at, beatsOf, cardsAt, cardsOf, motionOf, musicKeys, SHAPES, soundsOf, starts, totalSeconds, type Clip, type Reel, type TextCard } from '../../lib/reel';
import { CARD_SIZE, LOOKS, POSE_SIZE, readKeys, type Look } from '../../lib/reelMotion';
import type { EffectId } from '../../lib/reelSounds';
import { EFFECT_FILES, FONT_FAMILY } from '../../reelAssets';

/** One of the two players: which file is in it, and the clip it stands ready for. */
interface Slot {
  uri: string | null;
  ready: string | null;
  job: number;
}

/**
 * Plays a video being edited, straight from its clips. Two players take turns: while one shows a clip,
 * the other already waits at the start of the next, so quick cuts do not stop. The music, the sound
 * effects, the movement and the words come from the same numbers the finished video is made with.
 */
export function usePlayback(reel: Reel) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [front, setFront] = useState<0 | 1>(0);
  const setup = (p: VideoPlayer) => {
    p.loop = false;
    p.audioMixingMode = 'mixWithOthers';
  };
  const a = useVideoPlayer(null, setup);
  const b = useVideoPlayer(null, setup);
  const players = useMemo(() => [a, b] as const, [a, b]);
  const slots = useRef<[Slot, Slot]>([
    { uri: null, ready: null, job: 0 },
    { uri: null, ready: null, job: 0 },
  ]);
  const music = useRef<AudioPlayer | null>(null);
  const effects = useRef(new Map<EffectId, AudioPlayer>());
  const s = useRef({ reel, time: 0, playing: false, clip: null as string | null, front: 0 as 0 | 1, turn: 0, loading: false, last: 0, told: 0 });
  s.current.reel = reel;
  const sound = useMemo(() => ({ keys: musicKeys(reel), effects: soundsOf(reel) }), [reel]);
  const sounds = useRef(sound);
  sounds.current = sound;
  // The picture follows every frame; the rest of the screen only needs the time now and then.
  const watchers = useRef(new Set<(t: number) => void>());
  const watch = useCallback((fn: (t: number) => void) => {
    watchers.current.add(fn);
    return () => void watchers.current.delete(fn);
  }, []);
  const tell = useCallback((t: number, now = true) => {
    s.current.time = t;
    watchers.current.forEach((fn) => fn(t));
    if (now || Date.now() - s.current.told > 120) {
      s.current.told = Date.now();
      setTime(t);
    }
  }, []);

  const tuneMusic = useCallback((exact: boolean) => {
    const m = music.current;
    const r = s.current.reel;
    if (!m || !r.music) return;
    m.volume = readKeys(sounds.current.keys, 2, s.current.time)?.[0] ?? r.music.volume;
    const part = Math.max(0.5, r.music.length - r.music.from);
    const want = r.music.from + (s.current.time % part);
    if (exact || Math.abs(m.currentTime - want) > 0.5) void m.seekTo(want).catch(() => undefined);
    if (s.current.playing && !s.current.loading) {
      if (!m.playing) m.play();
    } else if (m.playing) m.pause();
  }, []);

  const quiet = useCallback(() => {
    for (const p of players) p.pause();
    effects.current.forEach((p) => p.playing && p.pause());
  }, [players]);

  /** Puts a clip in a player, stopped at its first moment. False: something else was asked of it meanwhile. */
  const load = useCallback(
    async (n: 0 | 1, c: Clip, source: number): Promise<boolean> => {
      const slot = slots.current[n];
      const job = ++slot.job;
      slot.ready = null;
      const p = players[n];
      if (slot.uri !== c.uri) {
        slot.uri = null;
        await p.replaceAsync(c.uri);
        if (job !== slot.job) return false;
        slot.uri = c.uri;
      }
      p.playbackRate = c.speed;
      p.volume = c.volume;
      p.muted = c.volume <= 0;
      if (Math.abs(p.currentTime - source) > 0.04) p.currentTime = source;
      slot.ready = c.id;
      return true;
    },
    [players],
  );

  /** The next video clip waits in the player that is not on the screen. */
  const prepare = useCallback(
    (index: number) => {
      const next = s.current.reel.clips.slice(index + 1).find((c) => c.kind === 'video');
      const other = (1 - s.current.front) as 0 | 1;
      if (!next || slots.current[other].ready === next.id) return;
      players[other].pause();
      // Not ready in time, or not playable here: it is loaded when its turn comes.
      void load(other, next, next.from).catch(() => undefined);
    },
    [players, load],
  );

  /** Shows the moment `t` (and goes on from there when playing). */
  const go = useCallback(
    async (t: number) => {
      const st = s.current;
      const turn = ++st.turn;
      const here = at(st.reel, t);
      tell(Math.min(Math.max(0, t), totalSeconds(st.reel)));
      st.clip = here?.clip.id ?? null;
      st.last = Date.now();
      try {
        if (!here || here.clip.kind === 'photo') {
          st.loading = false;
          for (const p of players) p.pause();
          if (here && st.playing) prepare(here.index);
          return tuneMusic(true);
        }
        const c = here.clip;
        const other = (1 - st.front) as 0 | 1;
        const waiting = slots.current[other].ready === c.id && Math.abs(players[other].currentTime - here.source) < 0.1;
        if (waiting) {
          players[st.front].pause();
          st.front = other;
          setFront(other);
        } else {
          st.loading = slots.current[st.front].uri !== c.uri;
          if (st.loading) {
            quiet();
            tuneMusic(true);
          }
          if (!(await load(st.front, c, here.source)) || turn !== s.current.turn) return;
        }
        // It is on the screen now, no longer waiting at its start.
        slots.current[st.front].ready = null;
        if (st.playing) players[st.front].play();
        else players[st.front].pause();
        st.loading = false;
        st.last = Date.now();
        tuneMusic(!waiting);
        if (st.playing) prepare(here.index);
      } catch {
        // The screen was closed, or the file cannot be played here: the export says what is wrong.
        if (turn === s.current.turn) st.loading = false;
      }
    },
    [players, load, prepare, quiet, tell, tuneMusic],
  );

  const pause = useCallback(() => {
    s.current.playing = false;
    setPlaying(false);
    setTime(s.current.time);
    quiet();
    tuneMusic(false);
  }, [quiet, tuneMusic]);

  const play = useCallback(() => {
    const st = s.current;
    if (!st.reel.clips.length) return;
    st.playing = true;
    setPlaying(true);
    void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);
    void go(st.time >= totalSeconds(st.reel) - 0.05 ? 0 : st.time);
  }, [go]);

  // The clock: the phone's time, kept true to where the video player really is.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let looked = 0;
    const step = () => {
      frame = requestAnimationFrame(step);
      const st = s.current;
      const now = Date.now();
      if (now - st.last < 28) return;
      const passed = (now - st.last) / 1000;
      st.last = now;
      if (st.loading) return;
      const i = st.reel.clips.findIndex((c) => c.id === st.clip);
      const c = st.reel.clips[i];
      if (!c) return pause();
      const start = starts(st.reel)[i]!;
      const end = start + (c.to - c.from) / c.speed;
      let next = st.time + passed;
      if (c.kind === 'video' && now - looked > 150) {
        looked = now;
        const p = players[st.front];
        const real = start + (p.currentTime - c.from) / c.speed;
        // The file ended a little before its stated length: the clip is over.
        if (!p.playing && p.status === 'readyToPlay' && p.currentTime >= p.duration - 0.15) next = end;
        else if (Math.abs(real - next) > 0.08) next = real;
      }
      const before = st.time;
      const to = Math.min(end, Math.max(start, next));
      for (const e of sounds.current.effects) if (e.at >= before && e.at < to) hit(e.effect, e.volume);
      if (next < end - 0.012) {
        tell(to, false);
        return tuneMusic(false);
      }
      if (i === st.reel.clips.length - 1) {
        tell(totalSeconds(st.reel));
        return pause();
      }
      void go(end + 0.001);
    };
    const hit = (id: EffectId, volume: number) => {
      const p = effects.current.get(id);
      if (!p) return;
      p.volume = volume;
      void p.seekTo(0).catch(() => undefined);
      p.play();
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [playing, players, go, pause, tell, tuneMusic]);

  // The song was changed or removed.
  const song = reel.music?.uri ?? null;
  useEffect(() => {
    if (!song) return;
    const p = createAudioPlayer(song);
    music.current = p;
    return () => {
      music.current = null;
      p.remove();
    };
  }, [song]);

  // One player for each kind of sound effect in the video.
  const kinds = [...new Set(sound.effects.map((e) => e.effect))].sort().join(' ');
  useEffect(() => {
    const all = effects.current;
    for (const id of kinds.split(' ').filter(Boolean) as EffectId[]) all.set(id, createAudioPlayer(EFFECT_FILES[id]));
    return () => {
      all.forEach((p) => p.remove());
      all.clear();
    };
  }, [kinds]);

  // An edit of the clips or the song: stop, and show the same moment of the new version.
  const key = useMemo(() => JSON.stringify([reel.clips.map((c) => [c.id, c.from, c.to, c.speed, c.volume]), reel.music?.from, reel.music?.uri]), [reel.clips, reel.music]);
  useEffect(() => {
    slots.current.forEach((x) => (x.ready = null));
    if (s.current.playing) pause();
    void go(s.current.time);
  }, [key, go, pause]);

  // Leaving Keo stops the sound.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (x) => x !== 'active' && s.current.playing && pause());
    return () => sub.remove();
  }, [pause]);

  const seek = useCallback((t: number) => (s.current.playing && pause(), void go(t)), [go, pause]);
  return { time, playing, play, pause, seek, players, front, watch };
}

export type Playback = ReturnType<typeof usePlayback>;

export function Preview({ reel, playback, height, width }: { reel: Reel; playback: Playback; height: number; width: number }) {
  const { w, h } = SHAPES[reel.shape];
  const k = Math.min(width / w, height / h);
  const size = { width: Math.floor(w * k), height: Math.floor(h * k) };
  const [time, setTime] = useState(playback.time);
  const { watch } = playback;
  useEffect(() => watch(setTime), [watch]);
  const here = at(reel, time);
  const cards = useMemo(() => cardsOf(reel), [reel]);
  const begin = useMemo(() => starts(reel), [reel]);
  const moves = useMemo(() => {
    const beats = beatsOf(reel);
    return reel.clips.map((_, i) => motionOf(reel, i, beats));
  }, [reel]);
  const c = here?.clip;
  const [zoom, x, y, turn, blur, light] = (here && readKeys(moves[here.index] ?? [], POSE_SIZE, time - begin[here.index]!)) ?? [1, 0, 0, 0, 0, 1];
  const look: Look = LOOKS[c?.look ?? 'none'];
  const filter: FilterFunction[] = [];
  if (look.brightness !== 1) filter.push({ brightness: look.brightness });
  if (look.contrast !== 1) filter.push({ contrast: look.contrast });
  if (look.saturate !== 1) filter.push({ saturate: look.saturate });
  if (blur! > 0.05) filter.push({ blur: blur! * size.width * 0.03 });
  const fit = c?.fit === 'fit' ? 'contain' : 'cover';
  return (
    <View style={[styles.frame, size]}>
      <View style={[StyleSheet.absoluteFill, { transform: [{ translateX: x! * size.width }, { translateY: y! * size.height }, { rotate: `${turn!}deg` }, { scale: zoom! }], filter }]}>
        {playback.players.map((p, i) => (
          <VideoView key={i} player={p} style={[StyleSheet.absoluteFill, { opacity: i === playback.front ? 1 : 0 }]} contentFit={fit} nativeControls={false} surfaceType="textureView" />
        ))}
        {c?.kind === 'photo' && <Image source={{ uri: c.uri }} style={[StyleSheet.absoluteFill, { backgroundColor: '#000' }]} resizeMode={fit} />}
      </View>
      {look.wash > 0 && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: look.tint, opacity: look.wash }]} />}
      {Math.abs(light! - 1) > 0.01 && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: light! > 1 ? '#fff' : '#000', opacity: Math.min(1, Math.abs(light! - 1)) }]} />}
      {cardsAt(cards, time).map((card, i) => (
        <Card key={i} card={card} time={time} width={size.width} height={size.height} />
      ))}
    </View>
  );
}

/** One card of words, with the measures of the finished video (CardsOverlay.kt). */
function Card({ card, time, width, height }: { card: TextCard; time: number; width: number; height: number }) {
  const px = (Math.min(width, height) * card.size) / 100;
  const text = { fontFamily: FONT_FAMILY[card.font], fontSize: px, textAlign: 'center' as const, includeFontPadding: false };
  const edge = px * (card.outline ? 0.08 : 0.03);
  const dark = card.color === '#050506';
  const [alpha, scale, x, y, turn] = readKeys(card.keys, CARD_SIZE, time - card.zero) ?? [1, 1, 0, 0, 0];
  // Words that have not come yet keep their place, unseen.
  const now = card.text.slice(0, card.chars);
  const later = card.chars < card.text.length ? <Text style={{ color: 'transparent' }}>{card.text.slice(card.chars)}</Text> : null;
  const words = (
    <Text allowFontScaling={false} style={[text, { color: card.color }]}>
      {now.slice(0, card.hlFrom)}
      {card.hlTo > card.hlFrom && <Text style={{ color: card.hlColor }}>{now.slice(card.hlFrom, card.hlTo)}</Text>}
      {now.slice(Math.max(card.hlFrom, card.hlTo))}
      {later}
    </Text>
  );
  return (
    <View
      pointerEvents="none"
      style={{ position: 'absolute', left: width * 0.06, width: width * 0.88, top: card.y * height, alignItems: 'center', opacity: Math.min(1, Math.max(0, alpha!)), transform: [{ translateY: '-50%' }, { translateX: x! * width }, { translateY: y! * height }, { rotate: `${turn!}deg` }, { scale: Math.max(0.001, scale!) }] }}
    >
      {card.box ? (
        <View style={{ paddingHorizontal: px * 0.45, paddingVertical: px * 0.22, borderRadius: px * 0.3, backgroundColor: dark ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.75)' }}>{words}</View>
      ) : (
        <View>
          {EDGE.map(([ex, ey], i) => (
            <Text key={i} allowFontScaling={false} style={[text, StyleSheet.absoluteFill, { color: card.outline ? '#000' : 'rgba(0,0,0,0.25)', transform: [{ translateX: ex! * edge }, { translateY: ey! * edge }] }]}>
              {now}
              {later}
            </Text>
          ))}
          {words}
        </View>
      )}
    </View>
  );
}
const EDGE = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];

const styles = StyleSheet.create({ frame: { backgroundColor: '#000', borderRadius: 14, overflow: 'hidden', alignSelf: 'center' } });
