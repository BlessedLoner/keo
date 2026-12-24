import Constants from 'expo-constants';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { KEO_CLOUD } from '../../src/shared/cloud';
import { KeoAuth, type Session } from './lib/auth';
import { RemoteClient, type RemoteView, type WsLike } from './lib/remoteClient';
import { EMPTY_SNAPSHOT, primaryPc } from './lib/remoteState';
import { ChatController } from './lib/chatController';
import { ChatEngine, describePc, pickModel } from './lib/chatEngine';
import { CloudTools } from './lib/cloudTools';
import { newId, type ChatStore } from './lib/chatStore';
import { PhoneSync } from './lib/phoneSync';
import { VoiceApi } from './lib/voice';
import { CreateApi, keepCreation } from './lib/create';
import { EditAi } from './lib/reelEdit';
import { deleteChatStore, openChatStore } from './sqliteStore';
import { streamPost } from './streamPost';
import { imageDataUrl, keepPicture } from './media';
import { crashToken } from './Crash';
import { currentVoice } from './voiceChoice';

/**
 * The app's shared state: the Keo account (secure storage), and Keo Remote's live view of the PC.
 * Screens read it with useKeo().
 */

const secure = (key: string) => ({
  get: () => SecureStore.getItemAsync(key),
  set: (v: string) => SecureStore.setItemAsync(key, v),
  delete: () => SecureStore.deleteItemAsync(key),
});

export interface ChatServices {
  store: ChatStore;
  controller: ChatController;
  sync: PhoneSync;
  voice: VoiceApi;
  create: CreateApi;
  /** Keo choosing the best moments in the quick video editor. */
  edit: EditAi;
  cloud: CloudTools;
}

interface KeoState {
  ready: boolean;
  session: Session | null;
  remote: RemoteView;
  auth: KeoAuth;
  client: RemoteClient;
  /** Chats (null until the account's chat database is open). */
  chat: ChatServices | null;
  /** Bumped whenever chats change (screens re-read). */
  chatRev: number;
  /** Deletes the Keo account in Keo Cloud, then everything of it on this phone. */
  deleteAccount: () => Promise<void>;
}

const Ctx = createContext<KeoState | null>(null);

export function KeoProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [remote, setRemote] = useState<RemoteView>({ connected: false, snapshot: EMPTY_SNAPSHOT, error: null });
  const authRef = useRef<KeoAuth | null>(null);
  const [chat, setChat] = useState<ChatServices | null>(null);
  const [chatRev, setChatRev] = useState(0);
  const chatRef = useRef<ChatServices | null>(null);
  const remoteRef = useRef(remote);
  remoteRef.current = remote;
  const clientRef = useRef<RemoteClient | null>(null);

  if (!authRef.current) {
    authRef.current = new KeoAuth({
      fetch: (u, i) => fetch(u, i),
      storage: secure('keo.session'),
      supabaseUrl: KEO_CLOUD.supabaseUrl,
      anonKey: KEO_CLOUD.anonKey,
      accountPageUrl: KEO_CLOUD.accountPageUrl,
      gatewayUrl: KEO_CLOUD.gatewayUrl,
      changed: (s) => setSession(s),
      google: {
        open: (url) => Linking.openURL(url),
        pending: secure('keo.google'),
        randomBytes: (n) => Crypto.getRandomBytes(n),
        sha256: async (text) => new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>)),
      },
    });
    crashToken.get = () => authRef.current!.token();
  }
  const auth = authRef.current;
  if (!clientRef.current) {
    clientRef.current = new RemoteClient({
      fetch: (u, i) => fetch(u, i),
      WebSocket: WebSocket as unknown as new (url: string, protocols: string[]) => WsLike,
      gatewayUrl: KEO_CLOUD.gatewayUrl,
      auth: { token: () => auth.token(), userId: () => auth.current()?.userId ?? null },
      secret: secure('keo.device'),
      device: { name: (Device.deviceName || Device.modelName || 'My phone').slice(0, 60), platform: Platform.OS, appVersion: Constants.expoConfig?.version ?? '' },
      onView: setRemote,
      onSync: () => void chatRef.current?.sync.sync(),
      sha256: async (bytes) => [...new Uint8Array(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes as Uint8Array<ArrayBuffer>))].map((b) => b.toString(16).padStart(2, '0')).join(''),
    });
  }
  const client = clientRef.current;

  useEffect(() => {
    void auth.load().then((s) => {
      setSession(s);
      setReady(true);
    });
  }, [auth]);

  // Connected while signed in; back in the foreground means reconnect now and refresh.
  useEffect(() => {
    if (!session) {
      client.stop();
      return;
    }
    void client.start();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') client.wake();
    });
    return () => {
      sub.remove();
      client.stop();
    };
  }, [session, client]);

  // The account's chats: opened at sign-in, synced now, every 30 s while open, when the app comes
  // back, and at once when another device changed something.
  useEffect(() => {
    if (!session?.userId) {
      chatRef.current = null;
      setChat(null);
      return;
    }
    let gone = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const bump = () => setChatRev((n) => n + 1);
    void openChatStore(session.userId).then((store) => {
      if (gone) return;
      const sync = new PhoneSync({ store, fetch: (u, i) => fetch(u, i), gatewayUrl: KEO_CLOUD.gatewayUrl, token: () => auth.token(), pulled: bump });
      const cloud = new CloudTools({ gatewayUrl: KEO_CLOUD.gatewayUrl, token: () => auth.token(), fetch: (u, i) => fetch(u, i) });
      void cloud.refresh();
      const create = new CreateApi({ gatewayUrl: KEO_CLOUD.gatewayUrl, token: () => auth.token(), fetch: (u, i) => fetch(u, i) });
      const engine = new ChatEngine({
        gatewayUrl: KEO_CLOUD.gatewayUrl,
        token: () => auth.token(),
        stream: streamPost,
        // The plan decides the models (Keo Cloud enforces it): Keo Strong for real questions when included.
        model: (turn) => pickModel(cloud.allowedModels(), turn),
        search: (query, signal) => cloud.search(query, signal),
        replyStyle: async () => { const v = await store.getMeta("pref.replyStyle"); return v === "short" || v === "detailed" ? v : "auto"; },
        picture: async (o, signal) => {
          const pictures = await Promise.all(o.uris.map(imageDataUrl));
          if (pictures.some((p) => !p)) throw new Error('One of those pictures is no longer on this phone. Add it again.');
          const r = await create.chatPicture({ prompt: o.prompt, pictures: pictures as string[], shape: o.shape, cutout: o.cutout }, signal);
          const id = newId();
          const uri = await keepPicture(id, r.b64, r.mediaType);
          // Also in Create, under Recent.
          await keepCreation(store, { id, kind: 'picture', prompt: o.prompt, uri, createdAt: new Date().toISOString(), credits: 0 });
          return { uri, name: uri.split('/').pop()! };
        },
        pcContext: () => describePc(remoteRef.current.snapshot, primaryPc(remoteRef.current.snapshot)?.id ?? null),
        askPc: async (request) => {
          const pc = primaryPc(remoteRef.current.snapshot);
          if (!pc) return 'No PC is connected to this account.';
          const r = await client.askAndWait(pc.id, request);
          if (r.status === 'queued') return `${pc.name} is offline. The request is waiting for it (up to 24 hours) and will run when it comes online.`;
          if (r.status === 'accepted') return `${pc.name} is still working on it; the answer will show in My PC when it is ready.`;
          return r.result ?? `The PC answered: ${r.status}.`;
        },
      });
      const controller = new ChatController({ store, engine, changed: bump, synced: () => void sync.sync().then(bump), loadImage: imageDataUrl });
      const services = { store, controller, sync, cloud, voice: new VoiceApi({ gatewayUrl: KEO_CLOUD.gatewayUrl, token: () => auth.token(), fetch: (u, i) => fetch(u, i), voice: () => currentVoice().id }), edit: new EditAi({ gatewayUrl: KEO_CLOUD.gatewayUrl, token: () => auth.token(), fetch: (u, i) => fetch(u, i), model: (images) => pickModel(cloud.allowedModels(), { text: '', voice: false, images }) }), create };
      chatRef.current = services;
      setChat(services);
      void sync.sync().then(bump);
      timer = setInterval(() => void sync.sync().then(bump), 30_000);
    });
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void chatRef.current?.sync.sync().then(bump);
    });
    return () => {
      gone = true;
      if (timer) clearInterval(timer);
      sub.remove();
    };
  }, [session?.userId, auth, client]);

  const deleteAccount = useCallback(async () => {
    const userId = auth.current()?.userId;
    await auth.deleteAccount();
    // Signed out now. What this phone kept of the account goes too.
    await secure('keo.device').delete().catch(() => undefined);
    if (userId) await deleteChatStore(userId).catch(() => undefined);
  }, [auth]);

  const value = useMemo(() => ({ ready, session, remote, auth, client, chat, chatRev, deleteAccount }), [ready, session, remote, auth, client, chat, chatRev, deleteAccount]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useKeo(): KeoState {
  const v = useContext(Ctx);
  if (!v) throw new Error('KeoProvider missing');
  return v;
}
