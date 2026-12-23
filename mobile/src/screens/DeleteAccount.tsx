import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeo } from '../keo';
import { color, font, radius, space, type } from '../theme';
import { Button } from '../ui';

/** Deleting the Keo account: what goes, what stays, and the word DELETE typed by the user. */
export function DeleteAccount({ onClose }: { onClose: () => void }) {
  const { session, deleteAccount } = useKeo();
  const inset = useSafeAreaInsets();
  const [word, setWord] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      // On success the app is signed out, and this screen goes with it.
      await deleteAccount();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Modal visible animationType="slide" onRequestClose={() => {
      if (!busy) onClose();
    }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, backgroundColor: color.bg }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: space.lg, padding: space.xl, paddingTop: inset.top + space.xl, paddingBottom: inset.bottom + space.xl }}>
          <Text style={type.display}>Delete your account?</Text>
          <Text style={type.body}>This deletes {session?.email} for good. It cannot be undone.</Text>
          <Points title="What is deleted" items={['Your Keo account and sign-in, on every device', 'Your plan, AI allowance and unused Studio credits; a paid plan stops renewing first', 'Chats synced through Keo Cloud, and the chats and creations kept in this app', 'Sites you published with Keo, and what you shared to the Keo library']} />
          <Points title="What stays" items={['Chats, projects and files saved on your PC', 'Pictures and videos you saved to your gallery', 'Payment records the law requires us to keep', 'A scrambled code of your email, so free credits are given once per person']} />
          <View style={{ gap: space.sm }}>
            <Text style={type.small}>Type DELETE to confirm.</Text>
            <TextInput style={styles.input} value={word} onChangeText={setWord} editable={!busy} autoCapitalize="characters" autoCorrect={false} placeholder="DELETE" placeholderTextColor={color.text3} accessibilityLabel="Type DELETE to confirm" />
          </View>
          {error && <Text style={[type.small, { color: color.bad }]}>{error}</Text>}
          <Button kind="ghost" danger label="Delete my account" busy={busy} disabled={word.trim().toUpperCase() !== 'DELETE'} onPress={() => void go()} />
          <Button label="Keep my account" disabled={busy} onPress={onClose} />
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Points({ title, items }: { title: string; items: string[] }) {
  return (
    <View style={{ gap: space.sm }}>
      <Text style={[type.body, { fontFamily: font.semibold }]}>{title}</Text>
      {items.map((t) => (
        <View key={t} style={{ flexDirection: 'row', gap: space.sm }}>
          <Text style={type.small}>•</Text>
          <Text style={[type.small, { flex: 1 }]}>{t}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  input: { height: 52, borderRadius: radius.md, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass, color: color.text, paddingHorizontal: space.lg, fontFamily: font.medium, fontSize: 16, letterSpacing: 2 },
});
