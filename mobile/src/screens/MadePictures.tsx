import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Image, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MadePicture } from '../lib/chatEngine';
import { saveToGallery, share } from '../media';
import { color, radius, space, type } from '../theme';

/** The pictures Keo made in a reply: shown whole, one tap to see them big, to keep or to share. */
export function MadePictures({ list }: { list: MadePicture[] }) {
  return (
    <View style={{ gap: space.md }}>
      {list.map((p) => (
        <Made key={p.uri} p={p} />
      ))}
    </View>
  );
}

function Made({ p }: { p: MadePicture }) {
  const insets = useSafeAreaInsets();
  const [ratio, setRatio] = useState(1);
  const [gone, setGone] = useState(false);
  const [big, setBig] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let on = true;
    Image.getSize(
      p.uri,
      (w, h) => on && w > 0 && h > 0 && setRatio(w / h),
      () => on && setGone(true),
    );
    return () => {
      on = false;
    };
  }, [p.uri]);
  const run = (fn: () => Promise<void>, done?: string) => {
    setBusy(true);
    fn()
      .then(() => done && Alert.alert(done))
      .catch((e: unknown) => Alert.alert('Not done', e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  if (gone) return <Text style={[type.small, { color: color.text3 }]}>This picture is no longer on this phone.</Text>;
  const buttons = (
    <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
      <Act icon="download-outline" label="Save" disabled={busy} onPress={() => run(() => saveToGallery(p.uri), 'Saved to your gallery.')} />
      <Act icon="share-outline" label="Share" disabled={busy} onPress={() => run(() => share(p.uri))} />
      {busy && <ActivityIndicator size="small" color={color.text2} />}
    </View>
  );
  return (
    <View style={{ gap: space.sm }}>
      <Pressable accessibilityRole="imagebutton" accessibilityLabel={`Picture Keo made: ${p.prompt.slice(0, 120)}. Tap to see it big.`} onPress={() => setBig(true)}>
        {/* Tall pictures stay inside the screen. */}
        <Image source={{ uri: p.uri }} style={[styles.pic, { aspectRatio: ratio, width: ratio < 0.8 ? '75%' : '100%' }]} resizeMode="contain" />
      </Pressable>
      {buttons}
      <Modal visible={big} transparent animationType="fade" onRequestClose={() => setBig(false)}>
        <View style={{ flex: 1, backgroundColor: '#000', paddingTop: insets.top + space.sm, paddingBottom: insets.bottom + space.md }}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setBig(false)} hitSlop={12} style={{ alignSelf: 'flex-end', padding: space.md }}>
            <Ionicons name="close" size={26} color={color.text} />
          </Pressable>
          <Image source={{ uri: p.uri }} style={{ flex: 1 }} resizeMode="contain" />
          <View style={{ alignItems: 'center', paddingTop: space.md }}>{buttons}</View>
        </View>
      </Modal>
    </View>
  );
}

function Act({ icon, label, onPress, disabled }: { icon: 'download-outline' | 'share-outline'; label: string; onPress: () => void; disabled: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label} picture`} disabled={disabled} onPress={onPress} hitSlop={6} style={({ pressed }) => [styles.act, (pressed || disabled) && { opacity: 0.6 }]}>
      <Ionicons name={icon} size={15} color={color.text} />
      <Text style={[type.small, { color: color.text }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pic: { borderRadius: radius.md, backgroundColor: color.glass2 },
  act: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: color.hair2, borderRadius: 18, paddingVertical: 7, paddingHorizontal: 14 },
});
