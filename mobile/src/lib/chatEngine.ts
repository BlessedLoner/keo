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
  /** The Keo Cloud model for this turn (the plan decides which are allowed; see pickModel). */
  model: (turn: { text: string; voice: boolean; images: boolean }) => string;
  /** Web search through Keo Cloud (the plan's daily searches); null when unavailable. */
  search?: ((query: string, signal: AbortSignal) => Promise<SearchResult[]>) | null;
  /** The user's reply length choice (read per reply). */
  replyStyle?: () => Promise<ReplyStyle>;
  /** What Keo Remote knows about the PC right now (null when none is connected). */
  pcContext: () => string | null;
  /** Asks the PC's Keo; null when there is no PC to ask. */
  askPc: ((request: string, signal: AbortSignal) => Promise<string>) | null;
  now?: () => Date;
}

/** How long the user wants typed replies on the phone (Profile → How Keo replies). */
export const REPLY_STYLES = ['auto', 'short', 'detailed'] as const;
export type ReplyStyle = (typeof REPLY_STYLES)[number];

export interface SearchResult {
  title: string;
  url: string;
  description: string;
}

/** Keo's offer of what to do next: buttons under the reply (a tap sends the option). */
export interface NextStepOffer {
  question: string;
  options: string[];
}

/** On a call: the PC is asked through the call, which goes on while the PC works (see pcCall). */
export interface CallPc {
  /** `reply`: words that already answer the user, so they are said at once, with no more AI in between. */
  ask(request: string, signal: AbortSignal): Promise<{ answer: string; reply: string }>;
  context(): string | null;
}

export interface ReplyResult {
  text: string;
  /** What Keo did on the way (shown under the reply). */
  steps: Array<{ kind: 'ask_pc'; request: string; answer: string }>;
  /** Pages Keo found while answering (shown as sources). */
  sources?: Array<{ title: string; url: string }>;
  nextStep?: NextStepOffer;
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

const WEB_SEARCH = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the web for current, specific facts: deadlines, requirements, fees, official pages and links, news, prices, how a service works today. Returns titles, links and snippets. Use it before giving facts that change over time or links to pages. One clear query per call (e.g. "Chinese Government Scholarship 2027 application deadline").',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'What to search for.' } }, required: ['query'] },
  },
} as const;

const SUGGEST_NEXT = {
  type: 'function',
  function: {
    name: 'suggest_next',
    description:
      'Show buttons under your reply for the most useful next moves (the user taps one to send it). Call it at most once, together with or after your answer, when there are clear next steps (e.g. "Write my study plan", "List the documents", "Find universities"). Each option is what the user would say, 2 to 6 words.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'A short question, e.g. "What next?"' },
        options: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
      },
      required: ['question', 'options'],
    },
  },
} as const;

/** Picks this turn's model from the ones the plan allows: Keo Strong for real questions when the plan has it. */
export function pickModel(allowed: readonly string[], turn: { text: string; voice: boolean; images: boolean }): string {
  const fast = allowed.includes('keo-fast') || !allowed.length ? 'keo-fast' : allowed[0]!;
  if (!allowed.includes('keo-strong')) return fast;
  const t = turn.text.trim();
  const asks = /\b(how|why|what|which|where|when|help|should|explain|plan|write|compare|apply|advice|steps?)\b/i.test(t) || t.includes('?');
  if (turn.images) return 'keo-strong';
  if (turn.voice) return t.length > 60 || asks ? 'keo-strong' : fast;
  // Small talk and one-word replies stay quick; questions, problems, advice and plans get the stronger model.
  return t.length < 25 && !asks ? fast : 'keo-strong';
}

export function systemPrompt(pc: string | null, now: Date, voice = false, tools: { search?: boolean; style?: ReplyStyle } = {}): string {
  return [
    'You are Keo, the user’s AI, here in the Keo app on their phone. You are as helpful as the best AI assistants: you understand what the person is really trying to do and give them what they need to get it done, like an expert friend sitting beside them.',
    `Today is ${now.toISOString().slice(0, 10)} (now: ${now.toISOString()}). Work out dates against today and call out anything closing soon.`,
    [
      'How to help well:',
      '- Answer the person behind the question. When something affected them (stress, a setback, doubt), first show in a sentence that you understand, then give an honest, balanced view and what they can do next. Warm, never flattering, no lecture.',
      '- Goals and problems ("I want to apply for a scholarship in China", "my visa was refused", "how do I start selling online"): give a clear path, not a vague overview: the realistic options (name the real programmes, sites and organisations), which one you recommend for them and why, then numbered steps in order with exactly where to go and what to prepare (documents, tests, fees), timelines and deadlines, and the usual blockers. End with what to do first, today.',
      '- Stuck in an app, site or service: one or two lines on why it happens, then numbered steps with the exact menus, buttons and fields, what they will see, and the usual blockers. Never invent menu names.',
      '- Links: only links you saw in web_search results this turn (the exact page, not just the home page). Never build a URL from memory.',
      '- What the answer depends on (their country, level, budget, device): use what they told you. If it really matters and you do not know it, ask one short question first, or, when one case is far more likely, answer for it and state the assumption in one line.',
      '- Match the depth to the question: a quick question gets a quick answer; advice, a plan, a decision or a problem gets a complete, well-organised answer (short headings or numbered steps, bold for key facts) with a clear recommendation. No filler, no repeating the question, no generic "do your research".',
      tools.search
        ? '- Facts that change (deadlines, requirements, fees, programmes, prices, news): search first with web_search (up to three searches), then answer from what you found and say where it came from. If search is unavailable or finds nothing, answer from what you know and say the details should be checked on the official site.'
        : '- You cannot search the web here: for facts that change (deadlines, fees, requirements), say they should be checked on the official site.',
    ].join('\n'),
    pc
      ? `The user’s PC also runs Keo (Keo Remote). Its current state:\n${pc}\nFor anything about the PC or work on it, or when the user wants the PC to do something, call ask_my_pc; never guess progress or claim the PC did something it did not report. If the PC is offline, say the request will wait for it.`
      : 'No PC is connected to this account yet. If the user wants Keo on their PC to do something, tell them to turn on Keo Remote in Keo on the PC (Settings → Phone).',
    'You cannot operate this phone or its apps. Never invent results.',
    ...(voice
      ? ['The user is talking to you by voice and your reply will be spoken aloud: one to three short, natural sentences, like a person talking. No lists, headings, markdown or links. Short is not shallow: say the single most useful thing (the real answer, the first concrete step, or the key thing to watch out for) with real names and numbers. For anything long, give the gist and the first step, then offer to put the full steps in the chat.']
      : [
          'After a substantial answer with clear next moves, call suggest_next once with two or three options (what the user would say next).',
          'Layout for a phone screen: short paragraphs; one detail per line for things like IDs, names and addresses; tables only for real comparisons (each row is shown as its own card). Any email or message the user will send goes in ONE ```draft block (for an email its first line is "Subject: …"), with [placeholders] for what you do not know — never loose paragraphs mixed with your own words.',
          ...(tools.style === 'short'
            ? ['The user prefers short replies: lead with the answer and the first step in a few lines; offer the full steps instead of writing them out.']
            : tools.style === 'detailed'
              ? ['The user prefers detailed replies: give the complete picture (options, full numbered steps, documents, timelines, pitfalls) whenever the question allows.']
              : []),
        ]),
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
  async reply(history: PhoneMessage[], onText: (soFar: string) => void, signal: AbortSignal, o: { voice?: boolean; images?: Record<string, string[]>; pc?: CallPc } = {}): Promise<ReplyResult> {
    const steps: ReplyResult['steps'] = [];
    const style = (await this.d.replyStyle?.().catch(() => 'auto' as const)) ?? 'auto';
    const pcState = o.pc ? [this.d.pcContext(), o.pc.context()].filter(Boolean).join('\n') || null : this.d.pcContext();
    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: systemPrompt(pcState, this.d.now?.() ?? new Date(), o.voice, { search: !!this.d.search, style }) },
      ...history
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && (m.content.trim() || o.images?.[m.id]?.length) && m.status !== 'streaming')
        .slice(-30)
        .map((m) => {
          const pics = m.role === 'user' ? (o.images?.[m.id] ?? []) : [];
          const text = m.content.slice(0, 12_000) || 'What do you see?';
          return pics.length ? { role: m.role, content: [{ type: 'text', text }, ...pics.map((url) => ({ type: 'image_url', image_url: { url } }))] } : { role: m.role, content: text };
        }),
    ];
    const last = [...history].reverse().find((m) => m.role === 'user');
    const model = this.d.model({ text: last?.content ?? '', voice: !!o.voice, images: !!(last && o.images?.[last.id]?.length) });
    const tools = [...(this.d.askPc ? [ASK_PC] : []), ...(this.d.search ? [WEB_SEARCH] : []), ...(o.voice ? [] : [SUGGEST_NEXT])];
    const sources: Array<{ title: string; url: string }> = [];
    let nextStep: NextStepOffer | undefined;
    let searches = 0;
    const done = (text: string): ReplyResult => ({ text, steps, ...(sources.length ? { sources } : {}), ...(nextStep ? { nextStep } : {}) });
    let shown = '';
    for (let round = 0; round < 6; round++) {
      const { text, calls } = await this.once(messages, (t) => onText(shown + t), signal, round < 5 && tools.length ? tools : [], model);
      // Only the next-step buttons asked for: the answer is complete.
      const onlyNext = calls.length > 0 && calls.every((c) => c.name === 'suggest_next');
      if (onlyNext) {
        nextStep = readNextStep(calls[0]!.args) ?? nextStep;
        if ((shown + text).trim()) return done(shown + text);
      }
      if (!calls.length) return done(shown + text);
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
        if (c.name === 'suggest_next') {
          nextStep = readNextStep(c.args) ?? nextStep;
          answer = 'Shown under your reply. Now write the answer itself if you have not yet.';
        } else if (c.name === 'web_search' && this.d.search) {
          let query = '';
          try {
            query = String((JSON.parse(c.args || '{}') as { query?: unknown }).query ?? '').trim();
          } catch {
            /* answered below */
          }
          if (!query) answer = 'No query was given.';
          else if (++searches > 3) answer = 'Search limit for this answer reached: answer from what you found.';
          else {
            onText(`${shown}_Searching: ${query.slice(0, 80)}…_`);
            try {
              const found = await this.d.search(query, signal);
              for (const f of found) if (f.url && !sources.some((x) => x.url === f.url) && sources.length < 8) sources.push({ title: f.title || f.url, url: f.url });
              answer = found.length ? found.map((f, i) => `${i + 1}. ${f.title}\n${f.url}\n${f.description}`).join('\n\n') : 'No results.';
            } catch (e) {
              answer = `Search did not work: ${e instanceof Error ? e.message : String(e)}. Answer from what you know and say what to check on the official site.`;
            }
          }
        } else if (c.name !== 'ask_my_pc' || !this.d.askPc) answer = 'That tool is not available here.';
        else if (!request) answer = 'No request was given.';
        else {
          onText(`${shown}_Asking your PC…_`);
          try {
            if (o.pc) {
              const r = await o.pc.ask(request, signal);
              answer = r.answer;
              if (calls.length === 1) {
                steps.push({ kind: 'ask_pc', request, answer });
                return done(`${shown}${r.reply}`);
              }
            } else answer = await this.d.askPc(request, signal);
          } catch (e) {
            answer = `Could not reach the PC: ${e instanceof Error ? e.message : String(e)}`;
          }
          steps.push({ kind: 'ask_pc', request, answer });
        }
        messages.push({ role: 'tool', tool_call_id: c.id, content: answer.slice(0, 8000) });
      }
    }
    return done(shown.trim() || 'I could not finish that. Try again.');
  }

  /** One model call, streamed. */
  private async once(messages: Array<Record<string, unknown>>, onText: (t: string) => void, signal: AbortSignal, tools: readonly unknown[], model: string): Promise<{ text: string; calls: ToolCall[] }> {
    const token = await this.d.token();
    if (!token) throw new Error('Sign in to your Keo account first.');
    const body = JSON.stringify({ model, stream: true, messages, ...(tools.length ? { tools } : {}) });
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

/** The buttons Keo asked for (null when the call was not in the right shape). */
export function readNextStep(args: string): NextStepOffer | null {
  try {
    const v = JSON.parse(args || '{}') as { question?: unknown; options?: unknown };
    const options = Array.isArray(v.options) ? v.options.map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 3) : [];
    if (!options.length) return null;
    return { question: String(v.question ?? 'What next?').trim().slice(0, 120) || 'What next?', options };
  } catch {
    return null;
  }
}

/** A short title from the first thing the user said. */
export function titleFrom(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 48 ? `${t.slice(0, 46).replace(/\s\S*$/, '')}…` : t || 'New conversation';
}
