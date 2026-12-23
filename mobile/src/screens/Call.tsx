import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useKeo } from '../keo';
import { color, font, space, type } from '../theme';
import { KeoFace, Screen } from '../ui';
import { AccountButton } from './Account';
import { CallSession } from './CallSession';

/**
 * Call Keo: a real call. The microphone stays on, Keo answers when you stop talking, and you can
 * talk over it to interrupt, until you end the call (or say “hang up”). Each call is saved as a chat, so it is in Chat and on
 * the PC too.
 */
export function Call() {
  const { chat } = useKeo();
  const [on, setOn] = useState(false);
  const start = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
    setOn(true);
  };
  return (
    <Screen title="Call" right={<AccountButton />}>
      <View style={styles.center}>
        <KeoFace size={120} />
        <Text style={[type.title, { textAlign: 'center' }]}>Talk to Keo</Text>
        <Text style={[type.body, { textAlign: 'center', color: color.text2 }]}>Like a phone call: just talk, and Keo answers when you stop. Talk over it to interrupt. It can run your PC too: “open Chrome on my PC”. Say “hang up” or tap End call when you’re done.</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Call Keo" onPress={start} disabled={!chat} style={({ pressed }) => [styles.call, pressed && { transform: [{ scale: 0.95 }] }, !chat && { opacity: 0.5 }]}>
          <Ionicons name="call" size={34} color="#fff" />
        </Pressable>
        <Text style={[type.small, { color: color.text3, fontFamily: font.medium }]}>{chat ? 'Call Keo' : 'Sign in to call Keo'}</Text>
        <Text style={[type.small, { textAlign: 'center', color: color.text3 }]}>Each call is saved in Chat, so you can read it later here or on your PC.</Text>
      </View>
      {on && <CallSession onClose={() => setOn(false)} />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.lg, paddingHorizontal: space.xl },
  call: { width: 88, height: 88, borderRadius: 44, backgroundColor: '#30a46c', alignItems: 'center', justifyContent: 'center', marginTop: space.md },
});
