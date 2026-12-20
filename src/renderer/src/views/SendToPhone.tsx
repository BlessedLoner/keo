import { useEffect, useRef, useState } from 'react';
import type { RemoteDevice, SendItem, SendOutcome } from '@shared/remoteProtocol';
import { Icon } from '../components/Icon';
import { useUi } from '../components/ui';
import { errText, invoke, subscribe } from '../lib/api';

interface Progress {
  n: number;
  of: number;
  name: string;
  done: number;
  size: number;
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Settings → Phone → "Send to your phone": pick files or a folder (or drop them here), see exactly
 * what will go, then send. Clicking Send is the approval: only the files in the list leave this PC.
 */
export function SendToPhone({ phones, connected }: { phones: RemoteDevice[]; connected: boolean }) {
  const ui = useUi();
  const [items, setItems] = useState<SendItem[]>([]);
  const [phoneId, setPhoneId] = useState<string>('');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<SendOutcome | null>(null);
  const [dragging, setDragging] = useState(false);
  const sending = progress !== null;
  const active = useRef(false);

  useEffect(() => subscribe('remote:sendProgress', (p) => active.current && setProgress(p)), []);
  useEffect(() => {
    if (!phones.some((p) => p.id === phoneId)) setPhoneId(phones[0]?.id ?? '');
  }, [phones, phoneId]);

  const add = (more: SendItem[]) => {
    setResult(null);
    setItems((cur) => {
      const seen = new Set(cur.map((i) => i.path.toLowerCase()));
      return [...cur, ...more.filter((i) => !seen.has(i.path.toLowerCase()))].slice(0, 50);
    });
  };

  const pick = async (kind: 'files' | 'folder') => {
    try {
      const picked = await invoke('remote:pickToSend', { kind });
      if (kind === 'folder' && picked.length === 0) ui.toast('That folder has no files to send (sub-folders are not included).');
      add(picked);
    } catch (e) {
      ui.error(errText(e));
    }
  };

  const drop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (sending) return;
    const paths = [...e.dataTransfer.files].map((f) => window.keo.pathForFile(f)).filter((x): x is string => !!x);
    if (!paths.length) return;
    try {
      add(await invoke('remote:checkToSend', { paths: paths.slice(0, 200) }));
    } catch (err) {
      ui.error(errText(err));
    }
  };

  const ready = items.filter((i) => !i.problem);
  const total = ready.reduce((n, i) => n + i.size, 0);
  const phone = phones.find((p) => p.id === phoneId);

  const send = async () => {
    if (!ready.length || !phone) return;
    setResult(null);
    active.current = true;
    setProgress({ n: 1, of: ready.length, name: ready[0]!.name, done: 0, size: ready[0]!.size });
    try {
      const r = await invoke('remote:sendFiles', { paths: ready.map((i) => i.path), phoneId: phone.id });
      setResult(r);
      if (r.sent.length) {
        const sentNames = new Set(r.sent.map((x) => x.name));
        setItems((cur) => cur.filter((i) => !sentNames.has(i.name)));
        ui.toast(`Sent ${r.sent.length} ${r.sent.length === 1 ? 'file' : 'files'} to ${r.phone ?? phone.name}.`, 'success');
      }
    } catch (e) {
      ui.error(errText(e));
    } finally {
      active.current = false;
      setProgress(null);
    }
  };

  const pct = progress ? Math.round(((progress.n - 1 + (progress.size ? progress.done / progress.size : 0)) / progress.of) * 100) : 0;

  return (
    <section
      className="card"
      onDragOver={(e) => {
        e.preventDefault();
        if (!sending) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => void drop(e)}
      style={dragging ? { outline: '2px dashed var(--accent, #F0B43C)', outlineOffset: 4 } : undefined}
    >
      <h2>Send to your phone</h2>
      <p className="muted small">Pick documents, pictures, videos or a whole folder — or drop them here. They go through Keo Cloud and show in the Keo app on your phone under My PC → Files, ready to save or share. Up to 200 MB per file (files over 25 MB need the latest Keo app on the phone); each waits in Keo Cloud until your phone takes it (at most 24 hours).</p>

      {!phones.length ? (
        <p className="small">No phone is connected yet. Sign in to the Keo app on your phone with this account first.</p>
      ) : (
        <>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn sm" disabled={sending} onClick={() => void pick('files')}>
              <Icon name="file" size={14} /> Choose files
            </button>
            <button className="btn sm" disabled={sending} onClick={() => void pick('folder')}>
              <Icon name="folder" size={14} /> Choose a folder
            </button>
            {items.length > 0 && !sending && (
              <button className="btn sm ghost" onClick={() => (setItems([]), setResult(null))}>
                Clear
              </button>
            )}
          </div>

          {items.length > 0 && (
            <ul className="list" style={{ listStyle: 'none', padding: 0, margin: '12px 0 0' }} aria-label="Files to send">
              {items.map((i) => (
                <li key={i.path} className="row small" style={{ gap: 10, padding: '5px 0' }} title={i.path}>
                  <Icon name={i.problem ? 'warn' : 'file'} size={14} />
                  <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {i.name}
                    {i.problem && <span className="muted"> · {i.problem}</span>}
                  </span>
                  <span className="muted">{sizeText(i.size)}</span>
                  {!sending && (
                    <button className="btn sm ghost" aria-label={`Remove ${i.name}`} onClick={() => setItems((cur) => cur.filter((x) => x.path !== i.path))}>
                      <Icon name="x" size={12} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {items.length > 0 && (
            <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              {phones.length > 1 && (
                <select className="input" value={phoneId} disabled={sending} onChange={(e) => setPhoneId(e.target.value)} aria-label="Phone to send to" style={{ maxWidth: 220 }}>
                  {phones.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.online ? '' : ' (offline)'}
                    </option>
                  ))}
                </select>
              )}
              <button className="btn primary sm" disabled={sending || !ready.length || !connected} onClick={() => void send()}>
                <Icon name="send" size={14} /> {ready.length ? `Send ${ready.length} ${ready.length === 1 ? 'file' : 'files'} (${sizeText(total)}) to ${phone?.name ?? 'your phone'}` : 'Nothing that can be sent'}
              </button>
              {!connected && <span className="muted small">Turn on “Let my phone reach this PC’s Keo” above first.</span>}
            </div>
          )}

          {progress && (
            <div style={{ marginTop: 12 }} aria-live="polite">
              <div className="small muted">
                Sending {progress.n} of {progress.of}: {progress.name} · {pct}%
              </div>
              <div style={{ height: 6, borderRadius: 3, background: 'var(--line, #2A2A33)', marginTop: 6 }}>
                <div style={{ width: `${pct}%`, height: 6, borderRadius: 3, background: 'var(--accent, #F0B43C)', transition: 'width .2s' }} />
              </div>
            </div>
          )}

          {result && (
            <div className="small" style={{ marginTop: 12 }} aria-live="polite">
              {result.sent.length > 0 && <p style={{ margin: 0 }}>✓ Sent {result.sent.length} to {result.phone}. Open the Keo app → My PC → Files to save or share them.</p>}
              {result.failed.map((f) => (
                <p key={f.name} className="muted" style={{ margin: '4px 0 0' }}>
                  Not sent: {f.name} — {f.error}
                </p>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
