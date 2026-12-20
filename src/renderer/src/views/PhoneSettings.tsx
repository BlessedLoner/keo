import { useCallback, useEffect, useState } from 'react';
import type { RemoteSnapshot, RemoteStatus } from '@shared/remoteProtocol';
import type { ChatSyncStatus } from '@shared/chatSync';
import type { Settings } from '@shared/settings';
import { Icon } from '../components/Icon';
import { Toggle, useUi } from '../components/ui';
import { errText, invoke, subscribe } from '../lib/api';
import { SendToPhone } from './SendToPhone';

/**
 * Settings → Phone: Keo Remote. This PC connects out to Keo Cloud so the user's phone can follow
 * what Keo is doing here, give it instructions and approve actions — never see or drive the screen.
 */
export function PhoneSettings({ s, patch }: { s: Settings; patch: (p: Record<string, unknown>) => Promise<void> }) {
  const ui = useUi();
  const [sync, setSync] = useState<ChatSyncStatus | null>(null);
  const [st, setSt] = useState<RemoteStatus | null>(null);
  const [state, setState] = useState<RemoteSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [pin, setPin] = useState('');

  const load = useCallback(async () => {
    const s = await invoke('remote:status', {});
    setSt(s);
    if (s.signedIn && s.deviceId) setState(await invoke('remote:state', {}).catch(() => null));
  }, []);
  useEffect(() => {
    void invoke('sync:status', {}).then(setSync);
    return subscribe('sync:changed', setSync);
  }, []);
  useEffect(() => {
    void load();
    return subscribe('remote:changed', (s) => {
      setSt(s);
      if (s.signedIn && s.deviceId) void invoke('remote:state', {}).then(setState).catch(() => undefined);
    });
  }, [load]);

  const toggle = async (on: boolean) => {
    setBusy(true);
    try {
      setSt(await invoke(on ? 'remote:enable' : 'remote:disable', {}));
      await load();
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const savePin = async () => {
    if (!/^\d{4,8}$/.test(pin)) return ui.error('The PIN must be 4 to 8 digits.');
    setBusy(true);
    try {
      await invoke('remote:setPin', { pin });
      setPin('');
      ui.toast('Approval PIN saved.');
      await load();
    } catch (e) {
      ui.error(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string, name: string, self: boolean) => {
    const ok = await ui.confirm({
      title: `Remove ${name}?`,
      body: self ? 'This PC stops talking to your phone. You can turn Keo Remote on again later.' : 'It can no longer see what Keo is doing or send it instructions. To use it again, sign in on it and connect it again.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await invoke('remote:revoke', { deviceId: id });
      await load();
    } catch (e) {
      ui.error(errText(e));
    }
  };

  if (!st) return null;
  const others = (state?.devices ?? []).filter((d) => d.id !== st.deviceId);
  return (
    <>
      <section className="card">
        <h2>Keo Remote</h2>
        <p className="muted small">Follow and direct this PC’s Keo from your phone: ask what it’s doing, give it new instructions, approve actions and get finished work. This PC only connects out to Keo Cloud — nothing on it is opened to the internet, and your phone never sees or controls the screen.</p>
        {!st.signedIn ? (
          <p className="small">Sign in to your Keo account first (Settings → Keo account).</p>
        ) : (
          <>
            <Toggle checked={st.enabled} disabled={busy} onChange={(v) => void toggle(v)} label="Let my phone reach this PC’s Keo" />
            <div className="row small" style={{ gap: 8, marginTop: 8 }}>
              <span className={`dot ${st.connected ? 'ok' : st.enabled ? 'warn' : ''}`} aria-hidden />
              <span className="muted">{st.connected ? `Connected as “${st.deviceName}”` : st.enabled ? (st.error ?? 'Connecting…') : (st.error ?? 'Off')}</span>
            </div>
          </>
        )}
      </section>

      {st.signedIn && st.deviceId && st.enabled && <SendToPhone phones={(state?.devices ?? []).filter((d) => d.kind === 'phone' && !d.revokedAt)} connected={st.connected} />}

      {st.signedIn && (
        <section className="card">
          <h2>Chat sync</h2>
          <p className="muted small">Your conversations on your phone and your other PCs, kept encrypted in Keo Cloud. Pictures and file locations stay on this PC — only their names sync.</p>
          <Toggle
            checked={s.sync.chats}
            onChange={(v) => {
              void patch({ sync: { chats: v } }).then(() => (v ? invoke('sync:now', {}).then(setSync).catch((e) => ui.error(errText(e))) : invoke('sync:status', {}).then(setSync)));
            }}
            label="Sync my conversations"
          />
          {sync && s.sync.chats && (
            <div className="row small" style={{ gap: 8, marginTop: 8 }}>
              <span className={`dot ${sync.error ? 'warn' : sync.lastSyncAt ? 'ok' : ''}`} aria-hidden />
              <span className="muted">{sync.error ? sync.error : sync.pending ? `Sending ${sync.pending} changes…` : sync.lastSyncAt ? `Up to date (${new Date(sync.lastSyncAt).toLocaleTimeString()})` : 'Waiting to sync…'}</span>
            </div>
          )}
        </section>
      )}

      {st.signedIn && st.deviceId && (
        <section className="card">
          <h2>Approval PIN</h2>
          <p className="muted small">Approving from your phone needs this PIN (declining never does). Five wrong tries lock phone approvals for 15 minutes. {state?.pinSet ? 'A PIN is set; saving a new one replaces it.' : 'No PIN yet: until you set one, approvals can only be made here on the PC.'}</p>
          <div className="row" style={{ gap: 8 }}>
            <input className="input" type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} placeholder="4 to 8 digits" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} style={{ maxWidth: 180 }} aria-label="New approval PIN" />
            <button className="btn sm" disabled={busy || pin.length < 4} onClick={() => void savePin()}>
              {state?.pinSet ? 'Change PIN' : 'Set PIN'}
            </button>
          </div>
        </section>
      )}

      {st.signedIn && st.deviceId && (
        <section className="card">
          <h2>Your devices</h2>
          <ul className="list" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            <li className="row" style={{ gap: 10, padding: '6px 0' }}>
              <Icon name="monitor" size={16} />
              <span className="grow">
                {st.deviceName} <span className="muted small">· this PC</span>
              </span>
              <button className="btn sm ghost" onClick={() => void remove(st.deviceId!, 'this PC', true)}>
                Remove
              </button>
            </li>
            {others.map((d) => (
              <li key={d.id} className="row" style={{ gap: 10, padding: '6px 0' }}>
                <Icon name={d.kind === 'phone' ? 'mobile' : 'monitor'} size={16} />
                <span className="grow">
                  {d.name}{' '}
                  <span className="muted small">
                    · {d.online ? 'online' : d.lastSeenAt ? `last seen ${new Date(d.lastSeenAt).toLocaleString()}` : 'not connected yet'}
                  </span>
                </span>
                <button className="btn sm ghost" onClick={() => void remove(d.id, d.name, false)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
          {!others.some((d) => d.kind === 'phone') && <p className="muted small">No phone yet. Install the Keo app on your phone and sign in with this account; your phone then shows up here.</p>}
        </section>
      )}
    </>
  );
}
