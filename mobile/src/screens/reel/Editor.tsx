import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { useFonts } from 'expo-font';
import * as ImagePicker from 'expo-image-picker';
import { useIsFocused } from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, BackHandler, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeo } from '../../keo';
import {
  addClips,
  addSound,
  addText,
  beatsOf,
  captionLines,
  clipOf,
  clipSeconds,
  clock,
  fixLine,
  FONTS,
  listen,
  MAX_PHOTO,
  moveClip,
  onBeat,
  removeClip,
  removeSound,
  removeText,
  setAll,
  setClip,
  setHeard,
  setSound,
  setText,
  SHAPES,
  SPEEDS,
  split,
  starts,
  TEXT_COLORS,
  totalSeconds,
  trim,
  unheard,
  type CaptionStyle,
  type Clip,
  type FontId,
  type Reel,
  type ReelMusic,
  type ReelText,
  type Shape,
} from '../../lib/reel';
import { autoEdit, dress, sourceClips, STYLES, type Style } from '../../lib/reelEdit';
import { JOINS, LOOKS, MOVES, TEXT_MOVES, type Join, type LookId, type Move, type TextMove } from '../../lib/reelMotion';
import { EFFECTS, SONGS, type EffectId, type SongId } from '../../lib/reelSounds';
import { primaryPc } from '../../lib/remoteState';
import { EFFECT_FILES, FONT_FAMILY, FONT_FILES, SONG_FILES } from '../../reelAssets';
import { sendReelToPc } from '../../reelToPc';
import { bringClip, bringMusic, bringSong, lookAt, makeVideo, soundOf, Stopped, stopMaking, thumbOf, tidyReel, type Given } from '../../reelFiles';
import { color, font, radius, space, type } from '../../theme';
import { Preview, usePlayback } from './Preview';
import { Track } from './Slider';

type Panel = { name: 'clip'; id: string } | { name: 'text'; id: string } | { name: 'captions' } | { name: 'music' } | { name: 'effects' } | { name: 'style' } | { name: 'shape' } | null;
type ClipSet = Partial<Pick<Clip, 'volume' | 'fit' | 'speed' | 'move' | 'look' | 'join'>>;

export interface Made {
  id: string;
  uri: string;
  seconds: number;
  smaller: boolean;
}

/**
 * The quick video editor: clips in a row, cut, moved and coloured, words, captions, music and sound
 * effects, a style for the whole thing or Keo's own edit, then one finished video made on the phone. Every change is kept at once and can be undone.
 */
export function Editor({ start, incoming, save, onMade, onBack }: { start: Reel; incoming: Given[]; save: (r: Reel) => Promise<void>; onMade: (r: Reel, made: Made) => Promise<void>; onBack: () => void }) {
  const { chat, client, remote } = useKeo();
  const pc = primaryPc(remote.snapshot);
  useFonts(LETTERS);
  const inset = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [reel, setReel] = useState(start);
  const now = useRef(reel);
  const past = useRef<Reel[]>([]);
  const future = useRef<Reel[]>([]);
  const dragging = useRef<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState<{ what: string; percent: number | null; stop?: () => void } | null>(null);
  const playback = usePlayback(reel);
  const total = totalSeconds(reel);

  // -- changes: shown at once, kept on the phone, undone one by one (a drag counts as one) ----------

  const show = (r: Reel) => {
    now.current = r;
    setReel(r);
  };
  const apply = useCallback((next: Reel, drag?: string) => {
    if (next === now.current) return;
    if (!drag || dragging.current !== drag) {
      past.current = [...past.current.slice(-59), now.current];
      future.current = [];
    }
    dragging.current = drag ?? null;
    show({ ...next, updatedAt: new Date().toISOString() });
  }, []);
  const dropped = () => void (dragging.current = null);
  const travel = (from: { current: Reel[] }, to: { current: Reel[] }) => {
    const r = from.current.at(-1);
    if (!r) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, now.current];
    dragging.current = null;
    setPanel(null);
    show(r);
  };

  const saver = useRef(save);
  saver.current = save;
  useEffect(() => {
    if (reel === start) return;
    const t = setTimeout(() => void saver.current(reel).catch(() => undefined), 500);
    return () => clearTimeout(t);
  }, [reel, start]);

  // Closed (or replaced by another video): the last change is kept, unused files go.
  useEffect(
    () => () => {
      void saver
        .current(now.current)
        .then(() => tidyReel(now.current))
        .catch(() => undefined);
    },
    [],
  );
  // On another tab: quiet, and Android's Back button is not ours.
  const front = useIsFocused();
  const { pause } = playback;
  useEffect(() => {
    if (!front) pause();
  }, [front, pause]);
  const working = useRef(busy);
  working.current = busy;
  const open = useRef(panel);
  open.current = panel;
  useEffect(() => {
    if (!front) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (working.current) return true;
      if (open.current) setPanel(null);
      else onBack();
      return true;
    });
    return () => sub.remove();
  }, [onBack, front]);

  // -- adding ----------------------------------------------------------------------------------------

  const bring = useCallback(
    async (files: Given[]) => {
      if (!files.length) return;
      const failed: string[] = [];
      const clips: Clip[] = [];
      for (const [i, f] of files.entries()) {
        setBusy({ what: files.length > 1 ? `Adding ${i + 1} of ${files.length}…` : 'Adding…', percent: null });
        try {
          clips.push(clipOf(await bringClip(now.current.id, f)));
        } catch (e) {
          failed.push(e instanceof Error ? e.message : String(e));
        }
      }
      setBusy(null);
      try {
        if (clips.length) apply(addClips(now.current, clips));
      } catch (e) {
        failed.push(e instanceof Error ? e.message : String(e));
      }
      if (failed.length) Alert.alert('Not added', failed.join('\n'));
    },
    [apply],
  );
  const given = useRef(incoming);
  useEffect(() => {
    const files = given.current;
    given.current = [];
    void bring(files);
  }, [bring]);

  const pickClips = async () => {
    playback.pause();
    try {
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['videos', 'images'], quality: 1, allowsMultipleSelection: true, selectionLimit: 20, orderedSelection: true });
      if (!r.canceled) await bring(r.assets.map((a, i) => ({ uri: a.uri, name: a.fileName ?? `${a.type === 'video' ? 'Clip' : 'Photo'} ${i + 1}`, mime: a.mimeType ?? (a.type === 'video' ? 'video/mp4' : 'image/jpeg') })));
    } catch (e) {
      Alert.alert('Not added', e instanceof Error ? e.message : String(e));
    }
  };

  const pickMusic = async () => {
    playback.pause();
    try {
      const r = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true });
      const a = r.canceled ? null : r.assets[0];
      if (!a) return;
      setBusy({ what: 'Adding the music…', percent: null });
      const music = await bringMusic(now.current.id, { uri: a.uri, name: a.name, mime: a.mimeType });
      apply({ ...now.current, music: { ...music, volume: now.current.music?.volume ?? music.volume } });
    } catch (e) {
      Alert.alert('Not added', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  // -- styles, and Keo's own edit --------------------------------------------------------------------

  const song = async (id: SongId) => {
    playback.pause();
    try {
      const music = await bringSong(now.current.id, id, now.current.music?.volume ?? 0.6);
      apply({ ...now.current, music: { ...music, ...(now.current.music?.duck === false ? { duck: false } : {}) } });
    } catch (e) {
      Alert.alert('Not added', e instanceof Error ? e.message : String(e));
    }
  };

  /** The style's look, movement, changes and song on the user's own cuts. */
  const wear = async (style: Style) => {
    playback.pause();
    try {
      apply(dress(now.current, style, await bringSong(now.current.id, style.song, style.music), { clips: null }));
      playback.seek(0);
      if (style.talk) await caption(style.talk);
    } catch (e) {
      Alert.alert('Not changed', e instanceof Error ? e.message : String(e));
    }
  };

  const auto = async (style: Style, seconds: number, about: string) => {
    if (!chat) return;
    playback.pause();
    const stopper = new AbortController();
    const stop = () => {
      stopper.abort();
      setBusy(null);
    };
    const say = (what: string, percent: number | null = null) => !stopper.signal.aborted && setBusy({ what, percent, stop });
    try {
      const { reel: made, note } = await autoEdit(
        now.current,
        style,
        { seconds, about: about.trim() },
        {
          ai: chat.edit,
          look: lookAt,
          song: (id, volume) => bringSong(now.current.id, id, volume),
          hear: async (r) => {
            let heard = r;
            await listen(r, {
              sound: soundOf,
              words: (wav) => chat.voice.timedWords(wav),
              heard: (clip, words) => void (heard = setHeard(heard, clip, words)),
              progress: (done, of) => say('Listening to what is said…', of > 1 ? Math.round((done / of) * 100) : null),
              stopped: () => stopper.signal.aborted,
            });
            return heard;
          },
          step: say,
          signal: stopper.signal,
        },
      );
      if (stopper.signal.aborted) return;
      apply(made);
      setBusy(null);
      setPanel(null);
      playback.seek(0);
      if (note) Alert.alert('Your edit is ready', note);
    } catch (e) {
      if (stopper.signal.aborted) return;
      setBusy(null);
      Alert.alert('Not edited', e instanceof Error ? e.message : String(e));
    }
  };

  const toBeat = () => {
    const next = onBeat(now.current);
    if (!next) return Alert.alert('No beat to follow', 'Keo found no steady beat in this song. Pick one of Keo’s songs, or cut by hand.');
    apply(next);
  };

  // -- to the PC -------------------------------------------------------------------------------------

  const toStudio = async () => {
    if (!pc) return;
    playback.pause();
    const stopper = { stopped: false };
    const stop = () => {
      stopper.stopped = true;
      setBusy(null);
    };
    const what = `Sending to ${pc.name}…`;
    setBusy({ what, percent: 0, stop });
    try {
      await sendReelToPc(client, pc, now.current, (done) => !stopper.stopped && setBusy({ what, percent: Math.round(done * 100), stop }), () => stopper.stopped);
      if (stopper.stopped) return;
      setBusy(null);
      Alert.alert('Sent to your PC', pc.online ? `It opens as a new project in Keo Studio on ${pc.name}.` : `${pc.name} is offline. It gets the project when it comes online (within 24 hours).`);
    } catch (e) {
      if (stopper.stopped) return;
      setBusy(null);
      Alert.alert('Not sent', e instanceof Error ? e.message : String(e));
    }
  };

  // -- captions --------------------------------------------------------------------------------------

  const caption = async (style: CaptionStyle) => {
    apply({ ...now.current, captions: { style, y: now.current.captions?.y ?? 0.74 } });
    if (!unheard(now.current).length) return;
    if (!chat) return;
    playback.pause();
    let stopped = false;
    const stop = () => {
      stopped = true;
      setBusy(null);
    };
    setBusy({ what: 'Listening to your clips…', percent: null, stop });
    try {
      await listen(now.current, {
        sound: soundOf,
        words: (wav) => chat.voice.timedWords(wav),
        heard: (clip, heard) => !stopped && apply(setHeard(now.current, clip, heard)),
        progress: (done, of) => !stopped && setBusy({ what: 'Listening to your clips…', percent: of > 1 ? Math.round((done / of) * 100) : null, stop }),
        stopped: () => stopped,
      });
      if (!stopped && !captionLines(now.current).length) Alert.alert('No words found', 'Keo did not hear anyone speaking English in these clips.');
    } catch (e) {
      if (!stopped) Alert.alert('No captions yet', e instanceof Error ? e.message : String(e));
    } finally {
      if (!stopped) setBusy(null);
    }
  };

  // -- the finished video ----------------------------------------------------------------------------

  const make = async () => {
    playback.pause();
    setPanel(null);
    const r = now.current;
    setBusy({ what: 'Making your video…', percent: 0, stop: stopMaking });
    try {
      const made = await makeVideo(r, (percent) => setBusy({ what: 'Making your video…', percent, stop: stopMaking }));
      await saver.current(r);
      setBusy(null);
      await onMade(r, made);
    } catch (e) {
      setBusy(null);
      if (!(e instanceof Stopped)) Alert.alert('Not made', e instanceof Error ? e.message : String(e));
    }
  };

  const cut = () => {
    const next = split(now.current, playback.time);
    if (!next) return Alert.alert('Too close to the end', 'Move to the middle of a clip, then cut.');
    apply(next);
  };
  const write = () => {
    playback.pause();
    const next = addText(now.current, 'Your text', playback.time);
    apply(next);
    setPanel({ name: 'text', id: next.texts.at(-1)!.id });
  };

  const clip = panel?.name === 'clip' ? reel.clips.find((c) => c.id === panel.id) : undefined;
  const text = panel?.name === 'text' ? reel.texts.find((t) => t.id === panel.id) : undefined;
  const room = window.height - inset.top - inset.bottom;
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={[styles.page, { paddingTop: inset.top + space.sm }]}>
      <View style={styles.head}>
        <Round icon="chevron-back" label="Back" onPress={onBack} />
        <View style={{ flex: 1 }} />
        <Round icon="arrow-undo" label="Undo" onPress={() => travel(past, future)} off={!past.current.length} />
        <Round icon="arrow-redo" label="Redo" onPress={() => travel(future, past)} off={!future.current.length} />
        <Pressable accessibilityRole="button" disabled={!reel.clips.length || !!busy} onPress={() => void make()} style={[styles.make, !reel.clips.length && { opacity: 0.4 }]}>
          <Text style={styles.makeText}>Save video</Text>
        </Pressable>
      </View>

      {reel.clips.length ? (
        <Preview reel={reel} playback={playback} width={window.width - space.lg * 2} height={room * (panel ? 0.34 : 0.5)} />
      ) : (
        <Pressable accessibilityRole="button" onPress={() => void pickClips()} style={[styles.empty, { height: room * 0.45 }]}>
          <Ionicons name="add-circle-outline" size={44} color={color.text} />
          <Text style={type.title}>Add your clips</Text>
          <Text style={[type.small, { textAlign: 'center' }]}>Pick videos and photos from your phone.</Text>
        </Pressable>
      )}

      {reel.clips.length > 0 && (
        <>
          <View style={styles.transport}>
            <Round icon={playback.playing ? 'pause' : 'play'} label={playback.playing ? 'Pause' : 'Play'} onPress={playback.playing ? playback.pause : playback.play} />
            <View style={{ flex: 1 }}>
              <Track label="Position" min={0} max={total} values={[playback.time]} onChange={(_, v) => playback.seek(v)} />
            </View>
            <Text style={[type.small, { fontVariant: ['tabular-nums'] }]}>
              {clock(playback.time)} / {clock(total)}
            </Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: space.sm, paddingVertical: 2 }}>
            {reel.clips.map((c, i) => (
              <Tile
                key={c.id}
                clip={c}
                on={clip?.id === c.id}
                onPress={() => {
                  if (clip?.id === c.id) return setPanel(null);
                  setPanel({ name: 'clip', id: c.id });
                  playback.seek(starts(reel)[i]! + 0.01);
                }}
              />
            ))}
            <Pressable accessibilityRole="button" accessibilityLabel="Add clips" onPress={() => void pickClips()} style={[styles.tile, styles.add]}>
              <Ionicons name="add" size={24} color={color.text} />
            </Pressable>
          </ScrollView>
        </>
      )}

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: space.md, paddingBottom: space.xl }} keyboardShouldPersistTaps="handled">
        {clip && (
          <ClipPanel
            clip={clip}
            many={reel.clips.length > 1}
            onAll={(o) => apply(setAll(now.current, o))}
            first={reel.clips[0]!.id === clip.id}
            last={reel.clips.at(-1)!.id === clip.id}
            onTrim={(end, v) => apply(trim(now.current, clip.id, end, v), `trim-${clip.id}`)}
            onSet={(o, drag) => apply(setClip(now.current, clip.id, o), drag)}
            onDropped={dropped}
            onMove={(by) => apply(moveClip(now.current, clip.id, by))}
            onRemove={() => {
              setPanel(null);
              apply(removeClip(now.current, clip.id));
            }}
          />
        )}
        {text && (
          <TextPanel
            text={text}
            total={total}
            onSet={(o, drag) => apply(setText(now.current, text.id, o), drag)}
            onDropped={dropped}
            onRemove={() => {
              setPanel(null);
              apply(removeText(now.current, text.id));
            }}
          />
        )}
        {panel?.name === 'captions' && (
          <CaptionPanel reel={reel} onStyle={(s) => void caption(s)} onY={(y) => apply({ ...now.current, captions: { ...now.current.captions!, y } }, 'caption-y')} onDropped={dropped} onOff={() => apply({ ...now.current, captions: null })} onFix={(line, words) => apply(fixLine(now.current, line, words))} onSeek={playback.seek} />
        )}
        {panel?.name === 'style' && <StylePanel clips={sourceClips(reel).length} onAuto={(s, seconds, about) => void auto(s, seconds, about)} onWear={(s) => void wear(s)} />}
        {panel?.name === 'effects' && (
          <EffectsPanel reel={reel} time={playback.time} onAdd={(id) => apply(addSound(now.current, id, playback.time))} onVolume={(id, volume) => apply(setSound(now.current, id, { volume }), `sound-${id}`)} onDropped={dropped} onRemove={(id) => apply(removeSound(now.current, id))} onJoins={(on) => apply({ ...now.current, joinSounds: on })} onSeek={playback.seek} />
        )}
        {panel?.name === 'music' && (
          <MusicPanel reel={reel} onSong={(id) => void song(id)} onBeat={toBeat} onPick={() => void pickMusic()} onSet={(o) => apply({ ...now.current, music: { ...now.current.music!, ...o } }, 'music')} onDropped={dropped} onOff={() => apply({ ...now.current, music: null })} />
        )}
        {panel?.name === 'shape' && (
          <Section title="Shape">
            <Choices value={reel.shape} options={(Object.keys(SHAPES) as Shape[]).map((s) => [s, `${SHAPES[s].label} ${s}`])} onChange={(shape) => apply({ ...now.current, shape })} />
          </Section>
        )}
        {!panel && pc && reel.clips.length > 0 && <Small icon="desktop-outline" label={`Carry on in Keo Studio on ${pc.name}`} onPress={() => void toStudio()} />}
        {!panel && reel.texts.length > 0 && (
          <Section title="Text on the video">
            {reel.texts.map((t) => (
              <Pressable
                key={t.id}
                accessibilityRole="button"
                onPress={() => {
                  setPanel({ name: 'text', id: t.id });
                  playback.seek(t.start + 0.01);
                }}
                style={styles.row}
              >
                <Text style={[type.body, { flex: 1 }]} numberOfLines={1}>
                  {t.text || 'Empty'}
                </Text>
                <Text style={type.small}>
                  {clock(t.start)}–{clock(t.end)}
                </Text>
              </Pressable>
            ))}
          </Section>
        )}
      </ScrollView>

      {reel.clips.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tools} contentContainerStyle={{ flexGrow: 1, paddingBottom: space.sm }} keyboardShouldPersistTaps="handled">
          <Tool icon="sparkles-outline" label="Styles" on={panel?.name === 'style'} onPress={() => setPanel(panel?.name === 'style' ? null : { name: 'style' })} />
          <Tool icon="cut-outline" label="Cut here" onPress={cut} />
          <Tool icon="text-outline" label="Text" on={panel?.name === 'text'} onPress={write} />
          <Tool icon="chatbox-ellipses-outline" label="Captions" on={panel?.name === 'captions'} onPress={() => setPanel(panel?.name === 'captions' ? null : { name: 'captions' })} />
          <Tool icon="musical-notes-outline" label="Music" on={panel?.name === 'music'} onPress={() => setPanel(panel?.name === 'music' ? null : { name: 'music' })} />
          <Tool icon="volume-high-outline" label="Sounds" on={panel?.name === 'effects'} onPress={() => setPanel(panel?.name === 'effects' ? null : { name: 'effects' })} />
          <Tool icon="crop-outline" label="Shape" on={panel?.name === 'shape'} onPress={() => setPanel(panel?.name === 'shape' ? null : { name: 'shape' })} />
        </ScrollView>
      )}

      {busy && (
        <View style={styles.cover}>
          <ActivityIndicator color={color.text} size="large" />
          <Text style={type.title}>{busy.what}</Text>
          {busy.percent !== null && (
            <>
              <Text style={[type.display, { fontVariant: ['tabular-nums'] }]}>{busy.percent}%</Text>
              <View style={styles.bar}>
                <View style={[styles.barOn, { width: `${busy.percent}%` }]} />
              </View>
            </>
          )}
          {busy.stop && (
            <>
              <Text style={[type.small, { textAlign: 'center' }]}>Keep Keo open until it is done.</Text>
              <Text accessibilityRole="button" onPress={busy.stop} style={[type.body, { textDecorationLine: 'underline', padding: space.md }]}>
                Stop
              </Text>
            </>
          )}
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

// -- the panels ---------------------------------------------------------------------------------------

const options = <T extends string>(all: Record<T, string>): Array<[T, string]> => Object.entries(all) as Array<[T, string]>;
const LETTERS = Object.fromEntries((Object.keys(FONTS) as FontId[]).map((f) => [FONT_FAMILY[f], FONT_FILES[f]]));
const LOOK_NAMES = Object.fromEntries((Object.keys(LOOKS) as LookId[]).map((l) => [l, LOOKS[l].label])) as Record<LookId, string>;

function ClipPanel({ clip, many, first, last, onAll, onTrim, onSet, onDropped, onMove, onRemove }: { clip: Clip; many: boolean; onAll: (o: Partial<Pick<Clip, 'move' | 'look' | 'join'>>) => void; first: boolean; last: boolean; onTrim: (end: 'from' | 'to', v: number) => void; onSet: (o: ClipSet, drag?: string) => void; onDropped: () => void; onMove: (by: -1 | 1) => void; onRemove: () => void }) {
  return (
    <>
      {clip.kind === 'video' ? (
        <Section title={`Keep ${clock(clip.from)}–${clock(clip.to)} of ${clock(clip.length)}`}>
          <Track label="Start and end of the clip" min={0} max={clip.length} values={[clip.from, clip.to]} onChange={(i, v) => onTrim(i === 0 ? 'from' : 'to', v)} onDone={onDropped} />
        </Section>
      ) : (
        <Section title={`Shows for ${clip.to.toFixed(1)} seconds`}>
          <Track label="How long the photo shows" min={0.5} max={Math.min(15, MAX_PHOTO)} values={[clip.to]} onChange={(_, v) => onTrim('to', v)} onDone={onDropped} />
        </Section>
      )}
      <View style={styles.wrap}>
        <Small icon="arrow-back" label="Earlier" onPress={() => onMove(-1)} off={first} />
        <Small icon="arrow-forward" label="Later" onPress={() => onMove(1)} off={last} />
        <Small icon={clip.fit === 'fill' ? 'contract-outline' : 'expand-outline'} label={clip.fit === 'fill' ? 'Show all of it' : 'Fill the frame'} onPress={() => onSet({ fit: clip.fit === 'fill' ? 'fit' : 'fill' })} />
        <Small icon="trash-outline" label="Remove" onPress={onRemove} />
      </View>
      {!last && (
        <Section title="Change to the next clip">
          <Strip value={clip.join ?? 'cut'} options={options<Join>(JOINS)} onChange={(join) => onSet({ join })} />
        </Section>
      )}
      <Section title="Movement">
        <Strip value={clip.move ?? 'none'} options={options<Move>(MOVES)} onChange={(move) => onSet({ move })} />
      </Section>
      <Section title="Colours">
        <Strip value={clip.look ?? 'none'} options={options(LOOK_NAMES)} onChange={(look) => onSet({ look })} />
      </Section>
      {many && <Small icon="copy-outline" label="Use these on every clip" onPress={() => onAll({ move: clip.move ?? 'none', look: clip.look ?? 'none', ...(last ? {} : { join: clip.join ?? 'cut' }) })} />}
      {clip.kind === 'video' && (
        <Section title="Speed">
          <Choices value={String(clip.speed)} options={SPEEDS.map((s) => [String(s), `${s}×`])} onChange={(s) => onSet({ speed: Number(s) })} />
        </Section>
      )}
      {clip.hasSound && (
        <Section title={clip.volume <= 0 ? 'Sound off' : `Sound ${Math.round(clip.volume * 100)}%`}>
          <Track label="Sound of the clip" min={0} max={1} values={[clip.volume]} onChange={(_, v) => onSet({ volume: v < 0.03 ? 0 : v }, `volume-${clip.id}`)} onDone={onDropped} />
        </Section>
      )}
    </>
  );
}

function TextPanel({ text, total, onSet, onDropped, onRemove }: { text: ReelText; total: number; onSet: (o: Partial<Omit<ReelText, 'id'>>, drag?: string) => void; onDropped: () => void; onRemove: () => void }) {
  return (
    <>
      <TextInput style={styles.input} value={text.text} onChangeText={(t) => onSet({ text: t }, `words-${text.id}`)} onBlur={onDropped} placeholder="Your text" placeholderTextColor={color.text3} multiline maxLength={200} selectTextOnFocus={text.text === 'Your text'} />
      <Section title="Movement">
        <Strip value={text.move ?? 'none'} options={options<TextMove>(TEXT_MOVES)} onChange={(move) => onSet({ move })} />
      </Section>
      <Section title="Letters">
        <Strip value={text.font ?? 'outfit'} options={options<FontId>(FONTS)} onChange={(f) => onSet({ font: f })} family={(f) => FONT_FAMILY[f]} />
      </Section>
      <Section title={`Shows ${clock(text.start)}–${clock(text.end)}`}>
        <Track label="When the text shows" min={0} max={total} values={[text.start, text.end]} onChange={(i, v) => onSet(i === 0 ? { start: Math.min(v, text.end - 0.3) } : { end: Math.max(v, text.start + 0.3) }, `when-${text.id}`)} onDone={onDropped} />
      </Section>
      <Section title="Size">
        <Track label="Size of the text" min={4} max={24} values={[text.size]} onChange={(_, v) => onSet({ size: v }, `size-${text.id}`)} onDone={onDropped} />
      </Section>
      <Section title="Height on the screen">
        <Track label="Height of the text on the screen" min={0.05} max={0.95} values={[text.y]} onChange={(_, v) => onSet({ y: v }, `y-${text.id}`)} onDone={onDropped} />
      </Section>
      <View style={styles.wrap}>
        {TEXT_COLORS.map((c) => (
          <Pressable key={c} accessibilityRole="button" accessibilityLabel={`Colour ${c}`} onPress={() => onSet({ color: c })} style={[styles.swatch, { backgroundColor: c }, text.color === c && { borderColor: color.text, borderWidth: 3 }]} />
        ))}
        <Small icon="square-outline" label={text.box ? 'No box' : 'Box'} onPress={() => onSet({ box: !text.box })} />
        <Small icon="trash-outline" label="Remove" onPress={onRemove} />
      </View>
    </>
  );
}

const CAPTIONS: Array<[CaptionStyle, string]> = [
  ['bold', 'Bold, word by word'],
  ['one', 'One big word'],
  ['clean', 'Clean'],
  ['box', 'Boxed'],
  ['serif', 'Elegant'],
];

function CaptionPanel({ reel, onStyle, onY, onDropped, onOff, onFix, onSeek }: { reel: Reel; onStyle: (s: CaptionStyle) => void; onY: (y: number) => void; onDropped: () => void; onOff: () => void; onFix: (line: ReturnType<typeof captionLines>[number], words: string) => void; onSeek: (t: number) => void }) {
  const lines = captionLines(reel);
  const left = unheard(reel).length;
  return (
    <>
      <Section title="Captions">
        <Choices value={reel.captions?.style ?? ('' as CaptionStyle)} options={CAPTIONS} onChange={onStyle} />
        <Text style={type.small}>{reel.captions ? 'Tap a line to correct it.' : 'Keo listens to your clips (English for now) and writes what is said. It uses your plan’s voice time.'}</Text>
      </Section>
      {reel.captions && left > 0 && <Small icon="refresh" label={`Listen to ${left} new ${left === 1 ? 'clip' : 'clips'}`} onPress={() => onStyle(reel.captions!.style)} />}
      {reel.captions && (
        <>
          <Section title="Height on the screen">
            <Track label="Height of the captions on the screen" min={0.1} max={0.92} values={[reel.captions.y]} onChange={(_, v) => onY(v)} onDone={onDropped} />
          </Section>
          {lines.map((l) => (
            <Line key={`${l.clipId}-${l.first}-${l.words.map((w) => w.t).join(' ')}`} at={l.start} text={l.words.map((w) => w.t).join(' ')} onFocus={() => onSeek(l.start + 0.01)} onFix={(words) => onFix(l, words)} />
          ))}
          <Small icon="close" label="Turn captions off" onPress={onOff} />
        </>
      )}
    </>
  );
}

function Line({ at, text, onFocus, onFix }: { at: number; text: string; onFocus: () => void; onFix: (words: string) => void }) {
  const [words, setWords] = useState(text);
  return (
    <View style={styles.row}>
      <Text style={[type.small, { width: 40 }]}>{clock(at)}</Text>
      <TextInput style={[type.body, { flex: 1, padding: 0 }]} value={words} onChangeText={setWords} onFocus={onFocus} onEndEditing={() => (words.trim() ? words.trim() !== text && onFix(words.trim()) : setWords(text))} maxLength={120} />
    </View>
  );
}

/** Hears a song or effect before it is used: one at a time, quiet when the panel closes. */
function useTry() {
  const player = useRef<AudioPlayer | null>(null);
  const [on, setOn] = useState<number | null>(null);
  const stop = useCallback(() => {
    player.current?.remove();
    player.current = null;
    setOn(null);
  }, []);
  useEffect(() => () => player.current?.remove(), []);
  const hear = useCallback(
    (file: number) => {
      stop();
      const p = createAudioPlayer(file);
      p.addListener('playbackStatusUpdate', (s) => s.didJustFinish && player.current === p && stop());
      player.current = p;
      p.play();
      setOn(file);
    },
    [stop],
  );
  return { on, hear, stop };
}

function Songs({ value, onSong }: { value: SongId | undefined; onSong: (id: SongId) => void }) {
  const { on, hear, stop } = useTry();
  return (
    <>
      {(Object.keys(SONGS) as SongId[]).map((id) => (
        <View key={id} style={[styles.row, value === id && { borderWidth: 1, borderColor: color.text }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={on === SONG_FILES[id] ? 'Stop' : `Hear ${SONGS[id].name}`} hitSlop={8} onPress={() => (on === SONG_FILES[id] ? stop() : hear(SONG_FILES[id]))}>
            <Ionicons name={on === SONG_FILES[id] ? 'stop-circle-outline' : 'play-circle-outline'} size={28} color={color.text} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: value === id }}
            style={{ flex: 1 }}
            onPress={() => {
              stop();
              onSong(id);
            }}
          >
            <Text style={type.body}>{SONGS[id].name}</Text>
            <Text style={type.small}>{SONGS[id].mood}</Text>
          </Pressable>
          {value === id && <Ionicons name="checkmark" size={18} color={color.text} />}
        </View>
      ))}
    </>
  );
}

function EffectsPanel({ reel, time, onAdd, onVolume, onDropped, onRemove, onJoins, onSeek }: { reel: Reel; time: number; onAdd: (id: EffectId) => void; onVolume: (id: string, v: number) => void; onDropped: () => void; onRemove: (id: string) => void; onJoins: (on: boolean) => void; onSeek: (t: number) => void }) {
  const { hear } = useTry();
  const sounds = [...(reel.sounds ?? [])].sort((a, b) => a.at - b.at);
  return (
    <>
      <Section title={`Add a sound at ${clock(time)}`}>
        <View style={styles.wrap}>
          {(Object.keys(EFFECTS) as EffectId[]).map((id) => (
            <Pressable
              key={id}
              accessibilityRole="button"
              style={styles.chip}
              onPress={() => {
                hear(EFFECT_FILES[id]);
                onAdd(id);
              }}
            >
              <Text style={[type.small, { color: color.text }]}>{EFFECTS[id].label}</Text>
            </Pressable>
          ))}
        </View>
      </Section>
      {sounds.map((s) => (
        <View key={s.id} style={styles.row}>
          <Pressable accessibilityRole="button" onPress={() => onSeek(s.at)} style={{ width: 96 }}>
            <Text style={type.body}>{EFFECTS[s.effect].label}</Text>
            <Text style={type.small}>{s.at.toFixed(1)} s</Text>
          </Pressable>
          <View style={{ flex: 1 }}>
            <Track label={`Volume of ${EFFECTS[s.effect].label}`} min={0} max={1} values={[s.volume]} onChange={(_, v) => onVolume(s.id, v)} onDone={onDropped} />
          </View>
          <Round icon="trash-outline" label={`Remove ${EFFECTS[s.effect].label}`} onPress={() => onRemove(s.id)} />
        </View>
      ))}
      <Small icon={reel.joinSounds === false ? 'volume-mute-outline' : 'volume-high-outline'} label={reel.joinSounds === false ? 'Changes between clips are silent' : 'Changes between clips have a sound'} onPress={() => onJoins(reel.joinSounds === false)} />
    </>
  );
}

function StylePanel({ clips, onAuto, onWear }: { clips: number; onAuto: (s: Style, seconds: number, about: string) => void; onWear: (s: Style) => void }) {
  const [id, setId] = useState(STYLES[0]!.id);
  const [seconds, setSeconds] = useState(30);
  const [about, setAbout] = useState('');
  const { on, hear, stop } = useTry();
  const style = STYLES.find((s) => s.id === id)!;
  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }} keyboardShouldPersistTaps="handled">
        {STYLES.map((s) => (
          <Pressable
            key={s.id}
            accessibilityRole="button"
            accessibilityState={{ selected: s.id === id }}
            onPress={() => {
              setId(s.id);
              hear(SONG_FILES[s.song]);
            }}
            style={[styles.style, s.id === id && { borderColor: color.text, borderWidth: 2 }]}
          >
            <Text style={{ fontFamily: FONT_FAMILY[s.title.font], fontSize: 22, color: s.title.color }} numberOfLines={1} adjustsFontSizeToFit>
              {s.name}
            </Text>
            <Text style={type.small} numberOfLines={3}>
              {s.about}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
      {on !== null && <Small icon="stop" label="Stop the song" onPress={stop} />}
      <Section title="How long">
        <Choices value={String(seconds)} options={[['15', '15 s'], ['30', '30 s'], ['60', '1 min']]} onChange={(s) => setSeconds(Number(s))} />
      </Section>
      <TextInput style={styles.input} value={about} onChangeText={setAbout} placeholder="What is it about? (you can leave this empty)" placeholderTextColor={color.text3} maxLength={200} />
      <Pressable
        accessibilityRole="button"
        style={[styles.make, { height: 48, alignItems: 'center' }]}
        onPress={() => {
          stop();
          onAuto(style, seconds, about);
        }}
      >
        <Text style={styles.makeText}>Let Keo edit {clips === 1 ? 'my clip' : `my ${clips} clips`}</Text>
      </Pressable>
      <Text style={type.small}>{style.talk ? 'Keo listens to your clips (English for now), keeps the best parts and adds captions. It uses your plan’s voice time.' : 'Keo looks at small pictures of your clips, keeps the best moments and cuts them to the song. It uses a little of your plan.'} You can change or undo everything after.</Text>
      <Small
        icon="color-palette-outline"
        label="Keep my cuts, only use the style"
        onPress={() => {
          stop();
          onWear(style);
        }}
      />
    </>
  );
}

function MusicPanel({ reel, onSong, onBeat, onPick, onSet, onDropped, onOff }: { reel: Reel; onSong: (id: SongId) => void; onBeat: () => void; onPick: () => void; onSet: (o: Partial<ReelMusic>) => void; onDropped: () => void; onOff: () => void }) {
  const m = reel.music;
  const beat = useMemo(() => beatsOf(reel).length > 1, [reel]);
  if (!m)
    return (
      <Section title="Keo’s songs, free to use anywhere">
        <Songs value={undefined} onSong={onSong} />
        <Small icon="musical-notes-outline" label="Choose a song from your phone" onPress={onPick} />
        <Text style={type.small}>For your own songs, use music you have the right to use: apps like Instagram and YouTube mute songs they recognise.</Text>
      </Section>
    );
  return (
    <>
      <Section title={`${m.name} · ${Math.round(m.volume * 100)}%`}>
        <Track label="Music volume" min={0} max={1} values={[m.volume]} onChange={(_, v) => onSet({ volume: v })} onDone={onDropped} />
      </Section>
      <Section title={`Starts at ${clock(m.from)} of the song`}>
        <Track label="Where the song starts" min={0} max={Math.max(0.5, m.length - 1)} values={[m.from]} onChange={(_, v) => onSet({ from: v })} onDone={onDropped} />
      </Section>
      <View style={styles.wrap}>
        {beat && reel.clips.length > 1 && <Small icon="pulse-outline" label="Cut on the beat" onPress={onBeat} />}
        <Small icon={m.duck === false ? 'volume-high-outline' : 'volume-low-outline'} label={m.duck === false ? 'Same volume all through' : 'Quieter under speech'} onPress={() => onSet({ duck: m.duck === false })} />
        <Small icon="trash-outline" label="Remove" onPress={onOff} />
      </View>
      <Section title="Another song">
        <Songs value={m.song} onSong={onSong} />
        <Small icon="musical-notes-outline" label="Choose one from your phone" onPress={onPick} />
      </Section>
    </>
  );
}

// -- small parts --------------------------------------------------------------------------------------

function Tile({ clip, on, onPress }: { clip: Clip; on: boolean; onPress: () => void }) {
  const [pic, setPic] = useState<string | null>(clip.kind === 'photo' ? clip.uri : null);
  const moment = Math.round(clip.from * 2) / 2;
  useEffect(() => {
    if (clip.kind === 'photo') return;
    let gone = false;
    // Dragging the start asks once, when it rests.
    const t = setTimeout(() => void thumbOf(clip.uri, moment).then((p) => !gone && setPic(p)).catch(() => undefined), 250);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [clip.kind, clip.uri, moment]);
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`${clip.name}, ${clipSeconds(clip).toFixed(1)} seconds`} onPress={onPress} style={[styles.tile, on && { borderColor: color.text, borderWidth: 2 }]}>
      {pic ? <Image source={{ uri: pic }} style={StyleSheet.absoluteFill} /> : <Ionicons name="film-outline" size={20} color={color.text3} />}
      <View style={styles.badge}>
        <Text style={styles.badgeText}>{clipSeconds(clip).toFixed(1)}s</Text>
      </View>
    </Pressable>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={type.label}>{title}</Text>
      {children}
    </View>
  );
}

function Choices<T extends string>({ value, options, onChange }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <View style={styles.wrap}>
      {options.map(([v, label]) => (
        <Pressable key={v} accessibilityRole="button" accessibilityState={{ selected: v === value }} onPress={() => onChange(v)} style={[styles.chip, v === value && styles.chipOn]}>
          <Text style={[type.small, { color: v === value ? color.onChrome : color.text }]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** The same, in one row that slides: for long lists. */
function Strip<T extends string>({ value, options: all, onChange, family }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; family?: (v: T) => string }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }} keyboardShouldPersistTaps="handled">
      {all.map(([v, label]) => (
        <Pressable key={v} accessibilityRole="button" accessibilityState={{ selected: v === value }} onPress={() => onChange(v)} style={[styles.chip, v === value && styles.chipOn]}>
          <Text style={[type.small, { color: v === value ? color.onChrome : color.text }, family && { fontFamily: family(v), fontSize: 16 }]}>{label}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

type Icon = keyof typeof Ionicons.glyphMap;
const Round = ({ icon, label, onPress, off }: { icon: Icon; label: string; onPress: () => void; off?: boolean }) => (
  <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={!!off} onPress={onPress} hitSlop={6} style={[styles.round, off && { opacity: 0.35 }]}>
    <Ionicons name={icon} size={20} color={color.text} />
  </Pressable>
);
const Small = ({ icon, label, onPress, off }: { icon: Icon; label: string; onPress: () => void; off?: boolean }) => (
  <Pressable accessibilityRole="button" disabled={!!off} onPress={onPress} style={[styles.chip, { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6 }, off && { opacity: 0.35 }]}>
    <Ionicons name={icon} size={16} color={color.text} />
    <Text style={[type.small, { color: color.text }]}>{label}</Text>
  </Pressable>
);
const Tool = ({ icon, label, onPress, on }: { icon: Icon; label: string; onPress: () => void; on?: boolean }) => (
  <Pressable accessibilityRole="button" accessibilityState={{ selected: !!on }} onPress={onPress} style={{ flexGrow: 1, minWidth: 64, alignItems: 'center', gap: 3, paddingVertical: 6, opacity: on === false ? 0.8 : 1 }}>
    <Ionicons name={icon} size={22} color={on ? '#ffffff' : color.text2} />
    <Text style={{ fontFamily: font.medium, fontSize: 11, color: on ? '#ffffff' : color.text3 }}>{label}</Text>
  </Pressable>
);

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.bg, paddingHorizontal: space.lg, gap: space.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  round: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, borderColor: color.hair2, alignItems: 'center', justifyContent: 'center' },
  make: { height: 40, borderRadius: radius.pill, backgroundColor: '#e8e9ec', paddingHorizontal: space.lg, justifyContent: 'center' },
  makeText: { fontFamily: font.semibold, fontSize: 14, color: color.onChrome },
  empty: { borderRadius: radius.lg, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass, alignItems: 'center', justifyContent: 'center', gap: space.sm },
  transport: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  tile: { width: 58, height: 72, borderRadius: radius.sm, overflow: 'hidden', backgroundColor: color.glass2, alignItems: 'center', justifyContent: 'center' },
  add: { borderWidth: 1, borderColor: color.hair2 },
  badge: { position: 'absolute', right: 3, bottom: 3, borderRadius: 5, paddingHorizontal: 4, backgroundColor: 'rgba(0,0,0,0.7)' },
  badgeText: { fontFamily: font.medium, fontSize: 10, color: '#ffffff' },
  style: { width: 132, height: 104, borderRadius: radius.md, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass, padding: space.md, gap: 4 },
  tools: { flexGrow: 0, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hair },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, alignItems: 'center' },
  chip: { paddingHorizontal: space.md, paddingVertical: 9, borderRadius: radius.pill, borderWidth: 1, borderColor: color.hair2 },
  chipOn: { backgroundColor: '#e8e9ec', borderColor: '#e8e9ec' },
  swatch: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: color.hair2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 10, paddingHorizontal: space.md, borderRadius: radius.sm, backgroundColor: color.glass2 },
  input: { minHeight: 52, borderRadius: radius.md, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass, color: color.text, padding: space.md, fontFamily: font.regular, fontSize: 16 },
  cover: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(5,5,6,0.94)', alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.xl },
  bar: { width: '80%', height: 6, borderRadius: 3, backgroundColor: color.glass3, overflow: 'hidden' },
  barOn: { height: 6, borderRadius: 3, backgroundColor: '#e8e9ec' },
});
