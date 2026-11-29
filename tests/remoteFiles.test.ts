import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RelayCore, RelayError, type RelaySocket } from '../cloud/src/remote/relayCore';
import { RemoteLink } from '../src/main/remote/remoteLink';
import { Logger } from '../src/main/logging/logger';
import { RemoteClient, type WsLike } from '../mobile/src/lib/remoteClient';
import { phoneCapabilities } from '../src/main/capabilities/phone';
import { FILE_CHUNK_BYTES } from '../src/shared/remoteProtocol';

const GATEWAY = 'https://cloud.test/v1';
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
};

/** The real relay logic, the real PC link and the real phone client, joined in memory (no network). */
function world() {
  const data = new Map<string, unknown>();
  let sockets: Array<RelaySocket & { ws: unknown }> = [];
  const core = new RelayCore(
    {
      get: async <T>(k: string) => structuredClone(data.get(k)) as T | undefined,
      put: async (k, v) => void data.set(k, structuredClone(v)),
      delete: async (k) => data.delete(k),
      list: async <T>(p: string) => new Map([...data.entries()].filter(([k]) => k.startsWith(p)).map(([k, v]) => [k, structuredClone(v) as T])),
    },
    { now: () => Date.now(), sockets: () => sockets },
  );
  class FakeWs implements WsLike {
    readyState = 0;
    onopen: WsLike['onopen'] = null;
    onmessage: WsLike['onmessage'] = null;
    onclose: WsLike['onclose'] = null;
    onerror: WsLike['onerror'] = null;
    id = '';
    constructor(_url: string, protocols: string[]) {
      const dev = protocols.find((p) => p.startsWith('keo-device.'))!.slice('keo-device.'.length);
      const [id, secret] = [dev.slice(0, dev.indexOf('.')), dev.slice(dev.indexOf('.') + 1)];
      void (async () => {
        await core.authenticate(id, secret);
        this.id = id;
        this.readyState = 1;
        sockets.push({ deviceId: id, ws: this, send: (d) => this.onmessage?.({ data: d }), close: (c) => this.close(c) });
        this.onopen?.({});
        for (const m of await core.connected(id)) this.onmessage?.({ data: JSON.stringify(m) });
      })();
    }
    send(d: string) {
      void core.message(this.id, d).then((out) => out.forEach((m) => this.onmessage?.({ data: JSON.stringify(m) })));
    }
    close(code = 1000) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      sockets = sockets.filter((s) => s.ws !== this);
      void core.disconnected(this.id);
      this.onclose?.({ code });
    }
  }
  // Keo Cloud's file routes, as the Worker and the relay serve them.
  const http = async (url: string, init?: RequestInit) => {
    const op = url.slice(`${GATEWAY}/remote/`.length);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const dev = headers['x-keo-device'] ?? '';
    const [id, secret] = [dev.slice(0, dev.indexOf('.')), dev.slice(dev.indexOf('.') + 1)];
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const ok = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    try {
      if (op === 'devices') return ok(await core.register(body as never), 201);
      if (op === 'pin') return (await core.setPin(String(body.deviceId), String(body.deviceSecret), body.pin), ok({ ok: true }));
      if (op === 'files') return ok(await core.createFile(id, secret, body), 201);
      const m = /^files\/([0-9a-f-]+)\/(\d+|done|received)$/.exec(op);
      if (m && m[2] === 'done') return ok(await core.finishFile(id, secret, m[1]!));
      if (m && m[2] === 'received') return ok(await core.receivedFile(id, secret, m[1]!, body.note));
      if (m && init?.method === 'PUT') return (await core.putChunk(id, secret, m[1]!, Number(m[2]), new Uint8Array(init.body as Uint8Array)), ok({ ok: true }));
      if (m) return new Response(await core.getChunk(id, secret, m[1]!, Number(m[2])));
    } catch (e) {
      return ok({ error: { message: (e as Error).message } }, e instanceof RelayError ? e.status : 500);
    }
    return ok({ error: { message: 'no route' } }, 404);
  };
  return { core, FakeWs, http };
}

describe('Files between Keo Mobile and the PC', () => {
  it('sends a photo from the phone into the PC’s Downloads\\Keo, and a file from the PC to the phone (after approval)', async () => {
    const w = world();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keo-files-'));
    const filesDir = path.join(dir, 'Downloads', 'Keo');
    let pcSecret: string | null = null;
    const received: Array<{ name: string; path: string; from: string }> = [];
    const pc = new RemoteLink({
      log: new Logger(null),
      account: { signedIn: () => true, userId: () => 'u-ana', fresh: async () => undefined, token: () => 'tok' },
      secret: { get: () => pcSecret, set: (v) => void (pcSecret = v), delete: () => void (pcSecret = null) },
      fetch: w.http,
      WebSocket: w.FakeWs,
      gatewayUrl: GATEWAY,
      device: { name: 'Home PC', platform: 'win32', appVersion: '1.24.0' },
      handledFile: path.join(dir, 'h.json'),
      filesDir,
      fileReceived: (f) => void received.push(f),
      agent: { send: () => ({ userMessageId: 'u', done: new Promise(() => undefined) }), cancel: () => false, activeConversations: () => [] },
      conversations: { get: () => null, create: (title) => ({ id: 'c', title, projectId: null, createdAt: '', updatedAt: '', messageCount: 0 }) },
      tasks: { list: () => [], get: () => null, approveStep: () => null as never, denyStep: () => null as never, cancel: () => null as never },
      setEnabled: () => undefined,
    });
    await pc.enable();
    let phoneSecret: string | null = null;
    const phone = new RemoteClient({
      fetch: w.http,
      WebSocket: w.FakeWs,
      gatewayUrl: GATEWAY,
      auth: { token: async () => 'tok', userId: () => 'u-ana' },
      secret: { get: async () => phoneSecret, set: async (v) => void (phoneSecret = v), delete: async () => void (phoneSecret = null) },
      device: { name: 'Pixel 8', platform: 'android', appVersion: '1.0.0' },
      sha256: async (b) => crypto.createHash('sha256').update(b).digest('hex'),
    });
    await phone.start();
    await until(() => phone.current().connected && pc.status().connected);
    const pcId = phone.current().snapshot.devices.find((d) => d.kind === 'desktop')!.id;

    // Phone → PC: a photo bigger than one piece.
    const photo = new Uint8Array(FILE_CHUNK_BYTES * 2 + 77).map((_, i) => (i * 7) % 256);
    const progress: number[] = [];
    await phone.sendFile(pcId, { name: 'receipt.jpg', mime: 'image/jpeg', bytes: photo }, (d) => void progress.push(d));
    expect(progress.at(-1)).toBe(1);
    await until(() => received.length === 1);
    expect(received[0]).toMatchObject({ name: 'receipt.jpg', from: 'Pixel 8', path: path.join(filesDir, 'receipt.jpg') });
    expect(crypto.createHash('sha256').update(fs.readFileSync(received[0]!.path)).digest('hex')).toBe(crypto.createHash('sha256').update(photo).digest('hex'));
    await until(() => phone.current().snapshot.files[0]?.status === 'delivered');
    expect(phone.current().snapshot.files[0]!.note).toContain('Downloads');
    // The same name again does not overwrite the first.
    await phone.sendFile(pcId, { name: 'receipt.jpg', mime: 'image/jpeg', bytes: new Uint8Array([1, 2, 3]) });
    await until(() => received.length === 2);
    expect(path.basename(received[1]!.path)).toBe('receipt (2).jpg');

    // PC → phone, through Keo's tool (which always asks first: the file leaves the PC).
    const out = path.join(dir, 'final cut.mp4');
    fs.writeFileSync(out, Buffer.from('fake mp4 bytes'));
    const [tool] = phoneCapabilities({ send: (f) => pc.sendFile(f), unavailable: () => null, phoneName: () => 'Pixel 8' });
    expect(tool!.consequential).toBe(true);
    expect(tool!.approval).toBe('always');
    expect(tool!.autonomy!({ file: out })).toMatchObject({ tier: 'important' });
    expect(tool!.preview({ file: out }, {} as never)).toMatchObject({ summary: 'Send final cut.mp4 to your phone', dataExport: 'The file goes through Keo Cloud to your phone.' });
    expect(tool!.precheck!({ file: path.join(dir, 'missing.mp4') }, {} as never)).toBe('That file does not exist.');
    await tool!.execute({ file: out }, {} as never);
    await until(() => phone.current().snapshot.files.some((f) => f.name === 'final cut.mp4' && f.status === 'ready'));
    const f = phone.current().snapshot.files.find((x) => x.name === 'final cut.mp4')!;
    expect(Buffer.from(await phone.downloadFile(f)).toString()).toBe('fake mp4 bytes');
    await phone.fileReceived(f.transferId, 'Saved on the phone.');
    await until(() => phone.current().snapshot.files.find((x) => x.transferId === f.transferId)?.status === 'delivered');
    phone.stop();
    pc.stop();
  });
});
