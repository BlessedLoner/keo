import { Ionicons } from '@expo/vector-icons';
import {
  AudioQuality,
  createAudioPlayer,
  IOSOutputFormat,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
  type AudioPlayer,
  type RecordingOptions,
} from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Linking, Modal, Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EndOfSpeech, spokenText } from '../lib/voice';
import { useKeo } from '../keo';
import { color, font, space, type } from '../theme';
import { KeoFace } from '../ui';

/**
 * Talking to Keo: hold to talk (or hands-free, where Keo hears when you have finished and listens
 * again after it answers). Tap while Keo speaks to interrupt. What was said and answered is saved in
 * the conversation like typed messages, and syncs to the PC.
 */

// 16 kHz mono speech: WAV on iPhone, AAC on Android (Android cannot record WAV); both go to Keo Cloud as they are.
const RECORDING: RecordingOptions = {
  extension: Platform.OS === 'ios' ? '.wav' : '.aac',
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 32000,
  isMeteringEnabled: true,
  android: { extension: '.aac', outputFormat: 'aac_adts', audioEncoder: 'aac', sampleRate: 16000, audioSource: 'voice_recognition' },
  ios: { extension: '.wav', outputFormat: IOSOutputFormat.LINEARPCM, audioQuality: AudioQuality.HIGH, sampleRate: 16000, linearPCMBitDepth: 16, linearPCMIsBigEndian: false, linearPCMIsFloat: false },
  web: {},
};

type Mode = 'idle' | 'listening' | 'hearing' | 'thinking' | 'speaking';

/** Saying one of these on a call ends it. */
const HANG_UP = /^\W*(hang up|end (the )?call|stop the call|bye( bye)?( keo)?|goodbye( keo)?)\W*$/i;

/** `call`: a call with Keo (from the Call tab): hands-free, it starts listening at once, keeps listening
 *  through short silences, shows how long the call has lasted, and ends with End call or “hang up”. */
export function Voice({ conversationId, onClose, onConversation, call = false }: { conversationId: string | null; onClose: () => void; onConversation: (id: string) => void; call?: boolean }) {
  const { chat } = useKeo();
  const inset = useSafeAreaInsets();
  const recorder = useAudioRecorder(RECORDING);
  const rec = useAudioRecorderState(recorder, 100);
  const [mode, setMode] = useState<Mode>('idle');
  const [handsFree, setHandsFree] = useState(true);
  const [said, setSaid] = useState('');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** The microphone was refused for good: only the phone's settings can allow it now. */
  const [needSettings, setNeedSettings] = useState(false);
  const conv = useRef(conversationId);
  const detector = useRef<EndOfSpeech | null>(null);
  const player = useRef<AudioPlayer | null>(null);
  const alive = useRef(true);
  const level = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  /** Silent turns in a row on a call (it stops listening after a few, until you tap). */
  const quiet = useRef(0);
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!call) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [call]);
  // A call starts listening as soon as it opens.
  useEffect(() => {
    if (call) void listen().catch((e) => setError(String(e?.message ?? e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      void recorder.stop().catch(() => undefined);
      player.current?.remove();
    };
  }, [recorder]);

  // Keo's face breathes while it thinks and speaks; the ring follows the user's voice.
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }), Animated.timing(pulse, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true })]));
    if (mode === 'thinking' || mode === 'speaking') loop.start();
    else pulse.setValue(0);
    return () => loop.stop();
  }, [mode, pulse]);
  useEffect(() => {
    const db = rec.metering ?? -160;
    Animated.timing(level, { toValue: Math.max(0, Math.min(1, (db + 60) / 50)), duration: 90, useNativeDriver: true }).start();
    // Hands-free: stop when they have finished talking.
    if (mode === 'listening' && handsFree && detector.current) {
      const v = detector.current.level(rec.metering, Date.now());
      if (v !== 'listening') void finish(v === 'nothing');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec.metering, rec.durationMillis]);

  const listen = async () => {
    setError(null);
    player.current?.remove();
    player.current = null;
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) {
      setNeedSettings(!perm.canAskAgain);
      return setError(perm.canAskAgain ? 'Keo needs the microphone to hear you. Tap the button and choose Allow.' : 'The microphone is off for Keo. Open settings → Permissions → Microphone → Allow.');
    }
    setNeedSettings(false);
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
    detector.current = new EndOfSpeech(Date.now());
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
    setMode('listening');
  };

  const finish = async (nothing = false) => {
    if (!chat) return;
    setMode('hearing');
    await recorder.stop();
    const uri = recorder.uri;
    if (nothing || !uri) {
      // On a call, a pause is not the end: Keo keeps listening (a few times), like a person would.
      if (call && nothing && alive.current && ++quiet.current < 4) return void listen().catch((e) => setError(String(e?.message ?? e)));
      setMode('idle');
      if (nothing) setError(call ? 'Still there? Tap to talk.' : 'I didn’t hear anything. Tap to try again.');
      return;
    }
    quiet.current = 0;
    try {
      const file = new File(uri);
      const b64 = await file.base64();
      file.delete();
      const text = await chat.voice.transcribe(b64, Platform.OS === 'ios' ? 'wav' : 'aac', 'Keo, Keo Studio, Keo Remote, my PC');
      if (!alive.current) return;
      if (!text) {
        setMode('idle');
        return setError('I didn’t catch that. Tap and try again.');
      }
      if (call && HANG_UP.test(text)) return onClose();
      setSaid(text);
      setAnswer('');
      setMode('thinking');
      const r = await chat.controller.sendAndWait(conv.current, text, { voice: true });
      if (!alive.current) return;
      if (!conv.current) {
        conv.current = r.conversationId;
        onConversation(r.conversationId);
      }
      if (r.reply.status !== 'complete') {
        setMode('idle');
        return setError(typeof r.reply.meta.error === 'string' ? r.reply.meta.error : 'Keo could not answer that.');
      }
      setAnswer(r.reply.content);
      await speak(r.reply.content);
    } catch (e) {
      if (!alive.current) return;
      setMode('idle');
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const speak = async (text: string) => {
    if (!chat) return;
    const words = spokenText(text);
    if (!words) return void (handsFree ? listen() : setMode('idle'));
    setMode('speaking');
    const bytes = await chat.voice.speak(words);
    if (!alive.current) return;
    const file = new File(Paths.cache, `keo-voice-${Date.now()}.wav`);
    await file.write(bytes);
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
    const p = createAudioPlayer({ uri: file.uri });
    player.current = p;
    p.addListener('playbackStatusUpdate', (s) => {
      if (!s.didJustFinish || player.current !== p) return;
      p.remove();
      player.current = null;
      try {
        file.delete();
      } catch {
        /* the cache is cleared anyway */
      }
      if (!alive.current) return;
      if (handsFree) void listen().catch((e) => setError(String(e?.message ?? e)));
      else setMode('idle');
    });
    p.play();
  };

  // The big button: tap to talk (hands-free) or hold to talk; while Keo speaks, tap to interrupt.
  const tap = () => {
    if (mode === 'speaking') {
      player.current?.remove();
      player.current = null;
      void listen().catch((e) => setError(String(e?.message ?? e)));
    } else if (mode === 'idle' && handsFree) void listen().catch((e) => setError(String(e?.message ?? e)));
    else if (mode === 'listening' && handsFree) void finish();
  };

  const words: Record<Mode, string> = { idle: handsFree ? 'Tap to talk' : 'Hold to talk', listening: 'Listening…', hearing: 'Hearing you…', thinking: 'Thinking…', speaking: 'Speaking — tap to interrupt' };
  const ring = level.interpolate({ inputRange: [0, 1], outputRange: [1, 1.45] });
  const breathe = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.06] });

  return (
    <Modal animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={[styles.wrap, { paddingTop: inset.top + space.lg, paddingBottom: inset.bottom + space.xl }]}>
        <View style={styles.top}>
          {call ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <View style={styles.live} />
              <Text style={type.small}>On a call with Keo · {clock(now - startedAt)}</Text>
            </View>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              <Switch value={handsFree} onValueChange={setHandsFree} disabled={mode !== 'idle'} trackColor={{ true: '#e8e9ec', false: color.glass3 }} thumbColor={handsFree ? color.onChrome : color.text2} />
              <Text style={type.small}>Hands-free</Text>
            </View>
          )}
          {!call && (
            <Pressable accessibilityRole="button" accessibilityLabel="End voice" onPress={onClose} hitSlop={12}>
              <Ionicons name="close" size={28} color={color.text2} />
            </Pressable>
          )}
        </View>

        <View style={styles.center}>
          <View style={styles.face}>
            <Animated.View style={[styles.ring, { opacity: mode === 'listening' ? 0.5 : 0, transform: [{ scale: ring }] }]} />
            <Animated.View style={{ transform: [{ scale: breathe }] }}>
              <KeoFace size={140} />
            </Animated.View>
          </View>
          <Text style={[styles.state]}>{words[mode]}</Text>
          {said ? (
            <Text style={[type.small, { textAlign: 'center', color: color.text3 }]} numberOfLines={3}>
              You: {said}
            </Text>
          ) : null}
          {answer ? (
            <Text style={[type.body, { textAlign: 'center' }]} numberOfLines={6}>
              {answer}
            </Text>
          ) : null}
          {error ? <Text style={[type.small, { color: color.bad, textAlign: 'center' }]}>{error}</Text> : null}
          {needSettings ? (
            <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings()} style={styles.settingsBtn}>
              <Text style={[type.small, { color: color.text }]}>Open settings</Text>
            </Pressable>
          ) : null}
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={words[mode]}
          onPress={tap}
          onPressIn={() => {
            if (!handsFree && mode === 'idle') void listen().catch((e) => setError(String(e?.message ?? e)));
          }}
          onPressOut={() => {
            if (!handsFree && mode === 'listening') void finish();
          }}
          disabled={mode === 'hearing' || mode === 'thinking'}
          style={({ pressed }) => [styles.talk, (pressed || mode === 'listening') && { transform: [{ scale: 0.94 }] }, (mode === 'hearing' || mode === 'thinking') && { opacity: 0.5 }]}
        >
          <Ionicons name={mode === 'speaking' ? 'hand-left' : mode === 'listening' ? 'stop' : 'mic'} size={34} color={color.onChrome} />
        </Pressable>
        {call && (
          <Pressable accessibilityRole="button" accessibilityLabel="End the call" onPress={onClose} style={styles.endCall}>
            <Ionicons name="call" size={20} color="#fff" style={{ transform: [{ rotate: '135deg' }] }} />
            <Text style={[type.small, { color: '#fff', fontFamily: font.semibold }]}>End call</Text>
          </Pressable>
        )}
      </View>
    </Modal>
  );
}

/** 75 000 ms → "1:15". */
function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  live: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.ok },
  endCall: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, alignSelf: 'center', marginTop: space.lg, height: 48, paddingHorizontal: space.xl, borderRadius: 999, backgroundColor: '#e5484d' },
  settingsBtn: { alignSelf: 'center', marginTop: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: 999, borderWidth: 1, borderColor: color.hair2 },
  wrap: { flex: 1, backgroundColor: color.bg, paddingHorizontal: space.xl },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.lg },
  face: { width: 220, height: 220, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', width: 180, height: 180, borderRadius: 90, borderWidth: 2, borderColor: '#ffffff' },
  state: { fontFamily: font.semibold, fontSize: 22, color: color.text, letterSpacing: -0.4, textAlign: 'center' },
  talk: { alignSelf: 'center', width: 88, height: 88, borderRadius: 44, backgroundColor: '#e8e9ec', alignItems: 'center', justifyContent: 'center' },
});
