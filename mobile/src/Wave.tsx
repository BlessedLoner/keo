import { useEffect, useRef } from 'react';
import { Animated, Easing, View, type StyleProp, type ViewStyle } from 'react-native';
import type { Rgb } from '../../src/shared/voices';
import { NativeWave, type WaveMood } from '../modules/keo-call';

export type { WaveMood };

/**
 * The call's wave, in the colours of Keo's voice. Android draws it itself (modules/keo-call), moving
 * with the real sound; `level` is for sound played outside a call (hearing a voice before choosing it).
 */
export function Wave({ mood, colors, level = 0, style }: { mood: WaveMood; colors: readonly Rgb[]; level?: number; style?: StyleProp<ViewStyle> }) {
  if (NativeWave) return <NativeWave mood={mood} colors={colors.map(([r, g, b]) => (r << 16) | (g << 8) | b)} level={level} style={style} accessible={false} />;
  return <Bars mood={mood} colors={colors} level={level} style={style} />;
}

/** Where the native wave is not built in: coloured bars that move with the sound. */
function Bars({ mood, colors, level, style }: { mood: WaveMood; colors: readonly Rgb[]; level: number; style?: StyleProp<ViewStyle> }) {
  const beat = useRef(new Animated.Value(0)).current;
  const loud = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(beat, { toValue: 1, duration: 1600, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [beat]);
  const height = mood === 'muted' ? 0.05 : mood === 'speaking' ? 0.45 + level * 0.55 : mood === 'listening' ? 0.2 + level * 0.8 : 0.25;
  useEffect(() => {
    Animated.timing(loud, { toValue: height, duration: 120, useNativeDriver: true }).start();
  }, [height, loud]);
  const n = 21;
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }, style]}>
      {Array.from({ length: n }, (_, i) => {
        const c = colors[Math.floor((i / n) * colors.length)]!;
        const edge = Math.sin((Math.PI * (i + 1)) / (n + 1));
        const at = (k: number) => 0.35 + 0.65 * Math.abs(Math.sin(k * Math.PI + i * 0.7));
        return <Animated.View key={i} style={{ width: 6, height: 160 * edge, borderRadius: 3, backgroundColor: `rgb(${c.join(',')})`, transform: [{ scaleY: Animated.multiply(loud, beat.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: [0, 0.25, 0.5, 0.75, 1].map(at) })) }] }} />;
      })}
    </View>
  );
}
