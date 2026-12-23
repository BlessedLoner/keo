import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useIsFocused } from '@react-navigation/native';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, BackHandler, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeo } from '../../keo';
import {
  addClips,
  addText,
  captionLines,
  clipOf,
  clipSeconds,
  clock,
  fixLine,
  listen,
  MAX_PHOTO,
  moveClip,
  removeClip,
  removeText,
  setClip,
  setHeard,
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
  type Reel,
  type ReelText,
  type Shape,
} from '../../lib/reel';
import { bringClip, bringMusic, makeVideo, soundOf, Stopped, stopMaking, thumbOf, tidyReel, type Given } from '../../reelFiles';
import { color, font, radius, space, type } from '../../theme';
import { Preview, usePlayback } from './Preview';
import { Track } from './Slider';

type Panel = { name: 'clip'; id: string } | { name: 'text'; id: string } | { name: 'captions' } | { name: 'music' } | { name: 'shape' } | null;

export interface Made {
  id: string;
  uri: string;
  seconds: number;
  smaller: boolean;
}

/**
 * The quick video editor: clips in a row, cut, words, captions and music, then one finished video
 * made on the phone. Every change is kept at once and can be undone.
 */
export function Editor({ start, incoming, save, onMade, onBack }: { start: Reel; incoming: Given[]; save: (r: Reel) => Promise<void>; onMade: (r: Reel, made: Made) => Promise<void>; onBack: () => void }) {
  const { chat } = useKeo();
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
        {panel?.name === 'music' && (
          <MusicPanel reel={reel} onPick={() => void pickMusic()} onSet={(o) => apply({ ...now.current, music: { ...now.current.music!, ...o } }, 'music')} onDropped={dropped} onOff={() => apply({ ...now.current, music: null })} />
        )}
        {panel?.name === 'shape' && (
          <Section title="Shape">
            <Choices value={reel.shape} options={(Object.keys(SHAPES) as Shape[]).map((s) => [s, `${SHAPES[s].label} ${s}`])} onChange={(shape) => apply({ ...now.current, shape })} />
          </Section>
        )}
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
        <View style={[styles.tools, { paddingBottom: space.sm }]}>
          <Tool icon="cut-outline" label="Cut here" onPress={cut} />
          <Tool icon="text-outline" label="Text" on={panel?.name === 'text'} onPress={write} />
          <Tool icon="chatbox-ellipses-outline" label="Captions" on={panel?.name === 'captions'} onPress={() => setPanel(panel?.name === 'captions' ? null : { name: 'captions' })} />
          <Tool icon="musical-notes-outline" label="Music" on={panel?.name === 'music'} onPress={() => setPanel(panel?.name === 'music' ? null : { name: 'music' })} />
          <Tool icon="crop-outline" label="Shape" on={panel?.name === 'shape'} onPress={() => setPanel(panel?.name === 'shape' ? null : { name: 'shape' })} />
        </View>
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

function ClipPanel({ clip, first, last, onTrim, onSet, onDropped, onMove, onRemove }: { clip: Clip; first: boolean; last: boolean; onTrim: (end: 'from' | 'to', v: number) => void; onSet: (o: Partial<Pick<Clip, 'volume' | 'fit' | 'speed'>>, drag?: string) => void; onDropped: () => void; onMove: (by: -1 | 1) => void; onRemove: () => void }) {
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
      <Section title={`Shows ${clock(text.start)}–${clock(text.end)}`}>
        <Track label="When the text shows" min={0} max={total} values={[text.start, text.end]} onChange={(i, v) => onSet(i === 0 ? { start: Math.min(v, text.end - 0.3) } : { end: Math.max(v, text.start + 0.3) }, `when-${text.id}`)} onDone={onDropped} />
      </Section>
      <Section title="Size">
        <Track label="Size of the text" min={4} max={20} values={[text.size]} onChange={(_, v) => onSet({ size: v }, `size-${text.id}`)} onDone={onDropped} />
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

const STYLES: Array<[CaptionStyle, string]> = [
  ['bold', 'Bold, word by word'],
  ['clean', 'Clean'],
  ['box', 'Boxed'],
];

function CaptionPanel({ reel, onStyle, onY, onDropped, onOff, onFix, onSeek }: { reel: Reel; onStyle: (s: CaptionStyle) => void; onY: (y: number) => void; onDropped: () => void; onOff: () => void; onFix: (line: ReturnType<typeof captionLines>[number], words: string) => void; onSeek: (t: number) => void }) {
  const lines = captionLines(reel);
  const left = unheard(reel).length;
  return (
    <>
      <Section title="Captions">
        <Choices value={reel.captions?.style ?? ('' as CaptionStyle)} options={STYLES} onChange={onStyle} />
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

function MusicPanel({ reel, onPick, onSet, onDropped, onOff }: { reel: Reel; onPick: () => void; onSet: (o: Partial<NonNullable<Reel['music']>>) => void; onDropped: () => void; onOff: () => void }) {
  const m = reel.music;
  if (!m)
    return (
      <Section title="Music">
        <Small icon="musical-notes-outline" label="Choose a song from your phone" onPress={onPick} />
        <Text style={type.small}>Use music you have the right to use: apps like Instagram and YouTube mute songs they recognise.</Text>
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
        <Small icon="swap-horizontal" label="Another song" onPress={onPick} />
        <Small icon="trash-outline" label="Remove" onPress={onOff} />
      </View>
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
  <Pressable accessibilityRole="button" accessibilityState={{ selected: !!on }} onPress={onPress} style={{ flex: 1, alignItems: 'center', gap: 3, paddingVertical: 6, opacity: on === false ? 0.8 : 1 }}>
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
  tools: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hair },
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
