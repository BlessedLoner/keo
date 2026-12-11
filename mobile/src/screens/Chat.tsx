import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, Image, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { PhoneConversation, PhoneMessage } from '../lib/chatStore';
import { useKeo } from '../keo';
import { color, font, radius, space, type } from '../theme';
import { Empty, KeoFace, Screen } from '../ui';
import { AccountButton } from './Account';
import { Rich } from './Rich';
import * as ImagePicker from 'expo-image-picker';
import { newId } from '../lib/chatStore';
import type { Attachment } from '../lib/chatController';
import { keepAttachment } from '../media';
import { Voice } from './Voice';

/** Chat: the same conversations as the PC, and talking to Keo from the phone. */
export function Chat() {
  const { chat } = useKeo();
  const [open, setOpen] = useState<string | 'new' | null>(null);
  if (!chat)
    return (
      <Screen title="Chat" right={<AccountButton />}>
        <Empty title="Opening your chats…" body="Getting your conversations ready." />
      </Screen>
    );
  if (open) return <Thread id={open === 'new' ? null : open} onBack={() => setOpen(null)} onCreated={(id) => setOpen(id)} />;
  return <List onOpen={setOpen} />;
}

function List({ onOpen }: { onOpen: (id: string | 'new') => void }) {
  const { chat, chatRev } = useKeo();
  const [items, setItems] = useState<PhoneConversation[]>([]);
  const [query, setQuery] = useState('');
  useEffect(() => {
    void chat?.store.conversations().then(setItems);
  }, [chat, chatRev]);
  const shown = query.trim() ? items.filter((c) => c.title.toLowerCase().includes(query.trim().toLowerCase())) : items;
  return (
    <Screen
      title="Chat"
      right={
        <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
          <Pressable accessibilityRole="button" accessibilityLabel="New conversation" onPress={() => onOpen('new')} style={styles.round}>
            <Ionicons name="create-outline" size={20} color={color.text} />
          </Pressable>
          <AccountButton />
        </View>
      }
    >
      <TextInput style={styles.search} placeholder="Search conversations" placeholderTextColor={color.text3} value={query} onChangeText={setQuery} />
      <FlatList
        data={shown}
        keyExtractor={(c) => c.id}
        contentContainerStyle={{ paddingBottom: space.xxl }}
        ListEmptyComponent={<Empty title={query ? 'Nothing matches' : 'No conversations yet'} body={query ? 'Try another word.' : 'Start one here, or chat on your PC — it shows up here too.'} />}
        renderItem={({ item }) => (
          <Pressable onPress={() => onOpen(item.id)} style={({ pressed }) => [styles.row, pressed && { backgroundColor: color.glass2 }]}>
            <Text style={[type.body, { fontFamily: font.medium }]} numberOfLines={1}>
              {item.title}
            </Text>
            <Text style={type.small}>{new Date(item.updatedAt).toLocaleString()}</Text>
          </Pressable>
        )}
      />
    </Screen>
  );
}

function Thread({ id, onBack, onCreated }: { id: string | null; onBack: () => void; onCreated: (id: string) => void }) {
  const { chat, chatRev } = useKeo();
  const inset = useSafeAreaInsets();
  const [conv, setConv] = useState<PhoneConversation | null>(null);
  const [msgs, setMsgs] = useState<PhoneMessage[]>([]);
  const [text, setText] = useState('');
  const [voice, setVoice] = useState(false);
  const [pics, setPics] = useState<Attachment[]>([]);

  const addPicture = () =>
    Alert.alert('Add a picture', undefined, [
      { text: 'Photo library', onPress: () => void pick('library') },
      { text: 'Camera', onPress: () => void pick('camera') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  const pick = async (from: 'library' | 'camera') => {
    try {
      if (from === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return Alert.alert('Camera not allowed', 'Allow Keo to use the camera in your phone’s settings.');
      const r = from === 'camera' ? await ImagePicker.launchCameraAsync({ quality: 0.6 }) : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.6, allowsMultipleSelection: true, selectionLimit: 4 });
      if (r.canceled) return;
      const kept = await Promise.all(r.assets.slice(0, 4 - pics.length).map(async (a) => ({ kind: 'image' as const, name: a.fileName ?? 'picture.jpg', uri: await keepAttachment(newId(), a.uri, a.mimeType ?? undefined) })));
      setPics((p) => [...p, ...kept].slice(0, 4));
    } catch (e) {
      Alert.alert('Not added', e instanceof Error ? e.message : String(e));
    }
  };
  const scroll = useRef<ScrollViewInstance>(null);
  const controller = chat!.controller;
  const live = id ? controller.live(id) : null;

  const load = useCallback(async () => {
    if (!id || !chat) return;
    setConv(await chat.store.conversation(id));
    setMsgs(await chat.store.messages(id));
  }, [id, chat]);
  useEffect(() => {
    void load();
  }, [load, chatRev]);
  useEffect(() => {
    const t = setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 50);
    return () => clearTimeout(t);
  }, [msgs.length, live?.text]);

  const send = async () => {
    const words = text.trim();
    if (!words && !pics.length) return;
    const attached = pics;
    setText('');
    setPics([]);
    try {
      const cid = await controller.send(id, words, { attachments: attached });
      if (!id) onCreated(cid);
    } catch (e) {
      setText(words);
      setPics(attached);
      Alert.alert('Not sent', e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, backgroundColor: color.bg }}>
      <View style={[styles.head, { paddingTop: inset.top + space.sm }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to conversations" onPress={onBack} hitSlop={12} style={styles.round}>
          <Ionicons name="chevron-back" size={22} color={color.text} />
        </Pressable>
        <Text style={[type.title, { flex: 1 }]} numberOfLines={1}>
          {conv?.title ?? 'New conversation'}
        </Text>
      </View>
      <ScrollView ref={scroll} contentContainerStyle={{ padding: space.lg, gap: space.lg }} keyboardShouldPersistTaps="handled">
        {!id && msgs.length === 0 && (
          <View style={{ alignItems: 'center', gap: space.sm, paddingTop: space.xxl }}>
            <KeoFace size={56} />
            <Text style={[type.title, { textAlign: 'center' }]}>What should we make?</Text>
            <Text style={[type.small, { textAlign: 'center', maxWidth: 280 }]}>Ask anything — or ask about your PC: “How is the website going?”</Text>
          </View>
        )}
        {msgs.map((m) => (
          <Bubble key={m.id} m={m} live={live?.messageId === m.id ? live.text : null} onAnswer={id ? (words) => void controller.send(id, words, { attachments: [] }).catch((e) => Alert.alert('Not sent', e instanceof Error ? e.message : String(e))) : undefined} />
        ))}
      </ScrollView>
      {pics.length > 0 && (
        <View style={styles.tray}>
          {pics.map((p, i) => (
            <View key={p.uri}>
              <Image source={{ uri: p.uri }} style={styles.trayImg} />
              <Pressable accessibilityLabel="Remove picture" onPress={() => setPics((all) => all.filter((_, j) => j !== i))} style={styles.trayX} hitSlop={8}>
                <Ionicons name="close" size={14} color={color.onChrome} />
              </Pressable>
            </View>
          ))}
        </View>
      )}
      <View style={[styles.composer, { paddingBottom: space.sm }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Add a picture" onPress={addPicture} disabled={pics.length >= 4} style={[styles.plus, pics.length >= 4 && { opacity: 0.4 }]}>
          <Ionicons name="add" size={22} color={color.text} />
        </Pressable>
        <TextInput style={styles.input} placeholder="Message Keo" placeholderTextColor={color.text3} value={text} onChangeText={setText} multiline maxLength={8000} />
        {id && controller.busy(id) ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Stop" onPress={() => controller.stop(id)} style={styles.send}>
            <Ionicons name="stop" size={18} color={color.onChrome} />
          </Pressable>
        ) : text.trim() || pics.length ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Send" onPress={() => void send()} style={styles.send}>
            <Ionicons name="arrow-up" size={20} color={color.onChrome} />
          </Pressable>
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel="Talk to Keo" onPress={() => setVoice(true)} style={styles.send}>
            <Ionicons name="mic" size={20} color={color.onChrome} />
          </Pressable>
        )}
      </View>
      {voice && (
        <Voice
          conversationId={id}
          onClose={() => setVoice(false)}
          onConversation={(cid) => {
            if (!id) onCreated(cid);
          }}
        />
      )}
    </KeyboardAvoidingView>
  );
}

/** The next-step box Keo put under a reply on the PC: what is done, and one question with answer buttons. */
type NextStepMeta = { recap: string; question?: string; options: string[] };

function NextStep({ data, onAnswer }: { data: NextStepMeta; onAnswer?: (words: string) => void }) {
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <View style={styles.next}>
      <Text style={type.small}>{data.recap}</Text>
      {data.question ? <Text style={[type.body, { fontFamily: font.medium, marginTop: space.sm }]}>{data.question}</Text> : null}
      {data.question && data.options.length > 0 && onAnswer ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm }}>
          {data.options.map((o, k) => (
            <Pressable
              key={o}
              accessibilityRole="button"
              accessibilityLabel={o}
              disabled={!!chosen}
              onPress={() => {
                setChosen(o);
                onAnswer(o);
              }}
              style={[styles.option, k === 0 && styles.optionMain, chosen && chosen !== o && { opacity: 0.4 }]}
            >
              <Text style={[type.small, { color: k === 0 ? '#0b0b0d' : color.text, fontFamily: font.medium }]}>{o}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Bubble({ m, live, onAnswer }: { m: PhoneMessage; live: string | null; onAnswer?: (words: string) => void }) {
  if (m.role === 'user') {
    const pics = ((m.meta.attachments as Attachment[] | undefined) ?? []).filter((a) => a.kind === 'image');
    return (
      <View style={{ alignSelf: 'flex-end', maxWidth: '85%', gap: space.xs, alignItems: 'flex-end' }}>
        {pics.length > 0 && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, justifyContent: 'flex-end' }}>
            {pics.map((p, i) =>
              p.uri ? (
                <Image key={i} source={{ uri: p.uri }} style={styles.sentImg} />
              ) : (
                <View key={i} style={[styles.sentImg, { alignItems: 'center', justifyContent: 'center', backgroundColor: color.glass2 }]}>
                  <Ionicons name="image-outline" size={22} color={color.text3} />
                  <Text style={[type.small, { fontSize: 10 }]} numberOfLines={1}>
                    {p.name}
                  </Text>
                </View>
              ),
            )}
          </View>
        )}
        {m.content ? (
          <View style={styles.user}>
            <Text style={type.body}>{m.content}</Text>
          </View>
        ) : null}
      </View>
    );
  }
  if (m.role === 'note') return <Text style={[type.small, { textAlign: 'center' }]}>{m.content}</Text>;
  const text = live ?? m.content;
  const asked = (m.meta.askedPc as Array<{ request: string }> | undefined) ?? [];
  const error = typeof m.meta.error === 'string' ? m.meta.error : null;
  const next = ((m.meta.tools as Array<{ nextStep?: NextStepMeta }> | undefined) ?? []).map((t) => t.nextStep).filter((n): n is NextStepMeta => !!n && typeof n.recap === 'string').pop();
  return (
    <View style={{ gap: space.xs }}>
      {m.status === 'streaming' && !text ? <Text style={type.small}>Keo is thinking…</Text> : <Rich text={text} />}
      {asked.length > 0 && <Text style={[type.small, { color: color.text3 }]}>Asked your PC: {asked.map((a) => `“${a.request}”`).join(', ')}</Text>}
      {m.status === 'cancelled' && <Text style={[type.small, { color: color.text3 }]}>Stopped.</Text>}
      {m.status === 'interrupted' && <Text style={[type.small, { color: color.text3 }]}>The app closed before this finished.</Text>}
      {m.status === 'error' && <Text style={[type.small, { color: color.bad }]}>{error ?? 'Something went wrong.'}</Text>}
      {next && <NextStep data={{ ...next, options: Array.isArray(next.options) ? next.options : [] }} onAnswer={onAnswer} />}
    </View>
  );
}

const styles = StyleSheet.create({
  round: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: color.hair2, alignItems: 'center', justifyContent: 'center' },
  search: { height: 42, borderRadius: radius.pill, borderWidth: 1, borderColor: color.hair, backgroundColor: color.glass, color: color.text, paddingHorizontal: space.lg, fontFamily: font.regular, fontSize: 15, marginBottom: space.sm },
  row: { paddingVertical: space.md, paddingHorizontal: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.hair, gap: 2, borderRadius: radius.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.hair },
  tray: { flexDirection: 'row', gap: space.sm, paddingHorizontal: space.md, paddingTop: space.sm },
  trayImg: { width: 56, height: 56, borderRadius: radius.sm },
  trayX: { position: 'absolute', top: -6, right: -6, width: 20, height: 20, borderRadius: 10, backgroundColor: '#e8e9ec', alignItems: 'center', justifyContent: 'center' },
  plus: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: color.hair2, alignItems: 'center', justifyContent: 'center' },
  sentImg: { width: 120, height: 120, borderRadius: radius.md },
  user: { alignSelf: 'flex-end', maxWidth: '100%', backgroundColor: color.glass3, borderRadius: radius.md, borderBottomRightRadius: 6, paddingHorizontal: space.md, paddingVertical: space.sm },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm, paddingHorizontal: space.md, paddingTop: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hair },
  input: { flex: 1, minHeight: 44, maxHeight: 140, borderRadius: 22, borderWidth: 1, borderColor: color.hair2, backgroundColor: color.glass, color: color.text, paddingHorizontal: space.lg, paddingTop: 11, paddingBottom: 11, fontFamily: font.regular, fontSize: 15 },
  next: { borderWidth: 1, borderColor: color.hair2, borderRadius: radius.md, padding: space.md, marginTop: space.xs },
  option: { borderWidth: 1, borderColor: color.hair2, borderRadius: 18, paddingVertical: 8, paddingHorizontal: 14 },
  optionMain: { backgroundColor: '#e8e9ec', borderColor: '#e8e9ec' },
  send: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#e8e9ec', alignItems: 'center', justifyContent: 'center' },
});
