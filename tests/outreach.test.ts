import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MyDetails } from '../src/shared/myDetails';
import { emptyDetails } from '../src/main/agents/myDetails';
import type { Outgoing } from '../src/main/email/compose';
import type { MailSummary } from '../src/main/email/emailService';
import { addWorkingDays, classifyAnswer, footerFor, inHours, Outreach, parseList } from '../src/main/outreach/outreach';
import { outreachCapabilities } from '../src/main/capabilities/outreachTools';
import { tempDir } from './helpers';

/**
 * Outreach with a pretend mail account and a pretend clock: nothing is ever sent for real.
 * Wednesday 17 Dec 2025, 10:00 local time is the start (a working day, inside 9–17).
 */
const WED_10 = new Date(2025, 11, 17, 10, 0, 0).getTime();

function world(o: { details?: Partial<MyDetails>; connected?: boolean; failSend?: boolean; plan?: number; pages?: Record<string, string>; inbox?: MailSummary[]; draftAnswer?: string } = {}) {
  let now = WED_10;
  const sent: Outgoing[] = [];
  const notes: string[] = [];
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
    },
    details: () => details,
    ask: async () =>
      o.draftAnswer ??
      JSON.stringify([
        { n: 1, subject: 'Your cakes on Instagram', body: 'Hi Sweet Crumbs, I loved your wedding cakes. I run social media for food shops — could I show you 3 post ideas?', follow: 'Just checking you saw my note.' },
        { n: 2, subject: 'Posts for Bread Co', body: 'Hello Bread Co, your new Lekki shop looks great. I help bakeries post 3 times a week.', follow: 'One more idea: a weekly “fresh today” post.' },
      ]),
    fetchPage: async (url) => {
      const t = o.pages?.[url];
      if (t === undefined) throw new Error('404');
      return { text: t, finalUrl: url };
    },
    planCap: () => ({ cap: o.plan ?? 100, note: o.plan ? 'Free plan' : null }),
    startResearch: () => ({ id: 'job_1' }),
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

  it('the AI can only add contacts — never approve or send', () => {
    const w = world();
    expect(outreachCapabilities({ outreach: () => w.out }).map((c) => c.id)).toEqual(['outreach.add_contacts']);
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
