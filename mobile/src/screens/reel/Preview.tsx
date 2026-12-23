import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Image, StyleSheet, Text, View } from 'react-native';
import { at, cardsAt, cardsOf, SHAPES, starts, totalSeconds, type Reel, type TextCard } from '../../lib/reel';
import { font } from '../../theme';

/**
 * Plays a video being edited, straight from its clips: one player goes through them in order, the
 * music runs along, and the words come from the same cards the finished video is drawn with.
 */
export function usePlayback(reel: Reel) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const player = useVideoPlayer(null, (p) => {
    p.loop = false;
    p.audioMixingMode = 'mixWithOthers';
  });
  const music = useRef<{ uri: string; player: AudioPlayer } | null>(null);
  const s = useRef({ reel, time: 0, playing: false, clip: null as string | null, uri: null as string | null, turn: 0, loading: false, last: 0 });
  s.current.reel = reel;

  const musicAt = (t: number) => {
    const m = s.current.reel.music;
    if (!m) return 0;
    const part = Math.max(0.5, m.length - m.from);
    return m.from + (t % part);
  };
  const tuneMusic = useCallback((exact: boolean) => {
    const m = music.current?.player;
    const r = s.current.reel;
    if (!m || !r.music) return;
    m.volume = r.music.volume;
    const want = musicAt(s.current.time);
    if (exact || Math.abs(m.currentTime - want) > 0.5) void m.seekTo(want).catch(() => undefined);
    if (s.current.playing && !s.current.loading) {
      if (!m.playing) m.play();
    } else if (m.playing) m.pause();
  }, []);

  /** Shows the moment `t` (and goes on from there when playing). */
  const go = useCallback(
    async (t: number) => {
      const st = s.current;
      const turn = ++st.turn;
      const here = at(st.reel, t);
      st.time = Math.min(Math.max(0, t), totalSeconds(st.reel));
      setTime(st.time);
      st.clip = here?.clip.id ?? null;
      st.last = Date.now();
      try {
        if (!here || here.clip.kind === 'photo') {
          st.loading = false;
          player.pause();
          return tuneMusic(true);
        }
        const c = here.clip;
        if (st.uri !== c.uri) {
          st.loading = true;
          player.pause();
          tuneMusic(true);
          await player.replaceAsync(c.uri);
          if (turn !== s.current.turn) return;
          st.uri = c.uri;
        }
        player.playbackRate = c.speed;
        player.volume = c.volume;
        player.muted = c.volume <= 0;
        if (Math.abs(player.currentTime - here.source) > 0.04) player.currentTime = here.source;
        if (st.playing) player.play();
        else player.pause();
        st.loading = false;
        st.last = Date.now();
        tuneMusic(true);
      } catch {
        // The screen was closed, or the file cannot be played here: the export says what is wrong.
        if (turn === s.current.turn) st.loading = false;
      }
    },
    [player, tuneMusic],
  );

  const pause = useCallback(() => {
    s.current.playing = false;
    setPlaying(false);
    player.pause();
    tuneMusic(false);
  }, [player, tuneMusic]);

  const play = useCallback(() => {
    const st = s.current;
    if (!st.reel.clips.length) return;
    st.playing = true;
    setPlaying(true);
    void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);
    void go(st.time >= totalSeconds(st.reel) - 0.05 ? 0 : st.time);
  }, [go]);

  // The clock: a photo runs on the phone's time, a clip on the player's own position.
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      const st = s.current;
      const now = Date.now();
      const passed = (now - st.last) / 1000;
      st.last = now;
      if (st.loading) return;
      const i = st.reel.clips.findIndex((c) => c.id === st.clip);
      const c = st.reel.clips[i];
      if (!c) return pause();
      const start = starts(st.reel)[i]!;
      const end = start + (c.to - c.from) / c.speed;
      let next: number;
      if (c.kind === 'photo') next = st.time + passed;
      else {
        next = start + (player.currentTime - c.from) / c.speed;
        // The file ended a little before its stated length: the clip is over.
        if (!player.playing && player.status === 'readyToPlay' && player.currentTime >= player.duration - 0.15) next = end;
      }
      if (next < end - 0.02) {
        st.time = Math.max(start, next);
        setTime(st.time);
        return tuneMusic(false);
      }
      if (i === st.reel.clips.length - 1) {
        st.time = totalSeconds(st.reel);
        setTime(st.time);
        return pause();
      }
      void go(end + 0.001);
    }, 50);
    return () => clearInterval(t);
  }, [playing, player, go, pause, tuneMusic]);

  // The song was changed or removed.
  const song = reel.music?.uri ?? null;
  useEffect(() => {
    if (!song) return;
    const p = createAudioPlayer(song);
    music.current = { uri: song, player: p };
    return () => {
      music.current = null;
      p.remove();
    };
  }, [song]);

  // An edit: stop, and show the same moment of the new version.
  const key = useMemo(() => JSON.stringify([reel.clips.map((c) => [c.id, c.from, c.to, c.speed, c.volume]), reel.music?.from, reel.music?.volume]), [reel.clips, reel.music]);
  useEffect(() => {
    if (s.current.playing) pause();
    void go(s.current.time);
  }, [key, go, pause]);

  // Leaving Keo stops the sound.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (a) => a !== 'active' && s.current.playing && pause());
    return () => sub.remove();
  }, [pause]);

  const seek = useCallback((t: number) => (s.current.playing && pause(), void go(t)), [go, pause]);
  return { time, playing, play, pause, seek, player };
}

export type Playback = ReturnType<typeof usePlayback>;

export function Preview({ reel, playback, height, width }: { reel: Reel; playback: Playback; height: number; width: number }) {
  const { w, h } = SHAPES[reel.shape];
  const k = Math.min(width / w, height / h);
  const size = { width: Math.floor(w * k), height: Math.floor(h * k) };
  const here = at(reel, playback.time);
  const cards = useMemo(() => cardsOf(reel), [reel]);
  return (
    <View style={[styles.frame, size]}>
      <VideoView player={playback.player} style={StyleSheet.absoluteFill} contentFit={here?.clip.fit === 'fit' ? 'contain' : 'cover'} nativeControls={false} surfaceType="textureView" />
      {here?.clip.kind === 'photo' && <Image source={{ uri: here.clip.uri }} style={[StyleSheet.absoluteFill, { backgroundColor: '#000' }]} resizeMode={here.clip.fit === 'fit' ? 'contain' : 'cover'} />}
      {cardsAt(cards, playback.time).map((c, i) => (
        <Card key={i} card={c} width={size.width} height={size.height} />
      ))}
    </View>
  );
}

/** One card of words, with the measures of the finished video (CardsOverlay.kt). */
function Card({ card, width, height }: { card: TextCard; width: number; height: number }) {
  const px = (Math.min(width, height) * card.size) / 100;
  const text = { fontFamily: font.bold, fontSize: px, textAlign: 'center' as const, includeFontPadding: false };
  const edge = px * (card.outline ? 0.08 : 0.03);
  const dark = card.color === '#050506';
  const words = (
    <Text allowFontScaling={false} style={[text, { color: card.color }]}>
      {card.text.slice(0, card.hlFrom)}
      {card.hlTo > card.hlFrom && <Text style={{ color: card.hlColor }}>{card.text.slice(card.hlFrom, card.hlTo)}</Text>}
      {card.text.slice(Math.max(card.hlFrom, card.hlTo))}
    </Text>
  );
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: width * 0.06, width: width * 0.88, top: card.y * height, alignItems: 'center', transform: [{ translateY: '-50%' }] }}>
      {card.box ? (
        <View style={{ paddingHorizontal: px * 0.45, paddingVertical: px * 0.22, borderRadius: px * 0.3, backgroundColor: dark ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.75)' }}>{words}</View>
      ) : (
        <View>
          {EDGE.map(([x, y], i) => (
            <Text key={i} allowFontScaling={false} style={[text, StyleSheet.absoluteFill, { color: card.outline ? '#000' : 'rgba(0,0,0,0.25)', transform: [{ translateX: x! * edge }, { translateY: y! * edge }] }]}>
              {card.text}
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
