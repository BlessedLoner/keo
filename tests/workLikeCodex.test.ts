import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatSummaries, summaryPrompt, toSummarise } from '../src/main/agent/chatSummary';
import { instructionsSection, projectInstructions } from '../src/main/agent/instructions';
import { workModeAllows } from '../src/main/agent/workMode';
import { planContext } from '../src/main/agent/workPlan';
import { clip, riskyCommand, runCommand } from '../src/main/capabilities/terminal';
import type { ChatResult } from '../src/main/providers/types';
import type { Message } from '../src/shared/domain';
import { makeHarness, tempDir, waitFor, type Harness } from './helpers';

describe('Work mode: only inside a project the user switched it on for', () => {
  const on = { projects: { p1: true, p2: false } };
  it('lets edits, checks, scripts and safe commands run; never installs, deploys or risky commands', () => {
    expect(workModeAllows('files.edit', { projectId: 'p1' }, on)).toBe(true);
    expect(workModeAllows('files.write', { projectId: 'p1' }, on)).toBe(true);
    expect(workModeAllows('files.check', { projectId: 'p1', kind: 'test' }, on)).toBe(true);
    expect(workModeAllows('files.check', { projectId: 'p1', kind: 'install' }, on)).toBe(false);
    expect(workModeAllows('files.run_script', { projectId: 'p1', script: 'build' }, on)).toBe(true);
    expect(workModeAllows('files.run_script', { projectId: 'p1', script: 'deploy:prod' }, on)).toBe(false);
    expect(workModeAllows('terminal.run', { projectId: 'p1', command: 'npx tsc --noEmit' }, on, riskyCommand)).toBe(true);
    expect(workModeAllows('terminal.run', { projectId: 'p1', command: 'del notes.txt' }, on, riskyCommand)).toBe(false);
  });

  it('does nothing for other projects, other tools, or when off', () => {
    expect(workModeAllows('files.edit', { projectId: 'p2' }, on)).toBe(false);
    expect(workModeAllows('files.edit', { projectId: 'p9' }, on)).toBe(false);
    expect(workModeAllows('files.move', { projectId: 'p1' }, on)).toBe(false);
    expect(workModeAllows('email.send', { projectId: 'p1' }, on)).toBe(false);
    expect(workModeAllows('files.edit', { projectId: 'p1' }, undefined)).toBe(false);
  });
});

describe('The project terminal: what always asks', () => {
  it('safe project work goes ahead', () => {
    for (const c of ['npm test', 'npm run build', 'npx tsc --noEmit', 'node scripts/check.js', 'python -m pytest', 'git status', 'git add -A', 'git commit -m "Fix the login form"', 'git switch -c fix-login', 'Get-ChildItem src', 'dir', 'node --enable-source-maps app.js']) expect(riskyCommand(c), c).toBeNull();
  });
  it('deleting, installing, the internet, publishing, the system and places outside the project ask', () => {
    const cases: Array<[string, RegExp]> = [
      ['del notes.txt', /deletes/],
      ['Remove-Item -Recurse build', /deletes/],
      ['git reset --hard HEAD~1', /deletes/],
      ['git push origin main', /deletes|internet/],
      ['npm install left-pad', /installs/],
      ['pip install requests', /installs/],
      ['npx -y create-thing', /installs/],
      ['curl https://example.com', /internet/],
      ['git clone https://x/y', /internet/],
      ['vercel --prod', /publishes/],
      ['npm run deploy', /publishes/],
      ['reg add HKCU\\Software\\X', /Windows/],
      ['Start-Process notepad', /Windows/],
      ['taskkill /IM node.exe', /stops/],
      ['type C:\\Users\\me\\secret.txt', /outside/],
      ['cd ..', /outside/],
      ['Get-Content $env:USERPROFILE\\x', /outside/],
      ['powershell -enc SQBFAFgA', /hides|Windows/],
      ['echo a\necho b', /more than one line/],
    ];
    for (const [c, why] of cases) expect(riskyCommand(c), c).toMatch(why);
  });
  it('long output keeps its start and its end', () => {
    const out = clip(`${'a'.repeat(10_000)}${'b'.repeat(10_000)}`, 1000);
    expect(out.startsWith('aaa')).toBe(true);
    expect(out.endsWith('bbb')).toBe(true);
    expect(out).toContain('characters cut');
  });
  it.runIf(process.platform === 'win32')('runs a command in the project folder and reports its exit code', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'hello.txt'), 'hi from the project');
    const ok = await runCommand(dir, 'Get-Content hello.txt', 60_000, new AbortController().signal);
    expect(ok.exitCode).toBe(0);
    expect(ok.output).toContain('hi from the project');
    const bad = await runCommand(dir, 'node -e "process.exit(3)"', 60_000, new AbortController().signal);
    expect(bad.exitCode).toBe(3);
  }, 60_000);
});

describe('Instructions like CLAUDE.md and AGENTS.md', () => {
  it('reads the project’s instruction files and the user’s own', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'Run npm test after every change.');
    fs.writeFileSync(path.join(dir, 'KEO.md'), '\ufeffUse British English.');
    const files = projectInstructions(dir);
    expect(files.map((f) => f.file)).toEqual(['KEO.md', 'AGENTS.md']);
    const s = instructionsSection('Keep replies short.', { name: 'Shop', files });
    expect(s).toContain("The user's standing instructions");
    expect(s).toContain('Keep replies short.');
    expect(s).toContain('### AGENTS.md\nRun npm test after every change.');
    expect(s).toContain('unless they conflict with Keo');
    expect(instructionsSection('', null)).toBe('');
  });
});

describe('Long chats are summarised, not cut', () => {
  const msg = (n: number, role: 'user' | 'assistant', content: string): Message => ({ id: `m${n}`, conversationId: 'c1', role, content, status: 'complete', createdAt: `2026-12-22T10:${String(n).padStart(2, '0')}:00.000Z`, meta: {} }) as Message;
  it('takes what fell out of view and is not in the notes yet', () => {
    const all = [msg(1, 'user', 'Plan my trip to Accra'), msg(2, 'assistant', 'Sure'), msg(3, 'user', 'Budget is 900 pounds'), msg(4, 'assistant', 'Noted')];
    expect(toSummarise(all, all[2]!.createdAt, null).map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(toSummarise(all, all[3]!.createdAt, { upTo: all[0]!.createdAt, text: 'x' }).map((m) => m.id)).toEqual(['m2', 'm3']);
    const p = summaryPrompt({ upTo: 'x', text: 'Goal: trip to Accra.' }, all.slice(2, 3));
    expect(p).toContain('Earlier notes:\nGoal: trip to Accra.');
    expect(p).toContain('User (2026-12-22 10:03): Budget is 900 pounds');
  });
  it('keeps the notes between restarts', () => {
    const file = path.join(tempDir(), 's.json');
    new ChatSummaries(file).set('c1', { upTo: '2026', text: 'Goal: trip.' });
    expect(new ChatSummaries(file).get('c1')).toEqual({ upTo: '2026', text: 'Goal: trip.' });
  });
});

describe('Work that grows gets a checklist', () => {
  it('after a few rounds without one, Keo is asked to write it and finish', () => {
    expect(planContext(false, undefined, 0)).toBe('');
    expect(planContext(false, undefined, 3)).toContain('This is turning into several steps');
  });
});

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});
let seq = 0;
const reply = (text: string): ChatResult => ({ text, toolCalls: [], stopReason: 'end', usage: { inputTokens: 10, outputTokens: 5 }, model: 'keo-test-1', native: undefined });
const calls = (...cs: Array<[string, unknown]>): ChatResult => ({ text: '', toolCalls: cs.map(([name, input]) => ({ id: `w${++seq}`, name, input })), stopReason: 'tool_use', usage: { inputTokens: 10, outputTokens: 5 }, model: 'keo-test-1', native: undefined });
const lastText = (req: unknown) =>
  ((req as { messages: Array<{ content: Array<{ type: string; text?: string; content?: string }> }> }).messages.at(-1)?.content ?? []).map((b) => b.text ?? b.content ?? '').join(' ');

function project(script: (req: unknown, n: number) => ChatResult, work: boolean) {
  const root = tempDir('keo-proj-');
  fs.writeFileSync(path.join(root, 'app.js'), 'console.log(1)\n');
  h = makeHarness({ script: (req, n) => script(req, n) });
  h.services.settings.update({ projectWorkspaces: { p1: root }, work: { projects: { p1: work } }, agent: { approvalWaitSeconds: 10 } });
  return root;
}

describe('Keo works through a project like Claude Code and Codex', () => {
  it('with Work mode on, an edit runs without a click; with it off, it waits for one', async () => {
    const root = project((_req, n) => (n === 0 ? calls(['files__write', { projectId: 'p1', path: 'notes.md', content: 'Done list\n' }]) : reply('Wrote notes.md.')), true);
    const c = h!.services.conversations.create();
    await h!.services.agent.send(c.id, 'write a notes file').done;
    expect(fs.readFileSync(path.join(root, 'notes.md'), 'utf8')).toBe('Done list\n');
    await h!.close();

    const root2 = project((_req, n) => (n === 0 ? calls(['files__write', { projectId: 'p1', path: 'notes.md', content: 'x' }]) : reply('Asked you to approve it.')), false);
    const c2 = h!.services.conversations.create();
    void h!.services.agent.send(c2.id, 'write a notes file');
    await waitFor(() => h!.services.tasks.list(10).some((t) => t.steps.some((s) => s.state === 'awaiting_authorization')));
    expect(fs.existsSync(path.join(root2, 'notes.md'))).toBe(false);
    for (const t of h!.services.tasks.list(10)) h!.services.tasks.cancel(t.id);
  }, 30_000);

  it('a risky command asks even in Work mode', async () => {
    project((_req, n) => (n === 0 ? calls(['terminal__run', { projectId: 'p1', command: 'del app.js' }]) : reply('Waiting for you.')), true);
    const c = h!.services.conversations.create();
    void h!.services.agent.send(c.id, 'delete app.js');
    await waitFor(() => h!.services.tasks.list(10).some((t) => t.steps.some((s) => s.capabilityId === 'terminal.run' && s.state === 'awaiting_authorization')));
    for (const t of h!.services.tasks.list(10)) h!.services.tasks.cancel(t.id);
  }, 30_000);

  it.runIf(process.platform === 'win32')('a change is proven with a check before Keo says it is done', async () => {
    const seen: string[] = [];
    const root = project((req, n) => {
      seen.push(lastText(req));
      if (n === 0) return calls(['files__write', { projectId: 'p1', path: 'two.js', content: 'console.log(2)\n' }]);
      if (n === 1) return reply('Changed it.');
      if (n === 2) return calls(['terminal__run', { projectId: 'p1', command: 'node two.js' }]);
      return reply('Changed it, and running it prints 2.');
    }, true);
    const c = h!.services.conversations.create();
    const m = await h!.services.agent.send(c.id, 'make two.js that prints 2').done;
    expect(seen.some((t) => t.includes('have not proven the change'))).toBe(true);
    expect(m.content).toContain('prints 2');
    expect(m.content).not.toContain('not proven by a check');
    expect(fs.readFileSync(path.join(root, 'two.js'), 'utf8')).toBe('console.log(2)\n');
  }, 60_000);

  it('reading tools asked for together all run, and their results come back in order', async () => {
    const root = project((_req, n) => (n === 0 ? calls(['files__read', { projectId: 'p1', path: 'app.js' }], ['files__read', { projectId: 'p1', path: 'b.js' }]) : reply('Read both.')), false);
    fs.writeFileSync(path.join(root, 'b.js'), 'console.log("b")\n');
    const c = h!.services.conversations.create();
    const m = await h!.services.agent.send(c.id, 'read app.js and b.js').done;
    const tools = m.meta.tools ?? [];
    expect(tools.map((t) => t.outcome)).toEqual(['executed', 'executed']);
  }, 30_000);
});
