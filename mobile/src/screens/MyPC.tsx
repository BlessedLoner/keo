import { useState } from 'react';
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

const statusWords = (s: string) => (s === 'queued' ? 'Waiting for your PC to come online…' : s === 'delivered' ? 'Sent to your PC…' : s === 'accepted' ? 'Your PC is on it…' : s === 'expired' ? 'Expired: your PC was offline.' : s);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  item: { paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hair, gap: 2, marginTop: space.sm },
  input: { minHeight: 56, maxHeight: 140, borderRadius: radius.sm, borderWidth: 1, borderColor: color.hair2, color: color.text, padding: space.md, marginVertical: space.md, fontFamily: font.regular, fontSize: 15, textAlignVertical: 'top' },
});
