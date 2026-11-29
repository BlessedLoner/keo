import type { PhoneMessage } from './chatStore';

/**
 * Keo's replies on the phone: the conversation goes to Keo Cloud's AI (the same account, plan and
 * allowance as the PC), the answer streams in word by word, and when the user asks about their PC
 * or wants it to do something, Keo asks the PC's own Keo (through Keo Remote) instead of guessing.
 * Pure (no React Native): the app passes in the streaming transport.
 */

/** Streams a POST; calls onText with each new piece of the body as it arrives. */
export type StreamPost = (url: string, init: { headers: Record<string, string>; body: string }, onText: (chunk: string) => void, signal: AbortSignal) => Promise<{ status: number; body: string }>;

export interface ChatEngineDeps {
  gatewayUrl: string;
  token: () => Promise<string | null>;
  stream: StreamPost;
  model: () => string;
  /** What Keo Remote knows about the PC right now (null when none is connected). */
  pcContext: () => string | null;
  /** Asks the PC's Keo; null when there is no PC to ask. */
  askPc: ((request: string, signal: AbortSignal) => Promise<string>) | null;
  now?: () => Date;
}

export interface ReplyResult {
  text: string;
  /** What Keo did on the way (shown under the reply). */
  steps: Array<{ kind: 'ask_pc'; request: string; answer: string }>;
}

const ASK_PC = {
  type: 'function',
  function: {
    name: 'ask_my_pc',
    description:
      "Ask the Keo running on the user's PC. Use it for anything about the PC or the work on it (progress of a build or an export, files, what is running) and when the user wants the PC to do something. The PC's Keo answers from its real state and acts under its own permission rules (it asks for approval when needed). Write the request in the user's own words.",
    parameters: { type: 'object', properties: { request: { type: 'string', description: 'What to ask or tell the PC’s Keo.' } }, required: ['request'] },
  },
} as const;

export function systemPrompt(pc: string | null, now: Date, voice = false): string {
  return [
    'You are Keo, the user’s creative AI, here in the Keo app on their phone. Be warm, brief and practical; plain text with short paragraphs (markdown bold and lists are fine).',
    `Now: ${now.toISOString()}.`,
    pc
      ? `The user’s PC also runs Keo (Keo Remote). Its current state:\n${pc}\nFor anything about the PC or work on it, or when the user wants the PC to do something, call ask_my_pc — never guess progress or claim the PC did something it did not report. If the PC is offline, say the request will wait for it.`
      : 'No PC is connected to this account yet. If the user wants Keo on their PC to do something, tell them to turn on Keo Remote in Keo on the PC (Settings → Phone).',
    'You cannot operate this phone or its apps. Never invent results.',
    ...(voice ? ['The user is talking to you by voice and your reply will be spoken aloud: answer in one to three short, natural sentences, like a person talking. No lists, headings, markdown or links.'] : []),
  ].join('\n\n');
}

interface ToolCall {
  id: string;
  name: string;
  args: string;
}

export class ChatEngine {
  constructor(private readonly d: ChatEngineDeps) {}

  /** `images`: pictures (data URLs) by message id, for the messages that have them (the latest few). */
  async reply(history: PhoneMessage[], onText: (soFar: string) => void, signal: AbortSignal, o: { voice?: boolean; images?: Record<string, string[]> } = {}): Promise<ReplyResult> {
    const steps: ReplyResult['steps'] = [];
    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: systemPrompt(this.d.pcContext(), this.d.now?.() ?? new Date(), o.voice) },
      ...history
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && (m.content.trim() || o.images?.[m.id]?.length) && m.status !== 'streaming')
        .slice(-30)
        .map((m) => {
          const pics = m.role === 'user' ? (o.images?.[m.id] ?? []) : [];
          const text = m.content.slice(0, 12_000) || 'What do you see?';
          return pics.length ? { role: m.role, content: [{ type: 'text', text }, ...pics.map((url) => ({ type: 'image_url', image_url: { url } }))] } : { role: m.role, content: text };
        }),
    ];
    let shown = '';
    for (let round = 0; round < 4; round++) {
      const { text, calls } = await this.once(messages, (t) => onText(shown + t), signal, round < 3 && !!this.d.askPc);
      if (!calls.length) return { text: shown + text, steps };
      shown += text ? `${text}\n\n` : '';
      messages.push({ role: 'assistant', content: text || null, tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) });
      for (const c of calls) {
        let request = '';
        try {
          request = String((JSON.parse(c.args || '{}') as { request?: unknown }).request ?? '').trim();
        } catch {
          /* answered below */
        }
        let answer: string;
        if (c.name !== 'ask_my_pc' || !this.d.askPc) answer = 'That tool is not available here.';
        else if (!request) answer = 'No request was given.';
        else {
          onText(`${shown}_Asking your PC…_`);
          try {
            answer = await this.d.askPc(request, signal);
          } catch (e) {
            answer = `Could not reach the PC: ${e instanceof Error ? e.message : String(e)}`;
          }
          steps.push({ kind: 'ask_pc', request, answer });
        }
        messages.push({ role: 'tool', tool_call_id: c.id, content: answer.slice(0, 8000) });
      }
    }
    return { text: shown.trim() || 'I could not finish that. Try again.', steps };
  }

  /** One model call, streamed. */
  private async once(messages: Array<Record<string, unknown>>, onText: (t: string) => void, signal: AbortSignal, tools: boolean): Promise<{ text: string; calls: ToolCall[] }> {
    const token = await this.d.token();
    if (!token) throw new Error('Sign in to your Keo account first.');
    const body = JSON.stringify({ model: this.d.model(), stream: true, messages, ...(tools ? { tools: [ASK_PC] } : {}) });
    const sse = new SseReader();
    let text = '';
    const calls: ToolCall[] = [];
    const take = (chunk: string) => {
      for (const d of sse.push(chunk)) {
        const delta = d.choices?.[0]?.delta;
        if (!delta) continue;
        if (delta.content) {
          text += delta.content;
          onText(text);
        }
        for (const tc of delta.tool_calls ?? []) {
          const i = tc.index ?? calls.length;
          calls[i] ??= { id: '', name: '', args: '' };
          if (tc.id) calls[i]!.id = tc.id;
          if (tc.function?.name) calls[i]!.name += tc.function.name;
          if (tc.function?.arguments) calls[i]!.args += tc.function.arguments;
        }
      }
    };
    const r = await this.d.stream(`${this.d.gatewayUrl}/chat/completions`, { headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'text/event-stream' }, body }, take, signal);
    if (r.status !== 200) {
      let msg = `Keo Cloud answered ${r.status}.`;
      try {
        msg = (JSON.parse(r.body) as { error?: { message?: string } }).error?.message ?? msg;
      } catch {
        /* not JSON */
      }
      throw new Error(msg);
    }
    take('\n');
    return { text, calls: calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${i}` })) };
  }
}

type SseData = { choices?: Array<{ delta?: { content?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }> };

/** Server-sent events, line by line, across chunk boundaries. */
export class SseReader {
  private tail = '';
  push(chunk: string): SseData[] {
    this.tail += chunk;
    const lines = this.tail.split('\n');
    this.tail = lines.pop() ?? '';
    const out: SseData[] = [];
    for (const raw of lines) {
      const l = raw.trim();
      if (!l.startsWith('data:')) continue;
      const v = l.slice(5).trim();
      if (!v || v === '[DONE]') continue;
      try {
        out.push(JSON.parse(v) as SseData);
      } catch {
        /* a line that is not JSON (a comment, a keep-alive) */
      }
    }
    return out;
  }
}

/** The PC's state in a few lines, for Keo's context. */
export function describePc(s: import('../../../src/shared/remoteProtocol').RemoteSnapshot, pcId: string | null): string | null {
  const pc = s.devices.find((d) => d.id === pcId);
  if (!pc) return null;
  const live = s.tasks.filter((t) => t.deviceId === pc.id && !['completed', 'failed', 'cancelled'].includes(t.state)).slice(0, 5);
  const recent = s.activity.slice(0, 4);
  return [
    `- ${pc.name}: ${pc.online ? (pc.busy ? `online, busy (${pc.activity ?? 'working'})` : 'online, idle') : `offline${pc.lastSeenAt ? ` since ${pc.lastSeenAt}` : ''}`}`,
    ...live.map((t) => `- Working on: ${t.title} — ${t.state}${t.stage ? `, ${t.stage}` : ''}${t.latest ? ` (latest: ${t.latest.slice(0, 160)})` : ''}`),
    ...recent.map((a) => `- Recently: ${a.title}${a.detail ? ` — ${a.detail.slice(0, 120)}` : ''}`),
  ].join('\n');
}

/** A short title from the first thing the user said. */
export function titleFrom(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 48 ? `${t.slice(0, 46).replace(/\s\S*$/, '')}…` : t || 'New conversation';
}
