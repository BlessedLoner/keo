import { Ionicons } from '@expo/vector-icons';
import { createAudioPlayer, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioStream, type AudioPlayer, type AudioStreamBuffer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KEO_CLOUD } from '../../../src/shared/cloud';
import { straightToPc } from '../../../src/shared/liveCommands';
import type { RemoteApproval } from '../../../src/shared/remoteProtocol';
import { CallTurns, firstAndRest, HANG_UP, openListen, PcmFramer, ReplySpeaker, type ListenLine, type ListenSocket } from '../lib/call';
import { newId } from '../lib/chatStore';
import { PcOnCall, SAYS_NO, SAYS_YES, STOP_WORK } from '../lib/pcCall';
import { spokenText } from '../lib/voice';
import { useKeo } from '../keo';
import { color, font, space, type } from '../theme';
import { Button, KeoFace } from '../ui';
import { Review } from './Review';

/**
 * A call with Keo, like a phone call: the microphone stays on, Keo answers as soon as you stop
 * talking, and you can talk over it to interrupt. Mute, type instead, or end the call. Each call is
 * saved as a chat. It also runs the user's PC: simple commands go straight there, bigger work goes on
 * while they talk, and Keo speaks up when it is done or needs their OK (with the PIN, on the screen).
 */
type Mode = 'connecting' | 'listening' | 'thinking' | 'speaking';

export function CallSession({ onClose }: { onClose: () => void }) {
  const { chat, auth, client, remote } = useKeo();
  const inset = useSafeAreaInsets();
  const [mode, setModeState] = useState<Mode>('connecting');
  const [hearing, setHearing] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [needSettings, setNeedSettings] = useState(false);
  const [muted, setMuted] = useState(false);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  const modeRef = useRef<Mode>('connecting');
  const saying = useRef<string | null>(null);
  const line = useRef<ListenLine | null>(null);
  const player = useRef<AudioPlayer | null>(null);
  const alive = useRef(true);
  const mutedRef = useRef(false);
  const conv = useRef<string | null>(null);
  /** The reply being handled; one the user talked over is not said. */
  const turn = useRef(0);
  const cut = useRef(-1);
  /** The turn whose words the PC is already acting on. */
  const acted = useRef(-1);
  const [pcLine, setPcLine] = useState<string | null>(null);
  const [approval, setApproval] = useState<RemoteApproval | null>(null);
  const [review, setReview] = useState<RemoteApproval | null>(null);
  const level = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;

  const pc = useRef(
    new PcOnCall({
      snapshot: () => client.current().snapshot,
      say: (pcId, text, c) => client.say(pcId, text, c),
      cancelTask: (pcId, id) => client.cancelTask(pcId, id),
      conversationId: `call-${newId()}`,
      onNews: () => turns.nudge(),
    }),
  ).current;
  const look = () => {
    pc.view();
    setPcLine(pc.status());
    setApproval(pc.waitingApproval());
  };
  // The PC's news, as it comes and once a second.
  useEffect(look, [remote]);

  const setMode = (m: Mode) => {
    modeRef.current = m;
    setModeState(m);
  };

  const stopVoice = () => {
    saying.current = null;
    const p = player.current;
    player.current = null;
    try {
      p?.remove();
    } catch {
      /* gone */
    }
  };

  const turns = useRef(
    new CallTurns({
      busy: () => (modeRef.current === 'speaking' || modeRef.current === 'thinking' ? modeRef.current : null),
      saying: () => saying.current,
      acted: () => acted.current === turn.current,
      hearing: (t) => alive.current && setHearing(t),
      interrupt: () => {
        // Talked over: Keo stops at once, and a reply still being written is stopped.
        const was = modeRef.current;
        cut.current = turn.current;
        stopVoice();
        if (was === 'thinking' && conv.current) chat?.controller.stop(conv.current);
        void Haptics.selectionAsync().catch(() => undefined);
        setMode('listening');
      },
    }),
  ).current;

  const framer = useRef(new PcmFramer((frame) => line.current?.send(frame))).current;
  const { stream } = useAudioStream({
    sampleRate: 16000,
    channels: 1,
    encoding: 'int16',
    onBuffer: (b: AudioStreamBuffer) => {
      if (mutedRef.current) return;
      framer.push(b.data, b.sampleRate, b.channels);
      if (modeRef.current !== 'speaking') level.setValue(PcmFramer.level(b.data));
    },
  });

  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
      look();
    }, 1000);
    return () => clearInterval(t);
  }, []);

  // Keo's face breathes while it thinks and speaks.
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }), Animated.timing(pulse, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true })]));
    if (mode === 'thinking' || mode === 'speaking') loop.start();
    else pulse.setValue(0);
    return () => loop.stop();
  }, [mode, pulse]);

  /** Opens (or opens again) Keo Cloud's live listening. */
  const connect = async (): Promise<boolean> => {
    const tok = await auth.token();
    if (!tok) {
      setError('Sign in to your Keo account to call Keo.');
      return false;
    }
    try {
      line.current = await openListen({
        gatewayUrl: KEO_CLOUD.gatewayUrl,
        token: tok,
        language: 'en',
        WebSocket: WebSocket as unknown as new (url: string, protocols: string[]) => ListenSocket,
        onPartial: (t) => turns.partialHeard(t),
        onFinal: (t) => turns.finalHeard(t),
        onEnd: () => turns.paused(),
        onClosed: () => {
          line.current = null;
          // The connection dropped mid-call: open it again (the call goes on).
          if (alive.current) setTimeout(() => void (alive.current && connect()), 800);
        },
      });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };

  /** Short words said often ("Done.") are made into speech once. */
  const ready = useRef(new Map<string, Promise<Uint8Array | null>>()).current;
  const voiceOf = (text: string): Promise<Uint8Array | null> => {
    if (!chat) return Promise.resolve(null);
    const have = ready.get(text);
    if (have) return have;
    const made = chat.voice.speak(text).catch(() => null);
    if (text.length <= 48) {
      ready.set(text, made);
      // One that failed is made again next time.
      void made.then((b) => !b && ready.delete(text));
    }
    return made;
  };

  const speak = async (text: string, myTurn: number) => {
    if (!chat) return;
    const words = spokenText(text);
    if (!words) return;
    const [first, rest] = firstAndRest(words);
    // The rest is made into speech while the first sentence plays.
    const restAudio = rest ? voiceOf(rest) : Promise.resolve(null);
    for (const [part, audio] of [
      [first, voiceOf(first)],
      [rest, restAudio],
    ] as const) {
      if (!part) continue;
      const bytes = await audio;
      if (!bytes || !alive.current || cut.current === myTurn) return;
      setMode('speaking');
      saying.current = part;
      await play(bytes);
      if (!alive.current || cut.current === myTurn) return;
    }
    saying.current = null;
  };

  /** Plays Keo's voice; resolves when it ends or when the user talked over it. */
  const play = async (bytes: Uint8Array) => {
    const file = new File(Paths.cache, `keo-call-${Date.now()}.wav`);
    await file.write(bytes);
    await new Promise<void>((resolve) => {
      const p = createAudioPlayer({ uri: file.uri });
      player.current = p;
      let over = false;
      const done = () => {
        if (over) return;
        over = true;
        clearInterval(watch);
        try {
          file.delete();
        } catch {
          /* the cache is cleared anyway */
        }
        resolve();
      };
      p.addListener('playbackStatusUpdate', (st) => {
        if (!st.didJustFinish) return;
        if (player.current === p) {
          player.current = null;
          p.remove();
        }
        done();
      });
      // Talked over: the player was removed (no more updates come).
      const watch = setInterval(() => {
        if (player.current !== p) done();
      }, 150);
      p.play();
    });
  };

  /** Says something that did not come from Keo's AI, and keeps it in the call's chat. */
  const answer = async (user: string | null, words: string, myTurn: number) => {
    conv.current = (await chat?.controller.note(conv.current, user, words).catch(() => conv.current)) ?? conv.current;
    if (alive.current && cut.current !== myTurn) await speak(words, myTurn);
    if (alive.current && cut.current !== myTurn) setMode('listening');
  };

  /** What needs no AI: yes or no to an approval, stopping the PC's work, a plain step on the PC. False: it does. */
  const atOnce = async (text: string): Promise<boolean> => {
    const open = pc.waitingApproval();
    const straight = pc.online() ? straightToPc(text, pc.onPc()) : null;
    const says = open && SAYS_NO.test(text) ? 'no' : open && SAYS_YES.test(text) ? 'yes' : STOP_WORK.test(text) && pc.working() ? 'stop' : straight ? 'go' : null;
    if (!says) return false;
    const myTurn = ++turn.current;
    acted.current = myTurn;
    setMode('thinking');
    let words: string;
    try {
      if (says === 'no') {
        await client.decide(open!.approvalId, open!.inputHash, 'deny');
        words = 'Okay, I won’t do it.';
      } else if (says === 'yes') {
        // A voice is not proof of who is talking: approving always takes the PIN.
        words = client.current().snapshot.pinSet ? 'Enter your PIN on the screen to approve it.' : 'Approve it on your PC. To approve from here, set a PIN in Keo on your PC first.';
        if (client.current().snapshot.pinSet) setReview(open);
      } else if (says === 'stop') words = (await pc.stopWork()) ? 'Stopped.' : 'I couldn’t stop it from here. Use Stop in My PC.';
      else words = (await pc.ask(straight!, 4000)).text;
    } catch (e) {
      words = e instanceof Error ? e.message : String(e);
    }
    await answer(text, words, myTurn);
    return true;
  };

  /** The PC's news, said while nobody is talking. */
  const sayNews = async () => {
    const n = pc.takeNews();
    if (!n) return;
    const myTurn = ++turn.current;
    if (n.kind === 'approval') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
    if (n.kind === 'progress') {
      // Where it is: said, not kept in the chat.
      await speak(n.text, myTurn);
      if (alive.current && cut.current !== myTurn) setMode('listening');
    } else await answer(null, n.text, myTurn);
  };

  const handle = async (text: string) => {
    if (!chat) return;
    if (await atOnce(text)) return;
    const myTurn = ++turn.current;
    setMode('thinking');
    // Keo starts talking on its first sentence while the rest is still being written: each part is
    // made into speech the moment it is ready and played in order, one after another.
    const speaker = new ReplySpeaker((md) => spokenText(md, 100_000));
    let chain: Promise<void> = Promise.resolve();
    let parts = 0;
    const say = (part: string) => {
      parts++;
      const audio = voiceOf(part);
      chain = chain.then(async () => {
        const bytes = await audio;
        if (!bytes || !alive.current || cut.current === myTurn) return;
        setMode('speaking');
        saying.current = part;
        await play(bytes);
      });
    };
    try {
      let reply!: (m: { status: string; content: string; meta: Record<string, unknown> }) => void;
      const done = new Promise<{ status: string; content: string; meta: Record<string, unknown> }>((r) => (reply = r));
      conv.current = await chat.controller.send(conv.current, text, {
        voice: true,
        pc: {
          context: () => pc.context(),
          ask: async (request, signal) => {
            acted.current = myTurn;
            const r = await pc.ask(request, 5000, signal);
            return { answer: r.text, reply: r.text };
          },
        },
        onDone: (m) => reply(m as never),
        onText: (soFar) => {
          if (alive.current && cut.current !== myTurn) for (const p of speaker.next(soFar)) say(p);
        },
      });
      const m = await done;
      if (!alive.current || cut.current === myTurn) return;
      if (m.status === 'complete') for (const p of speaker.end(m.content)) say(p);
      else if (m.status !== 'cancelled' && !parts) say(typeof m.meta.error === 'string' ? m.meta.error : 'Sorry, I could not answer that.');
      await chain;
      saying.current = null;
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
    }
    if (alive.current && cut.current !== myTurn) setMode('listening');
  };

  // The call: open the microphone and the listening, then take turns until it ends.
  useEffect(() => {
    alive.current = true;
    void (async () => {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        setNeedSettings(!perm.canAskAgain);
        return setError(perm.canAskAgain ? 'Keo needs the microphone to hear you. End the call, call again and choose Allow.' : 'The microphone is off for Keo. Open settings → Permissions → Microphone → Allow.');
      }
      // Recording stays on while Keo speaks (so you can talk over it), through the loudspeaker.
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, interruptionMode: 'doNotMix', shouldRouteThroughEarpiece: false });
      if (!(await connect()) || !alive.current) return;
      await stream.start();
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
      setMode('listening');
      while (alive.current) {
        cut.current = -1;
        if (pc.hasNews() && !turns.talking()) {
          await sayNews();
          continue;
        }
        const h = await turns.listen();
        if (!alive.current) return;
        if (!h.text) {
          if (h.reason === 'idle') {
            await speak('It has gone quiet, so I’ll hang up. Call me any time.', ++turn.current);
            return onClose();
          }
          continue;
        }
        if (HANG_UP.test(h.text)) return onClose();
        await handle(h.text);
      }
    })().catch((e) => alive.current && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive.current = false;
      turns.close('cancelled');
      stopVoice();
      try {
        stream.stop();
      } catch {
        /* stopped */
      }
      line.current?.stop();
      line.current = null;
      if (conv.current) chat?.controller.stop(conv.current);
      void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleMute = () => {
    const m = !muted;
    mutedRef.current = m;
    setMuted(m);
    turns.setMuted(m);
    if (m) level.setValue(0);
    void Haptics.selectionAsync().catch(() => undefined);
  };

  const sendTyped = () => {
    const t = draft.trim();
    if (!t) return;
    setDraft('');
    turns.typed(t);
  };

  const word = mode === 'connecting' ? 'Calling…' : muted ? 'Muted' : hearing && mode !== 'speaking' ? 'Listening' : mode === 'listening' ? 'Listening' : mode === 'speaking' ? 'Keo is speaking' : 'Thinking';
  const hint =
    mode === 'connecting' ? 'Connecting to Keo.' : muted ? 'Keo can’t hear you. Unmute to talk.' : mode === 'speaking' ? 'Just talk to interrupt.' : mode === 'thinking' ? 'Talk to change or add something.' : 'Talk normally. Keo answers when you stop.';
  const ring = level.interpolate({ inputRange: [0, 1], outputRange: [1, 1.45] });
  const breathe = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.06] });

  return (
    <Modal animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.wrap, { paddingTop: inset.top + space.lg, paddingBottom: inset.bottom + space.xl }]}>
        <View style={styles.top}>
          <View style={styles.pill}>
            <View style={[styles.dot, mode === 'connecting' && { backgroundColor: color.warn }]} />
            <Text style={[type.small, { color: color.text }]}>{clock(now - startedAt)}</Text>
          </View>
          <Text style={type.label}>KEO</Text>
        </View>

        <View style={styles.center}>
          <View style={styles.face}>
            <Animated.View style={[styles.ring, { opacity: mode === 'listening' && !muted ? 0.5 : 0, transform: [{ scale: ring }] }]} />
            <Animated.View style={{ transform: [{ scale: breathe }], opacity: muted ? 0.55 : 1 }}>
              <KeoFace size={140} />
            </Animated.View>
          </View>
          <Text style={styles.state} accessibilityLiveRegion="polite">
            {word}
          </Text>
          <Text style={[type.small, { textAlign: 'center', color: color.text3 }]}>{hint}</Text>
          {pcLine ? (
            <View style={[styles.pill, { maxWidth: '100%' }]}>
              <Ionicons name="desktop-outline" size={14} color={color.text2} />
              <Text style={[type.small, { flexShrink: 1 }]} numberOfLines={1}>
                {pcLine}
              </Text>
            </View>
          ) : null}
          {approval ? (
            <View style={styles.approval}>
              <Text style={[type.label, { color: color.warn }]}>NEEDS YOUR OK</Text>
              <Text style={[type.body, { fontFamily: font.medium }]} numberOfLines={3}>
                {approval.action}
              </Text>
              <Button label="Review and decide" onPress={() => setReview(approval)} />
            </View>
          ) : null}
          {error ? <Text style={[type.small, { color: color.bad, textAlign: 'center' }]}>{error}</Text> : null}
          {needSettings ? (
            <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings()} style={styles.settingsBtn}>
              <Text style={[type.small, { color: color.text }]}>Open settings</Text>
            </Pressable>
          ) : null}
        </View>

        {typing ? (
          <View style={styles.typeRow}>
            <TextInput value={draft} onChangeText={setDraft} onSubmitEditing={sendTyped} placeholder="Type instead of talking" placeholderTextColor={color.text3} style={styles.input} autoFocus returnKeyType="send" maxLength={2000} />
            <Pressable accessibilityRole="button" accessibilityLabel="Send" onPress={sendTyped} disabled={!draft.trim()} style={[styles.send, !draft.trim() && { opacity: 0.4 }]}>
              <Ionicons name="arrow-up" size={18} color={color.onChrome} />
            </Pressable>
          </View>
        ) : null}

        {review ? <Review a={review} pinSet={remote.snapshot.pinSet} onClose={() => setReview(null)} decide={(d, pin) => client.decide(review.approvalId, review.inputHash, d, pin)} /> : null}

        <View style={styles.dock}>
          <Round label={muted ? 'Unmute' : 'Mute'} icon={muted ? 'mic-off' : 'mic'} on={muted} onPress={toggleMute} />
          <Pressable accessibilityRole="button" accessibilityLabel="End the call" onPress={onClose} style={({ pressed }) => [styles.end, pressed && { transform: [{ scale: 0.94 }] }]}>
            <Ionicons name="call" size={30} color="#fff" style={{ transform: [{ rotate: '135deg' }] }} />
          </Pressable>
          <Round label="Type instead" icon="chatbox-ellipses-outline" on={typing} onPress={() => setTyping((t) => !t)} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Round({ label, icon, on, onPress }: { label: string; icon: keyof typeof Ionicons.glyphMap; on: boolean; onPress: () => void }) {
  return (
    <View style={{ alignItems: 'center', gap: 6 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on }} onPress={onPress} style={({ pressed }) => [styles.round, on && styles.roundOn, pressed && { transform: [{ scale: 0.94 }] }]}>
        <Ionicons name={icon} size={24} color={on ? color.onChrome : color.text} />
      </Pressable>
      <Text style={[type.label, { fontSize: 11 }]}>{label}</Text>
    </View>
  );
}

/** 75 000 ms → "1:15". */
function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: color.bg, paddingHorizontal: space.xl },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, height: 32, borderRadius: 999, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.ok },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md },
  face: { width: 220, height: 220, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', width: 180, height: 180, borderRadius: 90, borderWidth: 2, borderColor: '#ffffff' },
  state: { fontFamily: font.semibold, fontSize: 24, color: color.text, letterSpacing: -0.5, textAlign: 'center' },
  settingsBtn: { alignSelf: 'center', marginTop: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: 999, borderWidth: 1, borderColor: color.hair2 },
  approval: { alignSelf: 'stretch', gap: space.sm, padding: space.lg, borderRadius: 22, borderWidth: 1, borderColor: 'rgba(245,165,36,0.4)', backgroundColor: color.glass2 },
  typeRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.lg, paddingLeft: space.lg, paddingRight: 6, height: 48, borderRadius: 999, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass2 },
  input: { flex: 1, color: color.text, fontFamily: font.regular, fontSize: 15 },
  send: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#e8e9ec', alignItems: 'center', justifyContent: 'center' },
  dock: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'center', gap: space.xxl },
  round: { width: 60, height: 60, borderRadius: 30, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass2, alignItems: 'center', justifyContent: 'center' },
  roundOn: { backgroundColor: '#e8e9ec', borderColor: '#e8e9ec' },
  end: { width: 72, height: 72, borderRadius: 36, backgroundColor: '#e5484d', alignItems: 'center', justifyContent: 'center' },
});
