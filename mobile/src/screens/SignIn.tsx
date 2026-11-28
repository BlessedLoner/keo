import { useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeo } from '../keo';
import { color, font, radius, space, type } from '../theme';
import { Button, KeoFace } from '../ui';

/** Signing in with the same Keo account as the PC. */
export function SignIn() {
  const { auth } = useKeo();
  const inset = useSafeAreaInsets();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    if (!email.trim() || !password) return setError('Enter your email and password.');
    setBusy(true);
    setError(null);
    try {
      await auth.signIn(email, password);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.wrap, { paddingTop: inset.top + 60, paddingBottom: inset.bottom + space.xl }]}>
      <View style={{ alignItems: 'center', gap: space.md }}>
        <KeoFace size={72} />
        <Text style={[type.display, { textAlign: 'center' }]}>Keo, in your pocket.</Text>
        <Text style={[type.small, { textAlign: 'center', maxWidth: 300 }]}>Sign in with the same Keo account as your PC.</Text>
      </View>
      <View style={{ gap: space.md, marginTop: space.xxl }}>
        <TextInput style={styles.input} placeholder="Email" placeholderTextColor={color.text3} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="emailAddress" value={email} onChangeText={setEmail} />
        <TextInput style={styles.input} placeholder="Password" placeholderTextColor={color.text3} secureTextEntry autoComplete="current-password" textContentType="password" value={password} onChangeText={setPassword} onSubmitEditing={() => void go()} />
        {error && <Text style={[type.small, { color: color.bad }]}>{error}</Text>}
        <Button label="Sign in" busy={busy} onPress={() => void go()} />
      </View>
      <View style={{ flex: 1 }} />
      <Pressable onPress={() => void Linking.openURL('https://heykeo.com')}>
        <Text style={[type.small, { textAlign: 'center' }]}>No account yet? Create one in Keo on your PC, or at heykeo.com.</Text>
      </Pressable>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: color.bg, paddingHorizontal: space.xl },
  input: { height: 52, borderRadius: radius.md, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass, color: color.text, paddingHorizontal: space.lg, fontFamily: font.regular, fontSize: 16 },
});
