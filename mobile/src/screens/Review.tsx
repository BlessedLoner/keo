import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { RemoteApproval } from '../../../src/shared/remoteProtocol';
import { color, font, radius, space, type } from '../theme';
import { Button } from '../ui';

/** The page the action is on (a helper's filled-in form), as the PC sees it now. Tap to see it bigger. */
function PagePicture({ uri }: { uri: string }) {
  const [ratio, setRatio] = useState(16 / 10);
  const [big, setBig] = useState(false);
  return (
    <>
      <Pressable accessibilityRole="imagebutton" accessibilityLabel="The page on your PC. Tap to see it bigger." onPress={() => setBig(true)} style={{ gap: 4 }}>
        <Image source={{ uri }} style={[styles.picture, { aspectRatio: ratio }]} resizeMode="contain" onLoad={(e) => e.nativeEvent.source.width > 0 && setRatio(e.nativeEvent.source.width / e.nativeEvent.source.height)} />
        <Text style={[type.small, { color: color.text3 }]}>The page on your PC, as it will be sent. Tap to see it bigger.</Text>
      </Pressable>
      {big && (
        <Modal animationType="fade" transparent onRequestClose={() => setBig(false)}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close the picture" style={styles.bigBackdrop} onPress={() => setBig(false)}>
            <ScrollView maximumZoomScale={4} minimumZoomScale={1} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
              <Image source={{ uri }} style={{ width: '100%', aspectRatio: ratio }} resizeMode="contain" />
            </ScrollView>
          </Pressable>
        </Modal>
      )}
    </>
  );
}

/** One approval: exactly what would happen on the PC. Approving needs the PIN (Needs you, and on a call). */
export function Review({ a, pinSet, onClose, decide }: { a: RemoteApproval; pinSet: boolean; onClose: () => void; decide: (d: 'approve' | 'deny', pin?: string) => Promise<void> }) {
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
            {a.picture ? <PagePicture uri={a.picture} /> : null}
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
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '88%', backgroundColor: '#0d0d10', borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hair2, padding: space.xl },
  picture: { width: '100%', borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hair2, backgroundColor: '#fff' },
  bigBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', padding: space.sm },
  details: { backgroundColor: color.glass2, borderRadius: radius.sm, padding: space.md, marginVertical: space.xs },
  pin: { height: 52, borderRadius: radius.md, borderWidth: 1, borderColor: color.hair2, color: color.text, paddingHorizontal: space.lg, fontFamily: font.semibold, fontSize: 20, letterSpacing: 6, marginTop: space.sm },
});
