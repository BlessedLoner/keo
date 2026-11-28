import type { ChatEngine } from './chatEngine';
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
  now?: () => number;
}

export class ChatController {
  private readonly running = new Map<string, { controller: AbortController; messageId: string; text: string }>();
  private readonly finished = new Map<string, (m: PhoneMessage) => void>();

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
  async send(conversationId: string | null, text: string, o: { voice?: boolean; onDone?: (m: PhoneMessage) => void } = {}): Promise<string> {
    const s = this.d.store;
    const words = text.trim();
    if (!words) throw new Error('Write something first.');
    let conv = conversationId ? await s.conversation(conversationId) : null;
    if (conversationId && this.running.has(conversationId)) throw new Error('Keo is still answering. Wait, or press Stop.');
    const at = this.iso();
    if (!conv) {
      conv = { id: newId(), title: titleFrom(words), projectId: null, createdAt: at, updatedAt: at };
      await s.saveConversation(conv);
    }
    const id = conv.id;
    await s.saveMessage({ id: newId(), conversationId: id, role: 'user', content: words, status: 'complete', createdAt: at, meta: { from: 'phone', ...(o.voice ? { spoken: true } : {}) } });
    const reply: PhoneMessage = { id: newId(), conversationId: id, role: 'assistant', content: '', status: 'streaming', createdAt: new Date(Date.parse(at) + 1).toISOString(), meta: { from: 'phone' } };
    await s.saveMessage(reply);
    await s.saveConversation({ ...conv, updatedAt: reply.createdAt });
    const controller = new AbortController();
    this.running.set(id, { controller, messageId: reply.id, text: '' });
    if (o.onDone) this.finished.set(reply.id, o.onDone);
    this.d.changed(id);
    void this.run(id, reply, controller, !!o.voice);
    return id;
  }

  private async run(id: string, reply: PhoneMessage, controller: AbortController, voice: boolean): Promise<void> {
    const s = this.d.store;
    const history = (await s.messages(id)).filter((m) => m.id !== reply.id);
    let final: PhoneMessage;
    try {
      const r = await this.d.engine.reply(
        history,
        (soFar) => {
          const cur = this.running.get(id);
          if (cur) cur.text = soFar;
          this.d.changed(id);
        },
        controller.signal,
        { voice },
      );
      final = { ...reply, content: r.text, status: 'complete', meta: { ...reply.meta, ...(r.steps.length ? { askedPc: r.steps.map((x) => ({ request: x.request.slice(0, 300), answer: x.answer.slice(0, 600) })) } : {}) } };
    } catch (e) {
      const soFar = this.running.get(id)?.text ?? '';
      if (controller.signal.aborted) final = { ...reply, content: soFar || 'Stopped.', status: 'cancelled' };
      else final = { ...reply, content: soFar, status: 'error', meta: { ...reply.meta, error: e instanceof Error ? e.message : String(e) } };
    }
    await s.saveMessage(final);
    this.running.delete(id);
    this.finished.get(reply.id)?.(final);
    this.finished.delete(reply.id);
    this.d.changed(id);
    this.d.synced?.();
  }
}
