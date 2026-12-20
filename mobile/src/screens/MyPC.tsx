import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useState } from 'react';
import type { RemoteFile } from '../../../src/shared/remoteProtocol';
import { keepPieces, piecesOfFile, saveToGallery, share } from '../media';
import { Alert, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TERMINAL_REMOTE_TASK, type RemoteTask } from '../../../src/shared/remoteProtocol';
import type { ConversationSummary } from '../lib/chatStore';
import { primaryPc } from '../lib/remoteState';
import { useKeo } from '../keo';
import { color, font, radius, space, type } from '../theme';
import { Button, Dot, Empty, Glass, Screen } from '../ui';
import { AccountButton } from './Account';
import { ChatList, ChatRow, Thread } from './Chat';

/**
 * My PC (Keo Remote): the PC at a glance (online, what Keo is doing, Stop all), its chats — read them,
 * carry one on, or start a new one that runs on the PC — and files and activity one tap away.
 */
export function MyPC() {
  const { remote, client, chat, chatRev } = useKeo();
  const pc = primaryPc(remote.snapshot);
  const [openChat, setOpenChat] = useState<string | 'new' | null>(null);
  const [sheet, setSheet] = useState<'files' | 'activity' | null>(null);
  const [allChats, setAllChats] = useState(false);
  const [chats, setChats] = useState<ConversationSummary[]>([]);
  useEffect(() => {
    void chat?.store.summaries().then((all) => setChats(all.filter((c) => c.origin === 'pc')));
  }, [chat, chatRev]);

  if (!pc)
    return (
      <Screen title="My PC" right={<AccountButton />}>
        <Empty title="No PC connected yet" body="On your PC, open Keo → Settings → Phone (Keo Remote) and turn on “Let my phone reach this PC’s Keo”. It shows up here." />
      </Screen>
    );

  const pcInfo = { id: pc.id, name: pc.name, online: pc.online };
  if (openChat) return <Thread key="pc-chat" pc={pcInfo} id={openChat === 'new' ? null : openChat} onCreated={(id) => setOpenChat(id)} onBack={() => setOpenChat(null)} />;

  const tasks = remote.snapshot.tasks.filter((t) => t.deviceId === pc.id);
  const live = tasks.filter((t) => !TERMINAL_REMOTE_TASK.has(t.state));
  const now = live[0];
  const workingIn = new Set(live.map((t) => t.conversationId).filter(Boolean));
  const incomingFiles = (remote.snapshot.files ?? []).filter((f) => f.fromDeviceId === pc.id && f.status === 'ready').length;

  const stopAll = () =>
    Alert.alert('Stop all work on your PC?', 'Keo stops what it is doing and tells you what stopped. Anything already done (a sent email, a saved file) stays done.', [
      { text: 'Keep working', style: 'cancel' },
      { text: 'Stop all', style: 'destructive', onPress: () => void client.stopAll(pc.id).catch((e) => Alert.alert('Not sent', String(e?.message ?? e))) },
    ]);

  const status = !remote.connected
    ? (remote.error ?? 'Connecting to Keo Cloud…')
    : pc.online
      ? pc.busy
        ? 'Online · working'
        : 'Online · ready'
      : `Offline${pc.lastSeenAt ? ` · seen ${new Date(pc.lastSeenAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}`;

  return (
    <Screen title="My PC" right={<AccountButton />}>
      <ScrollView contentContainerStyle={{ gap: space.md, paddingBottom: space.xxl }}>
        <View style={styles.card}>
          <LinearGradient colors={['rgba(255,255,255,0.10)', 'rgba(255,255,255,0.025)']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
          <View style={styles.row}>
            <Dot tone={pc.online ? (pc.busy || live.length ? 'warn' : 'ok') : 'off'} />
            <Text style={[type.title, { flex: 1, fontSize: 18 }]} numberOfLines={1}>
              {pc.name}
            </Text>
            <Text style={[type.small, { fontSize: 12 }]}>{status}</Text>
          </View>
          <Text style={[type.small, { color: color.text2 }]} numberOfLines={2}>
            {now ? `${now.title}${now.stage ? ` · ${now.stage}` : ''}${now.latest ? ` — ${now.latest}` : ''}` : pc.online ? (pc.activity ?? 'Nothing running. Start a chat to give it work.') : 'Anything you send waits up to 24 hours for it.'}
          </Text>
          {now?.progress != null && (
            <View style={styles.bar}>
              <LinearGradient colors={['#b9bcc4', '#ffffff']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ width: `${Math.round(now.progress * 100)}%`, height: 6, borderRadius: 3 }} />
            </View>
          )}
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            <View style={{ flex: 1 }}>
              <Button label="New chat on PC" onPress={() => setOpenChat('new')} />
            </View>
            {(live.length > 0 || pc.busy) && <Button kind="ghost" danger label="Stop all" onPress={stopAll} />}
          </View>
        </View>

        <View style={{ flexDirection: 'row', gap: space.sm }}>
          <Tile icon="folder-open-outline" title="Files" note={incomingFiles ? `${incomingFiles} from your PC` : 'Send or get files'} onPress={() => setSheet('files')} />
          <Tile icon="pulse-outline" title="Activity" note={live.length ? `${live.length} running` : 'What Keo did'} onPress={() => setSheet('activity')} />
        </View>

        <View style={[styles.row, { marginTop: space.xs }]}>
          <Text style={[type.label, { flex: 1 }]}>PC CHATS</Text>
          {chats.length > 6 && (
            <Text accessibilityRole="button" onPress={() => setAllChats(true)} style={[type.small, { color: color.text2 }]}>
              See all {chats.length}
            </Text>
          )}
        </View>
        {chats.length === 0 ? (
          <Text style={type.small}>Chats from your PC show up here. Start one with “New chat on PC”.</Text>
        ) : (
          <View>
            {chats.slice(0, 6).map((c) => (
              <ChatRow key={c.id} item={c} working={workingIn.has(c.id)} onPress={() => setOpenChat(c.id)} />
            ))}
          </View>
        )}
      </ScrollView>

      <ChatList
        origin="pc"
        title="PC chats"
        visible={allChats}
        onClose={() => setAllChats(false)}
        onPick={(id) => {
          setAllChats(false);
          setOpenChat(id);
        }}
        onNew={() => {
          setAllChats(false);
          setOpenChat('new');
        }}
      />
      <Sheet visible={sheet === 'files'} title="Files" onClose={() => setSheet(null)}>
        <Files pcId={pc.id} pcName={pc.name} />
      </Sheet>
      <Sheet visible={sheet === 'activity'} title="Activity" onClose={() => setSheet(null)}>
        <Glass>
          <Text style={type.label}>WORKING ON</Text>
          {live.length ? live.map((t) => <TaskRow key={t.taskId} t={t} onCancel={() => void client.cancelTask(pc.id, t.taskId).catch((e) => Alert.alert('Not sent', String(e?.message ?? e)))} />) : <Text style={[type.small, { marginTop: space.sm }]}>Nothing right now.</Text>}
        </Glass>
        {tasks.some((t) => TERMINAL_REMOTE_TASK.has(t.state)) && (
          <Glass>
            <Text style={type.label}>RECENTLY</Text>
            {tasks
              .filter((t) => TERMINAL_REMOTE_TASK.has(t.state))
              .slice(0, 12)
              .map((t) => (
                <TaskRow key={t.taskId} t={t} />
              ))}
          </Glass>
        )}
      </Sheet>
    </Screen>
  );
}

function Tile({ icon, title, note, onPress }: { icon: keyof typeof Ionicons.glyphMap; title: string; note: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={({ pressed }) => [styles.tile, pressed && { backgroundColor: color.glass3 }]}>
      <Ionicons name={icon} size={22} color={color.text} />
      <Text style={[type.body, { fontFamily: font.medium }]}>{title}</Text>
      <Text style={[type.small, { fontSize: 12 }]} numberOfLines={1}>
        {note}
      </Text>
    </Pressable>
  );
}

function Sheet({ visible, title, onClose, children }: { visible: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
  const inset = useSafeAreaInsets();
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <View style={{ flex: 1, backgroundColor: color.bg, paddingTop: Platform.OS === 'android' ? inset.top + space.sm : space.lg, paddingHorizontal: space.lg }}>
        <View style={[styles.row, { marginBottom: space.md }]}>
          <Text style={[type.display, { flex: 1, fontSize: 26 }]}>{title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.round}>
            <Ionicons name="close" size={20} color={color.text} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ gap: space.md, paddingBottom: space.xxl }}>{children}</ScrollView>
      </View>
    </Modal>
  );
}

function TaskRow({ t, onCancel }: { t: RemoteTask; onCancel?: () => void }) {
  const state = t.state === 'completed' ? 'Done' : t.state === 'failed' ? 'Didn’t finish' : t.state === 'cancelled' ? 'Stopped' : t.state === 'waiting_approval' ? 'Waiting for your approval' : t.state === 'waiting_input' ? 'Waiting for you' : t.state === 'cancelling' ? 'Stopping…' : t.state === 'queued' ? 'Queued' : 'Working';
  return (
    <View style={styles.item}>
      <Text style={[type.body, { fontFamily: font.medium }]} numberOfLines={2}>
        {t.title}
      </Text>
      <Text style={type.small}>
        {state}
        {t.stage ? ` · ${t.stage}` : ''}
        {t.progress !== null ? ` · ${Math.round(t.progress * 100)}%` : ''}
      </Text>
      {(t.error || t.latest) && (
        <Text style={[type.small, { color: t.error ? color.bad : color.text3 }]} numberOfLines={3}>
          {t.error ?? t.latest}
        </Text>
      )}
      {onCancel && t.state !== 'cancelling' && (
        <Text onPress={onCancel} style={[type.small, { color: color.text, textDecorationLine: 'underline', marginTop: 2 }]}>
          Cancel
        </Text>
      )}
    </View>
  );
}

/** Files: send a photo, video or document to the PC; keep, save or share what the PC sent. */
function Files({ pcId, pcName }: { pcId: string; pcName: string }) {
  const { remote, client } = useKeo();
  const [sending, setSending] = useState<{ name: string; done: number; n: number; of: number } | null>(null);
  const [kept, setKept] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const files = (remote.snapshot.files ?? []).slice(0, 12);
  const incoming = (f: RemoteFile) => f.fromDeviceId === pcId;

  // Several files in one go (up to 10): each is sent in turn, one failure does not stop the rest.
  const send = async (pick: 'media' | 'document') => {
    let picked: Array<{ uri: string; name: string; mime: string }> = [];
    try {
      if (pick === 'media') {
        const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 1, allowsMultipleSelection: true, selectionLimit: 10, orderedSelection: true });
        picked = r.canceled ? [] : r.assets.map((a) => ({ uri: a.uri, name: a.fileName ?? (a.type === 'video' ? 'video.mp4' : 'photo.jpg'), mime: a.mimeType ?? (a.type === 'video' ? 'video/mp4' : 'image/jpeg') }));
      } else {
        const r = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true });
        picked = r.canceled ? [] : r.assets.map((a) => ({ uri: a.uri, name: a.name, mime: a.mimeType ?? 'application/octet-stream' }));
      }
    } catch (e) {
      Alert.alert('Not sent', e instanceof Error ? e.message : String(e));
      return;
    }
    picked = picked.slice(0, 10);
    if (!picked.length) return;
    const failed: string[] = [];
    for (const [i, file] of picked.entries()) {
      try {
        setSending({ name: file.name, done: 0, n: i + 1, of: picked.length });
        // Read from storage one piece at a time, so a long video does not fill the phone's memory.
        const src = piecesOfFile(file.uri);
        try {
          const pc = remote.snapshot.devices.find((d) => d.id === pcId);
          await client.sendFile(pcId, { name: file.name, mime: file.mime, size: src.size, read: src.read }, (done) => setSending({ name: file.name, done, n: i + 1, of: picked.length }), pc);
        } finally {
          src.close();
        }
      } catch (e) {
        failed.push(`${file.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setSending(null);
    if (failed.length) Alert.alert(failed.length === picked.length ? 'Not sent' : `${picked.length - failed.length} of ${picked.length} sent`, failed.join('\n'));
  };

  const keep = async (f: RemoteFile) => {
    setBusy(f.transferId);
    try {
      // Written to storage as it arrives (big videos never sit whole in memory); removed if it fails.
      const out = keepPieces(f.name);
      let uri: string;
      try {
        await client.downloadTo(f, out.write);
        uri = out.done();
      } catch (e) {
        out.discard();
        throw e;
      }
      setKept((k) => ({ ...k, [f.transferId]: uri }));
      await client.fileReceived(f.transferId, 'Saved on the phone.');
    } catch (e) {
      Alert.alert('Not saved', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Glass>
      <Text style={type.label}>FILES</Text>
      <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.sm }}>
        <View style={{ flex: 1 }}>
          <Button kind="ghost" label="Photo or video" disabled={!!sending} onPress={() => void send('media')} />
        </View>
        <View style={{ flex: 1 }}>
          <Button kind="ghost" label="Document" disabled={!!sending} onPress={() => void send('document')} />
        </View>
      </View>
      <Text style={[type.small, { marginTop: space.xs }]}>{sending ? `Sending ${sending.of > 1 ? `${sending.n} of ${sending.of}: ` : ''}“${sending.name}”… ${Math.round(sending.done * 100)}%` : `Pick one or several (up to 10). They go to ${pcName}’s Downloads\\Keo folder; up to 200 MB each.`}</Text>
      {files.map((f) => (
        <View key={f.transferId} style={styles.item}>
          <Text style={[type.body, { fontFamily: font.medium }]} numberOfLines={1}>
            {incoming(f) ? '↓ ' : '↑ '}
            {f.name}
          </Text>
          <Text style={type.small} numberOfLines={2}>
            {incoming(f)
              ? f.status === 'ready'
                ? kept[f.transferId]
                  ? 'Saved on the phone.'
                  : 'From your PC — ready to save.'
                : f.status === 'delivered'
                  ? (f.note ?? 'Saved.')
                  : f.status === 'expired'
                    ? 'Expired (not saved within 24 hours).'
                    : f.status === 'failed'
                      ? (f.note ?? 'Failed.')
                      : 'Your PC is sending it…'
              : f.status === 'uploading'
                ? 'Sending…'
                : f.status === 'ready'
                  ? 'Waiting for your PC to take it…'
                  : f.status === 'delivered'
                    ? (f.note ?? 'Your PC has it.')
                    : f.status === 'expired'
                      ? 'Expired: your PC did not take it within 24 hours.'
                      : (f.note ?? 'Failed.')}
          </Text>
          {incoming(f) && f.status === 'ready' && !kept[f.transferId] && <Button label="Save" busy={busy === f.transferId} onPress={() => void keep(f)} />}
          {kept[f.transferId] && (
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <Button label="To gallery" onPress={() => void saveToGallery(kept[f.transferId]!).then(() => Alert.alert('Saved to your gallery.')).catch((e) => Alert.alert('Not saved', String(e?.message ?? e)))} />
              </View>
              <View style={{ flex: 1 }}>
                <Button kind="ghost" label="Share" onPress={() => void share(kept[f.transferId]!).catch((e) => Alert.alert('Not shared', String(e?.message ?? e)))} />
              </View>
            </View>
          )}
        </View>
      ))}
    </Glass>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  item: { paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hair, gap: 2, marginTop: space.sm },
  card: { borderRadius: radius.lg, padding: space.lg, gap: space.md, overflow: 'hidden', borderWidth: 1, borderColor: color.hair2 },
  bar: { height: 6, borderRadius: 3, backgroundColor: color.hair },
  tile: { flex: 1, borderRadius: radius.md, padding: space.md, gap: 4, backgroundColor: color.glass2, borderWidth: 1, borderColor: color.hair },
  round: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: color.hair2, alignItems: 'center', justifyContent: 'center' },
});
