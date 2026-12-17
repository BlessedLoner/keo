import { useEffect, useState } from 'react';
import type { ContactState, OutreachCampaign, OutreachContact, OutreachOverview } from '@shared/outreach';
import { Icon } from '../components/Icon';
import { Empty, ViewHeader, useUi } from '../components/ui';
import { errText, invoke } from '../lib/api';
import { useInvoke } from '../lib/hooks';
import { useApp } from '../state/AppState';

const STATE: Record<ContactState, [string, string]> = {
  new: ['No draft yet', ''],
  drafted: ['Draft — needs your OK', 'warn'],
  approved: ['Approved — in the queue', 'ok'],
  sent: ['Sent', 'ok'],
  followed_up: ['Followed up', 'ok'],
  replied: ['Replied', 'ok'],
  auto_reply: ['Out of office', ''],
  opted_out: ['No thanks — never again', 'danger'],
  bounced: ['Bounced', 'danger'],
  failed: ['Failed', 'danger'],
  removed: ['Removed', ''],
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const CAMPAIGN_STATE: Record<OutreachCampaign['state'], string> = { setup: 'Setting up', sending: 'Sending', paused: 'Paused', stopped: 'Stopped', done: 'Done' };

function useAct() {
  const ui = useUi();
  const [busy, setBusy] = useState<string | null>(null);
  const act = async <T,>(name: string, fn: () => Promise<T>): Promise<T | null> => {
    setBusy(name);
    try {
      return await fn();
    } catch (e) {
      ui.error(errText(e));
      return null;
    } finally {
      setBusy(null);
    }
  };
  return { busy, act, ui };
}

function NewCampaign({ onMade }: { onMade: (id: string) => void }) {
  const { busy, act } = useAct();
  const [name, setName] = useState('');
  const [audience, setAudience] = useState('');
  const [offer, setOffer] = useState('');
  const ok = audience.trim().length > 3 && offer.trim().length > 10;
  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>New campaign</h3>
      <div className="field">
        <label htmlFor="oc-aud">Who do you want to reach?</label>
        <input id="oc-aud" className="input" value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="Bakeries and cake shops in Lagos" />
      </div>
      <div className="field">
        <label htmlFor="oc-offer">What do you offer them (or ask)?</label>
        <textarea id="oc-offer" className="input" rows={3} value={offer} onChange={(e) => setOffer(e.target.value)} placeholder="I run social media for small food businesses: 3 posts a week, photos included, from ₦60,000 a month." />
      </div>
      <div className="field">
        <label htmlFor="oc-name">Name (only you see it)</label>
        <input id="oc-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Lagos bakeries" />
      </div>
      <button
        className="btn primary"
        disabled={!ok || !!busy}
        onClick={() =>
          void act('make', async () => {
            const c = await invoke('outreach:create', { name: name.trim() || audience.trim().slice(0, 40), audience, offer });
            onMade(c.id);
          })
        }
      >
        Create campaign
      </button>
    </div>
  );
}

function Setup({ c }: { c: OutreachCampaign }) {
  const { act } = useAct();
  const [f, setF] = useState({ audience: c.audience, offer: c.offer, tone: c.tone });
  useEffect(() => setF({ audience: c.audience, offer: c.offer, tone: c.tone }), [c.id, c.audience, c.offer, c.tone]);
  const patch = (p: Record<string, unknown>) => void act('patch', () => invoke('outreach:update', { id: c.id, patch: p }));
  const locked = c.state === 'sending';
  return (
    <section className="card" aria-label="Campaign settings">
      <h3 style={{ marginTop: 0 }}>1 · What and when</h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '8px 12px' }}>
        <div className="field">
          <label htmlFor="o-aud">Who to reach</label>
          <input id="o-aud" className="input" value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })} onBlur={() => f.audience !== c.audience && patch({ audience: f.audience })} />
        </div>
        <div className="field">
          <label htmlFor="o-tone">How the emails should sound</label>
          <input id="o-tone" className="input" value={f.tone} onChange={(e) => setF({ ...f, tone: e.target.value })} onBlur={() => f.tone !== c.tone && patch({ tone: f.tone })} />
        </div>
        <div className="field" style={{ gridColumn: '1 / -1' }}>
          <label htmlFor="o-offer">What you offer</label>
          <textarea id="o-offer" className="input" rows={3} value={f.offer} onChange={(e) => setF({ ...f, offer: e.target.value })} onBlur={() => f.offer !== c.offer && patch({ offer: f.offer })} />
        </div>
      </div>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
        <label className="row small" style={{ gap: 6 }}>
          Emails a day
          <select className="select" disabled={locked} value={c.dailyLimit} onChange={(e) => patch({ dailyLimit: Number(e.target.value) })}>
            {[5, 10, 20, 30, 40, 50, 60, 80, 100].map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </label>
        <span className="row small" style={{ gap: 4 }}>
          {DAYS.map((d, i) => (
            <button key={d} className={`chip${c.days.includes(i) ? ' ok' : ''}`} disabled={locked} aria-pressed={c.days.includes(i)} onClick={() => patch({ days: c.days.includes(i) ? c.days.filter((x) => x !== i) : [...c.days, i] })}>
              {d}
            </button>
          ))}
        </span>
        <label className="row small" style={{ gap: 6 }}>
          from
          <select className="select" disabled={locked} value={c.startHour} onChange={(e) => patch({ startHour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>{`${h}:00`}</option>
            ))}
          </select>
          to
          <select className="select" disabled={locked} value={c.endHour} onChange={(e) => patch({ endHour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => h + 1).map((h) => (
              <option key={h} value={h}>{`${h}:00`}</option>
            ))}
          </select>
        </label>
        <label className="row small" style={{ gap: 6 }}>
          Follow up after
          <select className="select" disabled={locked} value={c.followUpDays} onChange={(e) => patch({ followUpDays: Number(e.target.value) })}>
            <option value={0}>never</option>
            {[2, 3, 4, 5, 7, 10].map((n) => (
              <option key={n} value={n}>{n} working days</option>
            ))}
          </select>
        </label>
      </div>
    </section>
  );
}

function Contacts({ c }: { c: OutreachCampaign }) {
  const { busy, act, ui } = useAct();
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState('');
  const [count, setCount] = useState(15);
  const live = c.contacts.filter((k) => k.state !== 'removed');
  const report = (r: { added: number; skipped: Array<{ email: string; why: string }> } | null) => {
    if (!r) return;
    ui.toast(`${r.added} added${r.skipped.length ? `, ${r.skipped.length} skipped (${r.skipped.slice(0, 2).map((s) => `${s.email}: ${s.why}`).join('; ')})` : ''}.`);
  };
  const setup = c.state === 'setup';
  return (
    <section className="card" aria-label="Contacts">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }} className="grow">
          2 · Who gets an email <span className="muted small">({live.length})</span>
        </h3>
        {setup && (
          <>
            <label className="row small" style={{ gap: 6 }}>
              <select className="select" value={count} onChange={(e) => setCount(Number(e.target.value))} aria-label="How many to find">
                {[5, 10, 15, 20, 30, 50].map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </label>
            <button className="btn sm primary" disabled={!!busy} onClick={() => void act('find', async () => (await invoke('outreach:research', { id: c.id, count }), ui.toast('A helper is looking for businesses. Watch it in Tasks; contacts appear here as they are found.')))} title="A helper finds businesses and their public email on their own websites">
              <Icon name="search" size={12} /> Find with AI
            </button>
            <button className="btn sm" onClick={() => setPaste(!paste)}>Paste a list</button>
            <button className="btn sm" disabled={!!busy} onClick={() => void act('csv', async () => report(await invoke('outreach:pickList', { id: c.id })))}>
              Import CSV
            </button>
          </>
        )}
      </div>
      <p className="small muted">Only public business addresses: from your own list, or shown on the business’s own website (Keo opens the page to check). Never guessed addresses or personal profiles.</p>
      {paste && (
        <div style={{ marginBottom: 8 }}>
          <textarea className="input" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={'One per line: business name, email, website\nSweet Crumbs, hello@sweetcrumbs.ng, sweetcrumbs.ng'} aria-label="Contacts, one per line" />
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <span className="grow" />
            <button className="btn sm" onClick={() => setPaste(false)}>Cancel</button>
            <button
              className="btn sm primary"
              disabled={!text.trim() || !!busy}
              onClick={() =>
                void act('paste', async () => {
                  report(await invoke('outreach:addList', { id: c.id, text }));
                  setText('');
                  setPaste(false);
                })
              }
            >
              Add
            </button>
          </div>
        </div>
      )}
      {!!live.length && (
        <div className="outreach-table" role="table" aria-label="Contacts">
          {live.map((k) => (
            <div key={k.id} className="outreach-row" role="row">
              <div className="grow" role="cell">
                <strong>{k.company}</strong> <span className="muted small">{k.email}</span>
                <div className="muted small" title={k.source}>
                  {k.source === 'your list' ? 'From your list' : `Found on ${k.source.replace(/^https?:\/\//, '').slice(0, 70)}`}
                  {k.fact ? ` · ${k.fact.slice(0, 90)}` : ''}
                </div>
                {k.reply && <div className="small" style={{ marginTop: 2 }}>“{k.reply.snippet.slice(0, 160)}”</div>}
                {k.error && <div className="small" style={{ color: 'var(--danger, #e66)' }}>{k.error}</div>}
              </div>
              <span className={`chip ${STATE[k.state][1]}`} role="cell">{STATE[k.state][0]}</span>
              {['new', 'drafted', 'approved', 'failed'].includes(k.state) && (
                <button className="btn sm" title="Take out of this campaign" aria-label={`Remove ${k.company}`} onClick={() => void act('rm', () => invoke('outreach:removeContact', { id: c.id, contact: k.id }))}>
                  <Icon name="x" size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function DraftCard({ c, k, footer }: { c: OutreachCampaign; k: OutreachContact; footer: string | null }) {
  const { act } = useAct();
  const [open, setOpen] = useState(false);
  const [d, setD] = useState({ subject: k.subject, body: k.body, followBody: k.followBody });
  useEffect(() => setD({ subject: k.subject, body: k.body, followBody: k.followBody }), [k.subject, k.body, k.followBody]);
  const changed = d.subject !== k.subject || d.body !== k.body || d.followBody !== k.followBody;
  return (
    <div className="card outreach-draft">
      <div className="row" style={{ gap: 8 }}>
        <button className="btn sm" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide' : 'Read'}</button>
        <div className="grow">
          <strong>{k.company}</strong> <span className="muted small">{k.email}</span>
          <div className="small">{k.subject}</div>
        </div>
        <span className={`chip ${STATE[k.state][1]}`}>{STATE[k.state][0]}</span>
        {k.state === 'drafted' && (
          <button className="btn sm primary" disabled={changed} onClick={() => void act('ok', () => invoke('outreach:approve', { id: c.id, contacts: [k.id] }))}>
            Approve
          </button>
        )}
        {k.state === 'approved' && (
          <button className="btn sm" onClick={() => void act('un', () => invoke('outreach:unapprove', { id: c.id, contacts: [k.id] }))}>
            Undo approval
          </button>
        )}
      </div>
      {open && (
        <div style={{ marginTop: 8 }}>
          <label className="small muted" htmlFor={`s-${k.id}`}>Subject</label>
          <input id={`s-${k.id}`} className="input" value={d.subject} onChange={(e) => setD({ ...d, subject: e.target.value })} />
          <label className="small muted" htmlFor={`b-${k.id}`}>Email</label>
          <textarea id={`b-${k.id}`} className="input" rows={7} value={d.body} onChange={(e) => setD({ ...d, body: e.target.value })} />
          <pre className="outreach-footer small muted">{footer ?? '(your name, address and opt-out line go here)'}</pre>
          <label className="small muted" htmlFor={`f-${k.id}`}>Follow-up (sent once, only if there is no answer)</label>
          <textarea id={`f-${k.id}`} className="input" rows={3} value={d.followBody} onChange={(e) => setD({ ...d, followBody: e.target.value })} />
          {changed && (
            <div className="row" style={{ gap: 6, marginTop: 6 }}>
              <span className="grow small muted">Saving an edit needs your approval again.</span>
              <button className="btn sm" onClick={() => setD({ subject: k.subject, body: k.body, followBody: k.followBody })}>Undo</button>
              <button className="btn sm primary" onClick={() => void act('save', () => invoke('outreach:editDraft', { id: c.id, contact: k.id, ...d }))}>Save changes</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Drafts({ c, o }: { c: OutreachCampaign; o: OutreachOverview }) {
  const { busy, act, ui } = useAct();
  const fresh = c.contacts.filter((k) => k.state === 'new');
  const review = c.contacts.filter((k) => k.state === 'drafted' || k.state === 'approved');
  const drafted = review.filter((k) => k.state === 'drafted');
  return (
    <section className="card" aria-label="Drafts">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }} className="grow">3 · Read and approve</h3>
        {!!fresh.length && (
          <button className="btn sm primary" disabled={!!busy} onClick={() => void act('draft', async () => {
            const r = await invoke('outreach:draft', { id: c.id });
            ui.toast(`${r.written} drafts written${r.failed ? `, ${r.failed} could not be written (try again)` : ''}.`);
          })}>
            <Icon name="sparkle" size={12} /> {busy === 'draft' ? 'Writing…' : `Write ${fresh.length} draft${fresh.length === 1 ? '' : 's'}`}
          </button>
        )}
        {drafted.length > 1 && (
          <button className="btn sm" disabled={!!busy} onClick={() => void act('all', () => invoke('outreach:approve', { id: c.id, contacts: drafted.map((k) => k.id) }))}>
            Approve all {drafted.length}
          </button>
        )}
      </div>
      {o.footerMissing && (
        <div className="banner warn" style={{ margin: '8px 0' }}>
          <Icon name="warn" size={14} /> <span className="grow">{o.footerMissing}</span>
        </div>
      )}
      {!review.length && <p className="small muted">Keo writes a short, personal email for each contact. You read them here, change anything, and approve. Nothing is sent without your approval.</p>}
      {review.map((k) => (
        <DraftCard key={k.id} c={c} k={k} footer={o.footer} />
      ))}
    </section>
  );
}

function Sending({ c, o }: { c: OutreachCampaign; o: OutreachOverview }) {
  const { busy, act } = useAct();
  const n = (s: ContactState[]) => c.contacts.filter((k) => s.includes(k.state)).length;
  const limit = Math.min(c.dailyLimit, o.planCap);
  return (
    <section className="card" aria-label="Sending">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }} className="grow">4 · Send</h3>
        <span className={`chip ${c.state === 'sending' ? 'ok' : c.state === 'paused' ? 'warn' : ''}`}>{CAMPAIGN_STATE[c.state]}</span>
        {(c.state === 'setup' || c.state === 'paused' || c.state === 'done') && n(['approved']) > 0 && (
          <button className="btn sm primary" disabled={!!busy || !n(['approved'])} onClick={() => void act('start', () => invoke('outreach:start', { id: c.id }))} title="Sends only the approved emails, in your hours, a few minutes apart">
            {c.state === 'paused' ? 'Carry on sending' : `Start sending ${n(['approved'])}`}
          </button>
        )}
        {c.state === 'sending' && (
          <button className="btn sm" onClick={() => void act('pause', () => invoke('outreach:pause', { id: c.id }))}>Pause</button>
        )}
        {(c.state === 'sending' || c.state === 'paused') && (
          <button className="btn sm danger" onClick={() => void act('stop', () => invoke('outreach:stop', { id: c.id }))}>Stop for good</button>
        )}
      </div>
      <div className="outreach-stats">
        <span><strong>{n(['approved'])}</strong> waiting</span>
        <span><strong>{n(['sent', 'followed_up', 'replied', 'auto_reply', 'opted_out'])}</strong> sent</span>
        <span><strong>{n(['replied'])}</strong> replied</span>
        <span><strong>{n(['opted_out'])}</strong> no thanks</span>
        <span><strong>{n(['bounced', 'failed'])}</strong> bounced/failed</span>
      </div>
      <p className="small muted" style={{ marginBottom: 0 }}>
        {o.account ? `From ${o.account}. ` : 'Connect your email in Settings → Email first. '}
        {`${o.sentToday} sent today, up to ${limit} a day, ${c.days.map((d) => DAYS[d]).join(' ')} ${c.startHour}:00–${c.endHour}:00, a few minutes apart.`}
        {c.state === 'sending' && c.nextSendAt ? ` Next around ${new Date(c.nextSendAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : ''}
        {o.planNote ? ` ${o.planNote}` : ''}
      </p>
      {c.note && <p className="small" style={{ marginBottom: 0 }}>{c.note}</p>}
    </section>
  );
}

function DoNotEmail({ list }: { list: string[] }) {
  const { act } = useAct();
  const [add, setAdd] = useState('');
  return (
    <details className="card">
      <summary>Never email <span className="muted small">({list.length})</span></summary>
      <p className="small muted">People who said “no thanks” land here by themselves. You can add any address too.</p>
      <div className="row" style={{ gap: 6 }}>
        <input className="input" value={add} onChange={(e) => setAdd(e.target.value)} placeholder="name@business.com" aria-label="Address never to email" />
        <button className="btn sm" disabled={!add.includes('@')} onClick={() => void act('dnc', async () => (await invoke('outreach:dncAdd', { emails: [add] }), setAdd('')))}>Add</button>
      </div>
      {list.map((e) => (
        <div key={e} className="row small" style={{ gap: 6, marginTop: 4 }}>
          <span className="grow">{e}</span>
          <button className="btn sm" onClick={() => void act('undnc', () => invoke('outreach:dncRemove', { email: e }))}>Remove</button>
        </div>
      ))}
    </details>
  );
}

/** Outreach: reach businesses by email from your own account, one approved email at a time. */
export function OutreachView() {
  const q = useInvoke('outreach:get', {}, { refreshOn: ['outreach:changed', 'jobs:changed'], pollMs: 30000 });
  const app = useApp();
  const [sel, setSel] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const o = q.data;
  const camps = o?.campaigns ?? [];
  const c = camps.find((x) => x.id === sel) ?? (making ? null : (camps[0] ?? null));
  const { act } = useAct();
  return (
    <div className="view">
      <ViewHeader title="Outreach" subtitle="Reach businesses by email from your own account. Keo finds public contacts, writes a personal email for each, and sends only what you approve — a few a day, with one follow-up.">
        <button className="btn sm primary" onClick={() => { setMaking(true); setSel(null); }}>
          <Icon name="plus" size={12} /> New campaign
        </button>
      </ViewHeader>
      <div className="view-body outreach">
        <aside className="outreach-side">
          {camps.map((x) => (
            <button key={x.id} className={`outreach-camp${c?.id === x.id ? ' on' : ''}`} onClick={() => { setSel(x.id); setMaking(false); }}>
              <strong>{x.name}</strong>
              <span className="muted small">{CAMPAIGN_STATE[x.state]} · {x.contacts.filter((k) => k.state !== 'removed').length} contacts</span>
            </button>
          ))}
          <DoNotEmail list={o?.doNotEmail ?? []} />
        </aside>
        <div className="outreach-main">
          {!o?.account && (
            <div className="banner warn" style={{ marginBottom: 10 }}>
              <Icon name="mail" size={14} />
              <span className="grow">Outreach sends from your own email. Connect it in Settings → Email (Gmail, Outlook or your business mail).</span>
              <button className="btn sm" onClick={() => app.setView('settings')}>Open Settings</button>
            </div>
          )}
          {making || !c ? (
            camps.length || making ? (
              <NewCampaign onMade={(id) => { setSel(id); setMaking(false); }} />
            ) : (
              <Empty icon="mail" title="No campaigns yet">
                Press New campaign: say who you want to reach and what you offer.
              </Empty>
            )
          ) : (
            <>
              <div className="row" style={{ marginBottom: 8 }}>
                <h2 className="grow" style={{ margin: 0 }}>{c.name}</h2>
                {(c.state === 'setup' || c.state === 'stopped' || c.state === 'done') && (
                  <button className="btn sm danger" onClick={() => void act('del', async () => (await invoke('outreach:remove', { id: c.id }), setSel(null)))}>Delete campaign</button>
                )}
              </div>
              <Setup c={c} />
              <Contacts c={c} />
              <Drafts c={c} o={o!} />
              <Sending c={c} o={o!} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
