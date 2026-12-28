import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { takesMail } from '../src/main/email/takesMail';
import { betterStart, outreachToday, type OutreachCampaign, type OutreachContact } from '../src/shared/outreach';
import { tempDir } from './helpers';
import { camp, world, WED_10 } from './outreachWorld';

const DAY = 86_400_000;
const row = (n: number, more: Record<string, unknown> = {}) => ({ n, subject: `Hello ${n}`, body: `Body ${n}`, follow: 'Nudge', follow2: 'Last one', ...more });
const site = { 'https://a.test/contact': 'Write to hello@a.test or press@a.test', 'https://old.test/privacy': 'Data questions: info@old.test', 'https://dead.test/contact': 'hi@dead.test', 'https://form.test/contact': 'Send us a message with this form.' };

/** A campaign with one written email to a business that also has a website. */
async function written(o: Parameters<typeof world>[0] = {}, list = 'A, hello@a.test, https://a.test') {
  const w = world({ draftAnswer: JSON.stringify([row(1), row(2), row(3)]), ...o });
  const id = w.out.create({ name: 'x', audience: 'investors', offer: 'We build Keo' }).id;
  w.out.addList(id, list);
  await w.out.draft(id);
  return { w, id, k: () => camp(w, id).contacts[0]! };
}

describe('a stronger pitch', () => {
  it('asks at most three questions, keeps the answers, and the emails are written from them', async () => {
    const { w, id } = await written({ questions: '["What does Keo do?","How many users?","How much money?","One too many?"]' });
    expect((await w.out.coach(id)).pitch!.asks.map((x) => x.q)).toHaveLength(3);
    w.out.setPitch(id, { asks: [{ q: 'What does Keo do?', a: 'It runs your PC by voice' }, { q: 'How many users?', a: '' }], link: 'keo.test' });
    // Asked again: what is answered stays, once.
    expect((await w.out.coach(id)).pitch!.asks.filter((x) => x.q === 'What does Keo do?')).toEqual([{ q: 'What does Keo do?', a: 'It runs your PC by voice' }]);
    w.out.approve(id, [camp(w, id).contacts[0]!.id]);
    expect(await w.out.redraft(id)).toMatchObject({ written: 1, failed: 0 });
    expect(w.asked.at(-1)).toContain('It runs your PC by voice');
    expect(w.asked.at(-1)).toContain('https://keo.test');
    expect(w.asked.at(-1)).not.toContain('How many users?');
    // Written new: it needs a new OK.
    expect(camp(w, id).contacts[0]).toMatchObject({ state: 'drafted', approvedHash: null });
    expect(() => w.out.setPitch(id, { link: 'not a link' })).toThrow(/not a web address/);
  });

  it('answers from the file fill what it knows, keep the rest, save nothing, and name unfinished parts', async () => {
    const text = `Keo runs your computer by voice. We raise $200k at 8%. Goals: [target users] users, [__] paying. ${'More about Keo. '.repeat(10)}`;
    const { w, id } = await written({ file: text, fileAnswers: '[{"n":1,"a":"We raise $200k for 8%."},{"n":2,"a":""}]' });
    await expect(w.out.answersFromFile(id)).rejects.toThrow(/Choose a file first/);
    w.out.setPitch(id, { asks: [{ q: 'How much?', a: '' }, { q: 'How many users?', a: 'About 120' }], file: { path: 'C:/x/deck.pdf', name: 'deck.pdf' } });
    expect((await w.out.checkFile(id)).pitch!.gaps).toEqual(['[target users]', '[__]']);
    expect(await w.out.answersFromFile(id)).toEqual({ asks: [{ q: 'How much?', a: 'We raise $200k for 8%.' }, { q: 'How many users?', a: 'About 120' }], missing: 1 });
    expect(camp(w, id).pitch!.asks[0]!.a).toBe('');
    // A finished file chosen later clears the warning.
    expect(w.out.setPitch(id, { file: { path: 'C:/x/new.pdf', name: 'new.pdf' } }).pitch!.gaps).toBeUndefined();
  });

  it('one that came back gets new words but stays undelivered, and its dead address is never offered again', async () => {
    const { w, id, k } = await written({ pages: { 'https://a.test': 'hello@a.test press@a.test' } });
    Object.assign(k(), { state: 'bounced' });
    const real = (w.out as unknown as { data: { campaigns: OutreachCampaign[] } }).data.campaigns[0]!.contacts[0]!;
    Object.assign(real, { state: 'bounced', body: 'Old' });
    await w.out.redraft(id);
    expect(k()).toMatchObject({ state: 'bounced', body: 'Body 1' });
    w.out.retry(id, real.id, 'press@a.test');
    Object.assign(real, { state: 'bounced' });
    await w.out.checkReplies();
    expect(k().others).toEqual([]);
    expect(() => w.out.retry(id, real.id, 'hello@a.test')).toThrow(/already came back/);
  });

  it('the file goes with an answer only when asked, never with a first email', async () => {
    const file = path.join(tempDir(), 'deck.pdf');
    fs.writeFileSync(file, 'pdf');
    const { w, id, k } = await written();
    w.out.setPitch(id, { file: { path: file, name: 'deck.pdf' } });
    w.out.approve(id, [k().id]);
    w.out.start(id);
    await w.out.tick();
    expect(w.sent[0]!.attachments).toBeUndefined();
    w.inbox.push({ ref: 'inbox:9', from: 'hello@a.test', fromName: 'A', to: [], subject: 'Re: Hello 1', date: new Date(w.now + 1000).toISOString(), snippet: 'Send me the deck', unread: true, hasAttachments: false } as never);
    w.later(11 * 60_000);
    await w.out.checkReplies();
    await w.out.sendAnswer(id, k().id, 'Here it is.', true);
    expect(w.sent.at(-1)!.attachments).toEqual([{ path: file, filename: 'deck.pdf' }]);
    fs.unlinkSync(file);
    await expect(w.out.sendAnswer(id, k().id, 'Again.', true)).rejects.toThrow(/cannot find deck\.pdf/);
  });
});

describe('better matches and fewer dead addresses', () => {
  it('keeps the match, the warning and spare addresses; refuses domains without email; warns about legal pages', async () => {
    const w = world({ pages: site, noMail: ['dead.test'] });
    const id = w.out.create({ name: 'x', audience: 'x', offer: 'x' }).id;
    const r = await w.out.addFound(id, [
      { company: 'A', website: 'https://a.test', email: 'hello@a.test', source: 'https://a.test/contact', match: 'strong', check: 'Only founders aged 18–25' },
      { company: 'Old', website: 'https://old.test', email: 'info@old.test', source: 'https://old.test/privacy' },
      { company: 'Dead', website: 'https://dead.test', email: 'hi@dead.test', source: 'https://dead.test/contact' },
    ], AbortSignal.timeout(5000));
    expect(r.rejected).toEqual([{ email: 'hi@dead.test', why: expect.stringMatching(/takes no email/) }]);
    expect(camp(w, id).contacts).toMatchObject([{ match: 'strong', check: 'Only founders aged 18–25', others: ['press@a.test'] }, { check: expect.stringMatching(/out of date/) }]);
  });

  it('takesMail says no only when it is sure', async () => {
    const no = Object.assign(new Error('x'), { code: 'ENOTFOUND' });
    const look = (mx: unknown, a: unknown) => ({ resolveMx: async () => { if (mx instanceof Error) throw mx; return mx; }, resolve4: async () => { if (a instanceof Error) throw a; return a; } }) as never;
    expect(await takesMail('x.test', look([{ exchange: 'mx.x.test', priority: 1 }], no))).toBe(true);
    expect(await takesMail('x.test', look([{ exchange: '', priority: 0 }], ['1.2.3.4']))).toBe(false);
    expect(await takesMail('x.test', look(no, ['1.2.3.4']))).toBe(true);
    expect(await takesMail('x.test', look(no, no))).toBe(false);
    expect(await takesMail('x.test', look(Object.assign(new Error('x'), { code: 'ETIMEOUT' }), no))).toBe(true);
    expect(await takesMail('x.test', { resolveMx: () => new Promise(() => undefined) } as never, 20)).toBe(true);
  });
});

describe('contact forms', () => {
  const formOnly = async (o: Parameters<typeof world>[0] = {}) => {
    const w = world({ pages: site, draftAnswer: JSON.stringify([row(1)]), ...o });
    const id = w.out.create({ name: 'x', audience: 'x', offer: 'x' }).id;
    const r = await w.out.addFound(id, [
      { company: 'Form Co', website: 'https://form.test', email: '', source: 'https://form.test/contact' },
      { company: 'Elsewhere', website: 'https://other.test', email: '', source: 'https://form.test/contact' },
    ], AbortSignal.timeout(5000));
    expect(r.rejected).toHaveLength(1);
    await w.out.draft(id);
    return { w, id, k: () => camp(w, id).contacts[0]! };
  };

  it('a business with only a form is never emailed; the helper gets the exact message; sent counts only when it says so', async () => {
    const { w, id, k } = await formOnly();
    expect(w.out.approve(id, [k().id])).toEqual({ approved: 0 });
    w.out.useForm(id, k().id);
    expect(w.forms[0]).toContain('https://form.test/contact');
    expect(w.forms[0]).toContain('Body 1');
    expect(() => w.out.useForm(id, k().id)).toThrow(/already on their website/);
    w.jobs.set('form_1', { state: 'completed', error: null, result: 'The form needs a company number.\nFORM: NOT SENT' });
    w.out.settleForms();
    expect(k()).toMatchObject({ state: 'drafted', formJobId: null, error: 'Their form was not sent. The form needs a company number.' });
    w.out.useForm(id, k().id);
    w.jobs.set('form_2', { state: 'completed', error: null, result: 'Done.\n**FORM: SENT**' });
    w.out.settleForms();
    expect(k()).toMatchObject({ state: 'sent', via: 'form' });
    // Weeks later: still no email to them.
    w.later(20 * DAY);
    await w.out.tick();
    expect(w.sent).toHaveLength(0);
  });

  it('an answer comes from their website’s domain; the website’s own receipt is not an answer', async () => {
    const { w, id, k } = await formOnly();
    w.out.useForm(id, k().id);
    w.jobs.set('form_1', { state: 'completed', error: null, result: 'FORM: SENT' });
    w.out.settleForms();
    const mail = (ref: string, from: string, snippet: string) => ({ ref, from, fromName: '', to: [], subject: 'Your message', date: new Date(w.now + 1000).toISOString(), snippet, unread: true, hasAttachments: false }) as never;
    w.inbox.push(mail('inbox:1', 'noreply@form.test', 'We have received your message (form.test).'));
    w.later(60_000);
    await w.out.checkReplies();
    expect(k().state).toBe('auto_reply');
    w.inbox.push(mail('inbox:2', 'jo@form.test', 'Tell me more. jo@form.test'));
    w.later(60_000);
    await w.out.checkReplies();
    expect(k()).toMatchObject({ state: 'replied', reply: { from: 'jo@form.test' } });
  });

  it('deleting the campaign stops its helper', async () => {
    const { w, id, k } = await formOnly();
    w.out.useForm(id, k().id);
    w.out.remove(id);
    expect(w.jobs.get('form_1')!.state).toBe('cancelled');
  });
});

describe('the second follow-up, the day view and the day to send', () => {
  const run = async (two: boolean, change = false) => {
    const { w, id, k } = await written();
    if (two) w.out.update(id, { followUps: 2 });
    w.out.approve(id, [k().id]);
    if (!two) w.out.update(id, { followUps: 2 });
    w.out.start(id);
    await w.out.tick();
    if (change) (k() as OutreachContact).followBody2 = 'Something never approved';
    for (let i = 0; i < 30; i++) {
      w.later(DAY);
      await w.out.tick();
    }
    return w.sent.map((m) => m.body.split('\n')[0]);
  };
  it('goes only when it was wanted at approval and is unchanged', async () => {
    expect(await run(true)).toEqual(['Body 1', 'Nudge', 'Last one']);
    expect(await run(false)).toEqual(['Body 1', 'Nudge']);
  });

  it('starts on the day the user chose, not before', async () => {
    const { w, id, k } = await written();
    w.out.approve(id, [k().id]);
    expect(() => w.out.start(id, new Date(w.now - 1000).toISOString())).toThrow(/next two months/);
    w.out.start(id, new Date(w.now + 5 * DAY).toISOString());
    await w.out.tick();
    w.later(2 * DAY);
    await w.out.tick();
    expect(w.sent).toHaveLength(0);
    // Changed their mind: now.
    w.out.start(id);
    await w.out.tick();
    expect(w.sent).toHaveLength(1);
  });

  it('today lists people who answered first, then what did not arrive', () => {
    const c = (id: string, contacts: Array<Partial<OutreachContact>>) => ({ id, state: 'setup', contacts }) as unknown as OutreachCampaign;
    const list = outreachToday([
      c('one', [{ state: 'new' }, { state: 'drafted' }, { state: 'bounced' }]),
      c('two', [{ state: 'replied', company: 'Zed', interest: 'later', unread: true }, { state: 'replied', company: 'Ann', interest: 'interested', unread: true }, { state: 'replied', company: 'No', interest: 'no', unread: true }]),
    ]);
    expect(list.map((t) => t.kind)).toEqual(['reply', 'undelivered', 'approve', 'write']);
    expect(list[0]!.text).toBe('Ann and 1 more answered: write back');
  });

  it('suggests a better day only when today is a poor one', () => {
    const c = { days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17 };
    expect(betterStart(c, new Date(WED_10))).toBeNull();
    expect(betterStart(c, new Date(2026, 11, 28, 14))!.at).toEqual(new Date(2027, 0, 5, 9));
    expect(betterStart(c, new Date(2026, 9, 9, 14))!.at).toEqual(new Date(2026, 9, 13, 9));
  });
});
