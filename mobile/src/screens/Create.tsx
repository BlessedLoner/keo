import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { videoModel } from '../../../src/shared/videoModels';
import {
  BEST_PICTURE_CREDITS,
  bestPictureRequest,
  canDraft,
  draftOf,
  filmPlan,
  finishedClip,
  finishRequest,
  FRAME_CREDITS,
  frameRequest,
  lengthsFor,
  MAX_PHOTOS,
  modelsFor,
  shapeOf,
  startedClip,
  StillGoing,
  StoppedWatching,
  videoRequest,
  type Aspect,
  type Creation,
  type Credits,
  type ModelChoice,
  type StudioRequest,
  type VideoChoice,
  type VideoLook,
  type VideoMode,
} from '../lib/create';
import { newId } from '../lib/chatStore';
import { useKeo } from '../keo';
import { hand, take, useWaiting } from '../handoff';
import { clock, newReel, parseReels, totalSeconds, type Reel } from '../lib/reel';
import { primaryPc } from '../lib/remoteState';
import { canEdit, dropReel, thumbOf, type Given } from '../reelFiles';
import { sendToPc } from '../sendToPc';
import { Editor } from './reel/Editor';
import { asReference, keepFromUrl, keepPicture, saveToGallery, share } from '../media';
import { color, font, radius, space, type } from '../theme';
import { Button, Glass, Screen } from '../ui';
import { AccountButton } from './Account';

/**
 * Create: pictures and designs, and AI video, on the phone — the same allowance and Studio credits
 * as the PC. Every credit price is shown before anything is paid; failed work gives credits back.
 */
type Page = { name: 'home'; show?: Creation } | { name: 'picture' } | { name: 'video'; frame?: Picture } | { name: 'reel'; reel: Reel; files: Given[] };

export function Create() {
  const [page, setPage] = useState<Page>({ name: 'home' });
  const { save: saveReel } = useReels();
  const { save } = useCreations();
  // Something shared to Keo, or a finished clip to edit.
  const waiting = useWaiting();
  useEffect(() => {
    if (waiting === 'reel') {
      const h = take('reel');
      if (h) setPage({ name: 'reel', reel: newReel(), files: h.files });
    } else if (waiting === 'video') {
      const h = take('video');
      if (h) setPage({ name: 'video', frame: h.frame });
    }
  }, [waiting]);
  if (page.name === 'reel')
    return (
      <Editor
        key={page.reel.id}
        start={page.reel}
        incoming={page.files}
        save={saveReel}
        onBack={() => setPage({ name: 'home' })}
        onMade={async (r, made) => {
          const c: Creation = { id: made.id, kind: 'video', prompt: r.title, uri: made.uri, createdAt: new Date().toISOString(), credits: 0, made: `Edited on this phone, ${clock(made.seconds)}${made.smaller ? '. Made in 720p: this phone could not make 1080p' : ''}` };
          await save(c);
          setPage({ name: 'home', show: c });
        }}
      />
    );
  if (page.name === 'picture') return <PicturePage onBack={() => setPage({ name: 'home' })} onVideo={(frame) => setPage({ name: 'video', frame })} />;
  if (page.name === 'video') return <VideoPage key={page.frame?.preview ?? 'new'} frame={page.frame} onBack={() => setPage({ name: 'home' })} />;
  return <Home key={page.show?.id ?? 'home'} show={page.show ?? null} onOpen={setPage} />;
}

/** The videos being edited on this phone (their clips are in Keo's own folder). */
function useReels() {
  const { chat } = useKeo();
  const [items, setItems] = useState<Reel[]>([]);
  const all = useCallback(async () => parseReels((await chat?.store.getMeta('reels')) ?? null), [chat]);
  const put = useCallback(
    async (next: Reel[]) => {
      await chat?.store.setMeta('reels', JSON.stringify(next));
      setItems(next);
    },
    [chat],
  );
  useEffect(() => void all().then(setItems).catch(() => undefined), [all]);
  const save = useCallback(
    async (r: Reel) => {
      const rest = (await all()).filter((x) => x.id !== r.id);
      // Nothing was added: nothing to keep.
      await put(r.clips.length ? [r, ...rest] : rest);
    },
    [all, put],
  );
  const remove = useCallback(
    async (id: string) => {
      await put((await all()).filter((x) => x.id !== id));
      dropReel(id);
    },
    [all, put],
  );
  return { items, save, remove };
}

// -- what the phone keeps about things it made (per account, in the chat database's notes) -------------

function useCreations() {
  const { chat } = useKeo();
  const [items, setItems] = useState<Creation[]>([]);
  const load = useCallback(async () => {
    try {
      setItems(JSON.parse((await chat?.store.getMeta('creations')) ?? '[]') as Creation[]);
    } catch {
      setItems([]);
    }
  }, [chat]);
  useEffect(() => {
    void load();
  }, [load]);
  const save = useCallback(
    async (c: Creation) => {
      const all = JSON.parse((await chat?.store.getMeta('creations')) ?? '[]') as Creation[];
      const next = [c, ...all.filter((x) => x.id !== c.id)].slice(0, 60);
      await chat?.store.setMeta('creations', JSON.stringify(next));
      setItems(next);
    },
    [chat],
  );
  return { items, save, reload: load };
}

function useCredits(): [Credits | null, () => void] {
  const { chat } = useKeo();
  const [c, setC] = useState<Credits | null>(null);
  const load = useCallback(() => void chat?.create.credits().then(setC).catch(() => setC(null)), [chat]);
  useEffect(load, [load]);
  return [c, load];
}

function Home({ onOpen, show }: { onOpen: (p: Page) => void; show: Creation | null }) {
  const { chat } = useKeo();
  const { items, save } = useCreations();
  const [credits, reloadCredits] = useCredits();
  const [open, setOpen] = useState<Creation | null>(show);
  const reels = useReels();

  // Videos still being made when the user left: looked at again until they are done.
  const waiting = items.filter((x) => x.pending && !following.has(x.id));
  const now = useRef(waiting);
  now.current = waiting;
  useEffect(() => {
    if (!chat || !waiting.length) return;
    let looking = false;
    const look = async () => {
      if (looking) return;
      looking = true;
      for (const c of now.current) {
        // No internet now: the next look tries again.
        const s = await chat.create.state(c.pending!).catch(() => null);
        if (s?.phase === 'done') await save(finishedClip(c, s, await keepFromUrl(c.id, s.url, 'mp4').catch(() => s.url)));
        else if (s?.phase === 'failed') {
          await save(finishedClip(c, s, ''));
          reloadCredits();
        }
      }
      looking = false;
    };
    void look();
    const t = setInterval(() => void look(), 8000);
    return () => clearInterval(t);
  }, [chat, waiting.length > 0, save, reloadCredits]);

  /** A draft from Recent made 1080p: it is filmed while the user goes on, and shows in Recent. */
  const finish = async (c: Creation, request: string) => {
    if (!chat) return;
    try {
      const job = await chat.create.run(finishRequest(request));
      await save(startedClip(newId(), job, { prompt: c.prompt, made: `Kling 4.5, 1080p, ${c.draft!.seconds} s` }));
      setOpen(null);
      reloadCredits();
      Alert.alert('Being made in 1080p', 'It takes a few minutes and shows in Recent when it is done.');
    } catch (e) {
      Alert.alert('Not made', e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Screen title="Create" right={<AccountButton />}>
      <ScrollView contentContainerStyle={{ gap: space.md, paddingBottom: space.xxl }}>
        <Text style={type.small}>{credits ? `${credits.total.toLocaleString()} Studio credits` : 'Studio credits: checking…'} · quick pictures come from your plan</Text>
        <Card icon="image-outline" title="Picture or design" body="Describe it, or start from a photo." onPress={() => onOpen({ name: 'picture' })} />
        <Card icon="film-outline" title="AI video" body="From words, a picture or your photos. Real or anime, with sound." onPress={() => onOpen({ name: 'video' })} />
        {canEdit ? (
          <Card icon="cut-outline" title="Quick video edit" body="Let Keo cut your best moments to music, or do it yourself: styles, songs, sounds, movement, animated words. No credits." onPress={() => onOpen({ name: 'reel', reel: newReel(), files: [] })} />
        ) : (
          <Card icon="cut-outline" title="Quick video edit" body="On Android for now. Here, edit in Keo Studio on your PC." disabled />
        )}
        {canEdit && reels.items.length > 0 && (
          <>
            <Text style={[type.label, { marginTop: space.md }]}>EDITING</Text>
            <View style={styles.grid}>
              {reels.items.map((r) => (
                <ReelTile
                  key={r.id}
                  reel={r}
                  onPress={() => onOpen({ name: 'reel', reel: r, files: [] })}
                  onDelete={() =>
                    Alert.alert('Delete this edit?', 'Its clips are removed from Keo. Videos you already saved, and your gallery, stay.', [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Delete', style: 'destructive', onPress: () => void reels.remove(r.id) },
                    ])
                  }
                />
              ))}
            </View>
          </>
        )}
        {items.length > 0 && (
          <>
            <Text style={[type.label, { marginTop: space.md }]}>RECENT</Text>
            <View style={styles.grid}>
              {items.map((c) => (
                <Pressable key={c.id} style={styles.tile} onPress={() => setOpen(c)}>
                  {c.kind === 'picture' && c.uri ? <Image source={{ uri: c.uri }} style={StyleSheet.absoluteFill} /> : <Ionicons name={c.pending ? 'hourglass-outline' : c.uri ? 'play-circle-outline' : 'alert-circle-outline'} size={30} color={color.text2} />}
                </Pressable>
              ))}
            </View>
          </>
        )}
      </ScrollView>
      {open && (
        <Viewer
          c={open}
          credits={credits}
          finish={(request) => finish(open, request)}
          onClose={() => {
            setOpen(null);
            reloadCredits();
          }}
        />
      )}
    </Screen>
  );
}

function ReelTile({ reel, onPress, onDelete }: { reel: Reel; onPress: () => void; onDelete: () => void }) {
  const [pic, setPic] = useState<string | null>(null);
  const first = reel.clips[0];
  useEffect(() => {
    if (first?.kind === 'photo') setPic(first.uri);
    else if (first) void thumbOf(first.uri, first.from).then(setPic).catch(() => undefined);
  }, [first]);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Edit, ${clock(totalSeconds(reel))}`} accessibilityHint="Hold to delete" style={styles.tile} onPress={onPress} onLongPress={onDelete}>
      {pic ? <Image source={{ uri: pic }} style={StyleSheet.absoluteFill} /> : <Ionicons name="cut-outline" size={24} color={color.text2} />}
      <Text style={styles.length}>{clock(totalSeconds(reel))}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Delete this edit" onPress={onDelete} hitSlop={8} style={styles.bin}>
        <Ionicons name="trash-outline" size={14} color="#ffffff" />
      </Pressable>
    </Pressable>
  );
}

function Card({ icon, title, body, onPress, disabled }: { icon: keyof typeof Ionicons.glyphMap; title: string; body: string; onPress?: () => void; disabled?: boolean }) {
  return (
    <Pressable disabled={disabled} onPress={onPress} style={({ pressed }) => [{ opacity: disabled ? 0.5 : pressed ? 0.8 : 1 }]}>
      <Glass style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
        <Ionicons name={icon} size={26} color={color.text} />
        <View style={{ flex: 1 }}>
          <Text style={type.title}>{title}</Text>
          <Text style={type.small}>{body}</Text>
        </View>
        {!disabled && <Ionicons name="chevron-forward" size={18} color={color.text3} />}
      </Glass>
    </Pressable>
  );
}

function Viewer({ c, credits, finish, onClose }: { c: Creation; credits: Credits | null; finish: (request: string) => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: color.bg, padding: space.lg, paddingTop: 60, gap: space.md }]}>
      <Pressable onPress={onClose} accessibilityLabel="Close" hitSlop={12}>
        <Ionicons name="close" size={28} color={color.text2} />
      </Pressable>
      <Result kind={c.kind} uri={c.uri} />
      <Text style={type.small} numberOfLines={6}>
        {c.pending ? 'Still being made…' : c.prompt}
      </Text>
      {c.made ? <Text style={[type.small, { color: color.text3 }]}>{c.made}</Text> : null}
      <FinishDraft
        c={c}
        credits={credits}
        busy={busy}
        finish={async (request) => {
          setBusy(true);
          await finish(request);
          setBusy(false);
        }}
      />
      {c.uri && !c.pending ? <SaveShare uri={c.uri} /> : null}
      {c.uri.startsWith('file:') && !c.pending ? <More c={c} /> : null}
    </View>
  );
}

function Result({ kind, uri }: { kind: 'picture' | 'video'; uri: string }) {
  if (!uri) return null;
  if (kind === 'picture') return <Image source={{ uri }} style={styles.result} resizeMode="contain" />;
  return <VideoResult uri={uri} />;
}

function VideoResult({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = true;
    p.play();
  });
  return <VideoView player={player} style={styles.result} contentFit="contain" nativeControls />;
}

/** A finished picture or video: into a video edit, or to the PC. */
function More({ c }: { c: Creation }) {
  const { remote, client } = useKeo();
  const [sending, setSending] = useState<number | null>(null);
  const pc = primaryPc(remote.snapshot);
  const name = c.uri.split('/').pop()!;
  const mime = c.kind === 'video' ? 'video/mp4' : `image/${name.split('.').pop()!.replace('jpg', 'jpeg')}`;
  const send = async () => {
    setSending(0);
    try {
      await sendToPc(client, pc!, { uri: c.uri, name, mime }, setSending);
      Alert.alert('Sent', `It is on its way to ${pc!.name}.`);
    } catch (e) {
      Alert.alert('Not sent', e instanceof Error ? e.message : String(e));
    } finally {
      setSending(null);
    }
  };
  if (!canEdit && !pc) return null;
  return (
    <View style={{ flexDirection: 'row', gap: space.sm }}>
      {canEdit && (
        <View style={{ flex: 1 }}>
          <Button kind="ghost" label="Use in a video" onPress={() => hand({ to: 'reel', files: [{ uri: c.uri, name, mime }] })} />
        </View>
      )}
      {pc && (
        <View style={{ flex: 1 }}>
          <Button kind="ghost" label={sending === null ? 'Send to PC' : `Sending ${Math.round(sending * 100)}%`} disabled={sending !== null} onPress={() => void send()} />
        </View>
      )}
    </View>
  );
}

function SaveShare({ uri }: { uri: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (what: string, fn: () => Promise<void>, done?: string) => {
    setBusy(what);
    try {
      await fn();
      if (done) Alert.alert(done);
    } catch (e) {
      Alert.alert('Not done', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const local = uri.startsWith('file:');
  return (
    <View style={{ flexDirection: 'row', gap: space.sm }}>
      <View style={{ flex: 1 }}>
        <Button label="Save to phone" busy={busy === 'save'} disabled={!local || !!busy} onPress={() => void run('save', () => saveToGallery(uri), 'Saved to your gallery.')} />
      </View>
      <View style={{ flex: 1 }}>
        <Button kind="ghost" label="Share" busy={busy === 'share'} disabled={!local || !!busy} onPress={() => void run('share', () => share(uri))} />
      </View>
    </View>
  );
}

// -- picture -----------------------------------------------------------------------------------------

const ASPECTS: Array<[Aspect, string]> = [
  ['9:16', 'Story'],
  ['4:5', 'Post'],
  ['1:1', 'Square'],
  ['16:9', 'Wide'],
];

async function pickPhoto(): Promise<{ data: string; type: string; dataUrl: string; preview: string; shape: Aspect } | null> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], base64: true, quality: 0.7 });
  const a = r.canceled ? null : r.assets[0];
  if (!a?.base64) return null;
  if (a.base64.length > 7_000_000) throw new Error('That photo is too big. Pick a smaller one.');
  return { ...asReference(a.base64, a.mimeType ?? undefined), preview: a.uri, shape: shapeOf(a.width, a.height) };
}

function PicturePage({ onBack, onVideo }: { onBack: () => void; onVideo: (frame: Picture) => void }) {
  const { chat } = useKeo();
  const { save } = useCreations();
  const [credits, reloadCredits] = useCredits();
  const [prompt, setPrompt] = useState('');
  const [aspect, setAspect] = useState<Aspect>('9:16');
  const [best, setBest] = useState(false);
  const [ref, setRef] = useState<Awaited<ReturnType<typeof pickPhoto>>>(null);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ uri: string; frameUrl: string; aspect: Aspect } | null>(null);
  const stop = useRef(new AbortController());
  useEffect(() => () => stop.current.abort(), []);

  const make = async () => {
    if (!chat || !prompt.trim()) return;
    const go = async () => {
      setBusy(true);
      setMade(null);
      try {
        const id = newId();
        if (!best) {
          const r = await chat.create.quickPicture(prompt.trim(), aspect, ref ? { data: ref.data, type: ref.type } : null);
          const uri = await keepPicture(id, r.b64, r.mediaType);
          setMade({ uri, frameUrl: `data:${r.mediaType};base64,${r.b64}`, aspect });
          await save({ id, kind: 'picture', prompt: prompt.trim(), uri, createdAt: new Date().toISOString(), credits: 0 });
        } else {
          const job = await chat.create.run(bestPictureRequest(prompt.trim(), aspect, ref ? await chat.create.link(ref.dataUrl) : null));
          const s = await chat.create.wait(job, () => undefined, stop.current.signal);
          if (s.phase !== 'done') throw new Error(s.phase === 'failed' ? s.reason : 'Not finished.');
          const uri = await keepFromUrl(id, s.url, 'png');
          setMade({ uri, frameUrl: s.url, aspect });
          await save({ id, kind: 'picture', prompt: prompt.trim(), uri, createdAt: new Date().toISOString(), credits: job.credits });
          reloadCredits();
        }
      } catch (e) {
        if (!(e instanceof StoppedWatching)) Alert.alert('Not made', e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    };
    if (!best) return void go();
    Alert.alert(`Make it in best quality?`, `This costs ${BEST_PICTURE_CREDITS} Studio credits${credits ? ` (you have ${credits.total})` : ''}. If it fails, they come back.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: `Make it (${BEST_PICTURE_CREDITS})`, onPress: () => void go() },
    ]);
  };

  return (
    <Page title="Picture" onBack={onBack}>
      <TextInput style={styles.prompt} placeholder="A premium dark poster for my podcast, chrome letters, studio light…" placeholderTextColor={color.text3} value={prompt} onChangeText={setPrompt} multiline maxLength={2000} />
      <Chips value={aspect} options={ASPECTS} onChange={setAspect} />
      <View style={styles.rowBetween}>
        <Pressable onPress={() => void pickPhoto().then((p) => p && setRef(p)).catch((e) => Alert.alert('Not added', String(e?.message ?? e)))} style={styles.refBtn}>
          {ref ? <Image source={{ uri: ref.preview }} style={styles.refImg} /> : <Ionicons name="images-outline" size={20} color={color.text2} />}
          <Text style={type.small}>{ref ? 'Reference photo added' : 'Add a reference photo'}</Text>
        </Pressable>
        {ref && (
          <Pressable onPress={() => setRef(null)} hitSlop={10}>
            <Ionicons name="close-circle" size={20} color={color.text3} />
          </Pressable>
        )}
      </View>
      <Glass style={styles.rowBetween}>
        <View style={{ flex: 1 }}>
          <Text style={[type.body, { fontFamily: font.medium }]}>{best ? `Best quality · ${BEST_PICTURE_CREDITS} credits` : 'Quick · from your plan'}</Text>
          <Text style={type.small}>{best ? 'Sharper, more realistic, 2K.' : 'Good for ideas and drafts.'}</Text>
        </View>
        <Switch value={best} onValueChange={setBest} trackColor={{ true: '#e8e9ec', false: color.glass3 }} thumbColor={best ? color.onChrome : color.text2} />
      </Glass>
      <Button label={busy ? 'Making…' : 'Make it'} busy={busy} disabled={!prompt.trim()} onPress={() => void make()} />
      {made && (
        <View style={{ gap: space.md }}>
          <Result kind="picture" uri={made.uri} />
          <SaveShare uri={made.uri} />
          <Button kind="ghost" label="Make a video from it" onPress={() => onVideo({ url: made.frameUrl, preview: made.uri, aspect: made.aspect })} />
        </View>
      )}
    </Page>
  );
}

// -- AI video --------------------------------------------------------------------------------------

/** A picture a video starts from or is made with: a link at the AI service, or the picture itself. */
interface Picture {
  url: string;
  preview: string;
  aspect: Aspect;
}

/** Videos this screen is following now (Recent leaves them to it). */
const following = new Set<string>();

/** Follows one paid clip to its end: kept on the phone and in Recent whatever happens to the screen. */
function useFilm(save: (c: Creation) => Promise<void>, paid: () => void) {
  const { chat } = useKeo();
  const [progress, setProgress] = useState<string | null>(null);
  const stop = useRef(new AbortController());
  useEffect(() => {
    const s = stop.current;
    return () => s.abort();
  }, []);
  const film = async (request: () => Promise<StudioRequest>, about: Pick<Creation, 'prompt' | 'made'> & { draftSeconds?: number | null }): Promise<Creation | null> => {
    if (!chat) return null;
    const id = newId();
    let c: Creation | null = null;
    setProgress('Starting…');
    try {
      const job = await chat.create.run(await request());
      paid();
      c = startedClip(id, job, about);
      following.add(id);
      await save(c);
      const started = Date.now();
      const s = await chat.create.wait(job, (st) => setProgress(st.phase === 'queued' ? `Waiting in line${st.position !== undefined ? ` (${st.position} ahead)` : ''}…` : `Filming… ${Math.round((Date.now() - started) / 1000)} s`), stop.current.signal);
      const done = finishedClip(c, s, s.phase === 'done' ? await keepFromUrl(id, s.url, 'mp4').catch(() => s.url) : '');
      await save(done);
      if (s.phase === 'failed') throw new Error(s.reason);
      return done;
    } catch (e) {
      // Left the screen: it goes on, and Recent shows it when it is ready.
      if (!(e instanceof StoppedWatching)) Alert.alert(e instanceof StillGoing ? 'Still being made' : 'Not filmed', e instanceof Error ? e.message : String(e));
      paid();
      return null;
    } finally {
      following.delete(id);
      setProgress(null);
    }
  };
  return { film, progress };
}

const STARTS: Array<[VideoMode, string]> = [
  ['image', 'A first picture'],
  ['text', 'Just words'],
  ['refs', 'Your photos'],
];
const SHAPES = ASPECTS.filter(([a]) => a !== '4:5');
const toggle = (on: boolean) => ({ trackColor: { true: '#e8e9ec', false: color.glass3 }, thumbColor: on ? color.onChrome : color.text2 });

function VideoPage({ frame: given, onBack }: { frame?: Picture; onBack: () => void }) {
  const { chat } = useKeo();
  const { save } = useCreations();
  const [credits, reloadCredits] = useCredits();
  const { film, progress } = useFilm(save, reloadCredits);
  const [mode, setMode] = useState<VideoMode>('image');
  const [look, setLook] = useState<VideoLook>('real');
  const [aspect, setAspect] = useState<Aspect>(given && given.aspect !== '4:5' ? given.aspect : given ? '1:1' : '9:16');
  const [scene, setScene] = useState('');
  const [bestFrame, setBestFrame] = useState(false);
  const [frame, setFrame] = useState<Picture | null>(given ?? null);
  const [photos, setPhotos] = useState<Picture[]>([]);
  const [motion, setMotion] = useState('');
  const [model, setModel] = useState<ModelChoice>('auto');
  const [seconds, setSeconds] = useState(5);
  const [audio, setAudio] = useState(true);
  const [draft, setDraft] = useState(false);
  const [making, setMaking] = useState(false);
  const [video, setVideo] = useState<Creation | null>(null);
  const stop = useRef(new AbortController());
  useEffect(() => {
    const s = stop.current;
    return () => s.abort();
  }, []);
  const busy = making || !!progress;

  const words = (mode === 'image' ? motion.trim() || 'Gentle, natural movement.' : motion.trim()) || '';
  // A model that cannot film from this start: Auto.
  const models = modelsFor(mode);
  const picked: ModelChoice = models.includes(model) ? model : 'auto';
  const choice: VideoChoice = { mode, model: picked, look, seconds, audio, draft, prompt: words };
  const plan = filmPlan(choice);
  const ready = mode === 'image' ? !!frame : mode === 'text' ? words.length >= 5 : photos.length > 0 && words.length >= 5;

  const frameCredits = bestFrame ? BEST_PICTURE_CREDITS : FRAME_CREDITS;
  const makeFrame = () => {
    if (!chat || !scene.trim()) return;
    Alert.alert('Make the first picture?', `The picture the video starts from costs ${frameCredits} credits${credits ? ` (you have ${credits.total})` : ''}. You see it before filming.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: `Make it (${frameCredits})`,
        onPress: async () => {
          setMaking(true);
          try {
            const job = await chat.create.run(frameRequest(scene.trim(), aspect, { look, best: bestFrame }));
            reloadCredits();
            const s = await chat.create.wait(job, () => undefined, stop.current.signal);
            if (s.phase !== 'done') throw new Error(s.phase === 'failed' ? s.reason : 'Not finished.');
            setFrame({ url: s.url, preview: s.url, aspect });
            // Kept: it was paid for, even if no video is made from it.
            const id = newId();
            const uri = await keepFromUrl(id, s.url, 'png').catch(() => null);
            if (uri) await save({ id, kind: 'picture', prompt: scene.trim(), uri, createdAt: new Date().toISOString(), credits: job.credits });
          } catch (e) {
            if (!(e instanceof StoppedWatching)) Alert.alert('Not made', e instanceof Error ? e.message : String(e));
          } finally {
            setMaking(false);
          }
        },
      },
    ]);
  };

  const addPhoto = () =>
    void pickPhoto()
      .then((p) => {
        if (!p) return;
        const pic = { url: p.dataUrl, preview: p.preview, aspect: p.shape };
        if (mode === 'refs') setPhotos((all) => [...all, pic].slice(0, MAX_PHOTOS));
        else {
          setFrame(pic);
          setAspect(p.shape);
        }
      })
      .catch((e) => Alert.alert('Not added', String(e?.message ?? e)));

  const start = () => {
    if (!chat || !ready) return;
    const sound = plan.audio ? ' with sound' : ', silent';
    Alert.alert(plan.finishCredits ? 'Film the draft?' : 'Film it?', `${plan.label}, ${plan.seconds} seconds${sound}: ${plan.credits} Studio credits${credits ? ` (you have ${credits.total})` : ''}. If it fails, the credits come back.${plan.finishCredits ? ` If you like it, making it 1080p costs ${plan.finishCredits} more.` : ''}`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: `Film it (${plan.credits})`,
        onPress: async () => {
          setVideo(null);
          const pictures = mode === 'image' ? [frame!] : mode === 'refs' ? photos : [];
          setVideo(
            await film(async () => videoRequest(choice, await Promise.all(pictures.map((p) => chat.create.link(p.url))), aspect), {
              prompt: words,
              made: `${plan.label}, ${plan.seconds} s`,
              draftSeconds: plan.finishCredits ? plan.seconds : null,
            }),
          );
        },
      },
    ]);
  };

  return (
    <Page title="AI video" onBack={onBack}>
      <Text style={type.label}>START FROM</Text>
      <Chips value={mode} options={STARTS} onChange={setMode} disabled={busy} />
      <Chips value={look} options={[['real', 'Real footage'], ['anime', 'Anime']]} onChange={setLook} disabled={busy} />

      {mode === 'image' &&
        (frame ? (
          <View style={{ gap: space.sm }}>
            <Image source={{ uri: frame.preview }} style={styles.result} resizeMode="contain" />
            <Button kind="ghost" label="Use another picture" disabled={busy} onPress={() => setFrame(null)} />
          </View>
        ) : (
          <>
            <TextInput style={styles.prompt} placeholder={look === 'anime' ? 'Describe the scene: the character, the place, the light…' : 'Describe the scene: who, where, the light…'} placeholderTextColor={color.text3} value={scene} onChangeText={setScene} multiline maxLength={1500} />
            <Chips value={aspect} options={SHAPES} onChange={setAspect} />
            <Glass style={styles.rowBetween}>
              <View style={{ flex: 1 }}>
                <Text style={[type.body, { fontFamily: font.medium }]}>{bestFrame ? 'Best picture' : 'Quick picture'}</Text>
                <Text style={type.small}>{bestFrame ? `Sharper and more lifelike · ${BEST_PICTURE_CREDITS} credits` : `Good to start with · ${FRAME_CREDITS} credits`}</Text>
              </View>
              <Switch value={bestFrame} onValueChange={setBestFrame} accessibilityLabel="Best picture" {...toggle(bestFrame)} />
            </Glass>
            <Button label={making ? 'Making the picture…' : `Make the picture (${frameCredits} credits)`} busy={making} disabled={!scene.trim() || busy} onPress={makeFrame} />
            <Button kind="ghost" label="Or start from a photo of yours" disabled={busy} onPress={addPhoto} />
          </>
        ))}

      {mode === 'refs' && (
        <>
          <Text style={type.small}>Up to {MAX_PHOTOS} photos of the people, products or places that must look the same in the video.</Text>
          <View style={styles.grid}>
            {photos.map((p, i) => (
              <Pressable key={`${p.preview}${i}`} style={styles.tile} disabled={busy} accessibilityLabel={`Remove photo ${i + 1}`} onPress={() => setPhotos((all) => all.filter((_, k) => k !== i))}>
                <Image source={{ uri: p.preview }} style={StyleSheet.absoluteFill} />
                <Ionicons name="close-circle" size={22} color="#fff" style={{ position: 'absolute', top: 6, right: 6 }} />
              </Pressable>
            ))}
            {photos.length < MAX_PHOTOS && (
              <Pressable style={styles.tile} disabled={busy} accessibilityLabel="Add a photo" onPress={addPhoto}>
                <Ionicons name="add" size={26} color={color.text2} />
              </Pressable>
            )}
          </View>
        </>
      )}

      {(mode !== 'image' || frame) && (
        <>
          <Text style={[type.label, { marginTop: space.md }]}>{mode === 'image' ? 'WHAT MOVES' : 'THE VIDEO'}</Text>
          <TextInput
            style={styles.prompt}
            placeholder={mode === 'image' ? 'What moves: “she turns and smiles, slow push-in”' : mode === 'text' ? 'Who, where, what happens, the camera and the light…' : 'What happens: “she opens the box and smiles at the camera”'}
            placeholderTextColor={color.text3}
            value={motion}
            onChangeText={setMotion}
            multiline
            maxLength={1500}
          />
          {mode !== 'image' && <Chips value={aspect} options={SHAPES} onChange={setAspect} />}
          {canDraft(mode) && (
            <Glass style={styles.rowBetween}>
              <View style={{ flex: 1 }}>
                <Text style={[type.body, { fontFamily: font.medium }]}>Cheap draft first</Text>
                <Text style={type.small}>See the real movement in 480p. If you like it, make that same clip 1080p.</Text>
              </View>
              <Switch value={draft} onValueChange={setDraft} disabled={busy} accessibilityLabel="Cheap draft first" {...toggle(draft)} />
            </Glass>
          )}
          {!plan.finishCredits && <Chips value={picked} options={models.map((m) => [m, m === 'auto' ? 'Auto' : videoModel(m).label])} onChange={setModel} disabled={busy} />}
          <Text style={type.small}>{plan.finishCredits ? `Filmed with ${plan.label}.` : plan.why ? `Auto chose ${plan.label}: ${plan.why}.` : `Best for: ${videoModel(plan.id).good}.`}</Text>
          <Chips value={String(plan.seconds)} options={lengthsFor(choice).map((s) => [String(s), `${s} s`])} onChange={(v) => setSeconds(Number(v))} disabled={busy} />
          {plan.alwaysSound ? (
            <Text style={type.small}>This model always makes its own sound.</Text>
          ) : (
            <Glass style={styles.rowBetween}>
              <Text style={type.body}>Sound (ambience, voices)</Text>
              <Switch value={audio} onValueChange={setAudio} disabled={busy} accessibilityLabel="Sound" {...toggle(audio)} />
            </Glass>
          )}
          <Button label={progress ?? `${plan.finishCredits ? 'Film the draft' : 'Film it'} · ${plan.credits} credits`} disabled={!ready || busy} onPress={start} />
          {plan.finishCredits ? <Text style={type.small}>Making it 1080p afterwards: {plan.finishCredits} credits, only if you want it.</Text> : null}
          {progress && <Text style={type.small}>Videos take a few minutes. You can leave; it carries on and shows in Recent.</Text>}
        </>
      )}
      {video && (
        <View style={{ gap: space.md }}>
          <Result kind="video" uri={video.uri} />
          <FinishDraft
            c={video}
            credits={credits}
            busy={busy}
            finish={async (request) => {
              const made = await film(async () => finishRequest(request), { prompt: video.prompt, made: `Kling 4.5, 1080p, ${video.draft!.seconds} s` });
              if (made) setVideo(made);
            }}
          />
          <SaveShare uri={video.uri} />
        </View>
      )}
    </Page>
  );
}

/** A draft the user likes, made 1080p (its price is asked first). Nothing for anything else. */
function FinishDraft({ c, credits, busy, finish }: { c: Creation; credits: Credits | null; busy: boolean; finish: (request: string) => Promise<void> }) {
  const d = draftOf(c);
  if (!d) return c.draft && !c.pending ? <Text style={type.small}>This draft is too old to make 1080p now (they are kept 14 days).</Text> : null;
  return (
    <View style={{ gap: space.xs }}>
      <Button
        label={busy ? 'Making it 1080p…' : `Make it 1080p · ${d.credits} credits`}
        disabled={busy}
        onPress={() =>
          Alert.alert('Make this clip 1080p?', `The same movement and sound, sharp and full quality: ${d.credits} Studio credits${credits ? ` (you have ${credits.total})` : ''}. If it fails, the credits come back.`, [
            { text: 'Cancel', style: 'cancel' },
            { text: `Make it (${d.credits})`, onPress: () => void finish(d.request) },
          ])
        }
      />
      <Text style={type.small}>
        This is a 480p draft. You can still make it 1080p for {d.daysLeft} day{d.daysLeft === 1 ? '' : 's'}.
      </Text>
    </View>
  );
}

// -- small parts -------------------------------------------------------------------------------------

function Page({ title, onBack, children }: { title: string; onBack: () => void; children: React.ReactNode }) {
  return (
    <Screen
      title={title}
      right={
        <Pressable onPress={onBack} accessibilityLabel="Back" hitSlop={12} style={styles.round}>
          <Ionicons name="close" size={20} color={color.text} />
        </Pressable>
      }
    >
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ gap: space.md, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

function Chips<T extends string>({ value, options, onChange, disabled }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
      {options.map(([v, label]) => (
        <Pressable key={v} disabled={!!disabled} accessibilityRole="button" accessibilityState={{ selected: v === value }} onPress={() => onChange(v)} style={[styles.chip, v === value && styles.chipOn, disabled && { opacity: 0.6 }]}>
          <Text style={[type.small, { color: v === value ? color.onChrome : color.text }]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  tile: { width: '31.5%', aspectRatio: 1, borderRadius: radius.sm, overflow: 'hidden', backgroundColor: color.glass2, alignItems: 'center', justifyContent: 'center' },
  length: { position: 'absolute', left: 6, bottom: 5, fontFamily: font.medium, fontSize: 11, color: '#ffffff', backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 5, borderRadius: 5, overflow: 'hidden' },
  bin: { position: 'absolute', right: 5, top: 5, width: 26, height: 26, borderRadius: 13, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
  result: { width: '100%', aspectRatio: 1, borderRadius: radius.md, backgroundColor: color.glass },
  prompt: { minHeight: 90, borderRadius: radius.md, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass, color: color.text, padding: space.md, fontFamily: font.regular, fontSize: 15, textAlignVertical: 'top' },
  chip: { paddingHorizontal: space.md, paddingVertical: 8, borderRadius: radius.pill, borderWidth: 1, borderColor: color.hair2 },
  chipOn: { backgroundColor: '#e8e9ec', borderColor: '#e8e9ec' },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  refBtn: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  refImg: { width: 36, height: 36, borderRadius: 8 },
  round: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: color.hair2, alignItems: 'center', justifyContent: 'center' },
});
