import { describe, expect, it } from 'vitest';
import { clearCache, handle, type Env } from '../src/gateway';
import { chooseProvider, readUpstream } from '../src/listen';

describe('Live listening (Live mode)', () => {
  it('reads Deepgram’s and Speechmatics’ messages as Keo’s own: partial, final, end of speech, errors', () => {
    expect(readUpstream('deepgram', JSON.stringify({ type: 'Results', is_final: false, channel: { alternatives: [{ transcript: 'open chro' }] } }))).toEqual({ type: 'partial', text: 'open chro' });
    expect(readUpstream('deepgram', JSON.stringify({ type: 'Results', is_final: true, speech_final: true, channel: { alternatives: [{ transcript: 'Open Chrome.' }] } }))).toEqual({ type: 'final', text: 'Open Chrome.', end: true });
    expect(readUpstream('deepgram', JSON.stringify({ type: 'UtteranceEnd' }))).toEqual({ type: 'end' });
    expect(readUpstream('speechmatics', JSON.stringify({ message: 'RecognitionStarted' }))).toEqual({ type: 'started' });
    expect(readUpstream('speechmatics', JSON.stringify({ message: 'AddPartialTranscript', metadata: { transcript: 'click the' } }))).toEqual({ type: 'partial', text: 'click the' });
    expect(readUpstream('speechmatics', JSON.stringify({ message: 'AddTranscript', metadata: { transcript: 'Click the red button.' } }))).toEqual({ type: 'final', text: 'Click the red button.' });
    expect(readUpstream('speechmatics', JSON.stringify({ message: 'Error', reason: 'quota' }))).toEqual({ type: 'error', text: 'quota' });
    expect(readUpstream('deepgram', 'not json')).toBeNull();
  });

  it('uses the provider asked for when Keo has its key, else the other', () => {
    expect(chooseProvider('speechmatics', { DEEPGRAM_API_KEY: 'd', SPEECHMATICS_API_KEY: 's' })).toBe('speechmatics');
    expect(chooseProvider(null, { SPEECHMATICS_API_KEY: 's' })).toBe('speechmatics');
    expect(chooseProvider('deepgram', { SPEECHMATICS_API_KEY: 's' })).toBeNull();
    expect(chooseProvider(null, {})).toBeNull();
  });

  it('needs a WebSocket, and a speech key on Keo Cloud', async () => {
    clearCache();
    const env: Env = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 's', OPENROUTER_API_KEY: 'or', DEEPGRAM_API_KEY: 'd' };
    const deps = { fetch: async () => new Response('{}', { status: 401 }), waitUntil: () => undefined };
    expect((await handle(new Request('https://cloud.heykeo.com/v1/listen'), env, deps)).status).toBe(426);
    const off = await handle(new Request('https://cloud.heykeo.com/v1/listen', { headers: { upgrade: 'websocket', 'sec-websocket-protocol': 'keo-listen' } }), { ...env, DEEPGRAM_API_KEY: undefined }, deps);
    expect(off.status).toBe(503);
  });
});

describe('Speech hints from the screen', () => {
  it('keeps plain words, drops the rest, at most 50', async () => {
    const { keyTerms } = await import('../src/listen');
    expect(keyTerms(['Order', 'WhatsApp', '<script>', 'x', 'Bean & Bloom', 42])).toEqual(['Order', 'WhatsApp', 'script', 'Bean & Bloom']);
    expect(keyTerms(Array.from({ length: 80 }, (_, i) => `word${i}`))).toHaveLength(50);
  });
});
