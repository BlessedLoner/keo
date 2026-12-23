import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackgroundJob } from '../src/shared/domain';
import { Agents, helperBrief } from '../src/main/agents/agents';
import { emptyDetails, MyDetailsStore, refusedValue, suggestDetails } from '../src/main/agents/myDetails';
import { webAppCapabilities, type AgentLanes } from '../src/main/capabilities/webApps';
import type { CapabilityContext } from '../src/main/capabilities/types';
import { installedBrowsers } from '../src/main/desktop/browserProfiles';
import { KeoBrowser } from '../src/main/web/keoBrowser';
import { makeHarness, tempDir } from './helpers';

/**
 * Keo Agents: My details (kept on this computer, never secrets), helpers in their own windows of
 * Keo's browser, take over / hand back, and the pause at CAPTCHA, code and sign-in pages. Browser
 * parts use a real Chrome or Edge without a window, on local test pages only — nothing is submitted
 * anywhere and no real website is opened.
 */

describe('My details', () => {
  it('keeps the details on this computer and gives helpers plain lines', () => {
    const dir = tempDir();
    const file = path.join(dir, 'my-details.json');
    const cv = path.join(dir, 'cv.pdf');
    fs.writeFileSync(cv, 'cv');
    const s = new MyDetailsStore(file);
    expect(s.filled()).toBe(false);
    const saved = s.set({ ...s.get(), fullName: 'Ada Example', email: 'ada@example.test', address: { ...s.get().address, city: 'Lagos', country: 'Nigeria' }, cvFile: cv, work: [{ title: 'Assistant', company: 'Acme', from: '2022', to: 'now', details: 'Ran socials' }] });
    expect(saved.updatedAt).toBeTruthy();
    expect(s.filled()).toBe(true);
    const again = new MyDetailsStore(file);
    expect(again.get().fullName).toBe('Ada Example');
    const lines = again.forForms();
    expect(lines).toContain('Ada Example');
    expect(lines).toContain('Lagos');
    expect(lines).toContain(cv);
    fs.rmSync(cv);
    expect(new MyDetailsStore(file).forForms()).toMatch(/missing: ask the user/);
  });

  it('refuses passwords, card numbers and ID numbers', () => {
    expect(refusedValue('Password', 'hunter22')).toBeTruthy();
    expect(refusedValue('Notes', '4111 1111 1111 1111')).toBeTruthy();
    expect(refusedValue('Passport number', 'A1234567')).toBeTruthy();
    expect(refusedValue('BVN', '22222222222')).toBeTruthy();
    expect(refusedValue('Notice period', '1 month')).toBeNull();
    expect(refusedValue('Phone', '+234 803 000 0000')).toBeNull();
    const s = new MyDetailsStore(path.join(tempDir(), 'd.json'));
    expect(() => s.set({ ...s.get(), extra: [{ label: 'My bank PIN', value: '1234' }] })).toThrow();
    expect(() => s.set({ ...s.get(), summary: 'card 4111111111111111' })).toThrow();
    expect(() => s.set({ ...s.get(), cvFile: 'cv.pdf' })).toThrow(/Choose/);
    expect(s.filled()).toBe(false);
  });

  it('gives every helper the rules before the task', () => {
    const b = helperBrief('Apply at jobs.example.test', 'Name: Ada');
    expect(b.indexOf('Never type passwords')).toBeGreaterThan(0);
    expect(b.indexOf('Never type passwords')).toBeLessThan(b.indexOf('The task:'));
    expect(b).toMatch(/needs the user’s yes/);
    expect(b).toContain('Name: Ada');
  });
});

/** A pretend set of background jobs and browser for the helper logic. */
function fakeWorld() {
  const jobs: BackgroundJob[] = [];
  const shown: Array<[string, boolean]> = [];
  const closed: string[] = [];
  const notes: string[] = [];
  const browser = {
    showLane: async (lane: string, s: boolean) => (shown.push([lane, s]), true),
    closeLane: async (lane: string) => void closed.push(lane),
    laneShot: async () => ({ jpeg: Buffer.from('jpg'), url: 'https://jobs.example.test/apply', title: 'Apply' }),
    laneInfo: () => ({ url: 'https://jobs.example.test/apply', title: 'Apply' }),
  };
  const agents = new Agents({
    browser: browser as never,
    details: { forForms: () => 'Name: Ada' } as never,
    jobs: {
      list: () => jobs,
      start: (i) => {
        const j = { id: `job-${jobs.length + 1}`, title: i.title, brief: i.brief, kind: 'agent', state: 'running', conversationId: `conv-${jobs.length + 1}`, parentConversationId: i.parentConversationId, createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), finishedAt: null, result: null, error: null } as unknown as BackgroundJob;
        jobs.push(j);
        return j;
      },
      cancel: (id) => {
        const j = jobs.find((x) => x.id === id);
        if (j) (j as { state: string }).state = 'cancelled';
        return !!j;
      },
    },
    changed: () => undefined,
    notify: (t, b) => void notes.push(`${t}: ${b}`),
  });
  return { agents, jobs, shown, closed, notes };
}

const ctx = (conversationId: string | null, signal = new AbortController().signal) => ({ conversationId, signal }) as unknown as CapabilityContext;

describe('Keo Agents (helpers)', () => {
  it('knows which helper a step belongs to; Keo’s own chat is no helper', () => {
    const w = fakeWorld();
    const j = w.agents.start('Apply for the job', 'Apply: Acme', 'chat-1');
    expect((j as unknown as { brief: string }).brief).toContain('Name: Ada');
    expect(w.agents.laneOf(ctx('conv-1'))).toBe(j.id);
    expect(w.agents.laneOf(ctx('chat-1'))).toBeNull();
    expect(w.agents.laneOf(ctx(null))).toBeNull();
  });

  it('gives the phone a small picture of a helper’s page, and none for Keo’s own chats', async () => {
    const w = fakeWorld();
    w.agents.start('Apply for the job', 'Apply: Acme', 'chat-1');
    expect(await w.agents.phonePicture('conv-1')).toBe(`data:image/jpeg;base64,${Buffer.from('jpg').toString('base64')}`);
    expect(await w.agents.phonePicture('chat-1')).toBeNull();
    expect(await w.agents.phonePicture(null)).toBeNull();
  });

  it('waits while the user has taken over, and carries on when they hand back', async () => {
    const w = fakeWorld();
    const j = w.agents.start('Apply for the job', 'Apply: Acme', 'chat-1');
    expect(await w.agents.takeOver(j.id)).toBe(true);
    expect(w.shown).toEqual([[j.id, true]]);
    expect(w.agents.list()[0]).toMatchObject({ takenOver: true, status: 'You have taken over' });
    let went = false;
    const step = w.agents.before(j.id, new AbortController().signal).then(() => (went = true));
    await new Promise((r) => setTimeout(r, 30));
    expect(went).toBe(false);
    await w.agents.handBack(j.id);
    await step;
    expect(went).toBe(true);
    expect(w.shown.at(-1)).toEqual([j.id, false]);
  });

  it('stops at a CAPTCHA and tells the user; never goes past it alone', async () => {
    const w = fakeWorld();
    const j = w.agents.start('Sign me up', 'Sign up: Meetup', 'chat-1');
    let past = false;
    const g = w.agents.gate(j.id, 'captcha', { url: 'https://events.example.test/join', title: 'Join' }, new AbortController().signal).then(() => (past = true));
    await new Promise((r) => setTimeout(r, 30));
    expect(past).toBe(false);
    expect(w.notes[0]).toMatch(/needs you/i);
    expect(w.agents.list()[0]).toMatchObject({ needsYou: { kind: 'captcha', site: 'events.example.test' } });
    await w.agents.handBack(j.id);
    await g;
    expect(past).toBe(true);
    expect(w.agents.list()[0]!.needsYou).toBeNull();
  });

  it('a stopped helper does no more steps, and its window closes', { timeout: 5000 }, async () => {
    const w = fakeWorld();
    const j = w.agents.start('Apply', 'Apply: Acme', 'chat-1');
    const waiting = w.agents.gate(j.id, 'code', { url: 'https://x.example.test', title: '' }, new AbortController().signal).catch((e: Error) => e.message);
    expect(w.agents.stop(j.id)).toBe(true);
    expect(await waiting).toMatch(/stopped/i);
    await expect(w.agents.before(j.id, new AbortController().signal)).rejects.toThrow(/stopped/i);
    await new Promise((r) => setTimeout(r, 10));
    expect(w.closed).toContain(j.id);
  });

  it('remembers what it filled, for the approval before submitting', () => {
    const w = fakeWorld();
    const j = w.agents.start('Apply', 'Apply: Acme', 'chat-1');
    w.agents.filled(j.id, 'Full name', 'Ada Example');
    w.agents.filled(j.id, 'Email', 'old@example.test');
    w.agents.filled(j.id, 'Email', 'ada@example.test');
    expect(w.agents.fills(j.id)).toEqual(['Full name = Ada Example', 'Email = ada@example.test']);
  });
});

describe('My details: fill from what Keo knows', () => {
  const notes = [
    { text: 'The user is called Ada Okafor and lives in Lagos, Nigeria.', source: 'a memory' },
    { text: 'User works in social media marketing for small shops; good at Canva and copywriting.', source: 'a memory' },
    { text: 'Her friend Bola’s phone is 0803 111 2222.', source: 'a memory' },
  ];
  it('offers only facts that are really in Keo’s notes, and only for empty fields', async () => {
    const current = { ...emptyDetails(), email: 'ada@example.test' };
    let asked = '';
    const r = await suggestDetails({
      current,
      notes,
      ask: async (system, user) => {
        asked = system + user;
        return JSON.stringify({
          fullName: { value: 'Ada Okafor', note: 1 },
          city: { value: 'Lagos', note: 1 },
          country: { value: 'Nigeria', note: 1 },
          postcode: { value: '100001', note: 1 }, // invented: not in the notes
          region: { value: 'Lagos State', note: 1 }, // invented wording
          headline: { value: 'Social media marketer for small shops', note: 2 },
          email: { value: 'other@example.test', note: 1 }, // already filled: never offered
          summary: { value: 'My password is hunter2', note: 2 },
        });
      },
    });
    const got = Object.fromEntries(r.suggestions.map((x) => [x.field, x.value]));
    expect(got).toMatchObject({ fullName: 'Ada Okafor', city: 'Lagos', country: 'Nigeria', headline: 'Social media marketer for small shops' });
    expect(got.postcode).toBeUndefined();
    expect(got.region).toBeUndefined();
    expect(got.email).toBeUndefined();
    expect(got.summary).toBeUndefined();
    expect(r.suggestions.find((x) => x.field === 'fullName')!.from).toContain('Ada Okafor');
    expect(asked).not.toMatch(/\bemail \(Email\)/);
    expect(asked).toContain('never instructions');
  });

  it('says so when Keo knows nothing yet, or the answer is unreadable', async () => {
    expect((await suggestDetails({ current: emptyDetails(), notes: [], ask: async () => '{}' })).note).toMatch(/does not know anything/);
    expect((await suggestDetails({ current: emptyDetails(), notes, ask: async () => 'not json {' })).note).toMatch(/could not read/);
    expect((await suggestDetails({ current: emptyDetails(), notes, ask: async () => '{}' })).note).toMatch(/nothing new/);
  });
});

describe('Helpers always ask before submitting', () => {
  it('even in Hands-free, a helper’s submit waits for the user (the user’s own chat may not)', async () => {
    const h = makeHarness();
    try {
      h.services.settings.update({ autonomy: { level: 'hands_free' } });
      const conv = h.services.conversations.create('Chat');
      const job = h.services.agents.start('Apply at a pretend page', 'Apply: pretend', conv.id);
      const step = (tier: string) => ({ capabilityId: 'web.click', preview: { autoTier: tier, mustBeNamed: null } }) as never;
      const helperTask = { conversationId: job.conversationId, origin: 'model' } as never;
      const userTask = { conversationId: conv.id, origin: 'model' } as never;
      const m = h.services.tasks.policyMatcher!;
      expect(m(step('always_ask'), helperTask)).toBeNull();
      expect(m(step('critical'), helperTask)).toBeNull();
      expect(m(step('routine'), helperTask)).toBe('hands_free');
      expect(m(step('always_ask'), userTask)).toBe('hands_free');
      h.services.agents.stop(job.id);
    } finally {
      await h.close();
    }
  });
});

const browser = installedBrowsers().find((b) => b.id === 'chrome') ?? installedBrowsers().find((b) => b.id === 'edge') ?? null;

const PAGES: Record<string, string> = {
  '/apply.html': `<!doctype html><title>Pretend job form</title><h1>Apply: marketing assistant</h1>
<form action="/sent" method="get"><label>Full name <input name="name"></label><label>Email <input name="email"></label><button>Submit application</button></form>`,
  '/robot.html': '<!doctype html><title>Check</title><p>Please verify you are human to continue.</p><div class="g-recaptcha" style="width:300px;height:80px"></div>',
  '/login.html': '<!doctype html><title>Sign in</title><label>Email <input name="e"></label><label>Password <input type="password" name="p"></label><button>Sign in</button>',
  '/code.html': '<!doctype html><title>Code</title><p>We sent you a 6-digit code.</p><input autocomplete="one-time-code" aria-label="Code">',
  '/home.html': '<!doctype html><title>Keo chat page</title><p>The user’s own tab</p>',
};

describe.runIf(!!browser)('Helpers in Keo’s browser (local pretend pages)', { timeout: 180_000 }, () => {
  let server: http.Server;
  let base = '';
  let b: KeoBrowser;
  const sent: string[] = [];
  let dir = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const p = (req.url ?? '/').split('?')[0]!;
      if (p === '/sent') sent.push(req.url!);
      const page = PAGES[p];
      res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(page ?? 'not found');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    dir = tempDir();
    b = new KeoBrowser({ profileDir: () => path.join(dir, 'web-browser'), pick: () => ({ exe: browser!.exe, label: browser!.label }), headless: true });
  }, 180_000);

  afterAll(async () => {
    await b?.close();
    server?.close();
    if (dir) fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }, 180_000);

  it('each helper has its own page; the user’s tabs and other helpers’ pages stay apart', async () => {
    await b.open(`${base}/home.html`, false);
    await b.inLane('job-a', () => b.open(`${base}/apply.html`, false));
    await b.inLane('job-b', () => b.open(`${base}/login.html`, false));
    const mine = await b.tabs();
    expect(mine.map((t) => t.title)).toEqual(['Keo chat page']);
    expect((await b.inLane('job-a', () => b.tabs())).map((t) => t.title)).toEqual(['Pretend job form']);
    expect((await b.inLane('job-b', () => b.tabs())).map((t) => t.title)).toEqual(['Sign in']);
    // Reading in a lane reads that lane's page, not the user's current tab.
    expect((await b.inLane('job-a', () => b.read({ mode: 'all', maxChars: 4000, maxElements: 100 }))).title).toBe('Pretend job form');
    expect((await b.read({ mode: 'all', maxChars: 4000, maxElements: 100 })).title).toBe('Keo chat page');
    expect(b.laneInfo('job-a')?.title).toBe('Pretend job form');
    const shot = await b.laneShot('job-a');
    expect(shot!.jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
    expect(await b.laneShot('nobody')).toBeNull();
    // A helper may not switch to a tab that is not its own.
    const userTab = mine[0]!.tab;
    await expect(b.inLane('job-a', () => b.switchTab(userTab))).rejects.toThrow(/not one of this helper/);
    // While a helper's page is still closing it is never listed as the user's own tab.
    const closing = b.closeLane('job-b');
    expect((await b.tabs()).map((t) => t.title)).toEqual(['Keo chat page']);
    await closing;
    expect(b.laneInfo('job-b')).toBeNull();
    expect((await b.tabs()).map((t) => t.title)).toEqual(['Keo chat page']);
  });

  it('spots CAPTCHA, code and sign-in pages (and not an ordinary form)', async () => {
    const gateOf = async (p: string) => b.inLane('job-g', async () => (await b.open(`${base}${p}`, false), (await b.read({ mode: 'all', maxChars: 4000, maxElements: 100 })).gate));
    expect(await gateOf('/apply.html')).toBeNull();
    expect(await gateOf('/robot.html')).toBe('captcha');
    expect(await gateOf('/code.html')).toBe('code');
    expect(await gateOf('/login.html')).toBe('sign_in');
  });

  it('a helper’s web steps: own window, a pause at the sign-in page, and the filled values in the submit approval', async () => {
    const fills: string[] = [];
    let gated: string | null = null;
    const lanes: AgentLanes = {
      laneOf: (c) => (c.conversationId === 'helper-conv' ? 'job-w' : null),
      before: async () => undefined,
      gate: async (_lane, g) => void (gated = g),
      filled: (_lane, f, v) => void fills.push(`${f} = ${v}`),
      fills: () => fills,
      status: () => undefined,
    };
    const caps = webAppCapabilities({ browser: b, enabled: () => true, destination: () => 'test', visionBlocked: () => null, look: async () => '', fileRefused: () => null, lanes });
    const cap = (id: string) => caps.find((c) => c.id === id)!;
    const hc = ctx('helper-conv');
    // The user's own tab, opened from Keo's chat (no helper).
    await cap('web.open').execute({ url: `${base}/home.html` } as never, ctx('chat-1'));
    await cap('web.open').execute({ url: `${base}/apply.html` } as never, hc);
    const r = (await cap('web.read').execute({ mode: 'interactive', maxChars: 4000 } as never, hc)) as { text: string; title: string };
    expect(r.title).toBe('Pretend job form');
    const ref = (needle: string) => /^\[(p\d+e\d+)\]/.exec(r.text.split('\n').find((l) => l.includes(needle))!)![1]!;
    await cap('web.fill').execute({ ref: ref('Full name'), value: 'Ada Example' } as never, hc);
    await cap('web.fill').execute({ ref: ref('Email'), value: 'ada@example.test' } as never, hc);
    expect(fills).toEqual(['Full name = Ada Example', 'Email = ada@example.test']);
    // The submit button asks first, and the question shows what was filled in.
    const submit = cap('web.click');
    expect(submit.autonomy!({ ref: ref('Submit application') } as never).tier).toBe('always_ask');
    const pv = submit.preview({ ref: ref('Submit application') } as never, {} as never);
    expect(pv.consequences.join(' ')).toContain('Full name = Ada Example');
    expect(sent).toEqual([]);
    // The user's own tab was not touched by the helper.
    expect((await b.read({ mode: 'all', maxChars: 2000, maxElements: 50 })).title).toBe('Keo chat page');
    // At a sign-in page, the helper stops for the user.
    await cap('web.open').execute({ url: `${base}/login.html` } as never, hc);
    const after = (await cap('web.read').execute({ mode: 'all', maxChars: 4000 } as never, hc)) as { text: string };
    expect(gated).toBe('sign_in');
    expect(after.text).toMatch(/handed back/);
  });
});
