import type { CallPc, ChatEngine, ChatPicture, MadePicture } from './chatEngine';
import { titleFrom } from './chatEngine';
import { newId, type ChatStore, type PhoneMessage } from './chatStore';

/**
 * Sending a message on the phone: the user's message is saved, Keo's reply streams in (the screen
 * shows it as it grows), then it is saved with how it really ended — finished, stopped, or the
 * reason it failed — and sync sends both to the user's other devices.
 */
export interface ChatControllerDeps {
  store: ChatStore;
  engine: Pick<ChatEngine, 'reply'>;
  /** Something changed in this conversation (the screen re-reads it). */
  changed: (conversationId: string) => void;
  /** Send the new messages to the other devices. */
  synced?: () => void;
  /** A picture kept on the phone, as a data URL for Keo's AI (null when it is gone). */
  loadImage?: (uri: string) => Promise<string | null>;
  now?: () => number;
}

/** A picture sent with a message (kept on the phone; only its name syncs). */
export interface Attachment {
  kind: 'image';
  name: string;
  uri: string;
}

/** The latest messages with pictures whose pictures go to Keo's AI (older ones are described by the chat). */
const PICTURE_MESSAGES = 3;

/** The conversation's pictures that can be changed, oldest first (the latest twelve). */
export function picturesOf(history: readonly PhoneMessage[]): ChatPicture[] {
  return history
    .flatMap((m): ChatPicture[] => {
      if (m.role === 'user') return (Array.isArray(m.meta.attachments) ? (m.meta.attachments as Attachment[]) : []).filter((a) => a.kind === 'image' && a.uri).map((a) => ({ uri: a.uri, by: 'user', about: m.content }));
      return (Array.isArray(m.meta.pictures) ? (m.meta.pictures as MadePicture[]) : []).filter((p) => p.uri).map((p) => ({ uri: p.uri, by: 'keo', about: p.prompt }));
    })
    .slice(-12);
}

export class ChatController {
  private readonly running = new Map<string, { controller: AbortController; messageId: string; text: string }>();
  private readonly finished = new Map<string, (m: PhoneMessage) => void>();
  /** On a call: what the user said that was never answered because they went on talking (by conversation). */
  private readonly unanswered = new Map<string, { id: string; text: string }>();

  constructor(private readonly d: ChatControllerDeps) {}

  private iso(): string {
    return new Date(this.d.now?.() ?? Date.now()).toISOString();
  }

  busy(conversationId: string): boolean {
    return this.running.has(conversationId);
  }

  /** The reply being written right now (id and text so far), if any. */
  live(conversationId: string): { messageId: string; text: string } | null {
    const r = this.running.get(conversationId);
    return r ? { messageId: r.messageId, text: r.text } : null;
  }

  stop(conversationId: string): void {
    this.running.get(conversationId)?.controller.abort();
  }

  /** Sends and waits for Keo's finished reply (voice: the reply is then spoken). */
  async sendAndWait(conversationId: string | null, text: string, o: { voice?: boolean } = {}): Promise<{ conversationId: string; reply: PhoneMessage }> {
    let resolve!: (m: PhoneMessage) => void;
    const done = new Promise<PhoneMessage>((r) => (resolve = r));
    const id = await this.send(conversationId, text, { ...o, onDone: (m) => resolve(m) });
    return { conversationId: id, reply: await done };
  }

  /** Sends `text` (in a new conversation when none is given); returns the conversation id. */
  /** `onText`: the reply so far, while it is written (a call says it sentence by sentence). */
  async send(conversationId: string | null, text: string, o: { voice?: boolean; onDone?: (m: PhoneMessage) => void; onText?: (soFar: string) => void; attachments?: Attachment[]; pc?: CallPc } = {}): Promise<string> {
    const s = this.d.store;
    const words = text.trim();
    const pics = (o.attachments ?? []).slice(0, 4);
    if (!words && !pics.length) throw new Error('Write something first.');
    let conv = conversationId ? await s.conversation(conversationId) : null;
    if (conversationId && this.running.has(conversationId)) throw new Error('Keo is still answering. Wait, or press Stop.');
    const at = this.iso();
    if (!conv) {
      conv = { id: newId(), title: titleFrom(words || 'Picture'), projectId: null, createdAt: at, updatedAt: at };
      await s.saveConversation(conv);
    }
    const id = conv.id;
    // The same sentence, now finished: it takes the place of its first half.
    const half = this.unanswered.get(id);
    this.unanswered.delete(id);
    if (half && o.voice && words.startsWith(half.text)) await s.deleteMessage(half.id);
    const mine = newId();
    await s.saveMessage({ id: mine, conversationId: id, role: 'user', content: words, status: 'complete', createdAt: at, meta: { from: 'phone', ...(o.voice ? { spoken: true } : {}), ...(pics.length ? { attachments: pics } : {}) } });
    const reply: PhoneMessage = { id: newId(), conversationId: id, role: 'assistant', content: '', status: 'streaming', createdAt: new Date(Date.parse(at) + 1).toISOString(), meta: { from: 'phone' } };
    await s.saveMessage(reply);
    await s.saveConversation({ ...conv, updatedAt: reply.createdAt });
    const controller = new AbortController();
    this.running.set(id, { controller, messageId: reply.id, text: '' });
    if (o.onDone) this.finished.set(reply.id, o.onDone);
    this.d.changed(id);
    void this.run(id, reply, controller, !!o.voice, o.onText, o.pc, { id: mine, text: words });
    return id;
  }

  /** Keeps what was said on a call outside Keo's AI: a command that went straight to the PC, the PC's news. */
  async note(conversationId: string | null, user: string | null, reply: string): Promise<string> {
    const s = this.d.store;
    const at = this.d.now?.() ?? Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const conv = (conversationId ? await s.conversation(conversationId) : null) ?? { id: newId(), title: titleFrom(user ?? 'Call'), projectId: null, createdAt: iso(at), updatedAt: iso(at) };
    await s.saveConversation({ ...conv, updatedAt: iso(at + 1) });
    if (user) await s.saveMessage({ id: newId(), conversationId: conv.id, role: 'user', content: user, status: 'complete', createdAt: iso(at), meta: { from: 'phone', spoken: true } });
    await s.saveMessage({ id: newId(), conversationId: conv.id, role: 'assistant', content: reply, status: 'complete', createdAt: iso(at + 1), meta: { from: 'phone' } });
    this.d.changed(conv.id);
    this.d.synced?.();
    return conv.id;
  }

  private async run(id: string, reply: PhoneMessage, controller: AbortController, voice: boolean, onText?: (soFar: string) => void, pc?: CallPc, asked?: { id: string; text: string }): Promise<void> {
    const s = this.d.store;
    const history = (await s.messages(id)).filter((m) => m.id !== reply.id);
    // The pictures of the latest few messages that have them go to Keo's AI as pictures.
    const images: Record<string, string[]> = {};
    if (this.d.loadImage) {
      const withPics = history.filter((m) => m.role === 'user' && Array.isArray(m.meta.attachments) && (m.meta.attachments as Attachment[]).some((a) => a.kind === 'image' && a.uri)).slice(-PICTURE_MESSAGES);
      for (const m of withPics) {
        const urls = (await Promise.all((m.meta.attachments as Attachment[]).filter((a) => a.uri).map((a) => this.d.loadImage!(a.uri).catch(() => null)))).filter((u): u is string => !!u);
        if (urls.length) images[m.id] = urls;
      }
    }
    const made: MadePicture[] = [];
    let final: PhoneMessage;
    try {
      const r = await this.d.engine.reply(
        history,
        (soFar) => {
          const cur = this.running.get(id);
          if (cur) cur.text = soFar;
          this.d.changed(id);
          try {
            onText?.(soFar);
          } catch {
            /* the listener's problem, never the reply's */
          }
        },
        controller.signal,
        { voice, images, pictures: picturesOf(history), onPicture: (p) => made.push(p), ...(pc ? { pc } : {}) },
      );
      final = {
        ...reply,
        content: r.text,
        status: 'complete',
        meta: {
          ...reply.meta,
          ...(r.steps.length ? { askedPc: r.steps.map((x) => ({ request: x.request.slice(0, 300), answer: x.answer.slice(0, 600) })) } : {}),
          ...(r.sources?.length ? { sources: r.sources.map((x) => ({ title: x.title.slice(0, 200), url: x.url.slice(0, 1000) })) } : {}),
          ...(r.nextStep ? { nextStep: r.nextStep } : {}),
        },
      };
    } catch (e) {
      const soFar = this.running.get(id)?.text ?? '';
      if (controller.signal.aborted) final = { ...reply, content: soFar, status: 'cancelled' };
      else final = { ...reply, content: soFar, status: 'error', meta: { ...reply.meta, error: e instanceof Error ? e.message : String(e) } };
    }
    // Whatever happened afterwards, a picture that was made is shown.
    if (made.length) final = { ...final, meta: { ...final.meta, pictures: made } };
    // Talked over before Keo said anything: there is no reply to keep.
    if (voice && final.status === 'cancelled' && !this.running.get(id)?.text) {
      await s.deleteMessage(reply.id);
      if (asked) this.unanswered.set(id, asked);
    } else await s.saveMessage(final);
    this.running.delete(id);
    this.finished.get(reply.id)?.(final);
    this.finished.delete(reply.id);
    this.d.changed(id);
    this.d.synced?.();
  }
}
