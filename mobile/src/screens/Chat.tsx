import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Animated, Easing, FlatList, Linking, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, Image, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TERMINAL_REMOTE_TASK } from '../../../src/shared/remoteProtocol';
import type { ConversationSummary, PhoneConversation, PhoneMessage } from '../lib/chatStore';
import { useKeo } from '../keo';
import { color, font, radius, space, type } from '../theme';
import { Empty, KeoFace, Screen } from '../ui';
import { AccountButton } from './Account';
import { MadePictures } from './MadePictures';
import { Rich } from './Rich';
import type { MadePicture } from '../lib/chatEngine';
import { plainText } from '../lib/rich';
import * as ImagePicker from 'expo-image-picker';
import { newId } from '../lib/chatStore';
import type { Attachment } from '../lib/chatController';
import { keepAttachment } from '../media';
import { take, useWaiting } from '../handoff';
import { Voice } from './Voice';

/**
 * Chat: the phone's own conversations with Keo (chats started on the PC live in My PC). It opens
 * straight into a chat, like a messenger; the list of earlier chats slides in from the menu button.
 */
export function Chat() {
  const { chat } = useKeo();
  const [open, setOpen] = useState<string | null>(null);
  const [history, setHistory] = useState(false);
  // Something shared to Keo starts a new chat.
  const waiting = useWaiting();
  useEffect(() => {
    if (waiting === 'chat') setOpen(null);
  }, [waiting]);
  if (!chat)
    return (
      <Screen title="Chat" right={<AccountButton />}>
        <Empty title="Opening your chats…" body="Getting your conversations ready." />
      </Screen>
    );
  return (
    <>
      <Thread key={open ?? 'new'} id={open} onCreated={setOpen} onNew={() => setOpen(null)} onHistory={() => setHistory(true)} />
      <ChatList
        origin="phone"
        title="Your chats"
        visible={history}
        onClose={() => setHistory(false)}
        onPick={(id) => {
          setHistory(false);
          setOpen(id);
        }}
        onNew={() => {
          setHistory(false);
          setOpen(null);
        }}
      />
    </>
  );
}

/** When a chat last changed, the way a messenger says it. */
export function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (now.getTime() - d.getTime() < 6 * 86_400_000) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

/** A sheet listing the phone's chats or the PC's, with search. */
export function ChatList({ origin, title, visible, onClose, onPick, onNew }: { origin: 'phone' | 'pc'; title: string; visible: boolean; onClose: () => void; onPick: (id: string) => void; onNew?: () => void }) {
  const { chat, chatRev } = useKeo();
  const inset = useSafeAreaInsets();
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (visible) void chat?.store.summaries().then((all) => setItems(all.filter((c) => c.origin === origin)));
  }, [chat, chatRev, visible, origin]);
  const q = query.trim().toLowerCase();
  const shown = q ? items.filter((c) => c.title.toLowerCase().includes(q) || c.preview.toLowerCase().includes(q)) : items;
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <View style={{ flex: 1, backgroundColor: color.bg, paddingTop: Platform.OS === 'android' ? inset.top + space.sm : space.lg, paddingHorizontal: space.lg }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.md }}>
          <Text style={[type.display, { flex: 1, fontSize: 26 }]}>{title}</Text>
          {onNew && (
            <Pressable accessibilityRole="button" accessibilityLabel="New chat" onPress={onNew} style={styles.round}>
              <Ionicons name="add" size={20} color={color.text} />
            </Pressable>
          )}
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.round}>
            <Ionicons name="close" size={20} color={color.text} />
          </Pressable>
        </View>
        <TextInput style={styles.search} placeholder="Search" placeholderTextColor={color.text3} value={query} onChangeText={setQuery} />
        <FlatList
          data={shown}
          keyExtractor={(c) => c.id}
          contentContainerStyle={{ paddingBottom: space.xxl }}
          ListEmptyComponent={<Empty title={q ? 'Nothing matches' : 'No chats yet'} body={q ? 'Try another word.' : origin === 'phone' ? 'Ask Keo anything to start one.' : 'Chats from your PC show up here.'} />}
          renderItem={({ item }) => <ChatRow item={item} onPress={() => onPick(item.id)} />}
        />
      </View>
    </Modal>
  );
}

export function ChatRow({ item, onPress, working }: { item: ConversationSummary; onPress: () => void; working?: boolean }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.row, pressed && { backgroundColor: color.glass2 }]}>
      <View style={[styles.rowDot, working && { backgroundColor: color.warn }]} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[type.body, { fontFamily: font.medium }]} numberOfLines={1}>
          {item.title}
        </Text>
        {item.preview ? (
          <Text style={type.small} numberOfLines={1}>
            {working ? 'Working… ' : ''}
            {item.preview}
          </Text>
        ) : null}
      </View>
      <Text style={[type.small, { fontSize: 12, color: color.text3 }]}>{when(item.updatedAt)}</Text>
    </Pressable>
  );
}

const SUGGESTIONS = ['Help me plan a scholarship application', 'Explain something I’m stuck on', 'Write a message for me'];

/** Words that fade and rise in when they first show (replies, the greeting). */
function Rise({ children, delay = 0 }: { children: React.ReactNode; delay?: number }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(v, { toValue: 1, duration: 380, delay, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [v, delay]);
  return <Animated.View style={{ opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }}>{children}</Animated.View>;
}

/**
 * One conversation. On the phone (no `pc`): Keo answers here. With `pc`: a chat that runs on the PC —
 * what you write goes to the PC's Keo, its live progress shows here, and its reply arrives by sync.
 */
export function Thread({
  id,
  onCreated,
  onNew,
  onHistory,
  onBack,
  pc,
}: {
  id: string | null;
  onCreated: (id: string) => void;
  onNew?: () => void;
  onHistory?: () => void;
  onBack?: () => void;
  pc?: { id: string; name: string; online: boolean };
}) {
  const { chat, chatRev, client, remote } = useKeo();
  const inset = useSafeAreaInsets();
  const [conv, setConv] = useState<PhoneConversation | null>(null);
  const [msgs, setMsgs] = useState<PhoneMessage[]>([]);
  const [text, setText] = useState('');
  const [voice, setVoice] = useState(false);
  const [pics, setPics] = useState<Attachment[]>([]);
  /** A message sent to the PC that has no reply yet (PC chats only). */
  const [sentToPc, setSentToPc] = useState<{ text: string; at: string } | null>(null);

  // What was shared to Keo is put in the message; the user writes the rest and sends it.
  const waiting = useWaiting();
  useEffect(() => {
    if (id || waiting !== (pc ? 'pc' : 'chat')) return;
    const h = take(pc ? 'pc' : 'chat');
    if (!h) return;
    setText((t) => (t.trim() ? `${t}\n${h.text}` : h.text));
    if (h.to === 'chat') setPics((p) => [...p, ...h.pics].slice(0, 4));
  }, [waiting, id, pc]);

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
  const live = id && !pc ? controller.live(id) : null;
  const pcTask = pc && id ? remote.snapshot.tasks.find((t) => t.deviceId === pc.id && t.conversationId === id && !TERMINAL_REMOTE_TASK.has(t.state)) : undefined;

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
  }, [msgs.length, live?.text, sentToPc, pcTask?.latest]);
  // The PC's reply arrived (by sync): the "sent" note goes. While waiting, sync a little more often.
  useEffect(() => {
    if (!sentToPc) return;
    if (msgs.some((m) => m.role === 'assistant' && m.createdAt > sentToPc.at && m.status !== 'streaming')) {
      setSentToPc(null);
      return;
    }
    const t = setInterval(() => void chat?.sync.sync(), 5000);
    return () => clearInterval(t);
  }, [sentToPc, msgs, chat]);

  const tap = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);

  const send = async (words0?: string) => {
    const words = (words0 ?? text).trim();
    if (!words && !pics.length) return;
    tap();
    const attached = pics;
    if (words0 === undefined) {
      setText('');
      setPics([]);
    }
    try {
      if (pc) {
        const cid = id ?? newId();
        await client.ask(pc.id, words, { conversationId: cid });
        setSentToPc({ text: words, at: new Date().toISOString() });
        if (!id) onCreated(cid);
        return;
      }
      const cid = await controller.send(id, words, { attachments: attached });
      if (!id) onCreated(cid);
    } catch (e) {
      if (words0 === undefined) {
        setText(words);
        setPics(attached);
      }
      Alert.alert('Not sent', e instanceof Error ? e.message : String(e));
    }
  };

  const title = conv?.title ?? (pc ? (sentToPc ? sentToPc.text.slice(0, 40) : 'New chat on your PC') : 'New chat');
  const busy = pc ? !!sentToPc || !!pcTask : !!(id && controller.busy(id));
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, backgroundColor: color.bg }}>
      <View style={[styles.head, { paddingTop: inset.top + space.sm }]}>
        {onBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} hitSlop={12} style={styles.round}>
            <Ionicons name="chevron-back" size={22} color={color.text} />
          </Pressable>
        ) : onHistory ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Your chats" onPress={onHistory} hitSlop={8} style={styles.round}>
            <Ionicons name="menu" size={20} color={color.text} />
          </Pressable>
        ) : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[type.title, { fontSize: 17 }]} numberOfLines={1}>
            {title}
          </Text>
          {pc ? (
            <Text style={[type.small, { fontSize: 12 }]} numberOfLines={1}>
              On {pc.name} · {pc.online ? 'online' : 'offline — it runs when the PC is back'}
            </Text>
          ) : null}
        </View>
        {onNew && (
          <Pressable accessibilityRole="button" accessibilityLabel="New chat" onPress={onNew} hitSlop={8} style={styles.round}>
            <Ionicons name="add" size={20} color={color.text} />
          </Pressable>
        )}
        {!pc && <AccountButton />}
      </View>
      <ScrollView ref={scroll} contentContainerStyle={{ padding: space.lg, gap: space.lg, flexGrow: 1 }} keyboardShouldPersistTaps="handled">
        {msgs.length === 0 && !sentToPc && (
          <Rise>
            <View style={{ gap: space.md, paddingTop: space.xl }}>
              <KeoFace size={48} />
              <Text style={[type.display, { fontSize: 26, lineHeight: 32 }]}>{pc ? `What should ${pc.name} do?` : 'What do you want to get done?'}</Text>
              <Text style={type.small}>{pc ? 'Keo on your PC does it with its own tools and asks you before anything that sends, buys or deletes.' : 'Ask anything: a plan, a problem, advice, a message to write. Keo searches the web when facts matter.'}</Text>
              {!pc && (
                <View style={{ gap: space.sm, marginTop: space.sm }}>
                  {SUGGESTIONS.map((s, i) => (
                    <Rise key={s} delay={120 + i * 70}>
                      <Pressable accessibilityRole="button" onPress={() => void send(s)} style={({ pressed }) => [styles.suggest, pressed && { backgroundColor: color.glass3 }]}>
                        <Text style={type.body}>{s}</Text>
                      </Pressable>
                    </Rise>
                  ))}
                </View>
              )}
            </View>
          </Rise>
        )}
        {msgs.map((m) => (
          <Bubble
            key={m.id}
            m={m}
            live={live?.messageId === m.id ? live.text : null}
            onAnswer={id ? (words) => void send(words) : undefined}
          />
        ))}
        {sentToPc && !msgs.some((m) => m.role === 'user' && m.content === sentToPc.text && m.createdAt >= sentToPc.at.slice(0, 16)) && (
          <View style={{ alignSelf: 'flex-end', maxWidth: '85%' }}>
            <View style={styles.user}>
              <Text style={type.body}>{sentToPc.text}</Text>
            </View>
          </View>
        )}
        {pc && (sentToPc || pcTask) && (
          <View style={styles.working}>
            <Thinking />
            <Text style={[type.small, { flex: 1 }]} numberOfLines={2}>
              {pcTask ? `${pcTask.stage ?? 'Working'}${pcTask.latest ? ` — ${pcTask.latest}` : ''}` : pc.online ? `Sent to ${pc.name}. Keo is starting…` : `Waiting for ${pc.name} to come online (up to 24 hours).`}
            </Text>
          </View>
        )}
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
        {!pc && (
          <Pressable accessibilityRole="button" accessibilityLabel="Add a picture" onPress={addPicture} disabled={pics.length >= 4} style={[styles.plus, pics.length >= 4 && { opacity: 0.4 }]}>
            <Ionicons name="add" size={22} color={color.text} />
          </Pressable>
        )}
        <TextInput style={styles.input} placeholder={pc ? `Tell ${pc.name}’s Keo…` : 'Message Keo'} placeholderTextColor={color.text3} value={text} onChangeText={setText} multiline maxLength={pc ? 4000 : 8000} />
        {!pc && id && busy ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Stop" onPress={() => controller.stop(id)} style={styles.send}>
            <Ionicons name="stop" size={18} color={color.onChrome} />
          </Pressable>
        ) : text.trim() || pics.length || pc ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Send" disabled={!text.trim() && !pics.length} onPress={() => void send()} style={[styles.send, !text.trim() && !pics.length && { opacity: 0.4 }]}>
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

/** Three dots that pulse while Keo works. */
export function Thinking() {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(v, { toValue: 1, duration: 1100, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [v]);
  return (
    <View style={{ flexDirection: 'row', gap: 4 }}>
      {[0, 1, 2].map((i) => (
        <Animated.View
          key={i}
          style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color.text, opacity: v.interpolate({ inputRange: [0, (i + 0.5) / 3, 1], outputRange: [0.25, 1, 0.25] }) }}
        />
      ))}
    </View>
  );
}

/** The next-step box Keo put under a reply on the PC: what is done, and one question with answer buttons. */
type NextStepMeta = { recap?: string; question?: string; options: string[] };

function NextStep({ data, onAnswer }: { data: NextStepMeta; onAnswer?: (words: string) => void }) {
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <View style={styles.next}>
      {data.recap ? <Text style={type.small}>{data.recap}</Text> : null}
      {data.question ? <Text style={[type.body, { fontFamily: font.medium, marginTop: data.recap ? space.sm : 0 }]}>{data.question}</Text> : null}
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

/** Copies text to the phone's clipboard, with a tap of feedback; says "Copied" for a moment. */
function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return [
    copied,
    (text: string) => {
      void Clipboard.setStringAsync(text).then(() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1600);
      });
    },
  ];
}

function Bubble({ m, live, onAnswer }: { m: PhoneMessage; live: string | null; onAnswer?: (words: string) => void }) {
  const [copied, copy] = useCopy();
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
          // Long-press your own message to copy it.
          <Pressable accessibilityHint="Long-press to copy" onLongPress={() => copy(m.content)} delayLongPress={350} style={({ pressed }) => [styles.user, pressed && { opacity: 0.85 }]}>
            <Text style={type.body}>{m.content}</Text>
          </Pressable>
        ) : null}
        {copied && <Text style={[type.small, { fontSize: 12, color: color.text3 }]}>Copied</Text>}
      </View>
    );
  }
  if (m.role === 'note') return <Text style={[type.small, { textAlign: 'center' }]}>{m.content}</Text>;
  const text = live ?? m.content;
  const asked = (m.meta.askedPc as Array<{ request: string }> | undefined) ?? [];
  const error = typeof m.meta.error === 'string' ? m.meta.error : null;
  // Keo's next-step buttons: from the phone's reply itself, or the box Keo showed on the PC.
  const own = m.meta.nextStep as NextStepMeta | undefined;
  const next = own && Array.isArray(own.options) ? own : ((m.meta.tools as Array<{ nextStep?: NextStepMeta }> | undefined) ?? []).map((t) => t.nextStep).filter((n): n is NextStepMeta => !!n && typeof n.recap === 'string').pop();
  const pictures = ((m.meta.pictures as MadePicture[] | undefined) ?? []).filter((p) => typeof p?.uri === 'string');
  // One chip per website (five pages of one site are one source to the reader).
  const sources = ((m.meta.sources as Array<{ title: string; url: string }> | undefined) ?? []).filter((x, i, all) => typeof x?.url === 'string' && all.findIndex((y) => typeof y?.url === 'string' && hostOf(y.url) === hostOf(x.url)) === i).slice(0, 5);
  return (
    <View style={{ gap: space.xs }}>
      {m.status === 'streaming' && !text ? <Thinking /> : text ? <Rich text={text} /> : null}
      {pictures.length > 0 && <MadePictures list={pictures} />}
      {sources.length > 0 && m.status !== 'streaming' && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.xs }}>
          {sources.map((x) => (
            <Pressable key={x.url} accessibilityRole="link" accessibilityLabel={x.title} onPress={() => void Linking.openURL(x.url)} style={styles.source}>
              <Ionicons name="globe-outline" size={12} color={color.text3} />
              <Text style={[type.small, { fontSize: 12 }]} numberOfLines={1}>
                {hostOf(x.url)}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {m.status !== 'streaming' && text.trim() ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Copy reply" onPress={() => copy(plainText(text))} hitSlop={10} style={({ pressed }) => [styles.copy, pressed && { backgroundColor: color.glass2 }]}>
          <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={14} color={color.text3} />
          <Text style={[type.small, { fontSize: 12, color: color.text3 }]}>{copied ? 'Copied' : 'Copy'}</Text>
        </Pressable>
      ) : null}
      {asked.length > 0 && <Text style={[type.small, { color: color.text3 }]}>Asked your PC: {asked.map((a) => `“${a.request}”`).join(', ')}</Text>}
      {m.status === 'cancelled' && <Text style={[type.small, { color: color.text3 }]}>Stopped.</Text>}
      {m.status === 'interrupted' && <Text style={[type.small, { color: color.text3 }]}>The app closed before this finished.</Text>}
      {m.status === 'error' && <Text style={[type.small, { color: color.bad }]}>{error ?? 'Something went wrong.'}</Text>}
      {next && <NextStep data={{ ...next, options: Array.isArray(next.options) ? next.options : [] }} onAnswer={onAnswer} />}
    </View>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 30);
  }
}

const styles = StyleSheet.create({
  copy: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', paddingVertical: 3, paddingHorizontal: 8, borderRadius: 12 },
  source: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: 180, borderWidth: 1, borderColor: color.hair, borderRadius: 12, paddingVertical: 3, paddingHorizontal: 8 },
  round: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: color.hair2, alignItems: 'center', justifyContent: 'center' },
  search: { height: 42, borderRadius: radius.pill, borderWidth: 1, borderColor: color.hair, backgroundColor: color.glass, color: color.text, paddingHorizontal: space.lg, fontFamily: font.regular, fontSize: 15, marginBottom: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, paddingHorizontal: space.xs, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.hair, borderRadius: radius.sm },
  rowDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: 'transparent' },
  suggest: { paddingVertical: 14, paddingHorizontal: space.lg, borderRadius: radius.md, backgroundColor: color.glass2, borderWidth: 1, borderColor: color.hair },
  working: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.hair, backgroundColor: color.glass },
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
