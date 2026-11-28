import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { BEST_PICTURE_CREDITS, bestPictureRequest, FRAME_CREDITS, frameRequest, VIDEO_MODELS, videoCredits, videoRequest, type Aspect, type Creation, type Credits, type JobState, type VideoModel } from '../lib/create';
import { newId } from '../lib/chatStore';
import { useKeo } from '../keo';
import { asReference, keepFromUrl, keepPicture, saveToGallery, share } from '../media';
import { color, font, radius, space, type } from '../theme';
import { Button, Glass, Screen } from '../ui';
import { AccountButton } from './Account';

/**
 * Create: pictures and designs, and AI video, on the phone — the same allowance and Studio credits
 * as the PC. Every credit price is shown before anything is paid; failed work gives credits back.
 */
type Page = { name: 'home' } | { name: 'picture' } | { name: 'video'; frame?: { url: string; preview: string } };

export function Create() {
  const [page, setPage] = useState<Page>({ name: 'home' });
  if (page.name === 'picture') return <PicturePage onBack={() => setPage({ name: 'home' })} onVideo={(frame) => setPage({ name: 'video', frame })} />;
  if (page.name === 'video') return <VideoPage frame={page.frame} onBack={() => setPage({ name: 'home' })} />;
  return <Home onOpen={setPage} />;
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

function Home({ onOpen }: { onOpen: (p: Page) => void }) {
  const { chat } = useKeo();
  const { items, save } = useCreations();
  const [credits, reloadCredits] = useCredits();
  const [open, setOpen] = useState<Creation | null>(null);

  // Videos still being made when the user left: check them again.
  useEffect(() => {
    for (const c of items.filter((x) => x.pending)) {
      void chat?.create.state(c.pending!).then(async (s) => {
        if (s.phase === 'done') await save({ ...c, uri: await keepFromUrl(c.id, s.url, 'mp4').catch(() => s.url), pending: null });
        else if (s.phase === 'failed') await save({ ...c, pending: null, uri: '', prompt: `${c.prompt} — ${s.reason}` });
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length]);

  return (
    <Screen title="Create" right={<AccountButton />}>
      <ScrollView contentContainerStyle={{ gap: space.md, paddingBottom: space.xxl }}>
        <Text style={type.small}>{credits ? `${credits.total.toLocaleString()} Studio credits` : 'Studio credits: checking…'} · quick pictures come from your plan</Text>
        <Card icon="image-outline" title="Picture or design" body="Describe it, or start from a photo." onPress={() => onOpen({ name: 'picture' })} />
        <Card icon="film-outline" title="AI video" body="A picture brought to life, with sound if you like." onPress={() => onOpen({ name: 'video' })} />
        <Card icon="cut-outline" title="Quick video edit" body="Your clips into a reel with captions and music — coming soon. For now, edit in Keo Studio on your PC." disabled />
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
          onClose={() => {
            setOpen(null);
            reloadCredits();
          }}
        />
      )}
    </Screen>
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

function Viewer({ c, onClose }: { c: Creation; onClose: () => void }) {
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: color.bg, padding: space.lg, paddingTop: 60, gap: space.md }]}>
      <Pressable onPress={onClose} accessibilityLabel="Close" hitSlop={12}>
        <Ionicons name="close" size={28} color={color.text2} />
      </Pressable>
      <Result kind={c.kind} uri={c.uri} />
      <Text style={type.small}>{c.pending ? 'Still being made…' : c.prompt}</Text>
      {c.uri && !c.pending ? <SaveShare uri={c.uri} /> : null}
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

async function pickPhoto(): Promise<{ data: string; type: string; dataUrl: string; preview: string } | null> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], base64: true, quality: 0.7 });
  const a = r.canceled ? null : r.assets[0];
  if (!a?.base64) return null;
  if (a.base64.length > 7_000_000) throw new Error('That photo is too big. Pick a smaller one.');
  return { ...asReference(a.base64, a.mimeType ?? undefined), preview: a.uri };
}

function PicturePage({ onBack, onVideo }: { onBack: () => void; onVideo: (frame: { url: string; preview: string }) => void }) {
  const { chat } = useKeo();
  const { save } = useCreations();
  const [credits, reloadCredits] = useCredits();
  const [prompt, setPrompt] = useState('');
  const [aspect, setAspect] = useState<Aspect>('9:16');
  const [best, setBest] = useState(false);
  const [ref, setRef] = useState<Awaited<ReturnType<typeof pickPhoto>>>(null);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ uri: string; frameUrl: string } | null>(null);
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
          setMade({ uri, frameUrl: `data:${r.mediaType};base64,${r.b64}` });
          await save({ id, kind: 'picture', prompt: prompt.trim(), uri, createdAt: new Date().toISOString(), credits: 0 });
        } else {
          const job = await chat.create.run(bestPictureRequest(prompt.trim(), aspect, ref?.dataUrl ?? null));
          const s = await chat.create.wait(job, () => undefined, stop.current.signal);
          if (s.phase !== 'done') throw new Error(s.phase === 'failed' ? s.reason : 'Not finished.');
          const uri = await keepFromUrl(id, s.url, 'png');
          setMade({ uri, frameUrl: s.url });
          await save({ id, kind: 'picture', prompt: prompt.trim(), uri, createdAt: new Date().toISOString(), credits: job.credits });
          reloadCredits();
        }
      } catch (e) {
        Alert.alert('Not made', e instanceof Error ? e.message : String(e));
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
          <Button kind="ghost" label="Make a video from it" onPress={() => onVideo({ url: made.frameUrl, preview: made.uri })} />
        </View>
      )}
    </Page>
  );
}

// -- AI video --------------------------------------------------------------------------------------

function VideoPage({ frame: given, onBack }: { frame?: { url: string; preview: string }; onBack: () => void }) {
  const { chat } = useKeo();
  const { save } = useCreations();
  const [credits, reloadCredits] = useCredits();
  const [aspect, setAspect] = useState<Aspect>('9:16');
  const [scene, setScene] = useState('');
  const [frame, setFrame] = useState<{ url: string; preview: string } | null>(given ?? null);
  const [motion, setMotion] = useState('');
  const [model, setModel] = useState<VideoModel>('veo-3.1-fast');
  const [seconds, setSeconds] = useState(8);
  const [audio, setAudio] = useState(true);
  const [busy, setBusy] = useState<'frame' | 'film' | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [video, setVideo] = useState<string | null>(null);
  const stop = useRef(new AbortController());
  useEffect(() => () => stop.current.abort(), []);
  const cost = videoCredits(model, seconds, audio);
  const lengths = VIDEO_MODELS[model].seconds as readonly number[];
  useEffect(() => {
    if (!lengths.includes(seconds)) setSeconds(lengths[lengths.length - 1]!);
  }, [model, lengths, seconds]);

  const makeFrame = () => {
    if (!chat || !scene.trim()) return;
    Alert.alert('Make the first frame?', `The picture the video starts from costs ${FRAME_CREDITS} credits. You see it before filming.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: `Make it (${FRAME_CREDITS})`,
        onPress: async () => {
          setBusy('frame');
          try {
            const job = await chat.create.run(frameRequest(scene.trim(), aspect));
            const s = await chat.create.wait(job, () => undefined, stop.current.signal);
            if (s.phase !== 'done') throw new Error(s.phase === 'failed' ? s.reason : 'Not finished.');
            setFrame({ url: s.url, preview: s.url });
            reloadCredits();
          } catch (e) {
            Alert.alert('Not made', e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  };

  const film = () => {
    if (!chat || !frame) return;
    Alert.alert('Film it?', `${VIDEO_MODELS[model].label}, ${seconds} seconds${audio ? ' with sound' : ''}: ${cost} Studio credits${credits ? ` (you have ${credits.total})` : ''}. If it fails, the credits come back.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: `Film it (${cost})`,
        onPress: async () => {
          setBusy('film');
          setVideo(null);
          const id = newId();
          const words = motion.trim() || scene.trim() || 'Gentle, natural movement.';
          try {
            const job = await chat.create.run(videoRequest(model, frame.url, words, seconds, audio, aspect));
            reloadCredits();
            await save({ id, kind: 'video', prompt: words, uri: '', createdAt: new Date().toISOString(), credits: job.credits, pending: { statusUrl: job.statusUrl, resultUrl: job.resultUrl } });
            const started = Date.now();
            const s = await chat.create.wait(job, (st: JobState) => setProgress(st.phase === 'queued' ? `Waiting in line${st.position !== undefined ? ` (${st.position} ahead)` : ''}…` : `Filming… ${Math.round((Date.now() - started) / 1000)} s`), stop.current.signal);
            if (s.phase !== 'done') throw new Error(s.phase === 'failed' ? s.reason : 'Not finished.');
            const uri = await keepFromUrl(id, s.url, 'mp4');
            setVideo(uri);
            await save({ id, kind: 'video', prompt: words, uri, createdAt: new Date().toISOString(), credits: job.credits, pending: null });
          } catch (e) {
            Alert.alert('Not filmed', e instanceof Error ? e.message : String(e));
            reloadCredits();
          } finally {
            setBusy(null);
            setProgress(null);
          }
        },
      },
    ]);
  };

  return (
    <Page title="AI video" onBack={onBack}>
      <Text style={type.label}>1 · THE FIRST FRAME</Text>
      {frame ? (
        <View style={{ gap: space.sm }}>
          <Image source={{ uri: frame.preview }} style={styles.result} resizeMode="contain" />
          <Button kind="ghost" label="Use another picture" onPress={() => setFrame(null)} />
        </View>
      ) : (
        <>
          <TextInput style={styles.prompt} placeholder="Describe the scene: who, where, the light…" placeholderTextColor={color.text3} value={scene} onChangeText={setScene} multiline maxLength={1500} />
          <Chips value={aspect} options={ASPECTS.filter(([a]) => a !== '4:5')} onChange={setAspect} />
          <Button label={`Make the frame (${FRAME_CREDITS} credits)`} busy={busy === 'frame'} disabled={!scene.trim() || !!busy} onPress={makeFrame} />
          <Button kind="ghost" label="Or start from a photo of yours" disabled={!!busy} onPress={() => void pickPhoto().then((p) => p && setFrame({ url: p.dataUrl, preview: p.preview })).catch((e) => Alert.alert('Not added', String(e?.message ?? e)))} />
        </>
      )}
      {frame && (
        <>
          <Text style={[type.label, { marginTop: space.md }]}>2 · THE MOVEMENT</Text>
          <TextInput style={styles.prompt} placeholder="What moves: “she turns and smiles, slow push-in”" placeholderTextColor={color.text3} value={motion} onChangeText={setMotion} multiline maxLength={1000} />
          <Chips value={model} options={Object.entries(VIDEO_MODELS).map(([k, m]) => [k as VideoModel, `${m.label}`])} onChange={setModel} />
          <Text style={type.small}>{VIDEO_MODELS[model].note}</Text>
          <Chips value={String(seconds)} options={lengths.map((s) => [String(s), `${s} s`])} onChange={(v) => setSeconds(Number(v))} />
          <Glass style={styles.rowBetween}>
            <Text style={type.body}>Sound (ambience, voices)</Text>
            <Switch value={audio} onValueChange={setAudio} trackColor={{ true: '#e8e9ec', false: color.glass3 }} thumbColor={audio ? color.onChrome : color.text2} />
          </Glass>
          <Button label={busy === 'film' ? (progress ?? 'Starting…') : `Film it · ${cost} credits`} busy={false} disabled={!!busy} onPress={film} />
          {busy === 'film' && <Text style={type.small}>Videos take a minute or two. You can leave; it carries on and shows in Recent.</Text>}
        </>
      )}
      {video && (
        <View style={{ gap: space.md }}>
          <Result kind="video" uri={video} />
          <SaveShare uri={video} />
        </View>
      )}
    </Page>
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

function Chips<T extends string>({ value, options, onChange }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
      {options.map(([v, label]) => (
        <Pressable key={v} onPress={() => onChange(v)} style={[styles.chip, v === value && styles.chipOn]}>
          <Text style={[type.small, { color: v === value ? color.onChrome : color.text }]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  tile: { width: '31.5%', aspectRatio: 1, borderRadius: radius.sm, overflow: 'hidden', backgroundColor: color.glass2, alignItems: 'center', justifyContent: 'center' },
  result: { width: '100%', aspectRatio: 1, borderRadius: radius.md, backgroundColor: color.glass },
  prompt: { minHeight: 90, borderRadius: radius.md, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass, color: color.text, padding: space.md, fontFamily: font.regular, fontSize: 15, textAlignVertical: 'top' },
  chip: { paddingHorizontal: space.md, paddingVertical: 8, borderRadius: radius.pill, borderWidth: 1, borderColor: color.hair2 },
  chipOn: { backgroundColor: '#e8e9ec', borderColor: '#e8e9ec' },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  refBtn: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  refImg: { width: 36, height: 36, borderRadius: 8 },
  round: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: color.hair2, alignItems: 'center', justifyContent: 'center' },
});
