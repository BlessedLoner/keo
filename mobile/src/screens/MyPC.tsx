import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import type { RemoteFile } from '../../../src/shared/remoteProtocol';
import { bytesOfFile, keepBytes, saveToGallery, share } from '../media';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { TERMINAL_REMOTE_TASK, type RemoteTask } from '../../../src/shared/remoteProtocol';
import { primaryPc } from '../lib/remoteState';
import { useKeo } from '../keo';
import { color, font, radius, space, type } from '../theme';
import { Button, Dot, Empty, Glass, Screen } from '../ui';
import { AccountButton } from './Account';

/**
 * My PC (Keo Remote): whether the PC is online and what its Keo is really doing, tasks with their
 * real stage and latest step, instructions and their answers, and Stop all work.
 */
export function MyPC() {
  const { remote, client } = useKeo();
  const pc = primaryPc(remote.snapshot);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  if (!pc)
    return (
      <Screen title="My PC" right={<AccountButton />}>
        <Empty title="No PC connected yet" body="On your PC, open Keo → Settings → Phone (Keo Remote) and turn on “Let my phone reach this PC’s Keo”. It shows up here." />
      </Screen>
    );

  const tasks = remote.snapshot.tasks.filter((t) => t.deviceId === pc.id);
  const live = tasks.filter((t) => !TERMINAL_REMOTE_TASK.has(t.state));
  const done = tasks.filter((t) => TERMINAL_REMOTE_TASK.has(t.state)).slice(0, 8);
  const answers = remote.snapshot.commands.filter((c) => c.targetDeviceId === pc.id).slice(0, 6);

  const ask = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await client.ask(pc.id, text.trim());
      setText('');
    } catch (e) {
      Alert.alert('Not sent', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const stopAll = () =>
    Alert.alert('Stop all work on your PC?', 'Keo stops what it is doing and tells you what stopped. Anything already done (a sent email, a saved file) stays done.', [
      { text: 'Keep working', style: 'cancel' },
      { text: 'Stop all', style: 'destructive', onPress: () => void client.stopAll(pc.id).catch((e) => Alert.alert('Not sent', String(e?.message ?? e))) },
    ]);

  return (
    <Screen title="My PC" right={<AccountButton />}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }} keyboardVerticalOffset={90}>
        <ScrollView contentContainerStyle={{ gap: space.md, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
          <Glass>
            <View style={styles.row}>
              <Dot tone={pc.online ? (pc.busy ? 'warn' : 'ok') : 'off'} />
              <Text style={type.title}>{pc.name}</Text>
            </View>
            <Text style={[type.small, { marginTop: space.xs }]}>
              {!remote.connected ? (remote.error ?? 'Connecting to Keo Cloud…') : pc.online ? (pc.activity ?? 'Online and idle.') : `Offline${pc.lastSeenAt ? ` · last seen ${new Date(pc.lastSeenAt).toLocaleString()}` : ''}. Instructions wait up to 24 hours for it.`}
            </Text>
          </Glass>

          <Glass>
            <Text style={type.label}>ASK YOUR PC’S KEO</Text>
            <TextInput style={styles.input} placeholder="How is the website going?" placeholderTextColor={color.text3} value={text} onChangeText={setText} multiline maxLength={4000} />
            <Button label="Send" busy={busy} disabled={!text.trim()} onPress={() => void ask()} />
          </Glass>

          {answers.length > 0 && (
            <Glass>
              <Text style={type.label}>ANSWERS</Text>
              {answers.map((c) => (
                <View key={c.commandId} style={styles.item}>
                  <Text style={[type.body, { fontFamily: font.medium }]}>{c.kind === 'ask' ? c.text : c.kind === 'stop_all' ? 'Stop all work' : 'Cancel a task'}</Text>
                  <Text style={type.small}>{c.result ?? statusWords(c.status)}</Text>
                </View>
              ))}
            </Glass>
          )}

          <Glass>
            <Text style={type.label}>WORKING ON</Text>
            {live.length ? live.map((t) => <TaskRow key={t.taskId} t={t} onCancel={() => void client.cancelTask(pc.id, t.taskId).catch((e) => Alert.alert('Not sent', String(e?.message ?? e)))} />) : <Text style={[type.small, { marginTop: space.sm }]}>Nothing right now.</Text>}
          </Glass>

          {done.length > 0 && (
            <Glass>
              <Text style={type.label}>RECENTLY</Text>
              {done.map((t) => (
                <TaskRow key={t.taskId} t={t} />
              ))}
            </Glass>
          )}

          <Files pcId={pc.id} pcName={pc.name} />

          <Button kind="ghost" danger label="Stop all work" onPress={stopAll} disabled={!pc.online && live.length === 0} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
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
  const [sending, setSending] = useState<{ name: string; done: number } | null>(null);
  const [kept, setKept] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const files = (remote.snapshot.files ?? []).slice(0, 12);
  const incoming = (f: RemoteFile) => f.fromDeviceId === pcId;

  const send = async (pick: 'media' | 'document') => {
    try {
      let file: { uri: string; name: string; mime: string } | null = null;
      if (pick === 'media') {
        const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 1 });
        const a = r.canceled ? null : r.assets[0];
        if (a) file = { uri: a.uri, name: a.fileName ?? (a.type === 'video' ? 'video.mp4' : 'photo.jpg'), mime: a.mimeType ?? (a.type === 'video' ? 'video/mp4' : 'image/jpeg') };
      } else {
        const r = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
        const a = r.canceled ? null : r.assets[0];
        if (a) file = { uri: a.uri, name: a.name, mime: a.mimeType ?? 'application/octet-stream' };
      }
      if (!file) return;
      setSending({ name: file.name, done: 0 });
      const bytes = await bytesOfFile(file.uri);
      await client.sendFile(pcId, { name: file.name, mime: file.mime, bytes }, (done) => setSending({ name: file!.name, done }));
    } catch (e) {
      Alert.alert('Not sent', e instanceof Error ? e.message : String(e));
    } finally {
      setSending(null);
    }
  };

  const keep = async (f: RemoteFile) => {
    setBusy(f.transferId);
    try {
      const bytes = await client.downloadFile(f);
      const uri = await keepBytes(f.name, bytes);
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
      <Text style={[type.small, { marginTop: space.xs }]}>{sending ? `Sending “${sending.name}”… ${Math.round(sending.done * 100)}%` : `Goes to ${pcName}’s Downloads\\Keo folder. Up to 25 MB.`}</Text>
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

const statusWords = (s: string) => (s === 'queued' ? 'Waiting for your PC to come online…' : s === 'delivered' ? 'Sent to your PC…' : s === 'accepted' ? 'Your PC is on it…' : s === 'expired' ? 'Expired: your PC was offline.' : s);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  item: { paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hair, gap: 2, marginTop: space.sm },
  input: { minHeight: 56, maxHeight: 140, borderRadius: radius.sm, borderWidth: 1, borderColor: color.hair2, color: color.text, padding: space.md, marginVertical: space.md, fontFamily: font.regular, fontSize: 15, textAlignVertical: 'top' },
});
