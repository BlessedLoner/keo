import { describe, expect, it } from 'vitest';
import { ChatEngine, type ChatEngineDeps, type PictureOrder, type StreamPost } from '../mobile/src/lib/chatEngine';
import { ChatController } from '../mobile/src/lib/chatController';
import { MemoryChatStore } from '../mobile/src/lib/chatStore';
import { CreateApi } from '../mobile/src/lib/create';
import { syncMeta } from '../mobile/src/lib/phoneSync';
import { draftSpans, parseRich } from '../mobile/src/lib/rich';

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
};

function setup() {
  const bodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
  const stream: StreamPost = async (_u, init, onText) => {
    bodies.push(JSON.parse(init.body));
    const b = 'data: {"choices":[{"delta":{"content":"A bakery sign in neon."}}]}\n\ndata: [DONE]\n\n';
    onText(b);
    return { status: 200, body: b };
  };
  const store = new MemoryChatStore();
  const loaded: string[] = [];
  const ctl = new ChatController({
    store,
    engine: new ChatEngine({ gatewayUrl: 'https://c.test/v1', token: async () => 'tok', stream, model: () => 'keo-fast', pcContext: () => null, askPc: null }),
    changed: () => undefined,
    loadImage: async (uri) => (loaded.push(uri), uri.includes('gone') ? null : `data:image/jpeg;base64,${uri.length}`),
  });
  return { bodies, store, ctl, loaded };
}

describe('Pictures in the phone’s chat', () => {
  it('sends the picture to Keo’s AI with the message, and a picture with no words still gets an answer', async () => {
    const { bodies, store, ctl } = setup();
    const id = await ctl.send(null, '', { attachments: [{ kind: 'image', name: 'sign.jpg', uri: 'file:///keo/chat-1.jpg' }] });
    await until(() => !ctl.busy(id));
    const user = bodies[0]!.messages.find((m) => m.role === 'user')!;
    expect(user.content).toEqual([
      { type: 'text', text: 'What do you see?' },
      { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${'file:///keo/chat-1.jpg'.length}` } },
    ]);
    expect((await store.conversation(id))?.title).toBe('Picture');
    const saved = (await store.messages(id))[0]!;
    expect(saved.meta.attachments).toEqual([{ kind: 'image', name: 'sign.jpg', uri: 'file:///keo/chat-1.jpg' }]);
  });

  it('sends only the latest three picture messages as pictures, and skips a picture that was deleted', async () => {
    const { bodies, ctl, loaded } = setup();
    let id: string | null = null;
    for (let i = 1; i <= 5; i++) {
      id = await ctl.send(id, `picture ${i}`, { attachments: [{ kind: 'image', name: `p${i}.jpg`, uri: i === 5 ? 'file:///gone.jpg' : `file:///p${i}.jpg` }] });
      await until(() => !ctl.busy(id!));
    }
    const last = bodies.at(-1)!.messages.filter((m) => m.role === 'user');
    const withPictures = last.filter((m) => Array.isArray(m.content)).map((m) => (m.content as Array<{ text?: string }>)[0]!.text);
    expect(withPictures).toEqual(['picture 3', 'picture 4']);
    expect(loaded.slice(-3)).toEqual(['file:///p3.jpg', 'file:///p4.jpg', 'file:///gone.jpg']);
  });

  it('never syncs the phone’s file locations: only picture names', () => {
    expect(syncMeta({ from: 'phone', attachments: [{ kind: 'image', name: 'sign.jpg', uri: 'file:///data/user/0/com.heykeo.keo/files/keo-creations/chat-1.jpg' }], secret: 'x' })).toEqual({ from: 'phone', attachments: [{ name: 'sign.jpg', kind: 'image' }] });
  });
});

/** An engine whose AI answers with these tool calls and words, one per round. */
function maker(rounds: Array<{ text?: string; calls?: Array<{ name: string; args: object }> }>, picture: ChatEngineDeps['picture']) {
  const bodies: Array<{ messages: Array<{ role: string; content: string }>; tools?: Array<{ function: { name: string } }> }> = [];
  const stream: StreamPost = async (_u, init, onText) => {
    bodies.push(JSON.parse(init.body));
    const r = rounds[bodies.length - 1] ?? { text: 'Done.' };
    const delta = { ...(r.text ? { content: r.text } : {}), ...(r.calls ? { tool_calls: r.calls.map((c, index) => ({ index, id: `c${bodies.length}${index}`, function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}) };
    const b = `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`;
    onText(b);
    return { status: 200, body: b };
  };
  const store = new MemoryChatStore();
  const ctl = new ChatController({ store, engine: new ChatEngine({ gatewayUrl: 'https://c.test/v1', token: async () => 'tok', stream, model: () => 'keo-fast', pcContext: () => null, askPc: null, picture: picture ?? null }), changed: () => undefined, loadImage: async () => 'data:image/jpeg;base64,QUJD' });
  return { bodies, store, ctl };
}
const pic = (n: number) => ({ kind: 'image' as const, name: `p${n}.jpg`, uri: `file:///p${n}.jpg` });

describe('Making and changing pictures in the phone’s chat', () => {
  it('makes a picture, shows it in the reply, and can change that same picture next', async () => {
    const orders: PictureOrder[] = [];
    const { bodies, store, ctl } = maker(
      [
        { calls: [{ name: 'make_picture', args: { prompt: 'a dog looking at the sky, cinematic', shape: '16:9' } }] },
        { text: 'Here is your dog.' },
        { calls: [{ name: 'make_picture', args: { prompt: 'make picture 1 night-time', pictures: [1] } }] },
        { text: 'Now at night.' },
      ],
      async (o) => (orders.push(o), { uri: `file:///made${orders.length}.png`, name: `made${orders.length}.png` }),
    );
    const id = await ctl.send(null, 'generate an image of a dog looking at the sky');
    await until(() => !ctl.busy(id));
    expect((await store.messages(id))[1]).toMatchObject({ content: 'Here is your dog.', status: 'complete', meta: { pictures: [{ uri: 'file:///made1.png', prompt: 'a dog looking at the sky, cinematic' }] } });
    await ctl.send(id, 'make it night');
    await until(() => !ctl.busy(id));
    expect(orders).toEqual([
      { prompt: 'a dog looking at the sky, cinematic', uris: [], shape: '16:9', cutout: false },
      { prompt: 'make picture 1 night-time', uris: ['file:///made1.png'], shape: null, cutout: false },
    ]);
    expect(bodies[2]!.messages[0]!.content).toMatch(/1\. made by you: a dog looking at the sky/);
    // Where the file is stays on the phone.
    expect(JSON.stringify(bodies)).not.toContain('file:///');
    expect(syncMeta((await store.messages(id))[1]!.meta)).toEqual({ from: 'phone' });
  });

  it('brings two pictures together in the order asked, and cuts a subject out', async () => {
    const orders: PictureOrder[] = [];
    const { ctl } = maker([{ calls: [{ name: 'make_picture', args: { prompt: 'the jacket of picture 2 on the person in picture 1', pictures: [2, 1], cutout: true } }] }, { text: 'Done.' }], async (o) => (orders.push(o), { uri: 'file:///m.png', name: 'm.png' }));
    const id = await ctl.send(null, 'use this jacket', { attachments: [pic(1), pic(2)] });
    await until(() => !ctl.busy(id));
    expect(orders).toEqual([{ prompt: 'the jacket of picture 2 on the person in picture 1', uris: ['file:///p2.jpg', 'file:///p1.jpg'], shape: null, cutout: true }]);
  });

  it('never works without a picture that was named, and passes on the real reason when one is not made', async () => {
    let asked = 0;
    const { bodies, store, ctl } = maker([{ calls: [{ name: 'make_picture', args: { prompt: 'x', pictures: [3] } }] }, { calls: [{ name: 'make_picture', args: { prompt: 'x', pictures: [1] } }] }, { text: 'Your plan has no pictures left today.' }], async () => {
      asked++;
      throw new Error('Today’s pictures are used up.');
    });
    const id = await ctl.send(null, 'change it', { attachments: [pic(1)] });
    await until(() => !ctl.busy(id));
    const tools = (n: number) => bodies[n]!.messages.filter((m) => m.role === 'tool').at(-1)!.content;
    expect(tools(1)).toMatch(/numbers 1 to 1/);
    expect(tools(2)).toMatch(/^Not made: Today’s pictures are used up\./);
    expect(asked).toBe(1);
    expect((await store.messages(id))[1]!.meta.pictures).toBeUndefined();
  });

  it('keeps a picture that was made even when the words after it fail', async () => {
    let n = 0;
    const { store, ctl } = maker([{ calls: [{ name: 'make_picture', args: { prompt: 'a cat' } }] }], async () => ({ uri: 'file:///cat.png', name: 'cat.png' }));
    (ctl as unknown as { d: { engine: { d: { token: () => Promise<string | null> } } } }).d.engine.d.token = async () => (n++ ? null : 'tok');
    const id = await ctl.send(null, 'a cat picture');
    await until(() => !ctl.busy(id));
    expect((await store.messages(id))[1]).toMatchObject({ status: 'error', meta: { pictures: [{ uri: 'file:///cat.png' }] } });
  });

  it('is not offered on a call', async () => {
    const { bodies, ctl } = maker([{ text: 'I can do that in the chat.' }], async () => ({ uri: 'x', name: 'x' }));
    const id = await ctl.send(null, 'draw me a cat', { voice: true });
    await until(() => !ctl.busy(id));
    expect((bodies[0]!.tools ?? []).map((t) => t.function.name)).not.toContain('make_picture');
  });

  it('sends Keo Cloud the pictures in order and refuses an answer that left some out', async () => {
    const sent: Array<Record<string, unknown>> = [];
    let references: number | undefined = 2;
    const api = new CreateApi({ gatewayUrl: 'https://c.test/v1', token: async () => 'tok', fetch: async (_u, i) => (sent.push(JSON.parse(String(i!.body))), new Response(JSON.stringify({ b64: 'UElD', mediaType: 'image/png', references }))) });
    const two = { prompt: 'p', pictures: ['data:image/jpeg;base64,QQ==', 'data:image/png;base64,Qg=='], shape: null, cutout: true };
    await api.chatPicture(two, new AbortController().signal);
    expect(sent[0]).toEqual({ prompt: 'p', quality: 'medium', background: 'transparent', images: [{ type: 'image/jpeg', data: 'QQ==' }, { type: 'image/png', data: 'Qg==' }] });
    references = undefined;
    await expect(api.chatPicture(two, new AbortController().signal)).rejects.toThrow(/did not use all/);
  });
});

describe('How replies are laid out', () => {
  it('shows each line of a draft once, and a list goes on from its own number', () => {
    expect(draftSpans('Give me:\n1. The real programmes\n2. **Which** one')).toEqual([{ text: 'Give me:\n1. The real programmes\n2. ' }, { text: 'Which', bold: true }, { text: ' one' }]);
    const lists = parseRich('3. Upload it to one of these:\n- this\n- that\n4. Save it').filter((b) => b.kind === 'list');
    expect(lists.map((b) => b.start)).toEqual([3, undefined, 4]);
  });
});
