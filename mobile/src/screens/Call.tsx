import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useKeo } from '../keo';
import { color, font, space } from '../theme';
import { Screen } from '../ui';
import { mustChooseVoice, useVoice } from '../voiceChoice';
import { Wave } from '../Wave';
import { AccountButton } from './Account';
import { CallSession } from './CallSession';
import { ChooseVoice } from './ChooseVoice';

/** Call Keo: the wave, the voice it answers in, and the call button. Each call is saved as a chat. */
export function Call() {
  const { chat } = useKeo();
  const voice = useVoice();
  const [on, setOn] = useState<'call' | 'first' | 'change' | null>(null);
  const start = async () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
    setOn((await mustChooseVoice()) ? 'first' : 'call');
  };
  return (
    <Screen title="Call" right={<AccountButton />}>
      <View style={styles.center}>
        {on ? null : <Wave mood="idle" colors={voice.colors} style={styles.wave} />}
      </View>
      <View style={styles.bottom}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Keo’s voice: ${voice.name}. Change it.`} onPress={() => setOn('change')} disabled={!chat} style={({ pressed }) => [styles.voice, pressed && { opacity: 0.6 }]}>
          <Text style={styles.voiceName}>{voice.name}</Text>
          <Ionicons name="chevron-forward" size={14} color={color.text3} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Call Keo" onPress={() => void start()} disabled={!chat} style={({ pressed }) => [styles.call, pressed && { transform: [{ scale: 0.95 }] }, !chat && { opacity: 0.5 }]}>
          <Ionicons name="call" size={32} color={color.onChrome} />
        </Pressable>
      </View>
      {on === 'call' && <CallSession onClose={() => setOn(null)} />}
      {(on === 'first' || on === 'change') && <ChooseVoice start={on === 'first'} onDone={() => setOn(on === 'first' ? 'call' : null)} onClose={() => setOn(null)} />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', marginHorizontal: -space.lg },
  wave: { height: 260, width: '100%' },
  bottom: { alignItems: 'center', gap: space.xl, paddingBottom: space.xxl },
  voice: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingLeft: space.lg, paddingRight: space.md, borderRadius: 999, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass2 },
  voiceName: { fontFamily: font.medium, fontSize: 15, color: color.text },
  call: { width: 84, height: 84, borderRadius: 42, backgroundColor: '#f4f4f6', alignItems: 'center', justifyContent: 'center' },
});
