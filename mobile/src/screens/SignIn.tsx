import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeo } from '../keo';
import { AuthError } from '../lib/auth';
import { color, font, radius, space, type } from '../theme';
import { Button, KeoFace } from '../ui';

type Step = 'in' | 'up' | 'forgot' | 'confirm' | 'sent';

/** How often a new account is tried while its email waits to be confirmed. */
const CONFIRM_EVERY_MS = 15_000;

const WORDS: Record<Step, { title: string; body: string }> = {
  in: { title: 'Keo, in your pocket.', body: 'Sign in with the same Keo account as your PC.' },
  up: { title: 'Create your account', body: 'One Keo account for your phone and your PC.' },
  forgot: { title: 'Forgot your password?', body: 'Keo emails you a link to choose a new one.' },
  confirm: { title: 'Check your email', body: 'Open the link Keo sent you, then come back here. Keo signs you in by itself.' },
  sent: { title: 'Check your email', body: 'If this email has a Keo account, a link to choose a new password is on its way. Then come back and sign in.' },
};

/** Signing in (Google or email), creating an account, and choosing a new password. */
export function SignIn() {
  const { auth } = useKeo();
  const inset = useSafeAreaInsets();
  const [step, setStep] = useState<Step>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'google' | 'email' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const to = (s: Step) => {
    setStep(s);
    setError(null);
  };
  const run = async (what: 'google' | 'email', f: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await f();
    } catch (e) {
      // Signed up before but never confirmed: wait for that, rather than say no.
      if (e instanceof AuthError && e.kind === 'unconfirmed') return to('confirm');
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  // Google's sign-in comes back as a link: to the open app, or by starting it again.
  useEffect(() => {
    const finish = (url?: string | null) => {
      if (url) void run('google', () => auth.finishGoogle(url));
    };
    void Linking.getInitialURL().then(finish, () => undefined);
    const sub = Linking.addEventListener('url', (e) => finish(e.url));
    return () => sub.remove();
  }, [auth]);

  // A new account: signed in as soon as its email is confirmed (the password stays in memory only).
  const trying = useRef(false);
  const tryConfirmed = useCallback(async () => {
    if (trying.current) return;
    trying.current = true;
    try {
      await auth.signIn(email, password);
    } catch (e) {
      const wait = e instanceof AuthError && (e.kind === 'unconfirmed' || e.kind === 'slow_down' || e.status === 0);
      if (!wait) {
        setStep('in');
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      trying.current = false;
    }
  }, [auth, email, password]);
  useEffect(() => {
    if (step !== 'confirm') return;
    const timer = setInterval(() => void tryConfirmed(), CONFIRM_EVERY_MS);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void tryConfirmed();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [step, tryConfirmed]);

  const submit = () => {
    if (!email.trim()) return setError('Enter your email.');
    if (step === 'forgot') return void run('email', async () => (await auth.resetPassword(email), to('sent')));
    if (!password) return setError('Enter your password.');
    if (step === 'in') return void run('email', () => auth.signIn(email, password));
    if (password.length < 8) return setError('Choose a password of at least 8 characters.');
    void run('email', async () => {
      if ((await auth.signUp(email, password)).needsConfirmation) to('confirm');
    });
  };

  const form = step === 'in' || step === 'up' || step === 'forgot';
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, backgroundColor: color.bg }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.wrap, { paddingTop: inset.top + 56, paddingBottom: inset.bottom + space.xl }]}>
        <View style={{ alignItems: 'center', gap: space.md }}>
          <KeoFace size={72} />
          <Text style={[type.display, { textAlign: 'center' }]}>{WORDS[step].title}</Text>
          <Text style={[type.small, { textAlign: 'center', maxWidth: 300 }]}>{WORDS[step].body}</Text>
          {(step === 'confirm' || step === 'sent') && <Text style={[type.body, { fontFamily: font.medium }]}>{email.trim()}</Text>}
        </View>

        <View style={{ gap: space.md, marginTop: space.xxl }}>
          {(step === 'in' || step === 'up') && (
            <>
              <Pressable accessibilityRole="button" disabled={!!busy} onPress={() => void run('google', () => auth.startGoogle())} style={({ pressed }) => [styles.google, (pressed || !!busy) && { opacity: 0.6 }]}>
                <Ionicons name="logo-google" size={18} color={color.text} />
                <Text style={styles.googleText}>Continue with Google</Text>
              </Pressable>
              <View style={styles.or}>
                <View style={styles.line} />
                <Text style={type.small}>or with your email</Text>
                <View style={styles.line} />
              </View>
            </>
          )}
          {form && <TextInput style={styles.input} placeholder="Email" accessibilityLabel="Email" placeholderTextColor={color.text3} autoCapitalize="none" autoCorrect={false} autoComplete="email" keyboardType="email-address" textContentType="emailAddress" value={email} onChangeText={setEmail} />}
          {(step === 'in' || step === 'up') && (
            <TextInput style={styles.input} placeholder={step === 'up' ? 'Choose a password (8 or more characters)' : 'Password'} accessibilityLabel="Password" placeholderTextColor={color.text3} secureTextEntry autoCapitalize="none" autoComplete={step === 'up' ? 'new-password' : 'current-password'} textContentType={step === 'up' ? 'newPassword' : 'password'} value={password} onChangeText={setPassword} onSubmitEditing={submit} />
          )}
          {error && <Text style={[type.small, { color: color.bad }]}>{error}</Text>}
          {form && <Button label={step === 'in' ? 'Sign in' : step === 'up' ? 'Create account' : 'Email me a link'} busy={busy === 'email'} disabled={!!busy} onPress={submit} />}
          {step === 'confirm' && <Button label="I opened the link" busy={busy === 'email'} onPress={() => void run('email', async () => {
            await auth.signIn(email, password).catch((e: unknown) => {
              throw e instanceof AuthError && e.kind === 'unconfirmed' ? new Error('Your email is not confirmed yet. Open the link in it first (look in spam too).') : e;
            });
          })} />}
          {step === 'in' && <Link label="Forgot password?" onPress={() => to('forgot')} />}
          {step === 'up' && (
            <Text style={[type.small, { textAlign: 'center' }]}>
              By creating an account you agree to Keo’s{' '}
              <Text style={styles.link} onPress={() => void Linking.openURL('https://cloud.heykeo.com/terms')}>
                Terms
              </Text>{' '}
              and{' '}
              <Text style={styles.link} onPress={() => void Linking.openURL('https://cloud.heykeo.com/privacy')}>
                Privacy Policy
              </Text>
              .
            </Text>
          )}
        </View>
        <View style={{ flex: 1, minHeight: space.xl }} />
        {step === 'in' ? <Link label="New to Keo? Create an account" onPress={() => to('up')} /> : <Link label={step === 'up' ? 'I already have an account' : 'Back to sign in'} onPress={() => to('in')} />}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Link({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} hitSlop={10} style={{ alignSelf: 'center', padding: space.sm }}>
      <Text style={[type.small, styles.link]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { flexGrow: 1, paddingHorizontal: space.xl },
  input: { height: 52, borderRadius: radius.md, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass, color: color.text, paddingHorizontal: space.lg, fontFamily: font.regular, fontSize: 16 },
  google: { height: 50, borderRadius: radius.pill, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass2, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  googleText: { fontFamily: font.semibold, fontSize: 15, color: color.text },
  or: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  line: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: color.hair2 },
  link: { color: color.text, fontFamily: font.medium },
});
