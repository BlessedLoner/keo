import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import * as SplashScreen from 'expo-splash-screen';
import { Component, useState, type ErrorInfo, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { KEO_CLOUD } from '../../src/shared/cloud';
import { sendCrash, toCrash, type Crash } from './lib/crash';
import { color, space, type } from './theme';
import { Button, KeoFace } from './ui';

/**
 * When Keo itself fails on the phone: a plain screen instead of a blank one, and a report that is
 * sent only when the user presses Send.
 */

const KEY = 'keo.crash';
const about = () => ({ version: Constants.expoConfig?.version ?? '', platform: `${Platform.OS} ${String(Platform.Version)}` });

/** The Keo sign-in, for sending a report (set by KeoProvider). */
export const crashToken: { get: () => Promise<string | null> } = { get: async () => null };

/** Errors outside the screens close the app; they are noted, and offered as a report at the next start. */
export function watchCrashes(): void {
  type Handler = (e: unknown, fatal?: boolean) => void;
  const utils = (globalThis as { ErrorUtils?: { getGlobalHandler(): Handler; setGlobalHandler(h: Handler): void } }).ErrorUtils;
  if (!utils) return;
  const before = utils.getGlobalHandler();
  utils.setGlobalHandler((e, fatal) => {
    if (fatal && !__DEV__) {
      try {
        SecureStore.setItem(KEY, JSON.stringify(toCrash(e, about())));
      } catch {
        /* the report is lost; the app still closes normally */
      }
    }
    before(e, fatal);
  });
}

/** What closed Keo last time, once. */
export function takeLastCrash(): Crash | null {
  try {
    const c = JSON.parse(SecureStore.getItem(KEY) ?? 'null') as Crash | null;
    if (c) void SecureStore.deleteItemAsync(KEY).catch(() => undefined);
    return c?.message ? c : null;
  } catch {
    return null;
  }
}

export class KeoBoundary extends Component<{ children: ReactNode }, { crash: Crash | null }> {
  state: { crash: Crash | null } = { crash: null };
  static getDerivedStateFromError(e: unknown) {
    return { crash: toCrash(e, about()) };
  }
  componentDidCatch(e: unknown, info: ErrorInfo) {
    this.setState({ crash: toCrash(e, { ...about(), where: info.componentStack?.split('\n').slice(0, 6).join('\n') }) });
    void SplashScreen.hideAsync().catch(() => undefined);
  }
  render() {
    return this.state.crash ? <CrashScreen crash={this.state.crash} onContinue={() => this.setState({ crash: null })} /> : this.props.children;
  }
}

export function CrashScreen({ crash, before, onContinue }: { crash: Crash; before?: boolean; onContinue: () => void }) {
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      setSent(await sendCrash(crash, { fetch: (u, i) => fetch(u, i), gatewayUrl: KEO_CLOUD.gatewayUrl, token: crashToken.get }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={[StyleSheet.absoluteFill, styles.wrap]}>
      <KeoFace size={64} />
      <Text style={[type.title, { textAlign: 'center' }]}>{before ? 'Keo closed by itself last time' : 'Something went wrong in Keo'}</Text>
      <Text style={[type.body, { textAlign: 'center', color: color.text2 }]}>Your chats are safe. You can send us what went wrong so we can fix it: the error only, never your chats or files.</Text>
      <Text style={[type.small, styles.what]} numberOfLines={4}>
        {crash.message}
      </Text>
      {sent && <Text style={[type.small, { color: color.ok, textAlign: 'center' }]}>Sent, thank you. Report {sent}.</Text>}
      {error && <Text style={[type.small, { color: color.bad, textAlign: 'center' }]}>{error}</Text>}
      <View style={{ alignSelf: 'stretch', gap: space.md }}>
        <Button label={before ? 'Continue' : 'Try again'} onPress={onContinue} />
        {!sent && <Button kind="ghost" label="Send the report" busy={busy} onPress={() => void send()} />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { backgroundColor: color.bg, alignItems: 'center', justifyContent: 'center', gap: space.lg, paddingHorizontal: space.xl },
  what: { alignSelf: 'stretch', textAlign: 'center', color: color.text3 },
});
