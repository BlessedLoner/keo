import { Ionicons } from '@expo/vector-icons';
import { clearSharedPayloads, getResolvedSharedPayloadsAsync, getSharedPayloads } from 'expo-sharing';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { hand } from '../handoff';
import { useKeo } from '../keo';
import { newId } from '../lib/chatStore';
import { shapeOf } from '../lib/create';
import { primaryPc } from '../lib/remoteState';
import { actionsFor, describe, hasFiles, MAX_SHARED, sharedOf, type Shared, type ShareAction } from '../lib/share';
import { keepAttachment } from '../media';
import { canEdit, hold, readyPhoto } from '../reelFiles';
import { sendToPc } from '../sendToPc';
import { color, font, radius, space, type } from '../theme';

const LOOK: Record<ShareAction, { icon: keyof typeof Ionicons.glyphMap; title: (pc: string) => string; body: string }> = {
  chat: { icon: 'chatbubble-ellipses-outline', title: () => 'Ask Keo about it', body: 'Opens a new chat with it added. You write the question.' },
  'pc-ask': { icon: 'desktop-outline', title: (pc) => `Use it on ${pc}`, body: 'Opens a chat with Keo on your PC. You say what to do with it.' },
  'pc-send': { icon: 'desktop-outline', title: (pc) => `Send to ${pc}`, body: 'Lands in Keo’s files on your PC.' },
  video: { icon: 'film-outline', title: () => 'Make an AI video from it', body: 'You choose the movement and see the credits first.' },
  reel: { icon: 'cut-outline', title: () => 'Edit into a video', body: 'Cut it, add words, captions and music.' },
};

/** What another app shared to Keo: asks what to do with it. Nothing happens until the user picks. */
export function ShareTo({ go }: { go: (tab: 'Chat' | 'Create' | 'My PC') => void }) {
  const { remote, client } = useKeo();
  const inset = useSafeAreaInsets();
  const [shared, setShared] = useState<Shared | null>(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const pc = primaryPc(remote.snapshot);
  const looking = useRef(false);

  const look = useCallback(async () => {
    if (looking.current) return;
    looking.current = true;
    try {
      const raw = getSharedPayloads();
      if (!raw.length) return;
      setReading(true);
      // Words need no reading; files are copied out of the other app first.
      const files = hasFiles(raw) ? await getResolvedSharedPayloadsAsync() : [];
      const s = sharedOf(raw, files);
      if (!s.files.length && !s.text) throw new Error('Keo could not open what was shared.');
      setShared({ ...s, files: s.files.slice(0, MAX_SHARED) });
    } catch (e) {
      clearSharedPayloads();
      Alert.alert('Not opened', e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
      looking.current = false;
    }
  }, []);
  useEffect(() => {
    void look();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && void look());
    return () => sub.remove();
  }, [look]);

  const close = () => {
    setShared(null);
    setBusy(null);
    clearSharedPayloads();
  };
  const dismiss = () => {
    if (!busy && !reading) close();
  };

  const run = async (a: ShareAction) => {
    if (!shared) return;
    try {
      if (a === 'chat') {
        setBusy('Getting it ready…');
        const pics = [];
        for (const f of shared.files) {
          const p = await readyPhoto(f.uri);
          pics.push({ kind: 'image' as const, name: f.name, uri: await keepAttachment(newId(), p.uri, 'image/jpeg') });
        }
        hand({ to: 'chat', text: shared.text, pics });
        close();
        go('Chat');
      } else if (a === 'pc-ask') {
        hand({ to: 'pc', text: shared.text });
        close();
        go('My PC');
      } else if (a === 'video') {
        setBusy('Getting it ready…');
        const p = await readyPhoto(shared.files[0]!.uri);
        hand({ to: 'video', frame: { url: `data:image/jpeg;base64,${p.b64}`, preview: p.uri, aspect: shapeOf(p.width, p.height) } });
        close();
        go('Create');
      } else if (a === 'reel') {
        hand({ to: 'reel', files: await hold(shared.files.map((f) => ({ uri: f.uri, name: f.name, mime: f.mime }))) });
        close();
        go('Create');
      } else {
        const to = pc!;
        const failed: string[] = [];
        for (const [i, f] of shared.files.entries()) {
          const which = shared.files.length > 1 ? ` ${i + 1} of ${shared.files.length}` : '';
          setBusy(`Sending${which}…`);
          await sendToPc(client, to, f, (done) => setBusy(`Sending${which}… ${Math.round(done * 100)}%`)).catch((e) => failed.push(`${f.name}: ${e instanceof Error ? e.message : String(e)}`));
        }
        const n = shared.files.length - failed.length;
        close();
        if (failed.length) Alert.alert(n ? `${n} of ${shared.files.length} sent` : 'Not sent', failed.join('\n'));
        else Alert.alert('Sent', `It is on its way to ${to.name}.`);
      }
    } catch (e) {
      setBusy(null);
      Alert.alert('Not done', e instanceof Error ? e.message : String(e));
    }
  };

  if (!shared && !reading) return null;
  const actions = shared ? actionsFor(shared, { edit: canEdit, pc: !!pc }) : [];
  return (
    <Modal visible transparent animationType="slide" onRequestClose={dismiss}>
      <Pressable accessibilityLabel="Close" style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.6)' }} onPress={dismiss} />
      <View style={[styles.sheet, { paddingBottom: inset.bottom + space.lg }]}>
        {!shared || busy ? (
          <View style={{ alignItems: 'center', gap: space.md, paddingVertical: space.xl }}>
            <ActivityIndicator color={color.text} />
            <Text style={type.body}>{busy ?? 'Opening what you shared…'}</Text>
          </View>
        ) : (
          <>
            <Text style={type.title}>You shared {describe(shared)}</Text>
            {shared.files.some((f) => f.kind === 'picture') ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: space.sm }}>
                {shared.files.filter((f) => f.kind === 'picture').map((f) => (
                  <Image key={f.uri} source={{ uri: f.uri }} style={styles.pic} />
                ))}
              </ScrollView>
            ) : (
              <Text style={type.small} numberOfLines={4}>
                {shared.files.length ? shared.files.map((f) => f.name).join(', ') : shared.text}
              </Text>
            )}
            {actions.map((a) => (
              <Pressable key={a} accessibilityRole="button" onPress={() => void run(a)} style={({ pressed }) => [styles.row, pressed && { backgroundColor: color.glass3 }]}>
                <Ionicons name={LOOK[a].icon} size={22} color={color.text} />
                <View style={{ flex: 1 }}>
                  <Text style={[type.body, { fontFamily: font.medium }]}>{LOOK[a].title(pc?.name ?? 'your PC')}</Text>
                  <Text style={type.small}>{LOOK[a].body}</Text>
                </View>
              </Pressable>
            ))}
            {!actions.length && <Text style={type.body}>Keo on the phone cannot use this kind of file by itself. Connect your PC in My PC, then share it again to send it there.</Text>}
            <Text accessibilityRole="button" onPress={() => close()} style={[type.body, { textAlign: 'center', padding: space.sm, color: color.text2 }]}>
              Cancel
            </Text>
          </>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { backgroundColor: '#0c0c0e', borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, borderWidth: 1, borderColor: color.hair, padding: space.lg, gap: space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.md, backgroundColor: color.glass2 },
  pic: { width: 72, height: 72, borderRadius: radius.sm, backgroundColor: color.glass2 },
});
