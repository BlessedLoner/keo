import { BlurView } from 'expo-blur';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import type { ReactNode } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { chrome, color, font, radius, space, type } from './theme';

/** Keo's small building blocks: glass cards, chrome buttons, the Keo face, a screen frame. */

export function Screen({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  const inset = useSafeAreaInsets();
  return (
    <View style={[styles.screen, { paddingTop: inset.top + space.md }]}>
      <View style={styles.head}>
        <Text style={type.display}>{title}</Text>
        <View style={{ flex: 1 }} />
        {right}
      </View>
      {children}
    </View>
  );
}

export function Glass({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.glass, style]}>
      <BlurView intensity={30} tint="dark" style={StyleSheet.absoluteFill} />
      {children}
    </View>
  );
}

export function Button({ label, onPress, kind = 'chrome', busy, disabled, danger }: { label: string; onPress: () => void; kind?: 'chrome' | 'ghost'; busy?: boolean; disabled?: boolean; danger?: boolean }) {
  const off = disabled || busy;
  const press = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    onPress();
  };
  if (kind === 'ghost')
    return (
      <Pressable accessibilityRole="button" disabled={off} onPress={press} style={({ pressed }) => [styles.ghost, danger && { borderColor: 'rgba(255,107,107,0.45)' }, (pressed || off) && { opacity: 0.6 }]}>
        {busy ? <ActivityIndicator color={color.text} /> : <Text style={[styles.ghostText, danger && { color: color.bad }]}>{label}</Text>}
      </Pressable>
    );
  return (
    <Pressable accessibilityRole="button" disabled={off} onPress={press} style={({ pressed }) => [{ borderRadius: radius.pill, overflow: 'hidden' }, (pressed || off) && { opacity: 0.7 }]}>
      <LinearGradient colors={chrome} style={styles.chrome}>
        {busy ? <ActivityIndicator color={color.onChrome} /> : <Text style={styles.chromeText}>{label}</Text>}
      </LinearGradient>
    </Pressable>
  );
}

export function KeoFace({ size = 44 }: { size?: number }) {
  return <Image source={require('../assets/keo.png')} style={{ width: size, height: size, borderRadius: size * 0.28 }} accessibilityLabel="Keo" />;
}

export function Dot({ tone }: { tone: 'ok' | 'warn' | 'off' }) {
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone === 'ok' ? color.ok : tone === 'warn' ? color.warn : color.text3 }} />;
}

export function Empty({ title, body }: { title: string; body: string }) {
  return (
    <View style={{ alignItems: 'center', paddingVertical: space.xxl, gap: space.sm }}>
      <KeoFace size={52} />
      <Text style={[type.title, { textAlign: 'center' }]}>{title}</Text>
      <Text style={[type.small, { textAlign: 'center', maxWidth: 300 }]}>{body}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg, paddingHorizontal: space.lg },
  head: { flexDirection: 'row', alignItems: 'center', marginBottom: space.lg },
  glass: { backgroundColor: color.glass, borderColor: color.hair, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: space.lg, overflow: 'hidden' },
  chrome: { height: 48, paddingHorizontal: space.xl, alignItems: 'center', justifyContent: 'center' },
  chromeText: { fontFamily: font.semibold, fontSize: 15, color: color.onChrome },
  ghost: { height: 48, paddingHorizontal: space.xl, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill, borderWidth: 1, borderColor: color.hair2 },
  ghostText: { fontFamily: font.medium, fontSize: 15, color: color.text },
});
