import { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { color } from './theme';

/**
 * Keo's opening: it takes over from the splash screen with the same face in the same place, so the
 * hand-over is invisible; then a soft glow comes up, Keo blinks, and the face shrinks away as the app
 * rises in behind it (about a second). `onDone` is called when the app should be fully shown.
 */
const FACE = 120;
const u = FACE / 1024; // the brand face is drawn on a 1024 grid (docs/brand/keo-icon.svg)

export function Intro({ onReveal, onDone }: { onReveal: () => void; onDone: () => void }) {
  const glow = useRef(new Animated.Value(0)).current;
  const lid = useRef(new Animated.Value(1)).current;
  const out = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const blink = Animated.sequence([
      Animated.timing(lid, { toValue: 0.12, duration: 90, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      Animated.timing(lid, { toValue: 1, duration: 120, easing: Easing.out(Easing.quad), useNativeDriver: true }),
    ]);
    const run = Animated.sequence([
      Animated.timing(glow, { toValue: 1, duration: 380, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      blink,
      Animated.delay(140),
    ]);
    run.start(() => {
      onReveal();
      Animated.timing(out, { toValue: 1, duration: 420, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }).start(() => onDone());
    });
    return () => run.stop();
  }, [glow, lid, out, onReveal, onDone]);

  const eye = (left: number) => ({ position: 'absolute' as const, left: left * u, top: 372 * u, width: 140 * u, height: 232 * u, borderRadius: 59 * u, backgroundColor: '#fff', transform: [{ scaleY: lid }] });
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.wrap, { opacity: out.interpolate({ inputRange: [0, 0.6, 1], outputRange: [1, 0.6, 0] }) }]}>
      <Animated.View style={[styles.halo, { opacity: glow.interpolate({ inputRange: [0, 1], outputRange: [0, 0.55] }), transform: [{ scale: glow.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }) }] }]} />
      <Animated.View
        style={{
          transform: [
            { scale: Animated.add(glow.interpolate({ inputRange: [0, 1], outputRange: [1, 1.05] }), out.interpolate({ inputRange: [0, 1], outputRange: [0, -0.7] })) },
            { translateY: out.interpolate({ inputRange: [0, 1], outputRange: [0, -40] }) },
          ],
        }}
      >
        <View style={styles.face}>
          <Animated.View style={eye(317)} />
          <Animated.View style={eye(566)} />
        </View>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { backgroundColor: color.bg, alignItems: 'center', justifyContent: 'center', zIndex: 10 },
  halo: { position: 'absolute', width: 300, height: 300, borderRadius: 150, backgroundColor: 'rgba(255,255,255,0.10)' },
  face: { width: FACE, height: FACE, borderRadius: 248 * u, backgroundColor: '#121219', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.10)' },
});
