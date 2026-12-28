import path from 'node:path';
import type { MyDetails } from '../src/shared/myDetails';
import { emptyDetails } from '../src/main/agents/myDetails';
import type { Outgoing } from '../src/main/email/compose';
import type { MailFull, MailSummary } from '../src/main/email/emailService';
import { Outreach } from '../src/main/outreach/outreach';
import { tempDir } from './helpers';

/**
 * Outreach with a pretend mail account and a pretend clock: nothing is ever sent for real.
 * Wednesday 17 Dec 2025, 10:00 local time is the start (a working day, inside 9–17).
 */
export const WED_10 = new Date(2025, 11, 17, 10, 0, 0).getTime();

export function world(o: { details?: Partial<MyDetails>; connected?: boolean; failSend?: boolean | (() => Error | null); stalled?: () => 'inbox' | 'send' | null; plan?: number; pages?: Record<string, string>; inbox?: MailSummary[]; draftAnswer?: string; bodies?: Record<string, string>; answer?: string; askFails?: string; file?: string; fileAnswers?: string; questions?: string; noMail?: string[] } = {}) {
  let now = WED_10;
  const sent: Outgoing[] = [];
  const notes: string[] = [];
  const asked: string[] = [];
  const jobs = new Map<string, { state: string; error: string | null; result?: string | null }>();
  const forms: string[] = [];
  const inbox: MailSummary[] = o.inbox ?? [];
  let n = 0;
  const details: MyDetails = { ...emptyDetails(), fullName: 'Ada Okafor', headline: 'Social media for food businesses', address: { ...emptyDetails().address, line1: '12 Allen Avenue', city: 'Ikeja', country: 'Nigeria' }, ...o.details };
  const out = new Outreach({
    file: path.join(tempDir(), 'outreach.json'),
    email: {
      connected: () => o.connected ?? true,
      address: () => 'ada@example.test',
      fromHeader: () => ({ address: 'ada@example.test', name: 'Ada Okafor' }),
      send: async (m) => {
        const fail = typeof o.failSend === 'function' ? o.failSend() : o.failSend ? new Error('535 login refused') : null;
        if (fail) throw fail;
        if (o.stalled?.() === 'send') return new Promise<never>(() => undefined);
        sent.push(m);
        return { messageId: `<m${++n}@example.test>`, accepted: m.to, rejected: [] };
      },
      search: async (q) => o.stalled?.() === 'inbox' ? new Promise<never>(() => undefined) : inbox.filter((m) => !q.text || `${m.from} ${m.subject} ${m.snippet}`.toLowerCase().includes(q.text.toLowerCase())),
      readThread: async (ref) => {
        const m = inbox.find((x) => x.ref === ref);
        if (!m) throw new Error('gone');
        return { messages: [{ ...m, body: o.bodies?.[ref] ?? m.snippet, truncated: false, attachments: [] } satisfies MailFull] };
      },
      replyPlan: (ref) => ({ subject: `Re: ${inbox.find((x) => x.ref === ref)?.subject.replace(/^re:\s*/i, '')}`, inReplyTo: `<${ref}>`, references: ['<m1@example.test>'] }),
    },
    details: () => details,
    ask: async (system, user) => {
      asked.push(user);
      if (/using ONLY their document/.test(system)) return o.fileAnswers ?? '[]';
      if (/ask for the facts that are missing/.test(system)) return o.questions ?? '[]';
      if (o.askFails) throw new Error(o.askFails);
      if (/answer a business that replied/.test(system)) return o.answer ?? JSON.stringify({ kind: 'interested', answer: 'Great, Friday at 10 works. Shall I call you?' });
      if (/plan for reaching out/.test(system)) return JSON.stringify({ name: 'Lagos bakeries', audience: 'Bakeries in Lagos', offer: '', tone: 'friendly', question: 'What do you offer them?' });
      if (/edit one short business email/.test(system)) return '```json\n{"subject":"Shorter","body":"Hi, three post ideas for you?","follow":"Still keen?"}\n```';
      return o.draftAnswer ?? JSON.stringify([
        { n: 1, subject: 'Your cakes on Instagram', body: 'Hi Sweet Crumbs, I loved your wedding cakes. I run social media for food shops — could I show you 3 post ideas?', follow: 'Just checking you saw my note.' },
        { n: 2, subject: 'Posts for Bread Co', body: 'Hello Bread Co, your new Lekki shop looks great. I help bakeries post 3 times a week.', follow: 'One more idea: a weekly “fresh today” post.' },
      ]);
    },
    fetchPage: async (url) => {
      const t = o.pages?.[url];
      if (t === undefined) throw new Error('404');
      return { text: t, finalUrl: url };
    },
    planCap: () => ({ cap: o.plan ?? 100, note: o.plan ? 'Free plan' : null }),
    startResearch: () => {
      jobs.set('job_1', { state: 'running', error: null });
      return { id: 'job_1' };
    },
    startForm: (_title, task) => {
      forms.push(task);
      jobs.set(`form_${forms.length}`, { state: 'running', error: null });
      return { id: `form_${forms.length}` };
    },
    readFile: async () => o.file ?? '',
    takesMail: async (d) => !o.noMail?.includes(d),
    job: (id) => jobs.get(id) ?? null,
    stopJob: (id) => void jobs.set(id, { state: 'cancelled', error: null }),
    notify: (t, b) => void notes.push(`${t}: ${b}`),
    changed: () => undefined,
    audit: () => undefined,
    now: () => now,
    random: () => 0.5,
    ...(o.stalled ? { stepLimitMs: 40 } : {}),
  });
  return {
    out,
    sent,
    notes,
    asked,
    jobs,
    forms,
    inbox,
    details,
    at: (t: number) => (now = t),
    later: (ms: number) => (now += ms),
    get now() {
      return now;
    },
  };
}

export const camp = (w: ReturnType<typeof world>, id: string) => w.out.overview().campaigns.find((x) => x.id === id)!;
