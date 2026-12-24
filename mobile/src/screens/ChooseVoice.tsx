import { Ionicons } from '@expo/vector-icons';
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KEO_VOICES, voiceSample, type KeoVoice } from '../../../src/shared/voices';
import { useKeo } from '../keo';
import { wavLevels } from '../lib/voice';
import { color, font, space, type } from '../theme';
import { Button } from '../ui';
import { chooseVoice, currentVoice } from '../voiceChoice';
import { Wave } from '../Wave';

/** Choose Keo's voice: swipe, hear each one, start. Asked on the first call; changed from the Call tab. */
export function ChooseVoice({ start, onDone, onClose }: { start: boolean; onDone: () => void; onClose: () => void }) {
  const { chat } = useKeo();
  const inset = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [at, setAt] = useState(() => KEO_VOICES.findIndex((v) => v.id === currentVoice().id));
  const [level, setLevel] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const player = useRef<AudioPlayer | null>(null);
  const wanted = useRef(0);
  const pages = useRef<ScrollViewInstance>(null);
  const v = KEO_VOICES[at]!;

  const hush = () => {
    wanted.current++;
    player.current?.remove();
    player.current = null;
    setPlaying(false);
    setLevel(0);
  };

  const hear = async (voice: KeoVoice) => {
    hush();
    if (!chat) return;
    const mine = wanted.current;
    setError(null);
    try {
      const file = await sampleOf(voice, (text) => chat.voice.speak(text, voice.id));
      const levels = wavLevels(await file.bytes());
      if (mine !== wanted.current) return;
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
      if (mine !== wanted.current) return;
      const p = createAudioPlayer({ uri: file.uri }, { updateInterval: 60 });
      player.current = p;
      p.addListener('playbackStatusUpdate', (st) => {
        if (player.current !== p) return;
        if (st.didJustFinish) return hush();
        setLevel(levels[Math.floor(st.currentTime / 0.05)] ?? 0);
      });
      setPlaying(true);
      p.play();
    } catch (e) {
      if (mine === wanted.current) setError(e instanceof Error ? e.message : String(e));
    }
  };

  // Heard as soon as it is on screen; a quick swipe past a voice does not make it.
  useEffect(() => {
    const t = setTimeout(() => void hear(KEO_VOICES[at]!), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, !!chat]);
  useEffect(
    () => () => {
      wanted.current++;
      player.current?.remove();
      player.current = null;
    },
    [],
  );

  const landed = (x: number) => {
    const i = Math.max(0, Math.min(KEO_VOICES.length - 1, Math.round(x / width)));
    if (i === at) return;
    hush();
    void Haptics.selectionAsync().catch(() => undefined);
    setAt(i);
  };
  const go = (i: number) => {
    if (i < 0 || i >= KEO_VOICES.length) return;
    pages.current?.scrollTo({ x: i * width, animated: true });
    landed(i * width);
  };

  return (
    <Modal animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={[styles.wrap, { paddingTop: inset.top + space.lg, paddingBottom: inset.bottom + space.xl }]}>
        <View style={styles.top}>
          <Text style={type.title}>Choose Keo’s voice</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={12}>
            <Ionicons name="close" size={26} color={color.text2} />
          </Pressable>
        </View>
        <View style={{ flex: 1 }}>
          <View pointerEvents="none" style={styles.wave}>
            <Wave mood={playing ? 'speaking' : 'idle'} colors={v.colors} level={level} style={{ height: 300, width: '100%' }} />
          </View>
          <ScrollView
            ref={pages}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            contentOffset={{ x: at * width, y: 0 }}
            onLayout={() => pages.current?.scrollTo({ x: at * width, animated: false })}
            onMomentumScrollEnd={(e) => landed(e.nativeEvent.contentOffset.x)}
          >
            {KEO_VOICES.map((x) => (
              <Pressable key={x.id} accessibilityRole="button" accessibilityLabel={`${x.name}. ${x.line}. Tap to hear it again.`} onPress={() => void hear(x)} style={[styles.page, { width }]}>
                <Text style={styles.name}>{x.name}</Text>
                <Text style={[type.body, { color: color.text2 }]}>{x.line}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
        {error ? <Text style={[type.small, styles.error]}>{error}</Text> : null}
        <View style={styles.dots}>
          {KEO_VOICES.map((x, i) => (
            <Pressable key={x.id} accessibilityRole="button" accessibilityLabel={x.name} accessibilityState={{ selected: i === at }} onPress={() => go(i)} hitSlop={8}>
              <View style={[styles.dot, i === at && styles.dotOn]} />
            </Pressable>
          ))}
        </View>
        <View style={{ paddingHorizontal: space.xl }}>
          <Button
            label={start ? 'Start' : 'Use this voice'}
            onPress={() => {
              hush();
              void chooseVoice(v.id).then(onDone);
            }}
          />
        </View>
      </View>
    </Modal>
  );
}

/** A voice's sample, made once and kept on the phone. */
async function sampleOf(v: KeoVoice, make: (text: string) => Promise<Uint8Array>): Promise<File> {
  const file = new File(Paths.document, `keo-voice-${v.id}-1.wav`);
  if (!file.exists || !file.size) await file.write(await make(voiceSample(v)));
  return file;
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: color.bg, gap: space.xl },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: space.xl },
  wave: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 110, justifyContent: 'center' },
  page: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', paddingBottom: space.lg, gap: 4 },
  name: { fontFamily: font.semibold, fontSize: 38, letterSpacing: -1.4, color: color.text },
  error: { color: color.bad, textAlign: 'center', paddingHorizontal: space.xl },
  dots: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: color.hair2 },
  dotOn: { width: 22, backgroundColor: '#ffffff' },
});
