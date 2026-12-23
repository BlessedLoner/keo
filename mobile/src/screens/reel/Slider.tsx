import { useMemo, useRef, useState } from 'react';
import { PanResponder, StyleSheet, View } from 'react-native';
import { color } from '../../theme';

const KNOB = 26;

/** One or two handles on a line. The nearest handle follows the finger; `onDone` when it lifts. */
export function Track({ min, max, values, onChange, onDone, label }: { min: number; max: number; values: number[]; onChange: (index: number, value: number) => void; onDone?: () => void; label: string }) {
  const [width, setWidth] = useState(0);
  const now = useRef({ min, max, values, onChange, onDone, width });
  now.current = { min, max, values, onChange, onDone, width };
  const grip = useRef({ index: 0, start: 0 });
  const pan = useMemo(() => {
    const px = (v: number) => {
      const { min: a, max: b, width: w } = now.current;
      return b > a ? ((v - a) / (b - a)) * (w - KNOB) + KNOB / 2 : KNOB / 2;
    };
    const move = (x: number) => {
      const { min: a, max: b, width: w } = now.current;
      if (w <= KNOB) return;
      now.current.onChange(grip.current.index, Math.min(b, Math.max(a, a + ((x - KNOB / 2) / (w - KNOB)) * (b - a))));
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        const x = e.nativeEvent.locationX;
        const d = now.current.values.map((v) => Math.abs(px(v) - x));
        grip.current = { index: d.length > 1 && d[1]! < d[0]! ? 1 : 0, start: x };
        move(x);
      },
      onPanResponderMove: (_, g) => move(grip.current.start + g.dx),
      onPanResponderRelease: () => now.current.onDone?.(),
      onPanResponderTerminate: () => now.current.onDone?.(),
    });
  }, []);
  const part = (v: number) => (max > min ? Math.min(1, Math.max(0, (v - min) / (max - min))) : 0);
  const left = values.length > 1 ? part(values[0]!) : 0;
  const right = part(values.at(-1)!);
  const step = (max - min) / 20;
  return (
    <View
      style={styles.box}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        const i = values.length - 1;
        onChange(i, Math.min(max, Math.max(min, values[i]! + (e.nativeEvent.actionName === 'increment' ? step : -step))));
        onDone?.();
      }}
      {...pan.panHandlers}
    >
      <View pointerEvents="none" style={styles.line} />
      <View pointerEvents="none" style={[styles.on, { left: left * (width - KNOB) + KNOB / 2, width: Math.max(0, (right - left) * (width - KNOB)) }]} />
      {width > 0 && values.map((v, i) => <View key={i} pointerEvents="none" style={[styles.knob, { left: part(v) * (width - KNOB) }]} />)}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { height: 40, justifyContent: 'center' },
  line: { position: 'absolute', left: KNOB / 2, right: KNOB / 2, height: 4, borderRadius: 2, backgroundColor: color.glass3 },
  on: { position: 'absolute', height: 4, borderRadius: 2, backgroundColor: color.text },
  knob: { position: 'absolute', width: KNOB, height: KNOB, borderRadius: KNOB / 2, backgroundColor: '#e8e9ec', borderWidth: 3, borderColor: color.bg },
});
