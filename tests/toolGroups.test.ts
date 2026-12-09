import { afterEach, describe, expect, it } from 'vitest';
import { chooseGroups, fitToolGroups, groupOf, groupScores, HARD_TOOL_LIMIT, LOAD_TOOLS, TOOL_CAP, type ToolGroup } from '../src/main/agent/toolGroups';
import type { ChatRequest, ChatResult } from '../src/main/providers/types';
import { makeHarness, type Harness } from './helpers';

const reply = (text: string, toolCalls: ChatResult['toolCalls'] = []): ChatResult => ({ text, toolCalls, stopReason: toolCalls.length ? 'tool_use' : 'end', usage: { inputTokens: 1, outputTokens: 1 }, model: 'keo-test-1', native: undefined });
const names = (r: ChatRequest) => (r.tools ?? []).map((t) => t.name);
const base = { pictures: false, documents: false, pencil: false, recent: [] as never[] };

let h: Harness;
afterEach(async () => {
  await h?.close();
});

describe('tool groups', () => {
  it('a long request that mentions everything stays within the tools a service accepts (OpenAI: 128), keeping what it is most about', async () => {
    const reqs: ChatRequest[] = [];
    h = makeHarness({ script: (req) => (reqs.push(req), reply('ok')) });
    h.services.settings.update({ permissions: { desktopControlEnabled: true, observationEnabled: true, fullControl: true } });
    const c = h.services.conversations.create();
    const long = [
      'Build a premium website for Keo: a landing page with 3D motion, smooth transitions and storytelling, made in the builder.',
      'Show Keo Studio: video editing, the timeline, captions, export, graphics and motion; design pictures and images for each section.',
      'Explain that Keo opens apps, clicks and types on the desktop like a person, reads the screen, answers WhatsApp messages and email,',
      'adds calendar events, finds files and documents, does web research, connects to Telegram, Notion, Slack and Drive, and keeps projects.',
      'Ensure excellent performance, responsive design, optimized animations. Inspect the existing Keo branding and project first. '.repeat(3),
    ].join('\n');
    await h.services.agent.send(c.id, long).done;
    const first = reqs[0]!;
    expect(first.tools!.length).toBeLessThanOrEqual(TOOL_CAP + 2);
    const sent = names(first);
    expect(sent.some((n) => n.startsWith('build__') || n.startsWith('create__'))).toBe(true); // the website it is about
    expect(sent).toContain(LOAD_TOOLS); // what was left out can still be loaded
  });

  it('sends only what the request is about: 3D explanations when asked, no WhatsApp for a contact form, no old video pipeline in Studio', () => {
    const groups = (t: string, extra: Partial<typeof base> = {}) => chooseGroups({ ...base, ...extra, texts: [t] });
    expect(groups('make a folder called Notes in Documents').has('explain')).toBe(false);
    expect(groups('explain how a plane takes off').has('explain')).toBe(true);
    expect(groups('show me how to fill in the form on this website').has('explain')).toBe(true);
    const site = groups('Build a portfolio website with a contact form that saves the messages people send');
    expect(site.has('create')).toBe(true);
    expect(site.has('whatsapp')).toBe(false);
    expect(site.has('webapps')).toBe(false);
    // Named, they still come.
    expect(groups('Build a shop website and send the link to Ada on WhatsApp').has('whatsapp')).toBe(true);
    const studio = groups('In my Studio project, add an animated opening title for the video');
    expect(studio.has('studio')).toBe(true);
    expect(studio.has('video')).toBe(false);
    expect(studio.has('pictures')).toBe(false);
    expect(groups('In Studio, use the photos from my trip in the video').has('pictures')).toBe(true);
    // Recently used groups and attached pictures always stay.
    expect(groups('Build a website for my bakery', { recent: ['whatsapp'] as never[] }).has('whatsapp')).toBe(true);
    expect(groups('edit this video in studio', { pictures: true }).has('pictures')).toBe(true);
    expect(groupOf('visual__explain')).toBe('explain');
  });

  it('Studio’s specialist tools come only when the request is about them, always with the everyday ones', () => {
    const groups = (t: string) => chooseGroups({ ...base, texts: [t] });
    expect(groupOf('studio__edit')).toBe('studio');
    expect(groupOf('studio__dna_apply')).toBe('studio_more');
    expect(groupOf('studio__ai_shot')).toBe('studio_more');
    const plain = groups('In my Studio project, cut the silences and add captions');
    expect(plain.has('studio')).toBe(true);
    expect(plain.has('studio_more')).toBe(false);
    const dna = groups('Edit my clip in the style of this reference video');
    expect(dna.has('studio_more')).toBe(true);
    expect(dna.has('studio')).toBe(true);
    expect(groups('make shorts from my podcast video').has('studio_more')).toBe(true);
  });

  it('with Full control on, the older desktop tools the computer tools replace are not sent', async () => {
    const reqs: ChatRequest[] = [];
    h = makeHarness({ script: (req) => (reqs.push(req), reply('ok')) });
    h.services.settings.update({ permissions: { desktopControlEnabled: true, observationEnabled: true, fullControl: true } });
    const c = h.services.conversations.create();
    await h.services.agent.send(c.id, 'open notepad and type hello').done;
    const sent = names(reqs[0]!);
    expect(sent).toContain('computer__do');
    for (const old of ['desktop__click', 'desktop__press_keys', 'desktop__scroll', 'desktop__set_text', 'desktop__launch_app']) expect(sent).not.toContain(old);
    expect(sent).toContain('desktop__list_windows');
  });

  it('leaves out the least-mentioned groups first, never the pinned ones', () => {
    const groups = new Set<ToolGroup>(['core', 'studio', 'email', 'calendar', 'desktop']);
    const size: Record<string, number> = { core: 30, studio: 40, email: 20, calendar: 20, desktop: 30 };
    const scores = groupScores(['edit my video in studio, the timeline and captions; also an email']);
    const left = fitToolGroups(groups, new Set<ToolGroup>(['core', 'desktop']), scores, (g) => size[g]!, 100);
    expect(left).toEqual(['calendar', 'email']);
    expect([...groups].sort()).toEqual(['core', 'desktop', 'studio']);
  });

  it('maps tools to groups (searching and reading pages, finding files are everyday tools)', () => {
    expect(groupOf('desktop__click')).toBe('desktop');
    expect(groupOf('apps__open')).toBe('desktop');
    expect(groupOf('web__search')).toBe('core');
    expect(groupOf('web__fill')).toBe('webapps');
    expect(groupOf('files__search')).toBe('core');
    expect(groupOf('files__peek')).toBe('files');
    expect(groupOf('research__send_whatsapp')).toBe('whatsapp');
    expect(groupOf('memory__propose')).toBe('core');
    expect(groupOf('something_new__x')).toBe('core');
  });

  it('brings in groups from the words of the request, attachments and the pencil', () => {
    const g = (text: string, more = {}) => [...chooseGroups({ ...base, texts: [text], ...more })].sort();
    expect(g('hi there')).toEqual(['core']);
    expect(g('check my email')).toContain('email');
    expect(g('book a meeting with Ana tomorrow at 3')).toContain('calendar');
    expect(g('open notepad and type hello')).toContain('desktop');
    expect(g('send Ana a WhatsApp message')).toContain('whatsapp');
    expect(g('make a presentation about our launch')).toEqual(expect.arrayContaining(['create', 'files']));
    expect(g('compare the best laptops under 1000')).toContain('research');
    expect(g('what is this?', { pictures: true })).toContain('pictures');
    expect(g('explain this', { pencil: true })).toEqual(expect.arrayContaining(['screen', 'desktop']));
    expect(g('yes, do it', { recent: ['email'] })).toContain('email');
  });
});

describe('focused tools in a conversation', () => {
  it('loading big groups during a reply never sends more tools than the service accepts (OpenAI refused 130)', async () => {
    const reqs: ChatRequest[] = [];
    h = makeHarness({
      script: (req, n) => {
        reqs.push(req);
        if (n === 0) return reply('', [{ id: 'l1', name: 'tools__load', input: { groups: ['studio', 'desktop', 'screen', 'video', 'create', 'files', 'pictures', 'webapps', 'research'] } }]);
        return reply('ok');
      },
    });
    h.services.settings.update({ permissions: { desktopControlEnabled: true, observationEnabled: true, fullControl: true } });
    const c = h.services.conversations.create();
    await h.services.agent.send(c.id, 'In my Studio project, redo the opening title and open the app if needed').done;
    for (const r of reqs) expect(r.tools!.length).toBeLessThanOrEqual(HARD_TOOL_LIMIT);
    // The groups it asked for are there (the tools that did not fit still run when called by name).
    expect(names(reqs[1]!).some((x) => x.startsWith('studio__'))).toBe(true);
  });

  it('a simple message gets only the core tools and tools__load; asking for a group loads it for the next step', async () => {
    const seen: string[][] = [];
    h = makeHarness({
      script: (req, n) => {
        seen.push(names(req));
        if (n === 0) return reply('', [{ id: 'l1', name: 'tools__load', input: { groups: ['create'] } }]);
        return reply('ok');
      },
    });
    const c = h.services.conversations.create();
    await h.services.agent.send(c.id, 'hi').done;
    expect(seen[0]).toContain('tools__load');
    expect(seen[0]).not.toContain('create__presentation');
    expect(seen[0]).not.toContain('desktop__click');
    expect(seen[0]).toContain('memory__propose');
    expect(seen[1]).toContain('create__presentation');
    // The model's call to load tools is free (not counted as a step) and never shown as an action.
    const msg = h.services.conversations.recentMessages(c.id, 5).find((m) => m.role === 'assistant')!;
    expect(msg.content).toBe('ok');
  });

  it('a follow-up keeps the group whose tools were just used', async () => {
    let req: ChatRequest | null = null;
    h = makeHarness({
      script: (r, n) => {
        req = r;
        return n === 0 ? reply('', [{ id: 'p1', name: 'project__list', input: {} }]) : reply('ok');
      },
    });
    const c = h.services.conversations.create();
    await h.services.agent.send(c.id, 'show me my projects').done;
    await h.services.agent.send(c.id, 'thanks, now the other one').done;
    expect(names(req!)).toContain('project__list');
  });

  it('“all” sends every tool, as before', async () => {
    let req: ChatRequest | null = null;
    h = makeHarness({ script: (r) => ((req = r), reply('ok')) });
    h.services.settings.update({ agent: { toolSelection: 'all' } });
    const c = h.services.conversations.create();
    await h.services.agent.send(c.id, 'hi').done;
    expect(names(req!)).toContain('project__list');
    expect(names(req!)).toContain('create__presentation');
    expect(names(req!)).not.toContain('tools__load');
    // The group instructions come with their tools.
    expect(req!.system).toContain('WhatsApp and messages');
  });
});

describe('asking for a drawing or painting', () => {
  const base = { texts: [] as string[], pictures: false, documents: false, pencil: false, recent: [] as ToolGroup[] };
  it('brings the drawing tools for drawing words, with or without an attached picture', () => {
    for (const t of ['make a painting of this', 'can you do a drawing of my photo', 'sketch me a cat', 'recreate this picture', 'a portrait of me from this'])
      expect(chooseGroups({ ...base, texts: [t], pictures: true }).has('desktop')).toBe(true);
    expect(chooseGroups({ ...base, texts: ['draw a horse'] }).has('desktop')).toBe(true);
  });
});
