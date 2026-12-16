/**
 * Live speech for Keo's Live mode: the app streams the microphone (16 kHz, 16-bit mono PCM) to Keo
 * Cloud over one WebSocket; Keo Cloud streams it on to the speech provider (Deepgram or Speechmatics,
 * with Keo's keys) and sends back the words as they are heard — partial lines while the person is
 * still talking, final lines when a phrase is settled, and "end" when they pause.
 *
 * To the app:   {type:"ready"} · {type:"partial",text} · {type:"final",text,end?} · {type:"error",message} · {type:"closed",seconds}
 * From the app: binary audio frames · {type:"stop"}
 */
export type ListenProvider = 'deepgram' | 'speechmatics';

/** What one second of listening costs Keo at each provider (US$, rounded up; used to settle the hold). */
export const LISTEN_COST_PER_SECOND: Record<ListenProvider, number> = { deepgram: 0.00013, speechmatics: 0.00022 };
/** A live session ends after this long (a forgotten microphone never runs up a bill). */
export const LISTEN_MAX_SECONDS = 15 * 60;

interface WS {
  accept(): void;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'message', fn: (e: { data: string | ArrayBuffer }) => void): void;
  addEventListener(type: 'close' | 'error', fn: (e: unknown) => void): void;
}
declare const WebSocketPair: { new (): { 0: WS; 1: WS } };

export interface ListenKeys {
  DEEPGRAM_API_KEY?: string;
  SPEECHMATICS_API_KEY?: string;
}

/** The provider asked for, if Keo has its key; else the other one; else null. */
export function chooseProvider(asked: string | null, keys: ListenKeys): ListenProvider | null {
  const has = (p: ListenProvider) => (p === 'deepgram' ? !!keys.DEEPGRAM_API_KEY : !!keys.SPEECHMATICS_API_KEY);
  if (asked === 'deepgram' || asked === 'speechmatics') return has(asked) ? asked : null;
  return has('deepgram') ? 'deepgram' : has('speechmatics') ? 'speechmatics' : null;
}

/** A provider's message as Keo's own (null: nothing to pass on). */
export function readUpstream(provider: ListenProvider, raw: string): { type: 'partial' | 'final' | 'end' | 'error' | 'started' | 'finished'; text?: string; end?: boolean } | null {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (provider === 'deepgram') {
    if (m.type === 'Results') {
      const text = String(((m.channel as { alternatives?: Array<{ transcript?: string }> })?.alternatives?.[0]?.transcript ?? '')).trim();
      if (!text) return m.speech_final ? { type: 'end' } : null;
      // speech_final: the speaker paused (Deepgram's own end of a sentence), so the line is complete.
      return m.is_final ? { type: 'final', text, ...(m.speech_final ? { end: true } : {}) } : { type: 'partial', text };
    }
    if (m.type === 'UtteranceEnd') return { type: 'end' };
    if (m.type === 'Error' || m.err_code) return { type: 'error', text: String(m.description ?? m.err_msg ?? 'The speech service stopped.') };
    return null;
  }
  switch (m.message) {
    case 'RecognitionStarted':
      return { type: 'started' };
    case 'AddPartialTranscript':
      return { type: 'partial', text: String((m.metadata as { transcript?: string })?.transcript ?? '').trim() };
    case 'AddTranscript': {
      const text = String((m.metadata as { transcript?: string })?.transcript ?? '').trim();
      return text ? { type: 'final', text } : null;
    }
    case 'EndOfUtterance':
      return { type: 'end' };
    case 'EndOfTranscript':
      return { type: 'finished' };
    case 'Error':
      return { type: 'error', text: String(m.reason ?? 'The speech service stopped.') };
    default:
      return null;
  }
}

/** What a signed-in, allowed session listens with (or why it may not). */
export type ListenGrant = { provider: ListenProvider; language: string; onEnd: (seconds: number) => void } | { error: string };

/**
 * Accepts the app's WebSocket at once; the app's FIRST message signs in ({type:"auth", token,
 * provider?, language?}) — the token never travels in the URL or the connection headers, so it never
 * shows in logs. Then Keo connects to the provider and relays audio up and words down.
 */
export function acceptListen(o: {
  protocol: string;
  keys: ListenKeys;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  speechmaticsUrl?: string;
  authorize: (a: { token: string; provider: string | null; language: string }) => Promise<ListenGrant>;
}): Response {
  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();
  let signedIn = false;
  const refuse = (message: string) => {
    try {
      server.send(JSON.stringify({ type: 'error', message }));
      server.close(1008, 'refused');
    } catch {
      /* gone */
    }
  };
  const timer = setTimeout(() => !signedIn && refuse('Sign in first.'), 10_000);
  server.addEventListener('message', (e) => {
    if (signedIn || typeof e.data !== 'string') return;
    let m: { type?: string; token?: unknown; provider?: unknown; language?: unknown; hints?: unknown };
    try {
      m = JSON.parse(e.data) as typeof m;
    } catch {
      return;
    }
    if (m.type !== 'auth' || typeof m.token !== 'string' || !m.token) return refuse('Sign in first.');
    signedIn = true;
    clearTimeout(timer);
    const language = typeof m.language === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(m.language) ? m.language : 'en';
    const hints = keyTerms(m.hints);
    void o
      .authorize({ token: m.token, provider: typeof m.provider === 'string' ? m.provider : null, language })
      .then((g) => ('error' in g ? refuse(g.error) : relay(server, { ...g, hints, keys: o.keys, fetch: o.fetch, ...(o.speechmaticsUrl ? { speechmaticsUrl: o.speechmaticsUrl } : {}) })))
      .catch(() => refuse('Live listening could not start.'));
  });
  return new Response(null, { status: 101, webSocket: client, headers: { 'sec-websocket-protocol': o.protocol } } as ResponseInit);
}

/** Connects to the provider and relays: audio up, words down. `onEnd` gets the seconds listened to, once. */
async function relay(
  server: WS,
  o: { provider: ListenProvider; language: string; hints?: string[]; keys: ListenKeys; fetch: (input: string, init?: RequestInit) => Promise<Response>; onEnd: (seconds: number) => void; speechmaticsUrl?: string },
): Promise<void> {
  const lang = o.language;
  const toApp = (m: Record<string, unknown>) => {
    try {
      server.send(JSON.stringify(m));
    } catch {
      /* the app left */
    }
  };
  const url =
    o.provider === 'deepgram'
      ? `https://api.deepgram.com/v1/listen?model=nova-3&language=${encodeURIComponent(lang)}&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&smart_format=true&punctuate=true&endpointing=300&utterance_end_ms=1000&vad_events=true${(o.hints ?? []).map((h) => `&keyterm=${encodeURIComponent(h)}`).join('')}`
      : (o.speechmaticsUrl ?? 'https://eu2.rt.speechmatics.com/v2');
  let auth = `Token ${o.keys.DEEPGRAM_API_KEY}`;
  let address = url;
  if (o.provider === 'speechmatics') {
    // Speechmatics' live service takes a short-lived key made from the account's API key.
    const t = await o.fetch('https://mp.speechmatics.com/v1/api_keys?type=rt', { method: 'POST', headers: { authorization: `Bearer ${o.keys.SPEECHMATICS_API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ ttl: 120 }) }).catch(() => null);
    const key = t?.ok ? ((await t.json().catch(() => ({}))) as { key_value?: string }).key_value : undefined;
    if (!key) {
      o.onEnd(0);
      toApp({ type: 'error', message: `Speechmatics did not accept Keo Cloud's API key${t ? ` (${t.status})` : ''}.` });
      try {
        server.close(1011, 'upstream');
      } catch {
        /* gone */
      }
      return;
    }
    auth = `Bearer ${key}`;
    address = `${url}?jwt=${encodeURIComponent(key)}`;
  }
  const up = await o.fetch(address, { headers: { Upgrade: 'websocket', Authorization: auth } }).catch(() => null);
  const upstream = up ? (up as Response & { webSocket?: WS | null }).webSocket : null;
  if (!upstream) {
    o.onEnd(0);
    toApp({ type: 'error', message: `The speech service did not connect${up ? ` (${up.status})` : ''}.` });
    try {
      server.close(1011, 'upstream');
    } catch {
      /* gone */
    }
    return;
  }
  upstream.accept();

  let bytes = 0;
  let frames = 0;
  let ended = false;
  let started = o.provider === 'deepgram';
  const waiting: ArrayBuffer[] = [];
  const finish = (why?: string) => {
    if (ended) return;
    ended = true;
    clearTimeout(limit);
    // Billed by the audio's length; never 0 when audio came (Keo sends 100 ms frames: the count backs up the bytes).
    const seconds = Math.round(Math.max(bytes / 32000, frames * 0.1) * 10) / 10;
    if (why) toApp({ type: 'error', message: why });
    toApp({ type: 'closed', seconds });
    o.onEnd(seconds);
    try {
      upstream.close(1000, 'done');
    } catch {
      /* already closed */
    }
    try {
      server.close(1000, 'done');
    } catch {
      /* already closed */
    }
  };
  const limit = setTimeout(() => finish(`Live listening stops after ${LISTEN_MAX_SECONDS / 60} minutes; start it again to carry on.`), LISTEN_MAX_SECONDS * 1000);
  const stopUpstream = () => {
    try {
      upstream.send(o.provider === 'deepgram' ? JSON.stringify({ type: 'CloseStream' }) : JSON.stringify({ message: 'EndOfStream', last_seq_no: frames }));
    } catch {
      finish();
    }
  };

  if (o.provider === 'speechmatics') {
    upstream.send(
      JSON.stringify({
        message: 'StartRecognition',
        audio_format: { type: 'raw', encoding: 'pcm_s16le', sample_rate: 16000 },
        transcription_config: { language: lang.slice(0, 2), enable_partials: true, max_delay: 1.0, operating_point: 'enhanced', conversation_config: { end_of_utterance_silence_trigger: 0.6 }, ...(o.hints?.length ? { additional_vocab: o.hints.map((content) => ({ content })) } : {}) },
      }),
    );
  }

  upstream.addEventListener('message', (e) => {
    if (typeof e.data !== 'string') return;
    const m = readUpstream(o.provider, e.data);
    if (!m) return;
    if (m.type === 'started') {
      started = true;
      for (const b of waiting.splice(0)) upstream.send(b);
      return;
    }
    if (m.type === 'finished') return finish();
    if (m.type === 'error') return finish(m.text);
    if (m.type === 'end') return toApp({ type: 'final', text: '', end: true });
    toApp({ type: m.type, text: m.text, ...(m.end ? { end: true } : {}) });
  });
  upstream.addEventListener('close', (e) => {
    const c = e as { code?: number; reason?: string };
    finish(c.code && c.code !== 1000 ? `The speech service closed (${c.code}${c.reason ? `: ${c.reason}` : ''}).` : undefined);
  });
  upstream.addEventListener('error', () => finish('The speech service stopped.'));

  server.addEventListener('message', (e) => {
    if (ended) return;
    if (typeof e.data === 'string') {
      try {
        if ((JSON.parse(e.data) as { type?: string }).type === 'stop') stopUpstream();
      } catch {
        /* not a command */
      }
      return;
    }
    bytes += sizeOf(e.data);
    frames++;
    if (bytes / 32000 > LISTEN_MAX_SECONDS) return finish(`Live listening stops after ${LISTEN_MAX_SECONDS / 60} minutes; start it again to carry on.`);
    if (started) upstream.send(e.data);
    else waiting.push(e.data);
  });
  server.addEventListener('close', () => {
    if (!ended) stopUpstream();
    setTimeout(() => finish(), 3000);
  });
  server.addEventListener('error', () => finish());

  toApp({ type: 'ready', provider: o.provider });
}

/** A binary WebSocket frame's size in bytes (an ArrayBuffer, a typed array or a Blob). */
function sizeOf(d: unknown): number {
  if (d instanceof ArrayBuffer) return d.byteLength;
  if (ArrayBuffer.isView(d)) return d.byteLength;
  const n = (d as { size?: unknown; byteLength?: unknown })?.size ?? (d as { byteLength?: unknown })?.byteLength;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

/**
 * Words on the user's screen and their apps' names, given to the speech service so "Order", "WhatsApp"
 * or a contact's name are heard right: plain words only, at most 50, each at most 40 letters.
 */
export function keyTerms(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out = new Set<string>();
  for (const x of v) {
    if (typeof x !== 'string') continue;
    const t = x.replace(/[^\p{L}\p{N} '&.-]+/gu, ' ').replace(/\s+/g, ' ').trim();
    if (t.length >= 2 && t.length <= 40) out.add(t);
    if (out.size >= 50) break;
  }
  return [...out];
}
