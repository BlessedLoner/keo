import { describe, expect, it } from 'vitest';
import { ChatEngine, type StreamPost } from '../mobile/src/lib/chatEngine';
import { ChatController } from '../mobile/src/lib/chatController';
import { MemoryChatStore } from '../mobile/src/lib/chatStore';
import { syncMeta } from '../mobile/src/lib/phoneSync';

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
