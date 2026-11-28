import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Alert, Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useKeo } from '../keo';
import { color, font, radius, space, type } from '../theme';
import { Button, Glass } from '../ui';

/**
 * The account button (top right of every tab) and its sheet: who is signed in, the account's PCs and
 * phones, sign out. Plans and top-ups are on heykeo.com (no buying inside the app in v1).
 */
export function AccountButton() {
  const { session, remote, auth } = useKeo();
  const [open, setOpen] = useState(false);
  const letter = (session?.email ?? '?').slice(0, 1).toUpperCase();
  const signOut = () =>
    Alert.alert('Sign out of Keo?', 'This phone stops getting your PC’s updates until you sign in again.', [
      { text: 'Stay signed in', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void auth.signOut().then(() => setOpen(false)) },
    ]);
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel="Your Keo account" onPress={() => setOpen(true)} style={styles.avatar}>
        <Text style={styles.letter}>{letter}</Text>
      </Pressable>
      <Modal visible={open} animationType="slide" transparent onRequestClose={() => setOpen(false)}>
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <ScrollView contentContainerStyle={{ gap: space.md }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
                <View style={[styles.avatar, { width: 52, height: 52 }]}>
                  <Text style={[styles.letter, { fontSize: 22 }]}>{letter}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={type.title}>Your Keo account</Text>
                  <Text style={type.small}>{session?.email}</Text>
                </View>
                <Pressable accessibilityLabel="Close" onPress={() => setOpen(false)} hitSlop={12}>
                  <Ionicons name="close" size={24} color={color.text2} />
                </Pressable>
              </View>
              <Glass>
                <Text style={type.label}>PLAN AND CREDITS</Text>
                <Text style={[type.small, { marginTop: space.xs }]}>Your plan and credits are shared with your PC. Change your plan or top up at heykeo.com.</Text>
                <View style={{ marginTop: space.md }}>
                  <Button kind="ghost" label="Open heykeo.com" onPress={() => void Linking.openURL('https://heykeo.com')} />
                </View>
              </Glass>
              <Glass>
                <Text style={type.label}>YOUR DEVICES</Text>
                {remote.snapshot.devices.map((d) => (
                  <View key={d.id} style={styles.item}>
                    <Ionicons name={d.kind === 'phone' ? 'phone-portrait-outline' : 'desktop-outline'} size={18} color={color.text2} />
                    <Text style={[type.body, { flex: 1 }]}>{d.name}</Text>
                    <Text style={type.small}>{d.online ? 'online' : 'offline'}</Text>
                  </View>
                ))}
                <Text style={[type.small, { marginTop: space.sm }]}>Remove a device in Keo on your PC (Settings → Phone).</Text>
              </Glass>
              <Button kind="ghost" danger label="Sign out" onPress={signOut} />
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  avatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#e8e9ec', alignItems: 'center', justifyContent: 'center' },
  letter: { fontFamily: font.bold, fontSize: 16, color: color.onChrome },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '90%', backgroundColor: '#0d0d10', borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hair2, padding: space.xl },
  item: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hair, marginTop: space.sm },
});
