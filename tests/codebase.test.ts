import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProgressTracker, targetOf, type RoundAction } from '../src/main/agent/progress';
import { tidyReply } from '../src/main/agent/tidyReply';
import { chooseGroups } from '../src/main/agent/toolGroups';
import { codeFolderProblem, fileCapabilities, runCheck } from '../src/main/capabilities/files';
import { applyEdits, checkCommands, CodeNotes, outline, parseProblems, projectMap, readSection, searchCode } from '../src/main/projects/codebase';
import { hashText } from '../src/main/projects/workspace';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'keo-code-'));
const write = (root: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};

/** A small but real-looking project: an Electron app with a server, React UI and a Python tool. */
function project(): string {
  const root = tmp();
  write(root, 'package.json', JSON.stringify({ name: 'shop-app', description: 'A shop with a desktop app', main: 'electron/main.ts', scripts: { dev: 'vite', server: 'tsx server/server.ts', test: 'vitest run' }, dependencies: { react: '1', electron: '1', express: '1' }, devDependencies: { typescript: '5', vitest: '1' } }));
  write(root, 'README.md', '# Shop app\n\nSell cakes online, with a desktop app for the shop owner.\n');
  write(root, 'tsconfig.json', '{ "compilerOptions": { "strict": true } }');
  write(root, 'electron/main.ts', "import { app } from 'electron';\nimport { openDb } from './database';\n\nexport function createWindow() {\n  return 1;\n}\n\nclass Tray {\n  show() {\n    return true;\n  }\n}\n");
  write(root, 'electron/database.ts', "import { app } from 'electron';\nexport const openDb = (name: string) => app.getPath('userData') + name;\nexport interface Row { id: number }\n");
  write(root, 'server/server.ts', "import express from 'express';\nimport { openDb } from '../electron/database';\nconst server = express();\nserver.get('/api', (_req, res) => res.send(openDb('x')));\n");
  write(root, 'src/App.tsx', `import React from 'react';\nimport { Cart } from './components/Cart';\n\nexport default function App() {\n${Array.from({ length: 3000 }, (_, i) => `  const v${i} = ${i}; // line of the big component`).join('\n')}\n  return <Cart />;\n}\n\nexport const Header = () => <h1>Shop</h1>;\n`);
  write(root, 'src/components/Cart.tsx', "export function Cart() {\n  return null;\n}\nexport const CartButton = React.memo(() => null);\n");
  write(root, 'tools/report.py', 'import os\n\nclass Report:\n    def build(self):\n        return 1\n\ndef main():\n    pass\n');
  write(root, '.env', 'SECRET_KEY=sk-abcdefghijklmnopqrstuvwxyz');
  write(root, 'node_modules/react/index.js', 'module.exports = {}');
  write(root, 'dist/bundle.js', 'x');
  return root;
}

describe('Reading a file completely, section by section', () => {
  it('reads a long file to its very last line, every line numbered once, in order', () => {
    const text = Array.from({ length: 5000 }, (_, i) => `line ${i + 1} ${'x'.repeat(i % 90)}`).join('\n');
    const seen: number[] = [];
    let start: number | null = 1;
    let sections = 0;
    while (start !== null) {
      const s = readSection(text, start);
      expect(s.text.length).toBeLessThanOrEqual(14_100);
      for (const l of s.text.split('\n')) seen.push(Number(l.split('\t')[0]));
      expect(s.totalLines).toBe(5000);
      start = s.nextLine;
      sections++;
    }
    expect(sections).toBeGreaterThan(5);
    expect(seen).toEqual(Array.from({ length: 5000 }, (_, i) => i + 1));
  });

  it('reads just the lines asked for, and cuts a minified line instead of failing', () => {
    const s = readSection('a\nb\nc\nd\ne\n', 2, 3);
    expect(s.text).toBe('2\tb\n3\tc');
    expect(s.nextLine).toBe(4);
    const long = readSection(`x${'y'.repeat(50_000)}\nnext`, 1);
    expect(long.longLineCut).toBe(true);
    expect(long.text).toMatch(/line cut: 50,001 characters/);
    expect(long.nextLine).toBe(2);
  });
});

describe('Outlines and the project map', () => {
  it('outlines TypeScript, React and Python files with line numbers and local imports', () => {
    const ts = outline('main.ts', "import { openDb } from './database';\nexport function createWindow() {}\nclass Tray {\n  show() {\n  }\n  private async load(id: string): Promise<void> {\n  }\n}\nexport const handler = async (e) => {};\nexport type Id = string;\n");
    expect(ts.imports).toEqual(['./database']);
    expect(ts.symbols.map((s) => `${s.line} ${s.kind} ${s.name}`)).toEqual(['2 function createWindow', '3 class Tray', '4 method show', '6 method load', '9 function handler', '10 type Id']);
    const py = outline('r.py', 'import os\nclass Report:\n    def build(self):\n        pass\ndef main():\n    pass\n');
    expect(py.symbols.map((s) => `${s.line} ${s.kind} ${s.name}`)).toEqual(['2 class Report', '3 method build', '5 function main']);
  });

  it('maps a whole project: what it is, frameworks, scripts, starting points, folders and outlines — never dependencies, build output or secrets', () => {
    const root = project();
    const m = projectMap(root);
    expect(m.map).toMatch(/Project "shop-app": A shop with a desktop app/);
    expect(m.map).toMatch(/README starts: # Shop app Sell cakes online/);
    expect(m.map).toMatch(/Frameworks and tools: .*React.*Electron.*Express/);
    expect(m.map).toMatch(/Scripts \(npm run …\): dev: vite \| server: tsx server\/server.ts/);
    expect(m.map).toMatch(/Starting points: electron\/main.ts.*server\/server.ts/);
    expect(m.map).toMatch(/src\/App.tsx \(3,008 lines\) imports \.\/components\/Cart\n\s+L4 function App/);
    expect(m.map).toMatch(/L3008 function Header/);
    expect(m.map).toMatch(/tools\/report.py[\s\S]*L3 class Report[\s\S]*L4 method build/);
    expect(m.map).toMatch(/has a \.env file/);
    expect(m.map).not.toMatch(/node_modules|dist\/bundle|SECRET_KEY/);
    expect(m.complete).toBe(true);
  });

  it('a project too big for one map names what it left out and how to zoom in', () => {
    const root = tmp();
    for (let i = 0; i < 400; i++) write(root, `src/mod${i % 8}/file${i}.ts`, Array.from({ length: 30 }, (_, k) => `export function fn${i}_${k}() {}`).join('\n'));
    const m = projectMap(root);
    expect(m.complete).toBe(false);
    expect(m.map.length).toBeLessThan(19_000);
    expect(m.map).toMatch(/call this again with dir set to one of: src\/mod/);
    const zoom = projectMap(root, { dir: 'src/mod3' });
    expect(zoom.files).toBe(50);
    expect(zoom.map).toMatch(/L1 function fn\d+_0/);
  });
});

describe('Search inside the code', () => {
  it('finds definitions and uses with line numbers and the lines around them, in the files asked for', () => {
    const root = project();
    const r = searchCode(root, { query: 'openDb' });
    expect(r.filesMatched).toBe(3);
    expect(r.results).toMatch(/electron\/database.ts \(1 match\)\n 1\timport[^\n]*\n>2\texport const openDb/);
    expect(r.results).toMatch(/server\/server.ts \(2 matches\)/);
    expect(r.results).not.toMatch(/SECRET|node_modules/);
    const onlyServer = searchCode(root, { query: 'openDb', files: 'server/**' });
    expect(onlyServer.filesMatched).toBe(1);
    const re = searchCode(root, { query: 'getPath\\(["\']userData', regex: true, files: '*.ts' });
    expect(re.matches).toBe(1);
    expect(() => searchCode(root, { query: '(', regex: true })).toThrow(/not valid/);
  });
});

describe('Exact edits', () => {
  it('changes only the lines asked for, keeps Windows line endings, and says clearly when a find does not fit', () => {
    const crlf = 'a\r\nb\r\nc\r\nb\r\n';
    expect(applyEdits(crlf, [{ find: 'a\nb', replace: 'A\nB' }]).text).toBe('A\r\nB\r\nc\r\nb\r\n');
    expect(() => applyEdits(crlf, [{ find: 'b', replace: 'x' }])).toThrow(/appears 2 times/);
    expect(applyEdits(crlf, [{ find: 'b', replace: 'x', all: true }])).toEqual({ text: 'a\r\nx\r\nc\r\nx\r\n', replaced: 2 });
    expect(() => applyEdits('const total = 1;\n', [{ find: 'const total = 2;', replace: '' }])).toThrow(/not in the file/);
    // Lines copied with their numbers still match.
    expect(applyEdits('one\ntwo\n', [{ find: '1\tone\n2\ttwo', replace: 'ONE\nTWO' }]).text).toBe('ONE\nTWO\n');
    // "$&" in the new text is kept as written.
    expect(applyEdits('x', [{ find: 'x', replace: 'price $& more' }]).text).toBe('price $& more');
  });
});

describe('Notes that stay between turns', () => {
  it('adds, updates and removes notes, never twice the same, and shows findings first', () => {
    const notes = new CodeNotes(tmp());
    notes.update('p1', { add: [{ kind: 'about', text: 'Electron app with an Express server' }, { kind: 'finding', text: 'Server imports electron app', file: 'server/server.ts', line: 2 }] });
    notes.update('p1', { add: [{ kind: 'finding', text: 'Server imports electron app', file: 'server/server.ts', line: 2 }] });
    expect(notes.list('p1')).toHaveLength(2);
    notes.update('p1', { update: [{ id: 2, kind: 'fixed' }] });
    expect(notes.render('p1')).toBe('- #1 about: Electron app with an Express server\n- #2 fixed server/server.ts:2: Server imports electron app');
    notes.update('p1', { remove: [1] });
    expect(notes.list('p1').map((n) => n.id)).toEqual([2]);
    expect(notes.render('other')).toBeNull();
  });
});

describe('Real checks', () => {
  it('uses the project’s own script, else the tool it has installed', () => {
    const root = project();
    expect(checkCommands(root, 'test')[0]).toMatchObject({ npmScript: 'test', args: ['run', 'test'] });
    expect(checkCommands(root, 'typecheck')).toEqual([]);
    write(root, 'node_modules/typescript/bin/tsc', '');
    write(root, 'tsconfig.node.json', '{}');
    write(root, 'tsconfig.json', '{ "files": [], "references": [{ "path": "./tsconfig.node.json" }] }');
    const tc = checkCommands(root, 'typecheck', 'node');
    expect(tc.map((c) => c.label)).toEqual(['tsc --noEmit -p tsconfig.node.json']);
    expect(checkCommands(root, 'install')[0]!.label).toMatch(/npm install/);
  });

  it('turns TypeScript, ESLint and Python output into file:line problems', () => {
    const root = 'C:\\proj';
    const out = [
      "src/App.tsx(12,5): error TS2304: Cannot find name 'foo'.",
      'C:\\proj\\server\\server.ts',
      "   4:10  error  'x' is assigned a value but never used  no-unused-vars",
      '  File "C:\\proj\\tools\\report.py", line 7',
      'src/util.ts:3:1 - error TS1005: \';\' expected.',
    ].join('\n');
    expect(parseProblems(out, root)).toEqual([
      { file: 'src/App.tsx', line: 12, column: 5, severity: 'error', message: "TS2304: Cannot find name 'foo'." },
      { file: 'server/server.ts', line: 4, column: 10, severity: 'error', message: "'x' is assigned a value but never used (no-unused-vars)" },
      { file: 'tools/report.py', line: 7, severity: 'error', message: 'Python error (see the output)' },
      { file: 'src/util.ts', line: 3, column: 1, severity: 'error', message: "TS1005: ';' expected." },
    ]);
  });

  it('runs a check program in the project folder and gives its exit code and output', async () => {
    const root = project();
    const r = await runCheck(root, { kind: 'typecheck', label: 'node check', program: process.execPath, args: ['-e', "console.log('src/a.ts(1,1): error TS1: bad'); process.exit(2)"] }, 30_000, new AbortController().signal);
    expect(r.exitCode).toBe(2);
    expect(parseProblems(r.output, root)[0]).toMatchObject({ file: 'src/a.ts', line: 1 });
  });
});

describe('The code tools, as Keo calls them', () => {
  const setup = () => {
    const root = project();
    const caps = fileCapabilities({ activeProviderDestination: () => 'the AI', findUserQuote: () => null, codeNotes: new CodeNotes(tmp()) } as never);
    const ctx = { settings: { projectWorkspaces: { p1: root } }, signal: new AbortController().signal, conversationId: 'c1' } as never;
    const run = async (id: string, input: unknown) => {
      const cap = caps.find((c) => c.id === id)!;
      const parsed = cap.input.parse(input);
      const out = await cap.execute(parsed as never, ctx);
      expect(cap.output.safeParse(out).success).toBe(true);
      return out as Record<string, unknown>;
    };
    return { root, caps, ctx, run };
  };

  it('files__read reads App.tsx (≈100 KB) to its end through nextLine, each section small enough for one tool result', async () => {
    const { run } = setup();
    let start: number | null = 1;
    let last = 0;
    let parts = 0;
    while (start !== null) {
      const r = await run('files.read', { projectId: 'p1', path: 'src/App.tsx', startLine: start });
      expect(JSON.stringify(r).length).toBeLessThan(20_000);
      last = r.endLine as number;
      start = r.nextLine as number | null;
      parts++;
    }
    expect(last).toBe(3008);
    expect(parts).toBeGreaterThan(5);
    await expect(run('files.read', { projectId: 'p1', path: '.env' })).rejects.toThrow(/secrets/);
    await expect(run('files.read', { projectId: 'p1', path: 'src' })).rejects.toThrow(/folder/);
  });

  it('files__map, files__search_code and files__notes work through the tool contracts', async () => {
    const { run } = setup();
    expect(String((await run('files.map', { projectId: 'p1' })).map)).toMatch(/shop-app/);
    expect((await run('files.search_code', { projectId: 'p1', query: 'createWindow' })).matches).toBe(1);
    const n = await run('files.notes', { projectId: 'p1', add: [{ kind: 'finding', text: 'The server needs Electron to start', file: 'server/server.ts', line: 2 }] });
    expect((n.notes as unknown[]).length).toBe(1);
  });

  it('files__edit asks first with a diff, refuses a stale or ambiguous edit before asking, and writes only the change', async () => {
    const { root, caps, ctx } = setup();
    const edit = caps.find((c) => c.id === 'files.edit')!;
    const file = path.join(root, 'electron/database.ts');
    const hash = hashText(fs.readFileSync(file, 'utf8'));
    const input = { projectId: 'p1', path: 'electron/database.ts', expectedHash: hash, edits: [{ find: "app.getPath('userData')", replace: 'process.cwd()' }] };
    expect(edit.approval).toBe('always');
    expect(edit.precheck!(input as never, (ctx as { settings: never }).settings)).toBeNull();
    expect(edit.preview(input as never, (ctx as { settings: never }).settings).consequences.join('\n')).toMatch(/\+ export const openDb = \(name: string\) => process.cwd\(\) \+ name;/);
    expect(edit.precheck!({ ...input, expectedHash: '0000000000000000' } as never, (ctx as { settings: never }).settings)).toMatch(/changed since you read it/);
    expect(edit.precheck!({ ...input, edits: [{ find: 'nothing like this', replace: '' }] } as never, (ctx as { settings: never }).settings)).toMatch(/not in the file/);
    await edit.execute(input as never, ctx);
    expect(fs.readFileSync(file, 'utf8')).toBe("import { app } from 'electron';\nexport const openDb = (name: string) => process.cwd() + name;\nexport interface Row { id: number }\n");
  });

  it('files__check and files__open_project always ask, and refuse what cannot work', () => {
    const { caps, ctx } = setup();
    const check = caps.find((c) => c.id === 'files.check')!;
    expect(check.approval).toBe('always');
    expect(check.precheck!({ projectId: 'p1', kind: 'typecheck' } as never, (ctx as { settings: never }).settings)).toMatch(/dependencies are not installed/);
    const open = caps.find((c) => c.id === 'files.open_project')!;
    expect(open.approval).toBe('always');
    expect(codeFolderProblem(os.homedir())).toMatch(/whole user folder/);
    expect(codeFolderProblem('C:\\')).toMatch(/whole drive/);
    expect(codeFolderProblem(path.join(os.tmpdir(), 'no-such-folder-keo'))).toMatch(/no folder/);
    expect(codeFolderProblem(tmp())).toBeNull();
  });
});

describe('Working on code without giving up', () => {
  const read = (target: string): RoundAction => ({ capabilityId: 'files.read', outcome: 'executed', readOnly: true, verified: false, target, errorCode: null });

  it('reading new files and new sections is progress: a 40-round review never stalls; re-reading the same section does', () => {
    const t = new ProgressTracker({ stallRounds: 4 });
    for (let k = 0; k < 40; k++) expect(t.round(0, [read(targetOf({ path: 'src/App.tsx', startLine: 1 + k * 300 })!)]).kind).toBe('ok');
    const kinds = Array.from({ length: 4 }, () => t.round(0, [read(targetOf({ path: 'src/App.tsx', startLine: 1 })!)]).kind);
    expect(kinds).toEqual(['ok', 'ok', 'ok', 'reflect']);
    expect(targetOf({ projectId: 'p1', query: 'openDb' })).toBe('p1#openDb');
  });

  it('a project chat with a folder always has the code tools; code words bring them too', () => {
    expect(chooseGroups({ texts: ['hello'], pictures: false, documents: false, pencil: false, recent: [], codeProject: true }).has('files')).toBe(true);
    for (const text of ['find the bugs in my app', 'refactor the login component', 'why does tsc fail', 'look at server.ts']) {
      expect(chooseGroups({ texts: [text], pictures: false, documents: false, pencil: false, recent: [] }).has('files')).toBe(true);
    }
  });

  it('the final reply is the answer; progress lines from along the way are kept apart', () => {
    const p1 = 'The publish keeps failing. I will trim the fonts and try again.';
    const answer = `I couldn't publish the site yet.\n\n${'Details of what was changed and what failed. '.repeat(5)}`;
    const text = `${p1}\n\n${answer}`;
    expect(tidyReply(text, [0, p1.length])).toEqual({ answer: answer.trim(), narration: p1 });
    // One round, or a short closing line after the real answer: nothing moves.
    expect(tidyReply(answer, [0]).narration).toBeNull();
    const short = `${answer}\n\nDone.`;
    expect(tidyReply(short, [0, answer.length]).narration).toBeNull();
    // The real answer, then a closing paragraph after a last step: the answer is kept with its closing line.
    const big = `## What this project is\n\n${'It does many things. '.repeat(60)}`;
    const closing = 'The plan is updated: automated validation is marked failed, not complete. The findings are supported by reading the code; the typecheck could not confirm them.';
    const all = `${p1}\n\n${big}\n\n${closing}`;
    const t = tidyReply(all, [0, p1.length, p1.length + 2 + big.length]);
    expect(t.narration).toBe(p1);
    expect(t.answer.startsWith('## What this project is')).toBe(true);
    expect(t.answer.endsWith(closing)).toBe(true);
  });
});

describe('Focused review', () => {
  it('splits a long file into overlapping parts that cover every line', async () => {
    const { reviewParts } = await import('../src/main/projects/codebase');
    const text = Array.from({ length: 2500 }, (_, i) => `const a${i} = ${i};`).join('\n');
    const parts = reviewParts(text);
    expect(parts[0]!.from).toBe(1);
    expect(parts.at(-1)!.to).toBe(2500);
    for (let k = 1; k < parts.length; k++) expect(parts[k]!.from).toBeLessThanOrEqual(parts[k - 1]!.to);
  });

  it('keeps only findings that quote a real line, fixing a line number that is a little off, and drops invented ones', async () => {
    const { checkFindings, parseReview } = await import('../src/main/projects/codebase');
    const text = "function inside(root, full) {\n  const realRoot = root;\n  if (full !== realRoot && !full.startsWith(realRoot)) throw new Error('outside');\n  return full;\n}\n";
    const raw = parseReview('```json\n{"summary":"Path check","findings":[' +
      '{"line":3,"severity":"high","title":"Prefix check without separator","evidence":"if (full !== realRoot && !full.startsWith(realRoot)) throw new Error(\'outside\');","why":"C:/proj2 passes for C:/proj","fix":"add path.sep"},' +
      '{"line":1,"severity":"medium","title":"Off by one","evidence":"return full;","why":"x","fix":"y"},' +
      '{"line":2,"severity":"low","title":"Invented","evidence":"const secret = process.env.KEY;","why":"x","fix":"y"}]}\n```');
    expect(raw.summary).toBe('Path check');
    const r = checkFindings('src/ws.ts', text, raw.findings, { from: 1, to: 5 });
    expect(r.dropped).toBe(1);
    expect(r.kept.map((f) => [f.line, f.title])).toEqual([[3, 'Prefix check without separator'], [4, 'Off by one']]);
  });

  it('files__review reviews each file, checks the findings and saves them to the notes', async () => {
    const root = project();
    const notes = new CodeNotes(tmp());
    const seen: string[] = [];
    const reviewCode = async (_system: string, user: string) => {
      seen.push(user);
      if (user.includes('File electron/database.ts')) return JSON.stringify({ summary: 'Opens the database', findings: [{ line: 2, severity: 'high', title: 'Needs Electron', evidence: "export const openDb = (name: string) => app.getPath('userData') + name;", why: 'The server runs without Electron', fix: 'Pass the folder in' }, { line: 9, severity: 'low', title: 'Made up', evidence: 'nothing like this', why: '', fix: '' }] });
      return '{"summary":"Fine","findings":[]}';
    };
    const caps = fileCapabilities({ activeProviderDestination: () => 'the AI', findUserQuote: () => null, codeNotes: notes, reviewCode } as never);
    const ctx = { settings: { projectWorkspaces: { p1: root } }, signal: new AbortController().signal, conversationId: 'c1' } as never;
    const cap = caps.find((c) => c.id === 'files.review')!;
    const out = (await cap.execute(cap.input.parse({ projectId: 'p1', dir: 'electron' }) as never, ctx)) as { reviewed: Array<{ path: string }>; findings: Array<{ file: string; line: number }>; dropped: number; remaining: string[] };
    expect(cap.output.safeParse(out).success).toBe(true);
    expect(out.reviewed.map((r) => r.path).sort()).toEqual(['electron/database.ts', 'electron/main.ts']);
    expect(out.findings).toEqual([expect.objectContaining({ file: 'electron/database.ts', line: 2, severity: 'high' })]);
    expect(out.dropped).toBe(1);
    expect(notes.render('p1')).toMatch(/finding electron\/database.ts:2: \[high, from review — confirm\] Needs Electron/);
    // The reviewer saw the numbered lines and what the imported file contains.
    const req = seen.find((s) => s.includes('File electron/main.ts'))!;
    expect(req).toMatch(/2\timport \{ openDb \} from '\.\/database';/);
    expect(req).toMatch(/electron\/database.ts:\n\s+L2 function openDb/);
  });

  it('a review the AI service refused is a failure, not "no bugs"; one bug seen twice is one finding', async () => {
    const root = project();
    const mk = (reviewCode: unknown) => fileCapabilities({ activeProviderDestination: () => 'the AI', findUserQuote: () => null, codeNotes: new CodeNotes(tmp()), reviewCode } as never).find((c) => c.id === 'files.review')!;
    const ctx = { settings: { projectWorkspaces: { p1: root } }, signal: new AbortController().signal, conversationId: 'c1' } as never;
    const refused = mk(async () => {
      throw new Error('Your Keo AI allowance is used up for now.');
    });
    await expect(refused.execute(refused.input.parse({ projectId: 'p1', paths: ['electron/database.ts'] }) as never, ctx)).rejects.toThrow(/could not run: Your Keo AI allowance/);
    const ev = "export const openDb = (name: string) => app.getPath('userData') + name;";
    const twice = mk(async () => JSON.stringify({ summary: 's', findings: [{ line: 2, severity: 'low', title: 'A', evidence: ev, why: 'x', fix: 'y' }, { line: 2, severity: 'high', title: 'The same, in other words', evidence: ev, why: 'x', fix: 'y' }] }));
    const out = (await twice.execute(twice.input.parse({ projectId: 'p1', paths: ['electron/database.ts'] }) as never, ctx)) as { findings: Array<{ severity: string }> };
    expect(out.findings.map((f) => f.severity)).toEqual(['high']);
  });
});

describe('Restructuring and Git history', () => {
  const ctxFor = (root: string) => ({ settings: { projectWorkspaces: { p1: root } }, signal: new AbortController().signal, conversationId: 'c1' }) as never;
  const caps = () => fileCapabilities({ activeProviderDestination: () => 'the AI', findUserQuote: () => null } as never);

  it('files__move renames and deletes with approval; a delete goes to the backups and nothing is overwritten', async () => {
    const root = project();
    const cap = caps().find((c) => c.id === 'files.move')!;
    expect(cap.approval).toBe('always');
    const input = cap.input.parse({ projectId: 'p1', moves: [{ from: 'electron/database.ts', to: 'electron/db/database.ts' }], remove: ['tools'] });
    expect(cap.precheck!(input as never, { projectWorkspaces: { p1: root } } as never)).toBeNull();
    const pv = cap.preview!(input as never, { projectWorkspaces: { p1: root } } as never);
    expect(pv.consequences).toEqual(['electron/database.ts → electron/db/database.ts', 'Delete tools (kept in .keo-backups, can be brought back)']);
    const out = (await cap.execute(input as never, ctxFor(root))) as { removed: Array<{ backup: string }> };
    expect(fs.existsSync(path.join(root, 'electron/db/database.ts'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'tools'))).toBe(false);
    expect(fs.readFileSync(path.join(root, out.removed[0]!.backup, 'report.py'), 'utf8')).toMatch(/class Report/);
    expect((await cap.verify!(input as never, out as never, ctxFor(root))).verified).toBe(true);
    // Never overwrites, never leaves the folder, never deletes the backups.
    expect(cap.precheck!(cap.input.parse({ projectId: 'p1', moves: [{ from: 'electron/main.ts', to: 'server/server.ts' }] }) as never, { projectWorkspaces: { p1: root } } as never)).toMatch(/already exists/);
    expect(cap.precheck!(cap.input.parse({ projectId: 'p1', remove: ['../outside.txt'] }) as never, { projectWorkspaces: { p1: root } } as never)).toMatch(/relative to the project folder/);
    await expect(cap.execute(cap.input.parse({ projectId: 'p1', remove: ['.keo-backups'] }) as never, ctxFor(root))).rejects.toThrow(/own backups/);
  });

  it('git arguments switch off what a repository could use to run programs, and refuse option-like refs', async () => {
    const { gitArgs } = await import('../src/main/projects/codebase');
    const a = gitArgs({ action: 'diff', path: '-x', ref: 'HEAD~2' });
    expect(a).toEqual(expect.arrayContaining(['--no-pager', 'core.fsmonitor=false', 'diff.external=', '--no-ext-diff', '--no-textconv']));
    expect(a.slice(-2)).toEqual(['--', '-x']);
    expect(() => gitArgs({ action: 'log', ref: '--output=/tmp/x' })).toThrow(/not a commit/);
    expect(gitArgs({ action: 'blame', path: 'a.ts', startLine: 10 })).toEqual(expect.arrayContaining(['-L', '10,89', '--', 'a.ts']));
  });

  it('files__git reads a real repository: status, log and diff, and says plainly when there is no history', async () => {
    const root = project();
    const cap = caps().find((c) => c.id === 'files.git')!;
    expect(cap.approval).toBe('never');
    const run = async (i: object) => (await cap.execute(cap.input.parse({ projectId: 'p1', ...i }) as never, ctxFor(root))) as { output: string };
    await expect(run({ action: 'status' })).rejects.toThrow(/not a Git repository/);
    const { execFileSync } = await import('node:child_process');
    const g = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], { cwd: root });
    g('init', '-q');
    g('add', 'electron', 'server');
    g('commit', '-q', '-m', 'First version of the shop');
    fs.appendFileSync(path.join(root, 'server/server.ts'), "server.listen(3000);\n");
    expect((await run({ action: 'log' })).output).toMatch(/Test: First version of the shop/);
    expect((await run({ action: 'status' })).output).toMatch(/ M server\/server\.ts/);
    expect((await run({ action: 'diff' })).output).toMatch(/\+server\.listen\(3000\);/);
    await expect(run({ action: 'show', ref: '--help' })).rejects.toThrow(/not a commit/);
  }, 60_000);

  it('files__change makes a whole change with one approval, and changes nothing if any file fails', async () => {
    const root = project();
    const cap = caps().find((c) => c.id === 'files.change')!;
    expect(cap.approval).toBe('always');
    const s = { projectWorkspaces: { p1: root } } as never;
    const srv = fs.readFileSync(path.join(root, 'server/server.ts'), 'utf8');
    const db = fs.readFileSync(path.join(root, 'electron/database.ts'), 'utf8');
    const input = cap.input.parse({
      projectId: 'p1',
      summary: 'Add a health check',
      files: [
        { path: 'server/server.ts', expectedHash: hashText(srv), edits: [{ find: "const server = express();", replace: "const server = express();\nserver.get('/health', (_q, r) => r.send('ok'));" }] },
        { path: 'server/health.md', content: '# Health\n' },
      ],
    });
    expect(cap.precheck!(input as never, s)).toBeNull();
    const pv = cap.preview!(input as never, s);
    expect(pv.summary).toBe('Add a health check (2 files)');
    expect(pv.consequences.join('\n')).toMatch(/── Edit server\/server.ts[\s\S]*health[\s\S]*── New file server\/health.md/);
    const out = await cap.execute(input as never, ctxFor(root));
    expect((await cap.verify!(input as never, out as never, ctxFor(root))).verified).toBe(true);
    expect(fs.readFileSync(path.join(root, 'server/server.ts'), 'utf8')).toMatch(/\/health/);
    // A stale hash on the second file: the first is not changed either.
    const bad = cap.input.parse({ projectId: 'p1', summary: 'x', files: [{ path: 'electron/database.ts', expectedHash: hashText(db), content: 'changed' }, { path: 'server/server.ts', expectedHash: hashText(srv), content: 'old hash' }] });
    expect(cap.precheck!(bad as never, s)).toMatch(/server\/server.ts changed since you read it/);
    await expect(cap.execute(bad as never, ctxFor(root))).rejects.toThrow(/changed since/);
    expect(fs.readFileSync(path.join(root, 'electron/database.ts'), 'utf8')).toBe(db);
    expect(() => cap.input.parse({ projectId: 'p1', summary: 'x', files: [{ path: 'a.ts' }] })).toThrow(/either edits or content/);
  });

  it('files__change puts back the files already written when a later write fails', async () => {
    const root = project();
    const cap = caps().find((c) => c.id === 'files.change')!;
    const db = fs.readFileSync(path.join(root, 'electron/database.ts'), 'utf8');
    // The second path goes "inside" a file, so it can only fail when it is written.
    const input = cap.input.parse({ projectId: 'p1', summary: 'x', files: [{ path: 'electron/database.ts', expectedHash: hashText(db), content: 'new' }, { path: 'new/one.ts', content: 'a' }, { path: 'electron/main.ts/inner.ts', content: 'b' }] });
    await expect(cap.execute(input as never, ctxFor(root))).rejects.toThrow(/Nothing was changed/);
    expect(fs.readFileSync(path.join(root, 'electron/database.ts'), 'utf8')).toBe(db);
    expect(fs.existsSync(path.join(root, 'new/one.ts'))).toBe(false);
  });
});

describe('Fewer tokens on code work', () => {
  const hints = (text: string, codeProject = true) => ({ texts: [text], pictures: false, documents: false, pencil: false, recent: [], codeProject });

  it('in a code project, everyday words are about the code and bring no desktop, screen, website or diagram tools', () => {
    const review = chooseGroups(hints('Read it and explain what the project is all about and how it works. Then review the code and list the real bugs.'));
    expect([...review].sort()).toEqual(['core', 'files', 'projects']);
    const fix = chooseGroups(hints('Add a dark mode toggle to the settings page and fix the login bug, then build it'));
    expect([...fix].sort()).toEqual(['core', 'files']);
    // Named plainly, they still come.
    expect(chooseGroups(hints('Explain it with a 3D diagram'))).toContain('explain');
    expect(chooseGroups(hints('Open Chrome on my PC and try the login'))).toContain('desktop');
    expect(chooseGroups(hints('Send the summary to Ada on WhatsApp'))).toContain('whatsapp');
    expect(chooseGroups(hints('Make a presentation about this project'))).toContain('create');
    // Outside a code project nothing changes.
    expect(chooseGroups(hints('Explain how a jet engine works', false))).toContain('explain');
  });

  it('an old file read is shortened to what was read, so it can be read again exactly', async () => {
    const { summariseResult } = await import('../src/main/agent/workPlan');
    const s = summariseResult(JSON.stringify({ status: 'executed', result: { path: 'src/main/agent/agentService.ts', startLine: 1200, endLine: 1520, totalLines: 1558, nextLine: 1521, hash: 'a1b2c3d4e5f6a7b8', text: 'x'.repeat(14_000) } }));
    expect(s).toMatch(/path: "src\/main\/agent\/agentService.ts", startLine: 1200, endLine: 1520, totalLines: 1558, nextLine: 1521, hash: "a1b2c3d4e5f6a7b8"; left out: text \(14,000 chars\)/);
    expect(s.length).toBeLessThan(900);
  });

  it('old code edits are not sent again on every step', async () => {
    const { shrinkOldCalls } = await import('../src/main/agent/workPlan');
    const big = 'y'.repeat(5000);
    const step = (name: string) => ({ role: 'assistant' as const, content: [{ type: 'tool_call' as const, id: name, name, input: { files: [{ path: 'a.ts', content: big }] } }] });
    const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'go' }] }, step('files__change'), step('files__read'), step('files__read'), step('files__read')];
    expect(shrinkOldCalls(messages as never, 0)).toBe(1);
    expect(JSON.stringify(messages[1])).toMatch(/Sent earlier: 5000 characters/);
  });
});
