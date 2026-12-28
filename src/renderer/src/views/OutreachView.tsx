import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { betterStart, outreachToday, type Interest, type Match, type OutreachActivity, type OutreachCampaign, type OutreachContact, type OutreachOverview, type OutreachPlan } from '@shared/outreach';
import { Icon } from '../components/Icon';
import { ErrorBanner, useUi } from '../components/ui';
import { errText, invoke } from '../lib/api';
import { useInvoke } from '../lib/hooks';
import { useApp } from '../state/AppState';
import '../styles/outreach.css';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const NUMBER_CHOICES = [5, 10, 15, 20, 30, 50];

/** Ready-made first sentences: the user changes the words in them, nothing starts by itself. */
const STARTS: Array<{ icon: string; label: string; text: string }> = [
  { icon: 'user', label: 'Find customers', text: 'I want to reach [bakeries in Lagos]. I [run social media for small food shops: 3 posts a week with photos].' },
  { icon: 'link', label: 'Find partners', text: 'I want to partner with [event planners in Accra]. I [supply sound and lights] and we could send each other clients.' },
  { icon: 'flag', label: 'Find sponsors', text: 'I am looking for sponsors for [our school football tournament in March]. I want to reach [sports shops and drinks companies nearby]. In return they get [their logo on the shirts].' },
  { icon: 'file', label: 'Look for work', text: 'I am looking for work as [a graphic designer]. I want to write to [design studios and print shops in Nairobi] and ask if they need someone.' },
  { icon: 'camera', label: 'Get featured', text: 'I want to tell [food bloggers and local news sites] about [my new restaurant] and invite them to visit.' },
];

const PILL: Record<OutreachContact['state'], [string, string]> = {
  new: ['Found', ''],
  drafted: ['Needs your OK', 'warn'],
  approved: ['Ready to go', 'info'],
  sent: ['Sent', 'ok'],
  followed_up: ['Followed up', 'ok'],
  replied: ['Replied', 'ok'],
  auto_reply: ['Out of office', ''],
  opted_out: ['No thanks', 'danger'],
  bounced: ['Not delivered', 'danger'],
  failed: ['Not sent', 'danger'],
  removed: ['Removed', ''],
};
const MEANS: Record<Interest, [string, string]> = { interested: ['Interested', 'ok'], question: ['Has a question', 'info'], later: ['Maybe later', 'warn'], no: ['Not for them', ''] };
const STATE_WORDS: Record<OutreachCampaign['state'], string> = { setup: 'Getting ready', sending: 'Sending', paused: 'Paused', stopped: 'Stopped', done: 'All sent' };

const FIT: Record<Match, [string, string]> = { strong: ['Strong match', 'ok'], possible: ['Possible match', 'info'], weak: ['Weak match', 'warn'] };

type Tab = 'businesses' | 'emails' | 'replies' | 'settings';
type Act = <T>(name: string, fn: () => Promise<T>) => Promise<T | null>;

function useAct(): { busy: string | null; act: Act; ui: ReturnType<typeof useUi> } {
  const ui = useUi();
  const [busy, setBusy] = useState<string | null>(null);
  const act: Act = async (name, fn) => {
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

const live = (c: OutreachCampaign) => c.contacts.filter((k) => k.state !== 'removed');
const waitingEmails = (c: OutreachCampaign) => c.contacts.filter((k) => k.state === 'drafted' || k.state === 'approved');
const talks = (c: OutreachCampaign) => c.contacts.filter((k) => k.state === 'replied' || k.state === 'opted_out').filter((k) => k.reply);
const host = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
const when = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
};
const dayName = (d: Date) => d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
const openUrl = (url: string) => void invoke('app:openUrl', { url }).catch(() => undefined);

function counts(c: OutreachCampaign) {
  const all = live(c);
  return {
    found: all.length,
    written: all.filter((k) => k.subject && k.body).length,
    // One that came back undelivered did not reach anyone.
    sent: all.filter((k) => k.sentAt && k.state !== 'bounced').length,
    replied: all.filter((k) => k.sentAt && (k.reply?.kind === 'replied' || k.reply?.kind === 'opted_out')).length,
    won: all.filter((k) => k.won).length,
    unread: all.filter((k) => k.unread).length,
  };
}

/** A coloured first letter: no logo is fetched, so no business's server hears about the user. */
function Mark({ name }: { name: string }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (
    <span className="or-mark" aria-hidden="true" style={{ background: `hsl(${h} 45% 24%)`, color: `hsl(${h} 80% 84%)` }}>
      {[...name.trim()][0]?.toUpperCase() ?? '?'}
    </span>
  );
}

function Pill({ k }: { k: OutreachContact }) {
  if (k.via === 'form' && k.state === 'sent') return <span className="chip ok">Sent by form</span>;
  if (k.won) return <span className="chip ok">Won</span>;
  if (k.state === 'replied' && k.interest) return <span className={`chip ${MEANS[k.interest][1]}`}>{MEANS[k.interest][0]}</span>;
  return <span className={`chip ${PILL[k.state][1]}`}>{PILL[k.state][0]}</span>;
}

// ── What is missing before anything can be sent ───────────────────────────────

function Ready({ o }: { o: OutreachOverview }) {
  const app = useApp();
  if (o.account && !o.footerMissing) return null;
  const items: Array<{ ok: boolean; title: string; text: string }> = [
    { ok: !!o.account, title: 'Your email account', text: o.account ? `Emails go out from ${o.account}.` : 'Emails go out from your own address, so answers come straight to you. Connect it in Settings → Email.' },
    { ok: !o.footerMissing, title: 'Your name and address', text: o.footerMissing ? 'Every email ends with them, because anti-spam laws ask for it. Add them in Settings → My details.' : 'They go at the end of every email.' },
  ];
  return (
    <section className="card or-ready" aria-label="Before you can send">
      <div className="grow">
        <h3>Before you can send</h3>
        <p className="small muted">You can find businesses and write the emails first. These two are only needed for sending.</p>
        {items.map((i) => (
          <div key={i.title} className="or-check">
            <span className={`or-tick${i.ok ? ' on' : ''}`}>{i.ok && <Icon name="check" size={11} />}</span>
            <span>
              <strong>{i.title}</strong> <span className="muted">{i.text}</span>
            </span>
          </div>
        ))}
      </div>
      <button className="btn sm" onClick={() => app.setView('settings')}>
        Open Settings
      </button>
    </section>
  );
}

// ── Home: one sentence starts it ──────────────────────────────────────────────

function PlanCard({ plan, onBack, onMade }: { plan: OutreachPlan; onBack: () => void; onMade: (id: string) => void }) {
  const { busy, act } = useAct();
  const [p, setP] = useState(plan);
  const [count, setCount] = useState(15);
  const ok = p.audience.trim().length > 3 && p.offer.trim().length > 7;
  const make = (find: boolean) =>
    act(find ? 'find' : 'own', async () => {
      const c = await invoke('outreach:create', { name: p.name.trim() || p.audience.trim().slice(0, 40), audience: p.audience, offer: p.offer, tone: p.tone });
      // Its questions are waiting on the page when they come.
      void invoke('outreach:coach', { id: c.id }).catch(() => undefined);
      // The campaign is there either way; a search that cannot start says why on its page.
      if (find) await invoke('outreach:research', { id: c.id, count }).finally(() => onMade(c.id));
      else onMade(c.id);
    });
  return (
    <section className="card or-plan" aria-label="Your plan">
      <h2>Here is the plan. Is it right?</h2>
      {p.question && (
        <div className="banner info">
          <Icon name="info" size={14} /> <span className="grow">{p.question}</span>
        </div>
      )}
      <div className="field">
        <label htmlFor="op-aud">Who Keo looks for</label>
        <input id="op-aud" className="input" maxLength={500} value={p.audience} onChange={(e) => setP({ ...p, audience: e.target.value })} placeholder="Bakeries and cake shops in Lagos" />
      </div>
      <div className="field">
        <label htmlFor="op-offer">What you offer them, or ask</label>
        <textarea id="op-offer" className="textarea" rows={3} maxLength={1500} value={p.offer} onChange={(e) => setP({ ...p, offer: e.target.value })} placeholder="I run social media for small food shops: 3 posts a week, photos included." />
        <span className="hint">The emails say only what is written here, so put in anything they should know (a price, a link, a date).</span>
      </div>
      <div className="or-two">
        <div className="field">
          <label htmlFor="op-tone">How it should sound</label>
          <input id="op-tone" className="input" maxLength={120} value={p.tone} onChange={(e) => setP({ ...p, tone: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="op-name">Name (only you see it)</label>
          <input id="op-name" className="input" maxLength={60} value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />
        </div>
      </div>
      <div className="row wrap">
        <button className="btn ghost" onClick={onBack} disabled={!!busy}>
          Back
        </button>
        <span className="grow" />
        <button className="btn" disabled={!ok || !!busy} onClick={() => void make(false)}>
          I have my own list
        </button>
        <div className="or-join">
          <select className="select" aria-label="How many businesses" value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {NUMBER_CHOICES.map((n) => (
              <option key={n} value={n}>{`${n} businesses`}</option>
            ))}
          </select>
          <button className="btn primary" disabled={!ok || !!busy} onClick={() => void make(true)}>
            <Icon name="search" size={14} /> {busy === 'find' ? 'Starting…' : 'Find them'}
          </button>
        </div>
      </div>
    </section>
  );
}

function CampaignCard({ c, activity, onOpen }: { c: OutreachCampaign; activity: OutreachActivity | undefined; onOpen: () => void }) {
  const n = counts(c);
  const working = activity?.finding?.state === 'working' ? 'Finding businesses…' : activity?.writing ? 'Writing emails…' : STATE_WORDS[c.state];
  return (
    <button className="card or-camp" onClick={onOpen}>
      <span className="row">
        <strong className="grow or-cut">{c.name}</strong>
        {n.unread > 0 ? <span className="chip ok">{`${n.unread} new ${n.unread === 1 ? 'reply' : 'replies'}`}</span> : <span className="chip">{working}</span>}
      </span>
      <span className="small muted or-cut">{c.audience}</span>
      <span className="or-mini">
        <span><b>{n.found}</b> found</span>
        <span><b>{n.sent}</b> sent</span>
        <span><b>{n.replied}</b> replied</span>
        <span><b>{n.won}</b> won</span>
      </span>
    </button>
  );
}

/** What is worth doing first today, over all campaigns. */
function Today({ o, onOpen }: { o: OutreachOverview; onOpen: (id: string, tab?: Tab) => void }) {
  const todo = outreachToday(o.campaigns).slice(0, 6);
  if (!o.campaigns.length) return null;
  const sent = o.campaigns.reduce((n, c) => n + counts(c).sent, 0);
  const replied = o.campaigns.reduce((n, c) => n + counts(c).replied, 0);
  return (
    <section aria-label="Today">
      <div className="row wrap or-todayhead">
        <h3 className="or-h grow">Today</h3>
        <span className="small muted">
          {o.sentToday} sent today · {sent} sent in all · {replied} answered
        </span>
      </div>
      {todo.length ? (
        <ol className="or-today">
          {todo.map((t) => (
            <li key={`${t.campaignId}${t.kind}`}>
              <button onClick={() => onOpen(t.campaignId, t.tab)}>
                <Icon name={TODO_ICON[t.kind]} size={14} />
                <span className="grow">{t.text}</span>
                <span className="small muted or-cut">{o.campaigns.find((c) => c.id === t.campaignId)?.name}</span>
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p className="small muted">Nothing needs you now. Keo is watching for answers.</p>
      )}
    </section>
  );
}
const TODO_ICON = { reply: 'chat', undelivered: 'retry', approve: 'check', send: 'send', write: 'edit' } as const;

function Home({ o, onOpen }: { o: OutreachOverview; onOpen: (id: string, tab?: Tab) => void }) {
  const { busy, act } = useAct();
  const [text, setText] = useState('');
  const [plan, setPlan] = useState<OutreachPlan | null>(null);
  const gaps = /\[[^\]]+\]/.test(text);
  const go = () => void act('plan', async () => setPlan(await invoke('outreach:plan', { sentence: text })));
  if (plan) return <div className="or-home"><PlanCard plan={plan} onBack={() => setPlan(null)} onMade={onOpen} /></div>;
  return (
    <div className="or-home">
      <section className="or-hero">
        <h2>Who do you want to reach?</h2>
        <p>Say it in your own words. Keo finds real businesses, writes each one a personal email, and sends only what you approve.</p>
        <div className="or-ask">
          <textarea
            className="textarea"
            rows={3}
            maxLength={1500}
            aria-label="Who you want to reach and what you offer"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!gaps && text.trim().length > 8 && !busy) go();
              }
            }}
            placeholder="I take photos of food and want to reach restaurants in Lekki that have no good pictures online"
          />
          <div className="row">
            <span className="grow small muted">{gaps ? 'Change the words in [brackets] to yours first.' : ''}</span>
            <button className="btn ghost sm" onClick={() => setPlan({ name: '', audience: '', offer: '', tone: 'friendly and short', question: null })}>
              Fill it in myself
            </button>
            <button className="btn primary" disabled={gaps || text.trim().length <= 8 || !!busy} onClick={go}>
              <Icon name="sparkle" size={14} /> {busy ? 'Thinking…' : 'Make a plan'}
            </button>
          </div>
        </div>
        <div className="or-starts" role="group" aria-label="Ready-made starts">
          {STARTS.map((s) => (
            <button key={s.label} className="chip" onClick={() => setText(s.text)}>
              <Icon name={s.icon} size={12} /> {s.label}
            </button>
          ))}
        </div>
      </section>

      <Today o={o} onOpen={onOpen} />
      {o.campaigns.length > 0 ? (
        <section aria-label="Your campaigns">
          <h3 className="or-h">Your campaigns</h3>
          <div className="or-camps">
            {o.campaigns.map((c) => (
              <CampaignCard key={c.id} c={c} activity={o.activity[c.id]} onOpen={() => onOpen(c.id)} />
            ))}
          </div>
        </section>
      ) : (
        <ol className="or-steps" aria-label="How it works">
          {(
            [
              ['search', 'Keo finds them', 'Real businesses with a public email, each with a link to the page it came from.'],
              ['edit', 'Keo writes', 'It reads each website first, so every email is about them.'],
              ['check', 'You approve', 'Read, change or skip each one. Nothing goes out without your yes.'],
              ['mail', 'They answer', 'Replies show up here, with an answer ready for you to check and send.'],
            ] as const
          ).map(([icon, t, d]) => (
            <li key={t}>
              <Icon name={icon} size={16} />
              <strong>{t}</strong>
              <span>{d}</span>
            </li>
          ))}
        </ol>
      )}
      <Ready o={o} />
      <NeverEmail list={o.doNotEmail} />
    </div>
  );
}

function NeverEmail({ list }: { list: string[] }) {
  const { act } = useAct();
  const [add, setAdd] = useState('');
  return (
    <details className="card or-never">
      <summary>
        Never email <span className="muted small">({list.length})</span>
      </summary>
      <p className="small muted">Anyone who says “no thanks” is added by itself, and Keo never writes to them again. You can add an address too.</p>
      <div className="row">
        <input className="input grow" value={add} onChange={(e) => setAdd(e.target.value)} placeholder="name@business.com" aria-label="Address never to email" />
        <button className="btn" disabled={!/\S@\S+\.\S/.test(add)} onClick={() => void act('dnc', async () => (await invoke('outreach:dncAdd', { emails: [add] }), setAdd('')))}>
          Add
        </button>
      </div>
      {list.map((e) => (
        <div key={e} className="row small or-line">
          <span className="grow">{e}</span>
          <button className="btn ghost sm" onClick={() => void act('undnc', () => invoke('outreach:dncRemove', { email: e }))}>
            Allow again
          </button>
        </div>
      ))}
    </details>
  );
}

// ── The one next thing to do ──────────────────────────────────────────────────

function Next({ c, o, go }: { c: OutreachCampaign; o: OutreachOverview; go: (t: Tab) => void }) {
  const { busy, act, ui } = useAct();
  const a = o.activity[c.id];
  const n = (s: OutreachContact['state']) => c.contacts.filter((k) => k.state === s).length;
  const unread = c.contacts.filter((k) => k.unread).length;
  const write = () =>
    void act('draft', async () => {
      go('emails');
      const r = await invoke('outreach:draft', { id: c.id });
      if (r.error) ui.error(`${r.written ? `${r.written} written, then the AI stopped: ` : ''}${r.error}`);
      else if (r.failed) ui.error(`${r.written} written; ${r.failed} did not come out. Press Write again for those.`);
    });
  let text: ReactNode;
  let button: ReactNode = null;
  let bar: number | null = null;
  if (unread) {
    text = `${unread} new ${unread === 1 ? 'reply' : 'replies'}. ${unread === 1 ? 'An answer is' : 'Answers are'} worth sending today.`;
    button = <button className="btn primary" onClick={() => go('replies')}>Read {unread === 1 ? 'it' : 'them'}</button>;
  } else if (a?.writing) {
    text = `Reading their websites and writing: ${a.writing.done} of ${a.writing.total} done.`;
    bar = a.writing.total ? a.writing.done / a.writing.total : 0;
  } else if (a?.finding?.state === 'working') {
    const got = live(c).filter((k) => k.addedBy === 'research').length;
    text = got ? `Keo is looking. ${got} found so far; each one appears below.` : 'Keo is searching the web and opening business websites. The first ones take a minute or two.';
    bar = -1;
    button = <button className="btn" onClick={() => void act('stopfind', () => invoke('outreach:stopFinding', { id: c.id }))}>Stop looking</button>;
  } else if (n('new')) {
    text = `${n('new')} ${n('new') === 1 ? 'business is' : 'businesses are'} waiting for an email.`;
    button = <button className="btn primary" disabled={!!busy} onClick={write}><Icon name="edit" size={14} /> Write {n('new') === 1 ? 'the email' : `${n('new')} emails`}</button>;
  } else if (n('drafted')) {
    text = `${n('drafted')} ${n('drafted') === 1 ? 'email needs' : 'emails need'} your OK.`;
    button = <button className="btn primary" onClick={() => go('emails')}>Read and approve</button>;
  } else if (n('approved') && c.state !== 'sending') {
    text = o.account && !o.footerMissing ? `${n('approved')} approved. They go out a few minutes apart, in your hours.` : 'Approved. Finish “Before you can send” below, then send.';
  } else if (c.state === 'sending') {
    text = n('approved') ? `Sending: ${n('approved')} to go.` : 'All approved emails are out. Keo is watching for answers.';
  } else if (c.state === 'done') text = 'Every approved email was sent. Keo is still watching for answers.';
  else if (c.state === 'stopped') text = 'This campaign is stopped. Answers still show up here.';
  else text = a?.finding?.state === 'failed' ? (a.finding.note ?? 'The search stopped before it finished.') : a?.finding?.state === 'waiting' ? 'The search is paused: the AI allowance ran out. It carries on by itself when there is some again.' : 'Find businesses, or add your own list.';
  // A paused search gets its button when the campaign has nothing else waiting.
  if (!button && !n('approved') && !['sending', 'done', 'stopped'].includes(c.state) && a?.finding?.state === 'waiting' && c.researchJobId) {
    const id = c.researchJobId;
    button = <button className="btn primary" disabled={!!busy} onClick={() => void act('carryon', () => invoke('jobs:resume', { id }))}>Carry on now</button>;
  }
  const most = Math.min(c.dailyLimit, o.planCap);
  if (c.state === 'sending' && n('approved') && o.sentToday >= most) {
    // The day's emails are out: say so, instead of a time that will not come.
    const day = new Date();
    do day.setDate(day.getDate() + 1);
    while (!c.days.includes(day.getDay()) && c.days.length);
    text = (
      <>
        Today’s {most} emails are sent, {most < c.dailyLimit ? 'the most your plan allows in a day' : 'the most you set for a day'}. {n('approved')} to go: {n('approved') === 1 ? 'it goes' : 'they go'} out from {c.startHour}:00 on {dayName(day)}, while this PC is on and Keo is running.
      </>
    );
  } else if (c.state === 'sending' && c.nextSendAt && n('approved')) {
    const at = new Date(Math.max(Date.parse(c.nextSendAt), Date.now()));
    const far = at.toDateString() !== new Date().toDateString();
    text = far ? (
      <>
        {n('approved')} approved. Sending starts {dayName(at)}. Keep this PC on and Keo running then.
      </>
    ) : (
      <>
        {text} Next one around {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, if it is inside your sending hours.
      </>
    );
  }
  const better = betterStart(c, new Date());
  const canStart = n('approved') > 0 && c.state !== 'sending' && c.state !== 'stopped';
  return (
    <section className="or-next" aria-label="Next step" aria-live="polite">
      <div className="row wrap">
        <span className="grow">{text}</span>
        {button}
        {canStart && (
          <button className={`btn${button ? '' : ' primary'}`} disabled={!!busy || !o.account || !!o.footerMissing} onClick={() => void act('start', () => invoke('outreach:start', { id: c.id }))}>
            <Icon name="send" size={14} /> {c.state === 'paused' ? 'Carry on sending' : better ? `Send ${n('approved')} now` : `Send ${n('approved')}`}
          </button>
        )}
        {canStart && better && (
          <button className="btn" disabled={!!busy || !o.account || !!o.footerMissing} onClick={() => void act('later', () => invoke('outreach:start', { id: c.id, at: better.at.toISOString() }))}>
            Start {dayName(better.at)}
          </button>
        )}
        {c.state === 'sending' && <button className="btn" onClick={() => void act('pause', () => invoke('outreach:pause', { id: c.id }))}>Pause</button>}
      </div>
      {bar !== null && (
        <div className={`or-bar${bar < 0 ? ' run' : ''}`}>
          <i style={bar < 0 ? undefined : { width: `${Math.max(3, Math.round(bar * 100))}%` }} />
        </div>
      )}
      {canStart && better && <p className="small muted or-tip">{better.why} {dayName(better.at)} is likely to get more answers.</p>}
      {c.note && c.state !== 'done' && <p className="small or-note">{c.note}</p>}
    </section>
  );
}

// ── Businesses ────────────────────────────────────────────────────────────────

/** What makes the emails convincing: up to three questions, a link, and a file for those who answer. */
function PitchCard({ c, a }: { c: OutreachCampaign; a: OutreachActivity | undefined }) {
  const { busy, act, ui } = useAct();
  const p = c.pitch;
  const [asks, setAsks] = useState(p?.asks ?? []);
  const [link, setLink] = useState(p?.link ?? '');
  const key = JSON.stringify(p?.asks ?? []);
  useEffect(() => setAsks(JSON.parse(key) as typeof asks), [key]);
  useEffect(() => setLink(p?.link ?? ''), [p?.link]);
  const open = (p?.asks ?? []).filter((x) => !x.a.trim()).length;
  const [show, setShow] = useState(!p || open > 0);
  const unsent = c.contacts.filter((k) => ['drafted', 'approved', 'bounced'].includes(k.state) && !k.via).length;
  const changed = JSON.stringify(asks) !== key || link !== (p?.link ?? '');
  const save = () => invoke('outreach:setPitch', { id: c.id, asks, link });
  if (c.state === 'stopped') return null;
  const again = () =>
    void act('again', async () => {
      if (!(await ui.confirm({ title: `Write ${unsent} ${unsent === 1 ? 'email' : 'emails'} again?`, body: 'Keo writes them new with what you told it. Changes you made by hand in them are lost, and each one needs your OK again.', confirmLabel: 'Write again' }))) return;
      if (changed) await save();
      const r = await invoke('outreach:redraft', { id: c.id });
      if (r.error || r.failed) ui.error(r.error ?? `${r.failed} did not come out and stay as they were.`);
      else ui.toast(`${r.written} written again.`, 'success');
    });
  return (
    <section className="card or-pitch" aria-label="A stronger pitch">
      <button className="row or-pitchhead" aria-expanded={show} onClick={() => setShow(!show)}>
        <Icon name="sparkle" size={14} />
        <strong className="grow">Make your emails stronger</strong>
        <span className="small muted">{!p ? 'A few short questions' : open ? `${open} ${open === 1 ? 'question' : 'questions'} to answer` : 'Done. Open to change'}</span>
      </button>
      {show && (
        <>
          {asks.map((x, i) => (
            <div key={x.q} className="field">
              <label htmlFor={`pi-${i}`}>{x.q}</label>
              <input id={`pi-${i}`} className="input" maxLength={600} value={x.a} onChange={(e) => setAsks(asks.map((y, j) => (j === i ? { ...y, a: e.target.value } : y)))} />
            </div>
          ))}
          <div className="or-two">
            <div className="field">
              <label htmlFor="pi-link">A link to put in the emails</label>
              <input id="pi-link" className="input" maxLength={300} value={link} onChange={(e) => setLink(e.target.value)} placeholder="yourwebsite.com" />
            </div>
            <div className="field">
              <label>A file for those who answer</label>
              <div className="row">
                <button className="btn sm" disabled={!!busy} onClick={() => void act('file', () => invoke('outreach:pickFile', { id: c.id }))}>
                  <Icon name="file" size={12} /> {p?.file ? 'Change' : 'Choose a file'}
                </button>
                {p?.file && (
                  <>
                    <span className="small or-cut">{p.file.name}</span>
                    <button className="btn ghost icon sm" title="Take away" aria-label={`Take away ${p.file.name}`} onClick={() => void act('nofile', () => invoke('outreach:setPitch', { id: c.id, removeFile: true }))}>
                      <Icon name="x" size={12} />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
          {!!p?.gaps?.length && (
            <p className="small or-checkfirst">
              <Icon name="info" size={12} /> <span>This file still has unfinished parts: {p.gaps.join(', ')}. Fill them in before anyone gets it, then choose the file again.</span>
            </p>
          )}
          <p className="small muted">The file is not put in first emails, because attachments from strangers often land in spam. The email offers it, and you attach it with one click when they answer.</p>
          <div className="row wrap">
            <button className="btn ghost sm" disabled={!!busy || changed} onClick={() => void act('coach', async () => { const r = await invoke('outreach:coach', { id: c.id }); if (!r.pitch?.asks.some((x) => !x.a.trim())) ui.toast('Keo has no more questions. This is a clear offer.', 'success'); })}>
              {busy === 'coach' ? 'Thinking…' : p?.asks.length ? 'Ask me again' : 'Ask me the questions'}
            </button>
            {p?.file && asks.length > 0 && (
              <button
                className="btn sm"
                disabled={!!busy}
                onClick={() =>
                  void act('answers', async () => {
                    const r = await invoke('outreach:answersFromFile', { id: c.id });
                    setAsks(r.asks);
                    ui.toast(r.missing ? `Filled in from your file. It does not answer ${r.missing === 1 ? 'one question' : `${r.missing} questions`}, so add that yourself.` : 'Filled in from your file. Check them, then save.', 'success');
                  })
                }
              >
                <Icon name="file" size={12} /> {busy === 'answers' ? 'Reading your file…' : 'Answer these from my file'}
              </button>
            )}
            <span className="grow" />
            {changed && (
              <button className={`btn${unsent ? '' : ' primary'}`} disabled={!!busy} onClick={() => void act('pitch', async () => (await save(), ui.toast('Saved. Keo uses it in every email it writes.', 'success')))}>
                Save
              </button>
            )}
            {unsent > 0 && (changed || asks.some((x) => x.a.trim()) || !!link) && (
              <button className={`btn${changed ? ' primary' : ''}`} disabled={!!busy || !!a?.writing} onClick={again}>
                {busy === 'again' ? 'Writing…' : `${changed ? 'Save and write' : 'Write'} the ${unsent} unsent again`}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** How the last search went when it found fewer than asked, and what limits the next one. */
function searchNote(c: OutreachCampaign, a: OutreachActivity | undefined, left: number | null): string | null {
  const got = c.findFrom === undefined ? null : c.contacts.length - c.findFrom;
  const short = a?.finding?.state === 'done' && c.findTarget && got !== null && got < c.findTarget ? `The last search found ${got} of ${c.findTarget}. ` : '';
  if (left === 0) return `${short}Today’s web searches in your plan are used up, so Find may come back with little until they return at ${new Date(new Date().setUTCHours(24, 0, 0, 0)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. You can paste a list, or upgrade for more searches.`;
  if (left !== null && left <= 5) return `${short}${left} web ${left === 1 ? 'search' : 'searches'} left today in your plan.`;
  return short || null;
}

function AddMore({ c, a, left }: { c: OutreachCampaign; a: OutreachActivity | undefined; left: number | null }) {
  const { busy, act, ui } = useAct();
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState('');
  const [count, setCount] = useState(10);
  const report = (r: { added: number; skipped: Array<{ email: string; why: string }> } | null) => {
    if (r) ui.toast(`${r.added} added${r.skipped.length ? `, ${r.skipped.length} skipped (${r.skipped.slice(0, 2).map((s) => `${s.email}: ${s.why}`).join('; ')})` : ''}.`);
  };
  if (c.state === 'stopped') return null;
  const note = searchNote(c, a, left);
  return (
    <>
      <div className="row wrap or-add">
        <span className="grow small muted">Only addresses a business shows in public. Keo opens the page to check each one and never guesses.</span>
        <button className="btn sm" onClick={() => setPaste(!paste)} aria-expanded={paste}>
          Paste a list
        </button>
        <button className="btn sm" disabled={!!busy} onClick={() => void act('csv', async () => report(await invoke('outreach:pickList', { id: c.id })))}>
          Import CSV
        </button>
        <div className="or-join">
          <select className="select sm" aria-label="How many more" value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {NUMBER_CHOICES.map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
          <button className="btn sm" disabled={!!busy || a?.finding?.state === 'working'} onClick={() => void act('find', () => invoke('outreach:research', { id: c.id, count }))}>
            <Icon name="search" size={12} /> {live(c).length ? 'Find more' : 'Find'}
          </button>
        </div>
      </div>
      {note && a?.finding?.state !== 'working' && <p className="small or-note">{note}</p>}
      {paste && (
        <div className="card">
          <textarea className="textarea" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={'One per line: business name, email, website\nSweet Crumbs, hello@sweetcrumbs.com, sweetcrumbs.com'} aria-label="Businesses, one per line" />
          <div className="row or-top">
            <span className="grow small muted">With a website, Keo can read it and write a personal email.</span>
            <button className="btn ghost sm" onClick={() => setPaste(false)}>
              Cancel
            </button>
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
              Add them
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function Businesses({ c, a, left }: { c: OutreachCampaign; a: OutreachActivity | undefined; left: number | null }) {
  const { act } = useAct();
  const rank = { strong: 0, possible: 1, weak: 3 };
  const all = live(c).sort((x, y) => (x.match ? rank[x.match] : 2) - (y.match ? rank[y.match] : 2));
  const looking = a?.finding?.state === 'working';
  return (
    <>
      <PitchCard c={c} a={a} />
      <AddMore c={c} a={a} left={left} />
      <div className="or-grid">
        {all.map((k) => (
          <article key={k.id} className="card or-biz">
            <div className="row">
              <Mark name={k.company} />
              <div className="grow">
                <strong className="or-cut">{k.company}</strong>
                <span className="small muted or-cut">{k.does || k.email || host(k.website)}</span>
              </div>
              <Pill k={k} />
            </div>
            {k.match && <div><span className={`chip ${FIT[k.match][1]}`}>{FIT[k.match][0]}</span></div>}
            {k.fit && <p>{k.fit}</p>}
            {k.check && <p className="small or-checkfirst"><Icon name="info" size={12} /> <span>Check first: {k.check}</span></p>}
            {k.fact && <blockquote>{k.fact}</blockquote>}
            {k.state === 'bounced' ? <p className="small or-bad">{NO_MAILBOX}</p> : k.error && <p className="small or-bad">{k.error}</p>}
            <div className="row small or-foot">
              <span className="grow or-cut" title={k.email || k.form}>
                {k.email || 'Contact form only'}
              </span>
              {k.source === 'your list' ? (
                <span className="muted">From your list</span>
              ) : (
                <button className="or-link" title={k.source} onClick={() => openUrl(k.source)}>
                  See where it was found
                </button>
              )}
              {k.website && k.source === 'your list' && (
                <button className="or-link" title={k.website} onClick={() => openUrl(k.website)}>
                  {host(k.website).slice(0, 28)}
                </button>
              )}
              {['new', 'drafted', 'approved', 'failed'].includes(k.state) && (
                <button className="btn ghost icon sm" title="Take out" aria-label={`Take out ${k.company}`} onClick={() => void act('rm', () => invoke('outreach:removeContact', { id: c.id, contact: k.id }))}>
                  <Icon name="x" size={12} />
                </button>
              )}
            </div>
          </article>
        ))}
        {looking && [0, 1, 2].map((i) => <div key={i} className="card or-biz or-ghost" aria-hidden="true"><span /><span /><span /></div>)}
      </div>
      {!all.length && !looking && <p className="or-none">No businesses yet. Press Find, or add your own list.</p>}
    </>
  );
}

// ── Emails: read one, approve, next ───────────────────────────────────────────

const NO_MAILBOX = 'Their mail server says this address does not exist or takes no email.';

/** An email that did not go or came back: why, and what to do about it. */
function UseForm({ c, k, o, primary }: { c: OutreachCampaign; k: OutreachContact; o: OutreachOverview; primary?: boolean }) {
  const { busy, act } = useAct();
  const app = useApp();
  if (k.formJobId && o.formsRunning.includes(k.formJobId))
    return (
      <div className="card or-again or-calm">
        <strong>Keo is filling in their form</strong>
        <p className="small">It stops and asks you before it presses Send. Open Tasks to watch, or to say yes.</p>
        <button className="btn sm" onClick={() => app.setView('tasks')}>
          Open Tasks
        </button>
      </div>
    );
  if (!k.form && !k.website) return null;
  return (
    <button className={`btn${primary ? ' primary' : ' sm'}`} disabled={!!busy} title="Keo opens their website, fills in the form with this message, and asks you before it is sent" onClick={() => void act('form', () => invoke('outreach:useForm', { id: c.id, contact: k.id }))}>
      <Icon name="edit" size={12} /> {busy === 'form' ? 'Starting…' : 'Fill in their contact form'}
    </button>
  );
}

function Again({ c, k, o }: { c: OutreachCampaign; k: OutreachContact; o: OutreachOverview }) {
  const { busy, act, ui } = useAct();
  const [to, setTo] = useState('');
  const go = (email?: string) =>
    void act('retry', async () => {
      await invoke('outreach:retry', { id: c.id, contact: k.id, ...(email ? { email } : {}) });
      ui.toast('Check the email, then approve it again.', 'success');
    });
  const gone = k.state === 'bounced';
  if (k.formJobId && o.formsRunning.includes(k.formJobId)) return <UseForm c={c} k={k} o={o} />;
  return (
    <div className="card or-again">
      <strong>{gone ? 'Not delivered' : 'Not sent'}</strong>
      <p className="small">
        {gone ? `${NO_MAILBOX} ${k.source === 'your list' ? '' : 'Their website still shows it, so it is probably out of date.'}` : (k.error ?? 'Sending failed.')}
      </p>
      {gone && k.error && <p className="small or-bad">{k.error}</p>}
      {gone && !!k.others?.length && <p className="small muted">Their website also shows:</p>}
      <div className="row wrap">
        {gone && k.others?.map((e) => (
          <button key={e} className="btn sm" disabled={!!busy} onClick={() => go(e)}>
            Use {e}
          </button>
        ))}
        {!gone && (
          <button className="btn sm" disabled={!!busy} onClick={() => go()}>
            Try again
          </button>
        )}
        <UseForm c={c} k={k} o={o} />
        {k.website && (
          <button className="btn ghost sm" onClick={() => openUrl(k.website)}>
            Open their website
          </button>
        )}
      </div>
      {gone && (
        <form
          className="row or-top"
          onSubmit={(e) => {
            e.preventDefault();
            if (to.trim() && !busy) go(to.trim());
          }}
        >
          <input className="input grow" value={to} onChange={(e) => setTo(e.target.value)} placeholder="Another address you know for them" aria-label="Another email address" />
          <button className="btn sm" type="submit" disabled={!!busy || !/\S@\S+\.\S/.test(to)}>
            Use it
          </button>
        </form>
      )}
    </div>
  );
}

const CHANGES = ['Shorter', 'Warmer', 'More direct', 'Simpler words'];

function EmailPaper({ c, k, o, onNext }: { c: OutreachCampaign; k: OutreachContact; o: OutreachOverview; onNext: () => void }) {
  const { busy, act, ui } = useAct();
  const [d, setD] = useState({ subject: k.subject, body: k.body, followBody: k.followBody, followBody2: k.followBody2 ?? '' });
  const [how, setHow] = useState('');
  useEffect(() => setD({ subject: k.subject, body: k.body, followBody: k.followBody, followBody2: k.followBody2 ?? '' }), [k.id, k.subject, k.body, k.followBody, k.followBody2]);
  const changed = d.subject !== k.subject || d.body !== k.body || d.followBody !== k.followBody || d.followBody2 !== (k.followBody2 ?? '');
  const byForm = !k.email || k.via === 'form';
  const filling = !!k.formJobId && o.formsRunning.includes(k.formJobId);
  const locked = !['drafted', 'approved'].includes(k.state) || filling;
  const save = () => invoke('outreach:editDraft', { id: c.id, contact: k.id, ...d });
  const rewrite = (h: string) => void act('rewrite', async () => (await invoke('outreach:rewrite', { id: c.id, contact: k.id, how: h }), setHow('')));
  return (
    <section className="or-paper" aria-label={`Email to ${k.company}`}>
      {(k.state === 'bounced' || k.state === 'failed') && <Again c={c} k={k} o={o} />}
      <dl>
        <dt>To</dt>
        <dd>{k.via === 'form' || !k.email ? `The contact form on ${host(k.form || k.website)}` : k.email}</dd>
        <dt>From</dt>
        <dd>{o.account ?? <span className="muted">your email (not connected yet)</span>}</dd>
      </dl>
      {k.check && <p className="small or-checkfirst"><Icon name="info" size={12} /> <span>Check first: {k.check}</span></p>}
      {filling && k.state === 'drafted' && <UseForm c={c} k={k} o={o} />}
      {!k.email && k.error && !filling && <p className="small or-bad">{k.error}</p>}
      <input className="or-subject" aria-label="Subject" maxLength={120} value={d.subject} disabled={locked || busy === 'rewrite'} onChange={(e) => setD({ ...d, subject: e.target.value })} />
      <textarea className="or-body" aria-label="Email" maxLength={4000} value={d.body} disabled={locked || busy === 'rewrite'} onChange={(e) => setD({ ...d, body: e.target.value })} />
      {byForm ? <p className="small muted">Keo puts your name and email address in the form’s own boxes. There is no follow-up by form.</p> : <pre className="or-sign">{o.footer ?? '—\n(your name and address, and a line that lets them say “no thanks”)'}</pre>}
      {(k.siteRead && k.fact) || k.source !== 'your list' ? (
        <p className="or-why small">
          <Icon name="eye" size={12} /> {k.siteRead && k.fact ? <>From their website: “{k.fact.slice(0, 220)}”</> : 'Keo found this business but could not read more of its website, so check what the email says about them.'}
        </p>
      ) : (
        !locked && <p className="or-why small"><Icon name="info" size={12} /> Keo could not read a website for this one, so the email is general.</p>
      )}
      {!byForm && <details className="or-follow">
        <summary>Follow-up {c.followUpDays ? `after ${c.followUpDays} working days, only if they do not answer` : '(turned off in Settings)'}</summary>
        <textarea className="textarea" rows={3} aria-label="Follow-up" maxLength={2000} value={d.followBody} disabled={locked || busy === 'rewrite'} onChange={(e) => setD({ ...d, followBody: e.target.value })} />
        {c.followUps === 2 && c.followUpDays > 0 && (
          <>
            <p className="small muted or-top">Second and last, {c.followUpDays + 2} working days after that:</p>
            <textarea className="textarea" rows={2} aria-label="Second follow-up" maxLength={2000} value={d.followBody2} disabled={locked || busy === 'rewrite'} onChange={(e) => setD({ ...d, followBody2: e.target.value })} placeholder="Empty: no second follow-up" />
          </>
        )}
      </details>}
      {!locked && (
        <>
          <form
            className="or-change"
            onSubmit={(e) => {
              e.preventDefault();
              if (how.trim().length > 1 && !changed && !busy) rewrite(how);
            }}
          >
            {CHANGES.map((h) => (
              <button key={h} type="button" className="chip" disabled={!!busy || changed} onClick={() => rewrite(h)}>
                {h}
              </button>
            ))}
            <input className="input" value={how} maxLength={500} disabled={!!busy || changed} onChange={(e) => setHow(e.target.value)} placeholder={busy === 'rewrite' ? 'Rewriting…' : 'Or tell Keo what to change'} aria-label="Tell Keo what to change" />
          </form>
          <div className="row wrap or-actions">
            {changed ? (
              <>
                <span className="grow small muted">You changed this email.</span>
                <button className="btn" onClick={() => setD({ subject: k.subject, body: k.body, followBody: k.followBody, followBody2: k.followBody2 ?? '' })}>
                  Undo
                </button>
                <button className="btn primary" disabled={!!busy || !d.subject.trim() || !d.body.trim()} onClick={() => void act('save', save)}>
                  Save changes
                </button>
              </>
            ) : (
              <>
                {k.email && <button
                  className="btn ghost"
                  disabled={!!busy || !o.account || !!o.footerMissing}
                  title={o.account ? `Sends it to ${o.account} only` : 'Connect your email first'}
                  onClick={() => void act('test', async () => ui.toast(`Sent to ${(await invoke('outreach:testToMe', { id: c.id, contact: k.id })).to}. Only you got it.`, 'success'))}
                >
                  {busy === 'test' ? 'Sending…' : 'Send me a test'}
                </button>}
                <span className="grow" />
                <button className="btn" disabled={!!busy} onClick={() => void act('skip', async () => (onNext(), await invoke('outreach:removeContact', { id: c.id, contact: k.id })))}>
                  Leave them out
                </button>
                {!k.email ? (
                  <UseForm c={c} k={k} o={o} primary />
                ) : k.state === 'drafted' ? (
                  <button className="btn primary" disabled={!!busy} onClick={() => void act('ok', async () => (await invoke('outreach:approve', { id: c.id, contacts: [k.id] }), onNext()))}>
                    <Icon name="check" size={14} /> Approve
                  </button>
                ) : (
                  <button className="btn" disabled={!!busy} onClick={() => void act('un', () => invoke('outreach:unapprove', { id: c.id, contacts: [k.id] }))}>
                    Take back my OK
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function Emails({ c, o }: { c: OutreachCampaign; o: OutreachOverview }) {
  const { act, busy, ui } = useAct();
  const [sel, setSel] = useState<string | null>(null);
  const order = { drafted: 0, approved: 1 } as Record<string, number>;
  const list = live(c).filter((k) => k.subject && k.body).sort((x, y) => (order[x.state] ?? 2) - (order[y.state] ?? 2));
  const k = list.find((x) => x.id === sel) ?? list[0];
  const drafted = list.filter((x) => x.state === 'drafted' && x.email);
  if (!k) return <p className="or-none">{o.activity[c.id]?.writing ? 'The first emails are being written. They appear here one by one.' : 'No emails yet. Find businesses first, then press Write.'}</p>;
  const next = () => setSel(drafted.find((x) => x.id !== k.id)?.id ?? null);
  return (
    <div className="or-mail">
      <aside>
        {drafted.length > 1 && (
          <button
            className="btn sm or-all"
            disabled={!!busy}
            onClick={async () => {
              if (await ui.confirm({ title: `Approve all ${drafted.length} emails?`, body: 'Keo will send them exactly as they are now. Emails you have not read are included.', confirmLabel: `Approve ${drafted.length}` }))
                void act('all', () => invoke('outreach:approve', { id: c.id, contacts: drafted.map((x) => x.id) }));
            }}
          >
            Approve all {drafted.length}
          </button>
        )}
        {list.map((x) => (
          <button key={x.id} className={`or-item${x.id === k.id ? ' on' : ''}`} aria-current={x.id === k.id} onClick={() => setSel(x.id)}>
            <span className="row">
              <strong className="grow or-cut">{x.company}</strong>
              <Pill k={x} />
            </span>
            <span className="small muted or-cut">{x.subject}</span>
          </button>
        ))}
      </aside>
      <EmailPaper key={k.id} c={c} k={k} o={o} onNext={next} />
    </div>
  );
}

// ── Replies ───────────────────────────────────────────────────────────────────

function Talk({ c, k }: { c: OutreachCampaign; k: OutreachContact }) {
  const { busy, act, ui } = useAct();
  const [text, setText] = useState(k.answer ?? '');
  const [attach, setAttach] = useState(false);
  const file = c.pitch?.file;
  useEffect(() => setText(k.answer ?? ''), [k.id, k.answer]);
  useEffect(() => {
    if (k.unread) void invoke('outreach:mark', { id: c.id, contact: k.id, unread: false }).catch(() => undefined);
  }, [c.id, k.id, k.unread]);
  const thread = k.thread?.length ? k.thread : [{ who: 'you' as const, at: k.sentAt ?? '', text: k.body }, ...(k.reply ? [{ who: 'them' as const, at: k.reply.at, text: k.reply.snippet }] : [])];
  const open = k.state === 'replied';
  const answered = thread.at(-1)?.who === 'you';
  const gap = /\[[^\]\n]{2,60}\]/.exec(text)?.[0];
  return (
    <section className="or-talk" aria-label={`Conversation with ${k.company}`}>
      <header className="row wrap">
        <Mark name={k.company} />
        <div className="grow">
          <strong>{k.company}</strong>
          <div className="small muted">{k.reply?.from ?? k.email}</div>
        </div>
        {k.state === 'opted_out' ? <span className="chip danger">Said no thanks</span> : k.interest && <span className={`chip ${MEANS[k.interest][1]}`}>{MEANS[k.interest][0]}</span>}
        {open && (
          <button className={`btn sm${k.won ? ' primary' : ''}`} aria-pressed={!!k.won} onClick={() => void act('won', () => invoke('outreach:mark', { id: c.id, contact: k.id, won: !k.won }))}>
            <Icon name="check" size={12} /> {k.won ? 'Won' : 'Mark as won'}
          </button>
        )}
      </header>
      <div className="or-msgs">
        {thread.map((m, i) => (
          <div key={i} className={`or-msg ${m.who}`}>
            <p>{m.text}</p>
            <span>{m.who === 'you' ? 'You' : k.company} · {m.at ? when(m.at) : ''}</span>
          </div>
        ))}
      </div>
      {k.state === 'opted_out' && <p className="small muted">Keo will not write to {k.email} again.</p>}
      {open && (
        <div className="or-reply">
          <textarea className="textarea" rows={6} maxLength={8000} aria-label="Your answer" value={text} disabled={busy === 'suggest' || busy === 'send'} onChange={(e) => setText(e.target.value)} placeholder={busy === 'suggest' ? 'Writing…' : answered ? 'You answered. Write again if you want to add something.' : 'Write your answer'} />
          <div className="row wrap or-top">
            <button className="btn ghost sm" disabled={!!busy} onClick={() => void act('suggest', () => invoke('outreach:suggestAnswer', { id: c.id, contact: k.id }))}>
              <Icon name="sparkle" size={12} /> {text ? 'Write it another way' : 'Write an answer for me'}
            </button>
            <button
              className="btn ghost sm"
              disabled={!!busy}
              onClick={async () => {
                if (await ui.confirm({ title: `Never email ${k.company} again?`, body: `${k.reply?.from ?? k.email} goes on your never-email list.`, confirmLabel: 'Never email' })) void act('dnc', () => invoke('outreach:dncAdd', { emails: [k.email, ...(k.reply ? [k.reply.from] : [])] }));
              }}
            >
              Never email them
            </button>
            {file && (
              <label className="row small">
                <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} /> Attach {file.name}
              </label>
            )}
            <span className="grow small muted or-right">{gap ? `Fill in ${gap} first` : ''}</span>
            <button className="btn primary" disabled={!text.trim() || !!gap || !!busy} onClick={() => void act('send', async () => (await invoke('outreach:sendAnswer', { id: c.id, contact: k.id, text, ...(attach && file ? { attach: true } : {}) }), setText(''), setAttach(false), ui.toast(`Sent to ${k.company}.`, 'success')))}>
              <Icon name="send" size={14} /> {busy === 'send' ? 'Sending…' : 'Send'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function Replies({ c, o }: { c: OutreachCampaign; o: OutreachOverview }) {
  const { busy, act, ui } = useAct();
  const [sel, setSel] = useState<string | null>(null);
  const list = talks(c).sort((x, y) => Number(!!y.unread) - Number(!!x.unread) || (y.reply?.at ?? '').localeCompare(x.reply?.at ?? ''));
  const k = list.find((x) => x.id === sel) ?? list[0];
  // Opening one marks it read, which re-sorts the list: hold on to the one being read.
  useEffect(() => {
    if (!sel && k) setSel(k.id);
  }, [sel, k]);
  const sent = counts(c).sent;
  const check = (
    <button className="btn sm or-all" disabled={!!busy || !o.account} onClick={() => void act('check', async () => { const r = await invoke('outreach:checkReplies'); ui.toast(r.found ? `${r.found} new.` : 'Nothing new.'); })}>
      <Icon name="retry" size={12} /> {busy === 'check' ? 'Checking…' : 'Check now'}
    </button>
  );
  if (!k)
    return (
      <div className="or-none">
        <p>{sent ? 'No answers yet. Many come within a few days. Keo looks every 10 minutes while it is open.' : 'Answers show up here once emails are sent.'}</p>
        {sent > 0 && check}
      </div>
    );
  return (
    <div className="or-mail">
      <aside>
        {check}
        {list.map((x) => (
          <button key={x.id} className={`or-item${x.id === k.id ? ' on' : ''}${x.unread ? ' fresh' : ''}`} aria-current={x.id === k.id} onClick={() => setSel(x.id)}>
            <span className="row">
              <strong className="grow or-cut">{x.company}</strong>
              <span className="small muted">{x.reply ? when(x.reply.at) : ''}</span>
            </span>
            <span className="small muted or-cut">{x.reply?.snippet}</span>
            <span><Pill k={x} /></span>
          </button>
        ))}
      </aside>
      <Talk key={k.id} c={c} k={k} />
    </div>
  );
}

// ── Settings of one campaign ──────────────────────────────────────────────────

function Settings({ c, o, onGone }: { c: OutreachCampaign; o: OutreachOverview; onGone: () => void }) {
  const { act, ui } = useAct();
  const [f, setF] = useState({ name: c.name, audience: c.audience, offer: c.offer, tone: c.tone });
  useEffect(() => setF({ name: c.name, audience: c.audience, offer: c.offer, tone: c.tone }), [c.id, c.name, c.audience, c.offer, c.tone]);
  const patch = (p: Record<string, unknown>) => void act('patch', () => invoke('outreach:update', { id: c.id, patch: p }));
  const text = (key: keyof typeof f, label: string, max: number, long = false) => (
    <div className="field">
      <label htmlFor={`os-${key}`}>{label}</label>
      {long ? (
        <textarea id={`os-${key}`} className="textarea" rows={3} maxLength={max} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} onBlur={() => f[key] !== c[key] && patch({ [key]: f[key] })} />
      ) : (
        <input id={`os-${key}`} className="input" maxLength={max} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} onBlur={() => f[key] !== c[key] && patch({ [key]: f[key] })} />
      )}
    </div>
  );
  return (
    <div className="or-settings">
      <section className="card">
        <h3>What it is about</h3>
        {text('name', 'Name', 80)}
        {text('audience', 'Who to reach', 500)}
        {text('offer', 'What you offer, or ask', 1500, true)}
        {text('tone', 'How the emails should sound', 120)}
        <p className="small muted">Changes count for emails written from now on.</p>
      </section>
      <section className="card">
        <h3>When emails go out</h3>
        <div className="row wrap or-days" role="group" aria-label="Sending days">
          {DAYS.map((d, i) => (
            <button key={d} className={`chip${c.days.includes(i) ? ' ok' : ''}`} aria-pressed={c.days.includes(i)} onClick={() => patch({ days: c.days.includes(i) ? c.days.filter((x) => x !== i) : [...c.days, i] })}>
              {d}
            </button>
          ))}
        </div>
        <div className="row wrap">
          <label className="row small">
            From
            <select className="select" value={c.startHour} onChange={(e) => patch({ startHour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{`${h}:00`}</option>)}
            </select>
          </label>
          <label className="row small">
            to
            <select className="select" value={c.endHour} onChange={(e) => patch({ endHour: Number(e.target.value) })}>
              {Array.from({ length: 24 }, (_, h) => h + 1).map((h) => <option key={h} value={h}>{`${h}:00`}</option>)}
            </select>
          </label>
          <label className="row small">
            At most
            <select className="select" value={c.dailyLimit} onChange={(e) => patch({ dailyLimit: Number(e.target.value) })}>
              {[...new Set([5, 10, 20, 30, 40, 50, 60, 80, 100, c.dailyLimit])].sort((x, y) => x - y).map((n) => <option key={n} value={n}>{`${n} a day`}</option>)}
            </select>
          </label>
          <label className="row small">
            Follow up
            <select className="select" value={c.followUpDays} onChange={(e) => patch({ followUpDays: Number(e.target.value) })}>
              <option value={0}>never</option>
              {[...new Set([2, 3, 4, 5, 7, 10, c.followUpDays])].filter(Boolean).sort((x, y) => x - y).map((n) => <option key={n} value={n}>{`after ${n} working days`}</option>)}
            </select>
          </label>
          {c.followUpDays > 0 && (
            <label className="row small">
              How many
              <select className="select" value={c.followUps ?? 1} onChange={(e) => patch({ followUps: Number(e.target.value) })}>
                <option value={1}>1 follow-up</option>
                <option value={2}>2 follow-ups</option>
              </select>
            </label>
          )}
        </div>
        <p className="small muted">
          {`${o.sentToday} sent today from ${o.account ?? 'your email'}. `}
          {c.followUps === 2 ? 'The second follow-up goes only for emails you approve from now on. ' : ''}
          {o.planNote ?? ''} Emails go out only while this PC is on and Keo is running.
        </p>
      </section>
      <section className="card row wrap">
        <span className="grow small muted">Stopping keeps everything here but sends nothing more. Deleting removes the campaign and its conversations from Keo, not from your mailbox.</span>
        {(c.state === 'sending' || c.state === 'paused') && (
          <button className="btn" onClick={async () => { if (await ui.confirm({ title: 'Stop this campaign for good?', body: 'Nothing more is sent, follow-ups included. Answers still show up.', confirmLabel: 'Stop it', danger: true })) void act('stop', () => invoke('outreach:stop', { id: c.id })); }}>
            Stop for good
          </button>
        )}
        <button
          className="btn danger"
          onClick={async () => {
            if (await ui.confirm({ title: `Delete “${c.name}”?`, body: 'The businesses, emails and conversations in it are removed from Keo. This cannot be undone.', confirmLabel: 'Delete', danger: true }))
              void act('del', async () => (await invoke('outreach:remove', { id: c.id }), onGone()));
          }}
        >
          Delete campaign
        </button>
      </section>
    </div>
  );
}

// ── One campaign ──────────────────────────────────────────────────────────────

function Campaign({ c, o, first, onBack }: { c: OutreachCampaign; o: OutreachOverview; first?: Tab; onBack: () => void }) {
  const n = counts(c);
  const [tab, setTab] = useState<Tab>(first ?? (n.unread ? 'replies' : waitingEmails(c).length ? 'emails' : 'businesses'));
  const board: Array<[string, number, Tab]> = [
    ['Found', n.found, 'businesses'],
    ['Written', n.written, 'emails'],
    ['Sent', n.sent, 'emails'],
    ['Replied', n.replied, 'replies'],
    ['Won', n.won, 'replies'],
  ];
  const tabs: Array<[Tab, string, number]> = [
    ['businesses', 'Businesses', 0],
    ['emails', 'Emails', c.contacts.filter((k) => k.state === 'drafted').length],
    ['replies', 'Replies', n.unread],
    ['settings', 'Settings', 0],
  ];
  return (
    <div className="or-campaign">
      <div className="row or-title">
        <button className="btn ghost sm" onClick={onBack}>
          All campaigns
        </button>
        <h2 className="grow or-cut">{c.name}</h2>
        <span className={`chip ${c.state === 'sending' ? 'ok' : c.state === 'paused' ? 'warn' : ''}`}>{STATE_WORDS[c.state]}</span>
      </div>
      <div className="or-board" role="group" aria-label="Results">
        {board.map(([label, v, t]) => (
          <button key={label} onClick={() => setTab(t)}>
            <strong>{v}</strong>
            <span>{label}</span>
            <i style={{ width: `${n.found ? Math.round((v / n.found) * 100) : 0}%` }} />
          </button>
        ))}
      </div>
      <Next c={c} o={o} go={setTab} />
      {(tab === 'emails' || c.contacts.some((k) => k.state === 'approved')) && <Ready o={o} />}
      <div className="tabs or-tabs" role="tablist" aria-label="Campaign">
        {tabs.map(([t, label, badge]) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {label}
            {badge > 0 && <span className="or-count">{badge}</span>}
          </button>
        ))}
      </div>
      {tab === 'businesses' && <Businesses c={c} a={o.activity[c.id]} left={o.searchesLeft} />}
      {tab === 'emails' && <Emails c={c} o={o} />}
      {tab === 'replies' && <Replies c={c} o={o} />}
      {tab === 'settings' && <Settings c={c} o={o} onGone={onBack} />}
    </div>
  );
}

/** Outreach: from one sentence to real conversations, by email from the user's own account. */
export function OutreachView() {
  const q = useInvoke('outreach:get', {}, { refreshOn: ['outreach:changed', 'jobs:changed'], pollMs: 30000 });
  const [sel, setSel] = useState<{ id: string; tab?: Tab } | null>(null);
  const o = q.data;
  const c = useMemo(() => o?.campaigns.find((x) => x.id === sel?.id) ?? null, [o, sel]);
  return (
    <div className="view">
      <div className="view-body or">
        <ErrorBanner error={o ? null : q.error} onRetry={() => void q.refresh()} />
        {o && (c ? <Campaign key={c.id} c={c} o={o} first={sel?.tab} onBack={() => setSel(null)} /> : <Home o={o} onOpen={(id, tab) => { setSel({ id, tab }); void q.refresh(); }} />)}
      </div>
    </div>
  );
}
