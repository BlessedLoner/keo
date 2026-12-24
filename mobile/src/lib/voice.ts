/**
 * Voice on the phone, the parts that are not the microphone or the speaker: Keo Cloud's listening
 * and speaking (the same voice allowance as the PC), turning a written reply into something
 * natural to say, and hearing when the user has finished talking (hands-free). Pure; tested.
 */

export interface VoiceApiDeps {
  gatewayUrl: string;
  token: () => Promise<string | null>;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** The voice the user chose (src/shared/voices.ts). */
  voice?: () => string;
}

export class VoiceApi {
  constructor(private readonly d: VoiceApiDeps) {}

  private async post(path: string, body: unknown): Promise<Response> {
    const token = await this.d.token();
    if (!token) throw new Error('Sign in to your Keo account first.');
    let r: Response;
    try {
      r = await this.d.fetch(`${this.d.gatewayUrl}/${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw new Error('Keo could not reach Keo Cloud. Check your internet connection.');
    }
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new Error(j.error?.message ?? `Keo Cloud answered ${r.status}.`);
    }
    return r;
  }

  /** What the user said (empty when nobody spoke). `format`: wav (iPhone) or aac (Android). */
  async transcribe(base64: string, format: 'wav' | 'aac', hint = ''): Promise<string> {
    const r = await this.post('transcribe', { audio: base64, format, language: 'en', ...(hint ? { hint: hint.slice(0, 900) } : {}) });
    const j = (await r.json().catch(() => ({}))) as { text?: string };
    return (j.text ?? '').trim();
  }

  /** What is said in a recording (WAV), with each word's time; the times are null when only the text came back. */
  async timedWords(base64: string): Promise<{ text: string; words: Array<{ text: string; start: number; end: number }> | null }> {
    const r = await this.post('transcribe', { audio: base64, format: 'wav', language: 'en', words: true });
    const j = (await r.json().catch(() => ({}))) as { text?: string; words?: Array<{ text: string; start: number; end: number }> };
    return { text: (j.text ?? '').trim(), words: Array.isArray(j.words) ? j.words : null };
  }

  /** Keo's voice saying `text` (WAV bytes). */
  async speak(text: string, voice: string = this.d.voice?.() ?? 'willow'): Promise<Uint8Array> {
    const r = await this.post('speech', { text: text.slice(0, 4000), voice });
    return new Uint8Array(await r.arrayBuffer());
  }
}

/** How loud each 50 ms of a 16-bit mono WAV is, 0..1 (what the wave follows). */
export function wavLevels(wav: Uint8Array): number[] {
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  if (wav.length < 46) return [];
  const step = Math.round(v.getUint32(24, true) / 20) * 2;
  const out: number[] = [];
  for (let at = 44; step > 0 && at + step <= wav.length; at += step) {
    let sum = 0;
    for (let i = at; i < at + step; i += 2) sum += (v.getInt16(i, true) / 32768) ** 2;
    out.push(Math.min(1, Math.sqrt(sum / (step / 2)) * 5));
  }
  return out;
}

/** A written reply as it should be said: no markdown, no code, no links; at most about 40 seconds. */
export function spokenText(md: string, max = 700): string {
  let t = md
    .replace(/```[\s\S]*?```/g, ' (there is some code in the chat) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'the link in the chat')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/gm, '$1.')
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, '$1$2')
    .replace(/(?<![\w*])\*([^*\n]+)\*(?![\w*])|(?<!\w)_([^_\n]+)_(?!\w)/g, '$1$2')
    .replace(/_Asking your PC…_/g, '')
    .replace(/\.\.+/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > max) {
    const cut = t.slice(0, max);
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
    t = `${end > max * 0.5 ? cut.slice(0, end + 1) : cut.replace(/\s\S*$/, '')} The rest is in the chat.`;
  }
  return t;
}

/**
 * Hears when the user has finished talking, from the microphone's level (dB, about −160 silent to
 * 0 loud): speech starts above `speakDb`; it is over after `silenceMs` below `quietDb`. If nobody
 * speaks within `waitMs`, it gives up.
 */
export class EndOfSpeech {
  private spokeAt: number | null = null;
  private quietSince: number | null = null;
  private readonly startedAt: number;

  constructor(
    now: number,
    private readonly o = { speakDb: -38, quietDb: -45, silenceMs: 1300, waitMs: 9000, maxMs: 60_000 },
  ) {
    this.startedAt = now;
  }

  /** Feed one level reading; says whether to keep listening, stop (they finished) or give up (nobody spoke). */
  level(db: number | undefined, now: number): 'listening' | 'done' | 'nothing' {
    if (now - this.startedAt > this.o.maxMs) return this.spokeAt === null ? 'nothing' : 'done';
    const v = typeof db === 'number' && Number.isFinite(db) ? db : -160;
    if (v > this.o.speakDb) {
      this.spokeAt ??= now;
      this.quietSince = null;
      return 'listening';
    }
    if (this.spokeAt === null) return now - this.startedAt > this.o.waitMs ? 'nothing' : 'listening';
    if (v < this.o.quietDb) {
      this.quietSince ??= now;
      if (now - this.quietSince >= this.o.silenceMs) return 'done';
    } else this.quietSince = null;
    return 'listening';
  }

  heard(): boolean {
    return this.spokeAt !== null;
  }
}
