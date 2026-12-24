import { describe, expect, it } from 'vitest';
import { EndOfSpeech, spokenText, VoiceApi, wavLevels } from '../mobile/src/lib/voice';
import { ChatEngine, systemPrompt, type StreamPost } from '../mobile/src/lib/chatEngine';
import { ChatController } from '../mobile/src/lib/chatController';
import { MemoryChatStore } from '../mobile/src/lib/chatStore';

const GATEWAY = 'https://cloud.test/v1';

describe('Voice on the phone', () => {
  it('sends the recording to Keo Cloud as it is (AAC on Android, WAV on iPhone) and gets Keo’s voice back', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const api = new VoiceApi({
      gatewayUrl: GATEWAY,
      token: async () => 'tok',
      fetch: async (url, init) => {
        expect((init?.headers as Record<string, string>).authorization).toBe('Bearer tok');
        calls.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        if (url.endsWith('/transcribe')) return new Response(JSON.stringify({ text: ' How is the website going? ' }));
        if (url.endsWith('/speech')) return new Response(new Uint8Array([82, 73, 70, 70]), { headers: { 'content-type': 'audio/wav' } });
        return new Response('{}', { status: 404 });
      },
    });
    expect(await api.transcribe('QUFD', 'aac', 'Keo Studio')).toBe('How is the website going?');
    expect(calls[0]).toEqual({ url: `${GATEWAY}/transcribe`, body: { audio: 'QUFD', format: 'aac', language: 'en', hint: 'Keo Studio' } });
    expect([...(await api.speak('Your site is ready.'))]).toEqual([82, 73, 70, 70]);
    expect(calls[1]!.body).toEqual({ text: 'Your site is ready.', voice: 'willow' });
    await api.speak('Hi.', 'atlas');
    expect(calls[2]!.body.voice).toBe('atlas');
  });

  it('knows how loud each moment of a voice is, for the wave', () => {
    const wav = new Uint8Array(44 + 48000);
    const v = new DataView(wav.buffer);
    v.setUint32(24, 24000, true);
    for (let i = 0; i < 12000; i++) v.setInt16(44 + i * 2, 8000, true); // half a second loud, half silent
    const l = wavLevels(wav);
    expect(l).toHaveLength(20);
    expect([l[3], l[15]]).toEqual([1, 0]);
  });

  it('says Keo Cloud’s own reason when the voice allowance is used up', async () => {
    const api = new VoiceApi({ gatewayUrl: GATEWAY, token: async () => 'tok', fetch: async () => new Response(JSON.stringify({ error: { message: 'Your voice minutes for today are used up.' } }), { status: 429 }) });
    await expect(api.transcribe('x', 'wav')).rejects.toThrow('Your voice minutes for today are used up.');
  });

  it('turns a written reply into something natural to say', () => {
    expect(spokenText('**Done!** Here is what changed:\n- the hero\n- the `menu` page\n\nSee https://bakery.test for it.')).toBe('Done! Here is what changed: the hero. the menu page. See the link in the chat for it.');
    expect(spokenText('```js\nconsole.log(1)\n```\nThat prints one.')).toBe('(there is some code in the chat) That prints one.');
    const long = spokenText(`${'This is a sentence about the website. '.repeat(40)}`, 200);
    expect(long.length).toBeLessThan(240);
    expect(long.endsWith('The rest is in the chat.')).toBe(true);
  });

  it('hears when the user has finished talking, and gives up when nobody speaks', () => {
    const d = new EndOfSpeech(0);
    expect(d.level(-60, 100)).toBe('listening');
    expect(d.level(-20, 300)).toBe('listening'); // speaking
    expect(d.level(-25, 900)).toBe('listening');
    expect(d.level(-55, 1000)).toBe('listening'); // a pause
    expect(d.level(-30, 1500)).toBe('listening'); // talking again
    expect(d.level(-55, 1600)).toBe('listening');
    expect(d.level(-58, 2950)).toBe('done'); // 1.35 s of quiet
    expect(d.heard()).toBe(true);
    const nobody = new EndOfSpeech(0);
    expect(nobody.level(undefined, 5000)).toBe('listening');
    expect(nobody.level(-70, 9100)).toBe('nothing');
  });

  it('asks for a short, spoken answer when the user talked, and hands back the finished reply to speak', async () => {
    expect(systemPrompt(null, new Date(0), true)).toMatch(/spoken aloud/);
    expect(systemPrompt(null, new Date(0), false)).not.toMatch(/spoken aloud/);
    let sentSystem = '';
    const stream: StreamPost = async (_url, init, onText) => {
      sentSystem = (JSON.parse(init.body) as { messages: Array<{ content: string }> }).messages[0]!.content;
      const body = 'data: {"choices":[{"delta":{"content":"It’s almost done."}}]}\n\ndata: [DONE]\n\n';
      onText(body);
      return { status: 200, body };
    };
    const store = new MemoryChatStore();
    const ctl = new ChatController({ store, engine: new ChatEngine({ gatewayUrl: GATEWAY, token: async () => 'tok', stream, model: () => 'keo-fast', pcContext: () => null, askPc: null }), changed: () => undefined });
    const r = await ctl.sendAndWait(null, 'Is my site done?', { voice: true });
    expect(r.reply).toMatchObject({ status: 'complete', content: 'It’s almost done.' });
    expect(sentSystem).toMatch(/spoken aloud/);
    expect((await store.messages(r.conversationId))[0]!.meta).toMatchObject({ spoken: true });
  });
});
