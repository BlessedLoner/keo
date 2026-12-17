import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { Alert, Image, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { RemoteApproval } from '../../../src/shared/remoteProtocol';
import { pendingApprovals, primaryPc } from '../lib/remoteState';
import { useKeo } from '../keo';
import { color, font, radius, space, type } from '../theme';
import { Button, Empty, Glass, Screen } from '../ui';
import { AccountButton } from './Account';
import { when } from './Chat';

/** A question Keo left under its last reply (its next-step box), not answered yet. */
export interface OpenQuestion {
  conversationId: string;
  title: string;
  origin: 'phone' | 'pc';
  recap: string | null;
  question: string;
  options: string[];
  at: string;
}

/**
 * Needs you: one inbox. Waiting first — approvals (the exact action; approving needs the PIN set on
 * the PC) and questions Keo asked (answer with a tap) — then what Keo finished or could not do.
 */
export function NeedsYou() {
  const { remote, client, chat, chatRev } = useKeo();
  const waiting = pendingApprovals(remote.snapshot);
  const [open, setOpen] = useState<RemoteApproval | null>(null);
  const [filter, setFilter] = useState<'waiting' | 'done' | 'all'>('waiting');
  const [questions, setQuestions] = useState<OpenQuestion[]>([]);
  const [answered, setAnswered] = useState<Record<string, string>>({});
  const pc = primaryPc(remote.snapshot);
  const history = remote.snapshot.activity.slice(0, 40);

  useEffect(() => {
    if (!chat) return;
    let gone = false;
    void (async () => {
      const out: OpenQuestion[] = [];
      for (const c of (await chat.store.summaries()).slice(0, 25)) {
        const ms = await chat.store.messages(c.id);
        const last = [...ms].reverse().find((m) => m.role !== 'note');
        if (!last || last.role !== 'assistant' || last.status !== 'complete') continue;
        const own = last.meta.nextStep as { question?: string; options?: string[] } | undefined;
        const pcBox = ((last.meta.tools as Array<{ nextStep?: { recap?: string; question?: string; options?: string[] } }> | undefined) ?? []).map((t) => t.nextStep).filter(Boolean).pop();
        const box = own?.question ? own : pcBox;
        if (!box?.question || !Array.isArray(box.options) || !box.options.length) continue;
        out.push({ conversationId: c.id, title: c.title, origin: c.origin, recap: (pcBox && 'recap' in pcBox ? pcBox.recap : null) ?? null, question: box.question, options: box.options.slice(0, 3), at: last.createdAt });
      }
      if (!gone) setQuestions(out.slice(0, 8));
    })();
    return () => {
      gone = true;
    };
  }, [chat, chatRev]);

  const answer = async (q: OpenQuestion, words: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    setAnswered((a) => ({ ...a, [q.conversationId]: words }));
    try {
      if (q.origin === 'pc') {
        if (!pc) throw new Error('No PC is connected.');
        await client.ask(pc.id, words, { conversationId: q.conversationId });
      } else await chat!.controller.send(q.conversationId, words, { attachments: [] });
    } catch (e) {
      setAnswered((a) => {
        const { [q.conversationId]: _gone, ...rest } = a;
        return rest;
      });
      Alert.alert('Not sent', e instanceof Error ? e.message : String(e));
    }
  };

  const showWaiting = filter !== 'done';
  const showDone = filter !== 'waiting';
  const waitingCount = waiting.length + questions.filter((q) => !answered[q.conversationId]).length;

  return (
    <Screen title="Needs you" right={<AccountButton />}>
      <View style={{ flexDirection: 'row', gap: space.sm, marginBottom: space.md }}>
        {(['waiting', 'done', 'all'] as const).map((f) => (
          <Pressable key={f} accessibilityRole="button" accessibilityState={{ selected: filter === f }} onPress={() => setFilter(f)} style={[styles.chip, filter === f && styles.chipOn]}>
            <Text style={[type.small, { color: filter === f ? color.onChrome : color.text2, fontFamily: font.medium }]}>{f === 'waiting' ? `Waiting${waitingCount ? ` · ${waitingCount}` : ''}` : f === 'done' ? 'Done' : 'All'}</Text>
          </Pressable>
        ))}
      </View>
      <ScrollView contentContainerStyle={{ gap: space.md, paddingBottom: space.xxl }}>
        {showWaiting && waitingCount === 0 && filter === 'waiting' && <Empty title="All clear" body="When Keo needs your OK or asks what to do next, it shows here." />}
        {showWaiting &&
          waiting.map((a) => (
            <View key={a.approvalId} style={[styles.card, { borderColor: 'rgba(245,165,36,0.4)' }]}>
              <View style={styles.kicker}>
                <Ionicons name="shield-checkmark-outline" size={14} color={color.warn} />
                <Text style={[type.label, { color: color.warn }]}>APPROVAL · expires {new Date(a.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
              </View>
              <Text style={[type.body, { fontFamily: font.medium }]}>{a.action}</Text>
              {a.target && <Text style={type.small}>To: {a.target}</Text>}
              {a.details ? (
                <Text style={[type.small, styles.quote]} numberOfLines={3}>
                  {a.details}
                </Text>
              ) : null}
              <Button label="Review and decide" onPress={() => setOpen(a)} />
            </View>
          ))}
        {showWaiting &&
          questions
            .filter((q) => !answered[q.conversationId])
            .map((q) => (
              <View key={q.conversationId} style={styles.card}>
                <Text style={type.label}>
                  KEO ASKS · {q.origin === 'pc' ? (pc?.name ?? 'PC') : 'Phone'} · {when(q.at)}
                </Text>
                <Text style={[type.small, { color: color.text3 }]} numberOfLines={1}>
                  {q.title}
                </Text>
                {q.recap ? (
                  <Text style={type.small} numberOfLines={4}>
                    {q.recap}
                  </Text>
                ) : null}
                <Text style={[type.body, { fontFamily: font.medium }]}>{q.question}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
                  {q.options.map((o, k) => (
                    <Pressable key={o} accessibilityRole="button" onPress={() => void answer(q, o)} style={[styles.option, k === 0 && styles.optionMain]}>
                      <Text style={[type.small, { color: k === 0 ? color.onChrome : color.text, fontFamily: font.medium }]}>{o}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ))}
        {showWaiting && Object.keys(answered).length > 0 && filter !== 'all' && (
          <Text style={[type.small, { textAlign: 'center' }]}>Answered: Keo is on it. The reply shows in the chat.</Text>
        )}
        {showDone && history.length > 0 && <Text style={[type.label, { marginTop: space.sm }]}>FINISHED AND RECENT</Text>}
        {showDone &&
          history.map((h) => {
            const bad = /didn.t|could not|failed|declined|stopped/i.test(`${h.title} ${h.detail ?? ''}`);
            return (
              <View key={h.id} style={styles.done}>
                <View style={[styles.doneIcon, bad && { backgroundColor: 'rgba(255,107,107,0.12)' }]}>
                  <Ionicons name={bad ? 'alert' : 'checkmark'} size={16} color={bad ? color.bad : color.ok} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[type.body, { fontFamily: font.medium }]} numberOfLines={2}>
                    {h.title}
                  </Text>
                  {h.detail ? (
                    <Text style={type.small} numberOfLines={2}>
                      {h.detail}
                    </Text>
                  ) : null}
                </View>
                <Text style={[type.small, { fontSize: 12, color: color.text3 }]}>{when(h.at)}</Text>
              </View>
            );
          })}
        {showDone && history.length === 0 && filter === 'done' && <Empty title="Nothing yet" body="What Keo finishes on your PC shows here." />}
      </ScrollView>
      {open && <Review a={open} pinSet={remote.snapshot.pinSet} onClose={() => setOpen(null)} decide={(d, pin) => client.decide(open.approvalId, open.inputHash, d, pin)} />}
    </Screen>
  );
}

/** The page the action is on (a helper's filled-in form), as the PC sees it now. Tap to see it bigger. */
function PagePicture({ uri }: { uri: string }) {
  const [ratio, setRatio] = useState(16 / 10);
  const [big, setBig] = useState(false);
  return (
    <>
      <Pressable accessibilityRole="imagebutton" accessibilityLabel="The page on your PC. Tap to see it bigger." onPress={() => setBig(true)} style={{ gap: 4 }}>
        <Image source={{ uri }} style={[styles.picture, { aspectRatio: ratio }]} resizeMode="contain" onLoad={(e) => e.nativeEvent.source.width > 0 && setRatio(e.nativeEvent.source.width / e.nativeEvent.source.height)} />
        <Text style={[type.small, { color: color.text3 }]}>The page on your PC, as it will be sent. Tap to see it bigger.</Text>
      </Pressable>
      {big && (
        <Modal animationType="fade" transparent onRequestClose={() => setBig(false)}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close the picture" style={styles.bigBackdrop} onPress={() => setBig(false)}>
            <ScrollView maximumZoomScale={4} minimumZoomScale={1} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
              <Image source={{ uri }} style={{ width: '100%', aspectRatio: ratio }} resizeMode="contain" />
            </ScrollView>
          </Pressable>
        </Modal>
      )}
    </>
  );
}

function Review({ a, pinSet, onClose, decide }: { a: RemoteApproval; pinSet: boolean; onClose: () => void; decide: (d: 'approve' | 'deny', pin?: string) => Promise<void> }) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (d: 'approve' | 'deny') => {
    if (d === 'approve' && !/^\d{4,8}$/.test(pin)) return setError('Enter your approval PIN.');
    setBusy(d);
    setError(null);
    try {
      await decide(d, pin);
      void Haptics.notificationAsync(d === 'approve' ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <ScrollView contentContainerStyle={{ gap: space.sm }}>
            <Text style={type.label}>KEO WANTS TO</Text>
            <Text style={type.title}>{a.action}</Text>
            {a.target && <Text style={type.small}>To: {a.target}</Text>}
            {a.reason && <Text style={[type.small, { color: color.warn }]}>{a.reason}</Text>}
            {a.picture ? <PagePicture uri={a.picture} /> : null}
            {a.details ? (
              <View style={styles.details}>
                <Text style={[type.small, { color: color.text, fontFamily: font.regular }]}>{a.details}</Text>
              </View>
            ) : null}
            {a.consequences.map((c) => (
              <Text key={c} style={type.small}>
                • {c}
              </Text>
            ))}
            {pinSet ? (
              <TextInput style={styles.pin} placeholder="Approval PIN" placeholderTextColor={color.text3} keyboardType="number-pad" secureTextEntry maxLength={8} value={pin} onChangeText={(v) => setPin(v.replace(/\D/g, ''))} />
            ) : (
              <Text style={[type.small, { color: color.warn }]}>Set an approval PIN on your PC first (Keo → Settings → Phone). Until then you can only decline here.</Text>
            )}
            {error && <Text style={[type.small, { color: color.bad }]}>{error}</Text>}
            <View style={{ gap: space.sm, marginTop: space.sm }}>
              {pinSet && <Button label="Approve" busy={busy === 'approve'} disabled={!!busy} onPress={() => void go('approve')} />}
              <Button kind="ghost" label="Decline" busy={busy === 'deny'} disabled={!!busy} onPress={() => void go('deny')} />
              <Button kind="ghost" label="Not now" disabled={!!busy} onPress={onClose} />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  chip: { height: 32, paddingHorizontal: 14, borderRadius: 16, borderWidth: 1, borderColor: color.hair2, alignItems: 'center', justifyContent: 'center' },
  chipOn: { backgroundColor: '#e8e9ec', borderColor: '#e8e9ec' },
  card: { borderRadius: radius.lg, padding: space.lg, gap: space.sm, backgroundColor: color.glass2, borderWidth: 1, borderColor: color.hair2 },
  kicker: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  quote: { color: color.text2, backgroundColor: color.glass, borderRadius: radius.sm, padding: space.md },
  option: { borderWidth: 1, borderColor: color.hair2, borderRadius: 18, paddingVertical: 8, paddingHorizontal: 14 },
  optionMain: { backgroundColor: '#e8e9ec', borderColor: '#e8e9ec' },
  done: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.hair },
  doneIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: 'rgba(62,207,142,0.12)', alignItems: 'center', justifyContent: 'center' },
  item: { paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hair, gap: 2, marginTop: space.sm },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '88%', backgroundColor: '#0d0d10', borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hair2, padding: space.xl },
  picture: { width: '100%', borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: color.hair2, backgroundColor: '#fff' },
  bigBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', padding: space.sm },
  details: { backgroundColor: color.glass2, borderRadius: radius.sm, padding: space.md, marginVertical: space.xs },
  pin: { height: 52, borderRadius: radius.md, borderWidth: 1, borderColor: color.hair2, color: color.text, paddingHorizontal: space.lg, fontFamily: font.semibold, fontSize: 20, letterSpacing: 6, marginTop: space.sm },
});
