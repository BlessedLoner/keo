import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MyDetails } from '../src/shared/myDetails';
import { emptyDetails } from '../src/main/agents/myDetails';
import type { Outgoing } from '../src/main/email/compose';
import type { MailFull, MailSummary } from '../src/main/email/emailService';
import { addWorkingDays, classifyAnswer, footerFor, inHours, Outreach, parseList, theirWords } from '../src/main/outreach/outreach';
import { outreachCapabilities } from '../src/main/capabilities/outreachTools';
import { tempDir } from './helpers';

/**
 * Outreach with a pretend mail account and a pretend clock: nothing is ever sent for real.
 * Wednesday 17 Dec 2025, 10:00 local time is the start (a working day, inside 9–17).
 */
const WED_10 = new Date(2025, 11, 17, 10, 0, 0).getTime();

function world(o: { details?: Partial<MyDetails>; connected?: boolean; failSend?: boolean; plan?: number; pages?: Record<string, string>; inbox?: MailSummary[]; draftAnswer?: string; bodies?: Record<string, string>; answer?: string; askFails?: string } = {}) {
  let now = WED_10;
  const sent: Outgoing[] = [];
  const notes: string[] = [];
  const asked: string[] = [];
  const jobs = new Map<string, { state: string; error: string | null }>();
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
        if (o.failSend) throw new Error('535 login refused');
        sent.push(m);
        return { messageId: `<m${++n}@example.test>`, accepted: m.to, rejected: [] };
      },
      search: async (q) => inbox.filter((m) => !q.text || `${m.from} ${m.subject} ${m.snippet}`.toLowerCase().includes(q.text.toLowerCase())),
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
    job: (id) => jobs.get(id) ?? null,
    stopJob: (id) => void jobs.set(id, { state: 'cancelled', error: null }),
    notify: (t, b) => void notes.push(`${t}: ${b}`),
    changed: () => undefined,
    audit: () => undefined,
    now: () => now,
    random: () => 0.5,
  });
  return {
    out,
    sent,
    notes,
    asked,
    jobs,
    inbox,
    details,
    at: (t: number) => (now = t),
    later: (ms: number) => (now += ms),
    get now() {
      return now;
    },
  };
}

const LIST = 'Sweet Crumbs, hello@sweetcrumbs.test, sweetcrumbs.test\nBread Co, info@breadco.test, https://breadco.test\nnot a contact line';

async function ready(w: ReturnType<typeof world>) {
  const c = w.out.create({ name: 'Lagos bakeries', audience: 'Bakeries in Lagos', offer: 'Social media for food shops' });
  w.out.addList(c.id, LIST);
  await w.out.draft(c.id);
  return w.out.overview().campaigns.find((x) => x.id === c.id)!;
}
const camp = (w: ReturnType<typeof world>, id: string) => w.out.overview().campaigns.find((x) => x.id === id)!;

describe('Outreach basics', () => {
  it('reads a pasted list, and says what kind of answer an email is', () => {
    expect(parseList(LIST)).toEqual([
      { email: 'hello@sweetcrumbs.test', website: 'https://sweetcrumbs.test', company: 'Sweet Crumbs', name: '' },
      { email: 'info@breadco.test', website: 'https://breadco.test', company: 'Bread Co', name: '' },
    ]);
    const k = 'hello@sweetcrumbs.test';
    expect(classifyAnswer({ from: k, subject: 'Re: Your cakes', snippet: 'Yes, let’s talk on Friday' }, k)).toBe('replied');
    expect(classifyAnswer({ from: k, subject: 'Re: Your cakes', snippet: 'No thanks, we have someone.' }, k)).toBe('opted_out');
    expect(classifyAnswer({ from: k, subject: 'Automatic reply: Your cakes', snippet: 'I am out of the office until Monday' }, k)).toBe('auto_reply');
    expect(classifyAnswer({ from: 'mailer-daemon@googlemail.com', subject: 'Delivery Status Notification (Failure)', snippet: `Address not found: ${k}` }, k)).toBe('bounced');
    expect(classifyAnswer({ from: 'someone@else.test', subject: 'Hello', snippet: k }, k)).toBeNull();
    expect(new Date(addWorkingDays(new Date(2025, 11, 19, 10).getTime(), 1)).getDay()).toBe(1); // Friday + 1 working day = Monday
    expect(inHours({ days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17 }, WED_10)).toBe(true);
    expect(inHours({ days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17 }, new Date(2025, 11, 20, 10).getTime())).toBe(false); // Saturday
  });

  it('every email ends with the user’s name, address and an opt-out line; without them nothing starts', async () => {
    expect(footerFor({ ...emptyDetails(), fullName: 'Ada' }).missing).toMatch(/address/);
    const w = world({ details: { address: { ...emptyDetails().address } } });
    const c = await ready(w);
    w.out.approve(c.id, c.contacts.map((k) => k.id));
    expect(() => w.out.start(c.id)).toThrow(/address/);
    const ok = world();
    const c2 = await ready(ok);
    ok.out.approve(c2.id, c2.contacts.map((k) => k.id));
    ok.out.start(c2.id);
    await ok.out.tick();
    expect(ok.sent[0]!.body).toMatch(/Ada Okafor\nSocial media for food businesses\n12 Allen Avenue, Ikeja, Nigeria/);
    expect(ok.sent[0]!.body).toMatch(/reply “no thanks” and I won’t email you again/);
  });

  it('needs a connected email account', async () => {
    const w = world({ connected: false });
    const c = await ready(w);
    w.out.approve(c.id, c.contacts.map((k) => k.id));
    expect(() => w.out.start(c.id)).toThrow(/Connect your email/);
  });

  it('the AI can start a search, add contacts and look — never approve or send', async () => {
    const w = world();
    const caps = outreachCapabilities({ outreach: () => w.out });
    expect(caps.map((c) => c.id)).toEqual(['outreach.add_contacts', 'outreach.start_campaign', 'outreach.status']);
    const begin = caps[1]!;
    await begin.execute(begin.input.parse({ name: 'Bakeries', audience: 'Bakeries in Lagos', offer: 'Photos of their cakes', count: 5 }) as never, { signal: new AbortController().signal } as never);
    const o = w.out.overview();
    expect(o.campaigns[0]).toMatchObject({ name: 'Bakeries', state: 'setup', findTarget: 5 });
    expect(o.activity[o.campaigns[0]!.id]!.finding).toEqual({ state: 'working', note: null, target: 5 });
    expect(() => w.out.research(o.campaigns[0]!.id, 5)).toThrow(/already looking/);
    w.out.stopFinding(o.campaigns[0]!.id);
    expect(w.out.overview().activity[o.campaigns[0]!.id]!.finding).toMatchObject({ state: 'failed', note: 'You stopped the search.' });
    expect(w.sent).toHaveLength(0);
  });
});

describe('Only what the user approved is sent', () => {
  it('sends approved drafts one at a time, a few minutes apart, word for word', async () => {
    const w = world();
    const c = await ready(w);
    expect(c.contacts.map((k) => k.state)).toEqual(['drafted', 'drafted']);
    w.out.approve(c.id, [c.contacts[0]!.id]);
    expect(() => w.out.start(c.id)).not.toThrow();
    await w.out.tick();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]).toMatchObject({ to: ['hello@sweetcrumbs.test'], subject: 'Your cakes on Instagram' });
    expect(w.sent[0]!.body.startsWith('Hi Sweet Crumbs, I loved your wedding cakes.')).toBe(true);
    // Not approved: never sent, however long it waits.
    w.later(60 * 60_000);
    await w.out.tick();
    expect(w.sent).toHaveLength(1);
    expect(camp(w, c.id).contacts[1]!.state).toBe('drafted');
  });

  it('waits a few minutes between emails, and sends only in the chosen hours', async () => {
    const w = world();
    const c = await ready(w);
    w.out.approve(c.id, c.contacts.map((k) => k.id));
    w.out.start(c.id);
    await w.out.tick();
    await w.out.tick();
    expect(w.sent).toHaveLength(1);
    w.later(3.4 * 60_000); // gap is 2–5 min (3.5 here)
    await w.out.tick();
    expect(w.sent).toHaveLength(1);
    w.later(0.2 * 60_000);
    await w.out.tick();
    expect(w.sent).toHaveLength(2);
    // After hours: nothing.
    const night = world();
    const c3 = await ready(night);
    night.out.approve(c3.id, c3.contacts.map((k) => k.id));
    night.at(new Date(2025, 11, 17, 20, 0).getTime());
    night.out.start(c3.id);
    await night.out.tick();
    expect(night.sent).toHaveLength(0);
  });

  it('an edit after approval needs approving again', async () => {
    const w = world();
    const c = await ready(w);
    w.out.approve(c.id, c.contacts.map((k) => k.id));
    w.out.editDraft(c.id, c.contacts[0]!.id, { body: 'Changed text' });
    expect(camp(w, c.id).contacts[0]!.state).toBe('drafted');
    w.out.start(c.id);
    await w.out.tick();
    expect(w.sent.map((m) => m.to[0])).toEqual(['info@breadco.test']);
  });

  it('keeps to the daily limit (and the plan’s)', async () => {
    const w = world({ plan: 1 });
    const c = await ready(w);
    w.out.approve(c.id, c.contacts.map((k) => k.id));
    w.out.start(c.id);
    await w.out.tick();
    w.later(10 * 60_000);
    await w.out.tick();
    expect(w.sent).toHaveLength(1);
    // Next working day, the rest goes.
    w.at(new Date(2025, 11, 18, 9, 30).getTime());
    await w.out.tick();
    expect(w.sent).toHaveLength(2);
  });

  it('three errors from the mail account in a row pause the campaign and tell the user', async () => {
    const w = world({ failSend: true, draftAnswer: JSON.stringify([1, 2, 3, 4].map((n) => ({ n, subject: `Hello ${n}`, body: `Body ${n}`, follow: '' }))) });
    const c = w.out.create({ name: 'x', audience: 'x', offer: 'x' });
    w.out.addList(c.id, 'A, a@a.test\nB, b@b.test\nC, c@c.test\nD, d@d.test');
    await w.out.draft(c.id);
    const cc = camp(w, c.id);
    w.out.approve(c.id, cc.contacts.map((k) => k.id));
    w.out.start(c.id);
    for (let i = 0; i < 5; i++) {
      await w.out.tick();
      w.later(6 * 60_000);
    }
    expect(camp(w, c.id).state).toBe('paused');
    expect(camp(w, c.id).note).toMatch(/3 errors/);
    expect(w.notes.join()).toMatch(/Outreach paused/);
  });
});

describe('Replies, “no thanks”, bounces and the one follow-up', () => {
  it('a reply stops the follow-up; “no thanks” is never emailed again; a bounce is marked', async () => {
    const w = world();
    const c = w.out.create({ name: 'x', audience: 'x', offer: 'x' });
    w.out.addList(c.id, 'Sweet Crumbs, hello@sweetcrumbs.test\nBread Co, info@breadco.test\nGone Ltd, old@gone.test');
    await w.out.draft(c.id);
    const cc = camp(w, c.id);
    // The pretend AI wrote 2 drafts; the third gets one by hand.
    w.out.editDraft(c.id, cc.contacts[2]!.id, { subject: 'Hello', body: 'Hi Gone', followBody: 'Nudge' });
    w.out.approve(c.id, camp(w, c.id).contacts.map((k) => k.id));
    w.out.start(c.id);
    for (let i = 0; i < 3; i++) {
      await w.out.tick();
      w.later(6 * 60_000);
    }
    expect(w.sent).toHaveLength(3);
    w.inbox.push(
      { ref: 'inbox:1', from: 'hello@sweetcrumbs.test', fromName: '', to: [], cc: [], subject: 'Re: Your cakes on Instagram', date: new Date(w.now).toISOString(), unread: true, snippet: 'Yes please, call me Friday' },
      { ref: 'inbox:2', from: 'info@breadco.test', fromName: '', to: [], cc: [], subject: 'Re: Posts for Bread Co', date: new Date(w.now).toISOString(), unread: true, snippet: 'Not interested, please remove me' },
      { ref: 'inbox:3', from: 'mailer-daemon@googlemail.com', fromName: '', to: [], cc: [], subject: 'Delivery Status Notification (Failure)', date: new Date(w.now).toISOString(), unread: true, snippet: 'Address not found: old@gone.test' },
    );
    expect(await w.out.checkReplies()).toBe(3);
    const states = Object.fromEntries(camp(w, c.id).contacts.map((k) => [k.email, k.state]));
    expect(states).toEqual({ 'hello@sweetcrumbs.test': 'replied', 'info@breadco.test': 'opted_out', 'old@gone.test': 'bounced' });
    expect(w.out.overview().doNotEmail).toContain('info@breadco.test');
    expect(w.notes.join('\n')).toMatch(/Sweet Crumbs replied/);
    // A week later: no follow-ups to any of them.
    w.at(new Date(2025, 11, 26, 10).getTime());
    await w.out.tick();
    expect(w.sent).toHaveLength(3);
    // "No thanks" holds across campaigns.
    const again = w.out.create({ name: 'y', audience: 'y', offer: 'y' });
    expect(w.out.addList(again.id, 'Bread Co, info@breadco.test').skipped[0]!.why).toMatch(/do-not-email/);
  });

  it('its own sent copy in the inbox is not an answer (emailing yourself); a “Re:” from you is', async () => {
    const w = world();
    const c = w.out.create({ name: 'x', audience: 'x', offer: 'x' });
    w.out.addList(c.id, 'Me, ada@example.test');
    await w.out.draft(c.id);
    w.out.approve(c.id, camp(w, c.id).contacts.map((k) => k.id));
    w.out.start(c.id);
    await w.out.tick();
    w.inbox.push({ ref: 'inbox:9', from: 'ada@example.test', fromName: '', to: [], cc: [], subject: 'Your cakes on Instagram', date: new Date(w.now).toISOString(), unread: true, snippet: 'Hi Sweet Crumbs' });
    expect(await w.out.checkReplies()).toBe(0);
    expect(camp(w, c.id).contacts[0]!.state).toBe('sent');
    w.inbox.push({ ref: 'inbox:10', from: 'ada@example.test', fromName: '', to: [], cc: [], subject: 'Re: Your cakes on Instagram', date: new Date(w.now).toISOString(), unread: true, snippet: 'no thanks' });
    expect(await w.out.checkReplies()).toBe(1);
    expect(camp(w, c.id).contacts[0]!.state).toBe('opted_out');
  });

  it('with no answer, one follow-up goes in the same thread after the working days — and only one', async () => {
    const w = world();
    const c = await ready(w);
    w.out.approve(c.id, [c.contacts[0]!.id]);
    w.out.start(c.id);
    await w.out.tick();
    const first = w.sent[0]!;
    // Wed + 4 working days = next Tuesday.
    w.at(new Date(2025, 11, 22, 10).getTime()); // Monday: too early
    await w.out.tick();
    expect(w.sent).toHaveLength(1);
    w.at(new Date(2025, 11, 23, 10).getTime()); // Tuesday
    await w.out.tick();
    expect(w.sent).toHaveLength(2);
    expect(w.sent[1]).toMatchObject({ to: first.to, subject: `Re: ${first.subject}`, inReplyTo: '<m1@example.test>' });
    expect(w.sent[1]!.body.startsWith('Just checking you saw my note.')).toBe(true);
    w.later(7 * 86_400_000);
    await w.out.tick();
    expect(w.sent).toHaveLength(2);
    expect(camp(w, c.id).contacts[0]!.state).toBe('followed_up');
  });
});

describe('Contacts the AI found must be on their source page', () => {
  it('keeps an address shown on the page (even written as “[at]”), refuses guessed ones', async () => {
    const w = world({ pages: { 'https://sweetcrumbs.test/contact': 'Contact us: hello [at] sweetcrumbs [dot] test — open daily', 'https://breadco.test/': 'Bread Co, fresh every morning. Call 0800 000.' } });
    const c = w.out.create({ name: 'x', audience: 'x', offer: 'x' });
    const r = await w.out.addFound(
      c.id,
      [
        { company: 'Sweet Crumbs', website: 'https://sweetcrumbs.test', email: 'hello@sweetcrumbs.test', source: 'https://sweetcrumbs.test/contact', fact: 'Open daily' },
        { company: 'Bread Co', website: 'https://breadco.test', email: 'info@breadco.test', source: 'https://breadco.test/' },
        { company: 'Nowhere', website: '', email: 'x@nowhere.test', source: 'https://nowhere.test/' },
        { company: 'Bad', website: '', email: 'a@bad.test', source: 'not a page' },
      ],
      new AbortController().signal,
    );
    expect(r.added).toEqual(['hello@sweetcrumbs.test']);
    expect(r.rejected.map((x) => x.why)).toEqual([expect.stringMatching(/not on https:\/\/breadco.test/), expect.stringMatching(/could not open/), expect.stringMatching(/source must be/)]);
    expect(camp(w, c.id).contacts[0]).toMatchObject({ addedBy: 'research', source: 'https://sweetcrumbs.test/contact', fact: 'Open daily' });
  });
});

describe('Finding and writing', () => {
  it('one sentence becomes a plan to check; what is missing is asked, and nothing is saved', async () => {
    const w = world();
    expect(await w.out.plan('I want to reach bakeries in Lagos')).toEqual({ name: 'Lagos bakeries', audience: 'Bakeries in Lagos', offer: '', tone: 'friendly', question: 'What do you offer them?' });
    expect(w.out.overview().campaigns).toHaveLength(0);
  });

  it('reads their site first, and keeps only words that are really on it', async () => {
    const site = 'Sweet Crumbs bakes wedding cakes by hand in Surulere since 2014. Order three days before your event. We deliver across Lagos every day.';
    const w = world({
      pages: { 'https://sweetcrumbs.test': site },
      draftAnswer: JSON.stringify([
        { n: 1, subject: 'Your wedding cakes', body: 'Hi Sweet Crumbs', follow: 'x', does: 'Wedding cakes', fit: 'Their cakes photograph well', proof: 'Wedding cakes by hand in Surulere' },
        { n: 2, subject: 'Bread', body: 'Hi Bread Co', follow: 'x', proof: 'winner of the 2020 bread prize' },
      ]),
    });
    const c = await ready(w);
    expect(w.asked[0]).toContain(site);
    expect(c.contacts[0]).toMatchObject({ siteRead: true, fact: 'Wedding cakes by hand in Surulere', does: 'Wedding cakes', state: 'drafted' });
    // Bread Co's site could not be read: the made-up "proof" is not kept.
    expect(c.contacts[1]).toMatchObject({ siteRead: false, fact: '', state: 'drafted' });
  });

  it('never takes a personal mailbox’s domain for the business’s website', async () => {
    const w = world({ pages: { 'https://gmail.com': 'Gmail is email that is intuitive, efficient and useful for everyone in the world.' } });
    const c = w.out.create({ name: 'x', audience: 'x', offer: 'x' });
    w.out.addList(c.id, 'Mama Put, mamaput@gmail.com');
    await w.out.draft(c.id);
    expect(camp(w, c.id).contacts[0]).toMatchObject({ siteRead: false, website: '' });
  });

  it('when the AI refuses, the reason reaches the user and the rest wait', async () => {
    const w = world({ askFails: 'You have used all your AI credits.' });
    const c = w.out.create({ name: 'x', audience: 'x', offer: 'x' });
    w.out.addList(c.id, LIST);
    expect(await w.out.draft(c.id)).toEqual({ written: 0, failed: 2, error: 'You have used all your AI credits.' });
    expect(w.out.overview().activity[c.id]!.writing).toBeNull();
    expect(camp(w, c.id).contacts.map((k) => k.state)).toEqual(['new', 'new']);
  });

  it('a rewrite needs approving again; a test goes to the user only and is not a send', async () => {
    const w = world();
    const c = await ready(w);
    const k = c.contacts[0]!;
    w.out.approve(c.id, [k.id]);
    expect(await w.out.rewrite(c.id, k.id, 'shorter')).toMatchObject({ subject: 'Shorter', state: 'drafted', approvedHash: null });
    expect(await w.out.testToMe(c.id, k.id)).toEqual({ to: 'ada@example.test' });
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]).toMatchObject({ to: ['ada@example.test'], subject: '[Test] Shorter' });
    expect(w.out.overview().sentToday).toBe(0);
    expect(camp(w, c.id).contacts[0]!.sentAt).toBeNull();
  });

  it('more businesses can join while it is sending', async () => {
    const w = world({ pages: { 'https://new.test/contact': 'Write to hi@new.test' } });
    const c = await ready(w);
    w.out.approve(c.id, c.contacts.map((k) => k.id));
    w.out.start(c.id);
    await w.out.tick();
    const r = await w.out.addFound(c.id, [{ company: 'New', website: 'https://new.test', email: 'hi@new.test', source: 'https://new.test/contact' }], new AbortController().signal);
    expect(r.added).toEqual(['hi@new.test']);
    w.out.stop(c.id);
    await expect(w.out.addFound(c.id, [], new AbortController().signal)).rejects.toThrow(/stopped/);
  });
});

describe('Conversations', () => {
  const FOOT = 'If you’d rather not hear from me, just reply “no thanks” and I won’t email you again.';
  const from = (w: ReturnType<typeof world>, ref: string, snippet: string, email = 'hello@sweetcrumbs.test'): MailSummary => ({ ref, from: email, fromName: '', to: [], cc: [], subject: 'Re: Your cakes on Instagram', date: new Date(w.now).toISOString(), unread: true, snippet });

  async function talking(o: Parameters<typeof world>[0] = {}, words = 'Yes please, call me Friday') {
    const w = world(o);
    const c = await ready(w);
    w.out.approve(c.id, [c.contacts[0]!.id]);
    w.out.start(c.id);
    await w.out.tick();
    w.later(60 * 60_000);
    w.inbox.push(from(w, 'inbox:1', words));
    await w.out.checkReplies();
    return { w, c, k: () => camp(w, c.id).contacts[0]! };
  }

  it('our own footer quoted under a “yes” is never taken for a “no thanks”', async () => {
    expect(theirWords(`Yes, call me!\n\nOn Wed, 17 Dec 2025 at 10:00, Ada <ada@example.test> wrote:\n> Hi Sweet Crumbs\n> ${FOOT}`)).toBe('Yes, call me!');
    expect(theirWords(`Yes, call me! On Wed, 17 Dec 2025 at 10:00, Ada <ada@example.test> wrote: > Hi > ${FOOT}`)).toBe('Yes, call me!');
    expect(theirWords(`On Wed, 17 Dec 2025, Ada wrote:\n> Hi Sweet Crumbs\n> ${FOOT}\n\nYes, below your email.`)).toBe('Yes, below your email.');
    expect(theirWords(`Sounds good.\n\nFrom: Ada <ada@example.test>\nSent: Wednesday\nTo: us\n\nHi. ${FOOT}`)).toBe('Sounds good.');
    const t = await talking({}, `Yes, call me! On Wed, 17 Dec 2025 at 10:00, Ada <ada@example.test> wrote: > ${FOOT}`);
    expect(t.k()).toMatchObject({ state: 'replied', unread: true });
    expect(t.k().reply!.snippet).toBe('Yes, call me!');
    expect(t.w.out.overview().doNotEmail).toEqual([]);
  });

  it('the whole answer is read and sorted, and a reply is written but not sent', async () => {
    const body = 'Yes please, call me Friday. We also need photos for our new shop in Yaba.';
    const t = await talking({ bodies: { 'inbox:1': `${body}\n\n> Hi Sweet Crumbs` } });
    expect(t.k()).toMatchObject({ state: 'replied', interest: 'interested', answer: 'Great, Friday at 10 works. Shall I call you?', unread: true });
    expect(t.k().thread).toEqual([{ who: 'them', at: t.k().reply!.at, text: body }]);
    expect(t.w.sent).toHaveLength(1);
  });

  it('sends the user’s answer in the thread, once they filled in the gaps; then sees the next message', async () => {
    const t = await talking();
    await expect(t.w.out.sendAnswer(t.c.id, t.k().id, 'It costs [your price].')).rejects.toThrow(/square brackets/);
    await t.w.out.sendAnswer(t.c.id, t.k().id, 'It costs 60,000 a month.');
    expect(t.w.sent[1]).toMatchObject({ to: ['hello@sweetcrumbs.test'], subject: 'Re: Your cakes on Instagram', body: 'It costs 60,000 a month.', inReplyTo: '<inbox:1>' });
    expect(t.k().thread!.at(-1)).toMatchObject({ who: 'you', text: 'It costs 60,000 a month.' });
    // The message already read is not new again; the next one is.
    expect(await t.w.out.checkReplies()).toBe(0);
    t.w.later(60 * 60_000);
    t.w.inbox.push(from(t.w, 'inbox:2', 'Deal, start Monday'));
    expect(await t.w.out.checkReplies()).toBe(1);
    expect(t.k()).toMatchObject({ unread: true, reply: { snippet: 'Deal, start Monday' } });
    t.w.out.mark(t.c.id, t.k().id, { won: true, unread: false });
    expect(t.k()).toMatchObject({ won: true, unread: false });
  });

  it('a “no thanks” further down a short answer still counts', async () => {
    const t = await talking({ bodies: { 'inbox:1': 'Hello Ada,\n\nWe looked at it. No thanks, please remove me.' } }, 'Hello Ada, We looked at it.');
    expect(t.k().state).toBe('opted_out');
    expect(t.w.out.overview().doNotEmail).toContain('hello@sweetcrumbs.test');
    await expect(t.w.out.sendAnswer(t.c.id, t.k().id, 'But wait')).rejects.toThrow(/no open conversation/);
  });

  it('with more than 40 people written to, everyone’s answer is found', async () => {
    const many = 45;
    const w = world({ draftAnswer: JSON.stringify([1, 2, 3].map((n) => ({ n, subject: 's', body: 'b', follow: '' }))) });
    const c = w.out.create({ name: 'x', audience: 'x', offer: 'x' });
    w.out.update(c.id, { dailyLimit: 100 });
    w.out.addList(c.id, Array.from({ length: many }, (_, i) => `B${i}, a${i}@b${i}.test`).join('\n'));
    await w.out.draft(c.id);
    w.out.approve(c.id, camp(w, c.id).contacts.map((k) => k.id));
    w.out.start(c.id);
    for (let i = 0; i < many; i++) {
      await w.out.tick();
      w.later(4 * 60_000);
    }
    expect(w.sent).toHaveLength(many);
    w.inbox.push(from(w, 'inbox:44', 'Yes!', 'a44@b44.test'));
    await w.out.checkReplies();
    await w.out.checkReplies();
    expect(camp(w, c.id).contacts[44]!.state).toBe('replied');
  });
});
