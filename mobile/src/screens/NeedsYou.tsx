import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Alert, Modal, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { RemoteApproval } from '../../../src/shared/remoteProtocol';
import { pendingApprovals } from '../lib/remoteState';
import { useKeo } from '../keo';
import { color, font, radius, space, type } from '../theme';
import { Button, Empty, Glass, Screen } from '../ui';
import { AccountButton } from './Account';

/**
 * Needs you: approvals waiting for the user (the exact action, its content and consequences;
 * approving needs the PIN set on the PC), then what Keo did, declined, or could not do.
 */
export function NeedsYou() {
  const { remote, client } = useKeo();
  const waiting = pendingApprovals(remote.snapshot);
  const [open, setOpen] = useState<RemoteApproval | null>(null);
  const history = remote.snapshot.activity.slice(0, 40);

  return (
    <Screen title="Needs you" right={<AccountButton />}>
      <ScrollView contentContainerStyle={{ gap: space.md, paddingBottom: space.xxl }}>
        {waiting.length === 0 && history.length === 0 && <Empty title="All clear" body="When Keo on your PC wants to send, buy or delete something, it asks here first." />}
        {waiting.map((a) => (
          <Glass key={a.approvalId} style={{ borderColor: color.hair2 }}>
            <Text style={type.label}>WAITING FOR YOU</Text>
            <Text style={[type.title, { marginTop: space.xs }]}>{a.action}</Text>
            {a.target && <Text style={type.small}>To: {a.target}</Text>}
            <Text style={[type.small, { color: color.text3, marginTop: space.xs }]}>Expires {new Date(a.expiresAt).toLocaleTimeString()}</Text>
            <View style={{ marginTop: space.md }}>
              <Button label="Review" onPress={() => setOpen(a)} />
            </View>
          </Glass>
        ))}
        {history.length > 0 && (
          <Glass>
            <Text style={type.label}>ACTIVITY</Text>
            {history.map((h) => (
              <View key={h.id} style={styles.item}>
                <Text style={[type.body, { fontFamily: font.medium }]} numberOfLines={2}>
                  {h.title}
                </Text>
                {h.detail ? (
                  <Text style={type.small} numberOfLines={3}>
                    {h.detail}
                  </Text>
                ) : null}
                <Text style={[type.small, { color: color.text3 }]}>{new Date(h.at).toLocaleString()}</Text>
              </View>
            ))}
          </Glass>
        )}
      </ScrollView>
      {open && <Review a={open} pinSet={remote.snapshot.pinSet} onClose={() => setOpen(null)} decide={(d, pin) => client.decide(open.approvalId, open.inputHash, d, pin)} />}
    </Screen>
  );
}

function Review({ a, pinSet, onClose, decide }: { a: RemoteApproval; pinSet: boolean; onClose: () => void; decide: (d: 'approve' | 'deny', pin?: string) => Promise<void> }) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (d: 'approve' | 'deny') => {
    if (d === 'approve' && !/^\d{4,8}$/.test(pin)) return setError('Enter your approval PIN.');
    setBusy(d);
    setError(null);
    try {
      await decide(d, pin);
      void Haptics.notificationAsync(d === 'approve' ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <ScrollView contentContainerStyle={{ gap: space.sm }}>
            <Text style={type.label}>KEO WANTS TO</Text>
            <Text style={type.title}>{a.action}</Text>
            {a.target && <Text style={type.small}>To: {a.target}</Text>}
            {a.reason && <Text style={[type.small, { color: color.warn }]}>{a.reason}</Text>}
            {a.details ? (
              <View style={styles.details}>
                <Text style={[type.small, { color: color.text, fontFamily: font.regular }]}>{a.details}</Text>
              </View>
            ) : null}
            {a.consequences.map((c) => (
              <Text key={c} style={type.small}>
                • {c}
              </Text>
            ))}
            {pinSet ? (
              <TextInput style={styles.pin} placeholder="Approval PIN" placeholderTextColor={color.text3} keyboardType="number-pad" secureTextEntry maxLength={8} value={pin} onChangeText={(v) => setPin(v.replace(/\D/g, ''))} />
            ) : (
              <Text style={[type.small, { color: color.warn }]}>Set an approval PIN on your PC first (Keo → Settings → Phone). Until then you can only decline here.</Text>
            )}
            {error && <Text style={[type.small, { color: color.bad }]}>{error}</Text>}
            <View style={{ gap: space.sm, marginTop: space.sm }}>
              {pinSet && <Button label="Approve" busy={busy === 'approve'} disabled={!!busy} onPress={() => void go('approve')} />}
              <Button kind="ghost" label="Decline" busy={busy === 'deny'} disabled={!!busy} onPress={() => void go('deny')} />
              <Button kind="ghost" label="Not now" disabled={!!busy} onPress={onClose} />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  item: { paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hair, gap: 2, marginTop: space.sm },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '88%', backgroundColor: '#0d0d10', borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hair2, padding: space.xl },
  details: { backgroundColor: color.glass2, borderRadius: radius.sm, padding: space.md, marginVertical: space.xs },
  pin: { height: 52, borderRadius: radius.md, borderWidth: 1, borderColor: color.hair2, color: color.text, paddingHorizontal: space.lg, fontFamily: font.semibold, fontSize: 20, letterSpacing: 6, marginTop: space.sm },
});
