import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useState } from 'react';
import { Alert, Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { AccountInfo } from '../lib/cloudTools';
import { REPLY_STYLES, type ReplyStyle } from '../lib/chatEngine';
import { useKeo } from '../keo';
import { color, font, radius, space, type } from '../theme';
import { Button } from '../ui';
import { DeleteAccount } from './DeleteAccount';

/**
 * The profile button (top right of every tab) and the profile: who is signed in, the plan and what is
 * left of it (Keo Cloud's own figures), what is connected, how Keo replies, devices, privacy, sign out.
 * Plans and top-ups are on heykeo.com (no buying inside the app in v1).
 */
export function AccountButton() {
  const { session, remote, auth, chat } = useKeo();
  const inset = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [info, setInfo] = useState<AccountInfo | null>(null);
  const [style, setStyle] = useState<ReplyStyle>('auto');
  const letter = (session?.email ?? '?').slice(0, 1).toUpperCase();

  useEffect(() => {
    if (!open || !chat) return;
    void chat.cloud.me().then(setInfo);
    void chat.store.getMeta('pref.replyStyle').then((v) => setStyle((REPLY_STYLES as readonly string[]).includes(v ?? '') ? (v as ReplyStyle) : 'auto'));
  }, [open, chat]);

  const pickStyle = (s: ReplyStyle) => {
    setStyle(s);
    void chat?.store.setMeta('pref.replyStyle', s);
  };
  const signOut = () =>
    Alert.alert('Sign out of Keo?', 'This phone stops getting your PC’s updates until you sign in again.', [
      { text: 'Stay signed in', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void auth.signOut().then(() => setOpen(false)) },
    ]);
  const pcs = remote.snapshot.devices.filter((d) => d.kind !== 'phone');
  const phones = remote.snapshot.devices.filter((d) => d.kind === 'phone');

  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel="Your profile" onPress={() => setOpen(true)} style={styles.avatar}>
        <Text style={styles.letter}>{letter}</Text>
      </Pressable>
      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)} presentationStyle="pageSheet">
        <View style={{ flex: 1, backgroundColor: color.bg }}>
          <ScrollView contentContainerStyle={{ gap: space.md, padding: space.lg, paddingTop: inset.top + space.lg, paddingBottom: space.xxl }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
              <View style={[styles.avatar, { width: 60, height: 60, borderRadius: 30 }]}>
                <Text style={[styles.letter, { fontSize: 24 }]}>{letter}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[type.title, { fontSize: 20 }]} numberOfLines={1}>
                  Your Keo
                </Text>
                <Text style={type.small} numberOfLines={1}>
                  {session?.email}
                </Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setOpen(false)} style={styles.round}>
                <Ionicons name="close" size={20} color={color.text} />
              </Pressable>
            </View>

            <View style={styles.plan}>
              <LinearGradient colors={['rgba(255,255,255,0.10)', 'rgba(255,255,255,0.025)']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Text style={[type.title, { flex: 1, fontSize: 17 }]}>{info ? `${info.plan} plan` : 'Your plan'}</Text>
                <Text accessibilityRole="link" onPress={() => void Linking.openURL('https://heykeo.com')} style={[type.small, { color: color.text2 }]}>
                  Manage on heykeo.com
                </Text>
              </View>
              {info ? (
                <>
                  <Text style={type.small}>
                    This month’s AI allowance · {info.monthUsed}% used{info.resetsAt ? ` · resets ${new Date(info.resetsAt).toLocaleDateString([], { day: 'numeric', month: 'short' })}` : ''}
                  </Text>
                  <View style={styles.bar}>
                    <LinearGradient colors={['#b9bcc4', '#ffffff']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ width: `${Math.max(2, info.monthUsed)}%`, height: 6, borderRadius: 3 }} />
                  </View>
                  <View style={{ flexDirection: 'row', gap: space.sm }}>
                    <Stat n={info.searchesLeft} label="web searches left today" />
                    <Stat n={info.picturesLeft} label="pictures left today" />
                    <Stat n={info.studioCredits} label="Studio credits a month" />
                  </View>
                </>
              ) : (
                <Text style={type.small}>Plan, allowance and credits are shared with your PC.</Text>
              )}
            </View>

            <Text style={[type.label, { marginTop: space.xs }]}>CONNECTED</Text>
            <View style={styles.group}>
              <Row icon="mail-outline" title="Email and calendar" note="Connect them in Keo on your PC (Settings → Email & calendar). Keo reads and drafts; it sends only with your OK." />
              <Row icon="chatbubbles-outline" title="WhatsApp and Telegram" note="Linked on your PC; Keo answers there with your rules." last />
            </View>

            <Text style={[type.label, { marginTop: space.xs }]}>HOW KEO REPLIES ON THE PHONE</Text>
            <View style={[styles.group, { flexDirection: 'row', padding: 4 }]}>
              {REPLY_STYLES.map((s) => (
                <Pressable key={s} accessibilityRole="button" accessibilityState={{ selected: style === s }} onPress={() => pickStyle(s)} style={[styles.seg, style === s && styles.segOn]}>
                  <Text style={[type.small, { fontFamily: font.medium, color: style === s ? color.onChrome : color.text2 }]}>{s === 'auto' ? 'Fits the question' : s === 'short' ? 'Short' : 'Detailed'}</Text>
                </Pressable>
              ))}
            </View>

            <Text style={[type.label, { marginTop: space.xs }]}>DEVICES</Text>
            <View style={styles.group}>
              {[...pcs, ...phones].map((d, i, all) => (
                <Row key={d.id} icon={d.kind === 'phone' ? 'phone-portrait-outline' : 'desktop-outline'} title={d.name} note={d.online ? 'Online' : 'Offline'} last={i === all.length - 1} />
              ))}
              {pcs.length + phones.length === 0 && <Row icon="desktop-outline" title="No devices yet" note="Turn on Keo Remote in Keo on your PC (Settings → Phone)." last />}
            </View>
            <Text style={type.small}>Remove a device in Keo on your PC (Settings → Phone).</Text>

            <Text style={[type.label, { marginTop: space.xs }]}>PRIVACY</Text>
            <View style={styles.group}>
              <Pressable accessibilityRole="link" onPress={() => void Linking.openURL('https://heykeo.com/privacy.html')}>
                <Row icon="shield-outline" title="Privacy policy" note="What Keo keeps and why." />
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => setDeleting(true)}>
                <Row icon="trash-outline" title="Delete my account" note="Your account, synced chats and published sites are erased for good." last />
              </Pressable>
            </View>

            <Button kind="ghost" danger label="Sign out" onPress={signOut} />
          </ScrollView>
        </View>
        {deleting && <DeleteAccount onClose={() => setDeleting(false)} />}
      </Modal>
    </>
  );
}

function Stat({ n, label }: { n: number | null; label: string }) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={[type.title, { fontSize: 18 }]}>{n ?? '—'}</Text>
      <Text style={[type.small, { fontSize: 11, lineHeight: 14 }]}>{label}</Text>
    </View>
  );
}

function Row({ icon, title, note, last }: { icon: keyof typeof Ionicons.glyphMap; title: string; note?: string; last?: boolean }) {
  return (
    <View style={[styles.row, !last && styles.rowLine]}>
      <Ionicons name={icon} size={20} color={color.text} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={type.body}>{title}</Text>
        {note ? <Text style={[type.small, { fontSize: 12 }]}>{note}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#e8e9ec', alignItems: 'center', justifyContent: 'center' },
  letter: { fontFamily: font.bold, fontSize: 16, color: color.onChrome },
  round: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: color.hair2, alignItems: 'center', justifyContent: 'center' },
  plan: { borderRadius: radius.lg, padding: space.lg, gap: space.sm, overflow: 'hidden', borderWidth: 1, borderColor: color.hair2 },
  bar: { height: 6, borderRadius: 3, backgroundColor: color.hair },
  group: { borderRadius: radius.md, borderWidth: 1, borderColor: color.hair, backgroundColor: color.glass },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, paddingHorizontal: space.md },
  rowLine: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.hair },
  seg: { flex: 1, height: 36, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: '#e8e9ec' },
});
