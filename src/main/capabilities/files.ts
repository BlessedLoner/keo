import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { applyEdits, checkCommands, checkFindings, CODE_EXT, gitArgs, CodeNotes, neighbourOutlines, parseProblems, parseReview, projectMap, readSection, REVIEW_SYSTEM, reviewParts, reviewRequest, searchCode, textOf, walkProject, type CheckCommand, type ReviewFinding } from '../projects/codebase';
import type { Settings } from '../../shared/settings';
import { diffSummary, hashText, inside, isSecretFile, listFiles, moveEntry, packageScripts, redactSecrets, removeEntry, runScript, writeText } from '../projects/workspace';
import type { CapabilityDeps } from './builtins';
import { CapabilityError, defineCapability, type AnyCapability } from './types';

const ProjectId = z.string().trim().min(1).max(80).describe('Project id from project__list');
const RelPath = z.string().trim().min(1).max(300).describe('Path relative to the project folder, e.g. "src/index.html"');

function rootOf(s: Settings, projectId: string): string {
  const root = s.projectWorkspaces[projectId];
  if (!root) throw new CapabilityError('no_workspace', 'This project has no folder yet. The user can choose one in Projects → Workspace folder.', { dispatched: 'no' });
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new CapabilityError('workspace_missing', 'The project folder no longer exists. The user can choose it again in Projects.', { dispatched: 'no' });
  return root;
}

/**
 * Files in a project's workspace folder (chosen by the user with the folder
 * picker): list and read freely, write only with approval (diff preview,
 * backup, atomic, refused if the file changed meanwhile), run only the
 * project's own package.json scripts with approval and a time limit.
 */
export function fileCapabilities(d: CapabilityDeps): AnyCapability[] {
  const list = defineCapability({
    id: 'files.list',
    category: 'context',
    version: '1.0.0',
    title: 'List project files',
    description: 'List files and folders in a project’s workspace folder (skips node_modules, .git, build output). Optional dir to list a subfolder.',
    input: z.object({ projectId: ProjectId, dir: z.string().trim().max(300).optional() }).strict(),
    output: z.object({ files: z.array(z.object({ path: z.string(), type: z.enum(['file', 'dir']), size: z.number() })), scripts: z.array(z.string()) }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: true,
    timeoutMs: 15000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Read-only.',
    autonomy: () => ({ tier: 'routine' }),
    preview: () => ({ summary: 'List project files', target: null, consequences: [], dataExport: `File names are sent to ${d.activeProviderDestination()}.` }),
    auditView: (i) => ({ projectId: i.projectId }),
    async execute(i, ctx) {
      const root = rootOf(ctx.settings, i.projectId);
      return { files: listFiles(root, i.dir ?? ''), scripts: Object.keys(packageScripts(root)) };
    },
  });

  const read = defineCapability({
    id: 'files.read',
    outputTrust: 'external',
    category: 'context',
    version: '2.0.0',
    title: 'Read a project file',
    description:
      'Read a text file of a project’s folder, completely, in numbered sections: each line comes as "number<TAB>text". A section holds about 14,000 characters; when nextLine is not null, call again with startLine = nextLine until it is null — that is how you read a long file to its end (never stop at the first section and never guess the rest). startLine/endLine read just the lines you need (from files__map or files__search). Returns the hash of the whole file: pass it to files__edit or files__write. Files that usually hold secrets (.env, keys) are read only when the user asked for that file by name.',
    input: z
      .object({
        projectId: ProjectId,
        path: RelPath,
        startLine: z.number().int().min(1).optional().describe('First line to read (default 1).'),
        endLine: z.number().int().min(1).optional().describe('Last line to read (default: as far as one section goes).'),
      })
      .strict(),
    output: z.object({ path: z.string(), text: z.string(), startLine: z.number(), endLine: z.number(), totalLines: z.number(), nextLine: z.number().nullable(), hash: z.string(), truncated: z.boolean() }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: true,
    timeoutMs: 15000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Read-only.',
    autonomy: () => ({ tier: 'routine' }),
    preview: (i) => ({ summary: `Read ${i.path}${i.startLine ? ` from line ${i.startLine}` : ''}`, target: null, consequences: [], dataExport: `The file’s text is sent to ${d.activeProviderDestination()}.` }),
    auditView: (i) => ({ projectId: i.projectId, ext: i.path.split('.').pop() ?? '' }),
    async execute(i, ctx) {
      if (isSecretFile(i.path) && !(ctx.conversationId && d.findUserQuote(ctx.conversationId, i.path.split(/[\\/]/).pop()!))) {
        throw new CapabilityError('secret_file', 'That file usually contains secrets; Keo reads it only when the user asks for it by name.', { dispatched: 'no' });
      }
      const root = rootOf(ctx.settings, i.projectId);
      const full = inside(root, i.path);
      let st: fs.Stats;
      try {
        st = fs.statSync(full);
      } catch {
        throw new CapabilityError('not_found', `There is no ${i.path} in the project. files__map or files__search show the files that exist.`, { dispatched: 'no' });
      }
      if (st.isDirectory()) throw new CapabilityError('is_folder', `${i.path} is a folder: files__map with dir "${i.path}" shows what is in it.`, { dispatched: 'no' });
      const buf = fs.readFileSync(full);
      if (buf.subarray(0, 8000).includes(0)) throw new CapabilityError('binary_file', 'That file is not text (a picture, a program or data).', { dispatched: 'no' });
      let text = buf.toString('utf8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      const sec = readSection(text, i.startLine ?? 1, i.endLine);
      return { path: i.path, text: sec.text, startLine: sec.startLine, endLine: sec.endLine, totalLines: sec.totalLines, nextLine: sec.nextLine, hash: hashText(buf.toString('utf8')), truncated: sec.nextLine !== null || sec.longLineCut };
    },
  });

  const map = defineCapability({
    id: 'files.map',
    category: 'context',
    version: '1.0.0',
    title: 'Map a project',
    description:
      'The map of a project’s code, made on this computer in a moment: what the project is (README, package/manifest), its languages, frameworks, dependencies, scripts and starting points, every folder with its size, and an outline of each code file — its functions, classes, components and types with line numbers, and what it imports. Start here for any question about an existing project (explain it, review it, find bugs, change or continue it), then read the parts that matter with files__read (startLine from the outline) and files__search. When it lists files it could not outline, call it again with dir set to that folder.',
    input: z.object({ projectId: ProjectId, dir: z.string().trim().max(300).optional().describe('A folder to map in detail, e.g. "src/components".') }).strict(),
    output: z.object({ map: z.string(), files: z.number(), codeFiles: z.number(), outlined: z.number(), complete: z.boolean() }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: true,
    timeoutMs: 60_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Read-only.',
    autonomy: () => ({ tier: 'routine' }),
    preview: (i) => ({ summary: i.dir ? `Map the folder ${i.dir}` : 'Map the project', target: null, consequences: [], dataExport: `File names and outlines are sent to ${d.activeProviderDestination()}.` }),
    auditView: (i) => ({ projectId: i.projectId, dir: !!i.dir }),
    async execute(i, ctx) {
      const root = rootOf(ctx.settings, i.projectId);
      if (i.dir) {
        const full = inside(root, i.dir);
        if (!fs.existsSync(full)) throw new CapabilityError('not_found', `There is no folder ${i.dir} in the project.`, { dispatched: 'no' });
      }
      return projectMap(root, { dir: i.dir });
    },
  });

  const search = defineCapability({
    id: 'files.search_code',
    outputTrust: 'external',
    category: 'context',
    version: '1.0.0',
    title: 'Search the project’s code',
    description:
      'Search the text of every file in a project (its own code: no node_modules or build output): where a function, component, setting, message or error is defined and used. Plain words by default; regex: true for a regular expression. files narrows it ("*.ts", "src/**", "server/*.py"). Each match comes with its line number and the lines around it (">" marks the matching line). Use it to follow how the code connects, to find every place a change must touch, and to confirm a finding.',
    input: z
      .object({
        projectId: ProjectId,
        query: z.string().min(1).max(300),
        regex: z.boolean().default(false),
        caseSensitive: z.boolean().default(false),
        files: z.string().trim().max(120).optional(),
        context: z.number().int().min(0).max(5).default(1),
      })
      .strict(),
    output: z.object({ results: z.string(), matches: z.number(), filesMatched: z.number(), filesSearched: z.number(), truncated: z.boolean() }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: true,
    timeoutMs: 60_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Read-only.',
    autonomy: () => ({ tier: 'routine' }),
    preview: (i) => ({ summary: `Search the code for “${i.query.slice(0, 60)}”`, target: null, consequences: [], dataExport: `Matching lines are sent to ${d.activeProviderDestination()}.` }),
    auditView: (i) => ({ projectId: i.projectId, regex: i.regex }),
    async execute(i, ctx) {
      return searchCode(rootOf(ctx.settings, i.projectId), i);
    },
  });

  const noteStore = d.codeNotes ?? new CodeNotes(path.join(os.tmpdir(), 'keo-code-notes'));
  const NoteKind = z.enum(['about', 'finding', 'fixed', 'todo', 'checked']);
  const notes = defineCapability({
    id: 'files.notes',
    category: 'context',
    version: '1.0.0',
    title: 'Keep notes about a project’s code',
    description:
      'Your notes about a project’s code, kept with the project between turns and shown to you at the start of every turn in it: what the project is and how it fits together (about), each problem you found with its file and line (finding), what is still to do (todo), what you confirmed with a check (checked) and what you fixed (fixed). Write them as you go — older tool results get shortened on long runs, notes do not — and build your final answer from them. update changes a note (a finding you fixed becomes fixed); remove deletes wrong ones. Returns all notes.',
    input: z
      .object({
        projectId: ProjectId,
        add: z.array(z.object({ kind: NoteKind, text: z.string().min(3).max(600), file: z.string().max(300).optional(), line: z.number().int().min(1).optional() }).strict()).max(30).optional(),
        update: z.array(z.object({ id: z.number().int(), kind: NoteKind.optional(), text: z.string().max(600).optional() }).strict()).max(30).optional(),
        remove: z.array(z.number().int()).max(50).optional(),
        clear: z.boolean().optional().describe('Forget every note (only when the user asks, or the project was replaced).'),
      })
      .strict(),
    output: z.object({ notes: z.array(z.object({ id: z.number(), kind: z.string(), text: z.string(), file: z.string().optional(), line: z.number().optional(), at: z.string() })) }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: false,
    timeoutMs: 10_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Saved in Keo’s own data, never in the project folder.',
    autonomy: () => ({ tier: 'routine' }),
    preview: () => ({ summary: 'Update the project notes', target: null, consequences: [], dataExport: null }),
    auditView: (i) => ({ projectId: i.projectId, add: i.add?.length ?? 0 }),
    async execute(i, ctx) {
      rootOf(ctx.settings, i.projectId);
      return { notes: noteStore.update(i.projectId, i) };
    },
  });

  const write = defineCapability({
    id: 'files.write',
    version: '1.0.0',
    title: 'Write a project file',
    description:
      'Create or replace one text file in a project’s workspace folder. To change an existing file, read it first and pass expectedHash; Keo refuses if it changed meanwhile, keeps a backup in .keo-backups and writes atomically. The user sees a diff and approves each write. Never replace a working project with a template unless the user asked for that.',
    input: z.object({ projectId: ProjectId, path: RelPath, content: z.string().max(1_000_000), expectedHash: z.string().regex(/^[0-9a-f]{16}$/).optional() }).strict(),
    output: z.object({ path: z.string(), created: z.boolean(), backup: z.string().nullable(), hash: z.string() }),
    risk: 'medium',
    approval: 'always',
    permissions: [],
    consequential: true,
    idempotent: true,
    timeoutMs: 20000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'The file is read back and its hash compared after writing.',
    autonomy: () => ({ tier: 'important' }),
    precheck: (i, s) => {
      if (!s.projectWorkspaces[i.projectId]) return 'This project has no folder yet. The user can choose one in Projects → Workspace folder.';
      if (isSecretFile(i.path)) return 'Keo does not write files that usually hold secrets (.env, keys).';
      try {
        inside(s.projectWorkspaces[i.projectId]!, i.path);
      } catch (e) {
        return (e as Error).message;
      }
      return null;
    },
    preview: (i, s) => {
      let before = '';
      let exists = false;
      try {
        const full = inside(s.projectWorkspaces[i.projectId]!, i.path);
        exists = fs.existsSync(full);
        if (exists) before = fs.readFileSync(full, 'utf8');
      } catch {
        /* reported by precheck */
      }
      return {
        summary: `${exists ? 'Edit' : 'Create'} ${i.path}`,
        target: s.projectWorkspaces[i.projectId] ?? null,
        consequences: [...(exists ? ['A backup of the current version is kept in .keo-backups.'] : ['New file.']), ...diffSummary(before, i.content, 30)],
        dataExport: null,
      };
    },
    auditView: (i) => ({ projectId: i.projectId, chars: i.content.length, edit: !!i.expectedHash }),
    async execute(i, ctx) {
      const r = writeText(rootOf(ctx.settings, i.projectId), i.path, i.content, i.expectedHash ?? null);
      return { path: i.path, ...r };
    },
    async verify(i, o, ctx) {
      const back = fs.readFileSync(inside(rootOf(ctx.settings, i.projectId), i.path), 'utf8');
      return hashText(back) === o.hash ? { verified: true, detail: `${i.path} ${o.created ? 'created' : 'updated'}${o.backup ? ` (backup: ${o.backup})` : ''}.` } : { verified: false, detail: 'The file content differs from what was written.' };
    },
  });

  const run = defineCapability({
    id: 'files.run_script',
    version: '1.0.0',
    title: 'Run a project script',
    description: 'Run one of the project’s own package.json scripts (e.g. "test", "build", "lint") in its folder, with a time limit, and get the exit code and the end of the output. No other commands can run. Report failures honestly.',
    input: z.object({ projectId: ProjectId, script: z.string().trim().regex(/^[\w:.-]{1,40}$/), timeoutSeconds: z.number().int().min(10).max(900).default(300) }).strict(),
    output: z.object({ script: z.string(), exitCode: z.number().nullable(), timedOut: z.boolean(), output: z.string(), ms: z.number() }),
    risk: 'high',
    approval: 'always',
    permissions: [],
    consequential: true,
    idempotent: false,
    timeoutMs: 960_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Exit code 0 means the script succeeded.',
    // A project's scripts run code on this computer: always a click.
    autonomy: () => ({ tier: 'critical', reason: 'Project scripts run code on your computer.' }),
    precheck: (i, s) => {
      const root = s.projectWorkspaces[i.projectId];
      if (!root) return 'This project has no folder yet.';
      const scripts = packageScripts(root);
      return scripts[i.script] ? null : `package.json has no "${i.script}" script. Available: ${Object.keys(scripts).join(', ') || 'none'}.`;
    },
    preview: (i, s) => ({
      summary: `Run “npm run ${i.script}” in the project folder`,
      target: s.projectWorkspaces[i.projectId] ?? null,
      consequences: [`Command: ${packageScripts(s.projectWorkspaces[i.projectId] ?? '')[i.script] ?? '?'}`, `Stops after ${i.timeoutSeconds} s.`],
      dataExport: null,
    }),
    auditView: (i) => ({ projectId: i.projectId, script: i.script }),
    async execute(i, ctx) {
      const r = await runScript(rootOf(ctx.settings, i.projectId), i.script, i.timeoutSeconds * 1000, ctx.signal);
      return { script: i.script, ...r };
    },
    async verify(_i, o) {
      if (o.timedOut) return { verified: false, detail: `Stopped after the time limit (${Math.round(o.ms / 1000)} s).` };
      return o.exitCode === 0 ? { verified: true, detail: `Finished successfully in ${Math.round(o.ms / 1000)} s.` } : { verified: false, detail: `Failed with exit code ${o.exitCode}.` };
    },
  });

  const editFile = defineCapability({
    id: 'files.edit',
    version: '1.0.0',
    title: 'Edit a project file',
    description:
      'Change part of a file in a project’s folder: exact edits (find → replace), in order, instead of writing the whole file again — the way to change a few lines of a large file. Copy each find exactly from files__read (without the line numbers) with enough lines around it to be unique; all: true changes every match. Pass the hash from files__read: Keo refuses if the file changed since. The user sees the diff and approves; Keo keeps a backup and checks the file afterwards. Several edits to one file go in one call.',
    input: z
      .object({
        projectId: ProjectId,
        path: RelPath,
        expectedHash: z.string().regex(/^[0-9a-f]{16}$/),
        edits: z.array(z.object({ find: z.string().min(1).max(60_000), replace: z.string().max(200_000), all: z.boolean().optional() }).strict()).min(1).max(40),
      })
      .strict(),
    output: z.object({ path: z.string(), replaced: z.number(), backup: z.string().nullable(), hash: z.string() }),
    risk: 'medium',
    approval: 'always',
    permissions: [],
    consequential: true,
    idempotent: false,
    timeoutMs: 20000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'The file is read back and its hash compared after writing.',
    autonomy: () => ({ tier: 'important' }),
    precheck: (i, s) => {
      const root = s.projectWorkspaces[i.projectId];
      if (!root) return 'This project has no folder yet. The user can choose one in Projects → Workspace folder.';
      if (isSecretFile(i.path)) return 'Keo does not write files that usually hold secrets (.env, keys).';
      try {
        const full = inside(root, i.path);
        if (!fs.existsSync(full)) return `There is no ${i.path} yet: create it with files__write.`;
        const now = fs.readFileSync(full, 'utf8');
        if (hashText(now) !== i.expectedHash) return 'The file changed since you read it: read it again (files__read) and redo the edits.';
        applyEdits(now, i.edits);
      } catch (e) {
        return (e as Error).message;
      }
      return null;
    },
    preview: (i, s) => {
      let consequences: string[] = [];
      try {
        const before = fs.readFileSync(inside(s.projectWorkspaces[i.projectId]!, i.path), 'utf8');
        consequences = ['A backup of the current version is kept in .keo-backups.', ...diffSummary(before, applyEdits(before, i.edits).text, 40)];
      } catch {
        /* reported by precheck */
      }
      return { summary: `Edit ${i.path} (${i.edits.length} change${i.edits.length === 1 ? '' : 's'})`, target: s.projectWorkspaces[i.projectId] ?? null, consequences, dataExport: null };
    },
    auditView: (i) => ({ projectId: i.projectId, edits: i.edits.length }),
    async execute(i, ctx) {
      const root = rootOf(ctx.settings, i.projectId);
      const before = fs.readFileSync(inside(root, i.path), 'utf8');
      const { text, replaced } = applyEdits(before, i.edits);
      const r = writeText(root, i.path, text, i.expectedHash);
      return { path: i.path, replaced, backup: r.backup, hash: r.hash };
    },
    async verify(i, o, ctx) {
      const back = fs.readFileSync(inside(rootOf(ctx.settings, i.projectId), i.path), 'utf8');
      return hashText(back) === o.hash ? { verified: true, detail: `${i.path}: ${o.replaced} change${o.replaced === 1 ? '' : 's'} made${o.backup ? ` (backup: ${o.backup})` : ''}.` } : { verified: false, detail: 'The file content differs from what was written.' };
    },
  });

  const check = defineCapability({
    id: 'files.check',
    version: '1.0.0',
    title: 'Check a project (typecheck, lint, tests)',
    description:
      'Run a real check on a project and get its problems as file:line entries: typecheck (TypeScript’s tsc, or Python syntax), lint (ESLint), test (the project’s tests), build, or install (its dependencies, when a check says they are missing). Uses the project’s own script when it has one (npm run typecheck/lint/test/build), else the tool installed in the project. Use it to confirm findings before reporting them and to prove a change works; fix what it reports and run it again. The user approves each run (it runs code on their computer).',
    input: z.object({ projectId: ProjectId, kind: z.enum(['typecheck', 'lint', 'test', 'build', 'install']), timeoutSeconds: z.number().int().min(10).max(1200).default(600) }).strict(),
    output: z.object({
      kind: z.string(),
      ran: z.array(z.object({ command: z.string(), exitCode: z.number().nullable(), timedOut: z.boolean(), ms: z.number() })),
      passed: z.boolean(),
      problems: z.array(z.object({ file: z.string(), line: z.number(), column: z.number().optional(), severity: z.string(), message: z.string() })),
      output: z.string(),
    }),
    risk: 'high',
    approval: 'always',
    permissions: [],
    consequential: true,
    idempotent: false,
    timeoutMs: 1_300_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Exit code 0 means the check passed.',
    autonomy: () => ({ tier: 'critical', reason: 'Checks run the project’s code and tools on your computer.' }),
    precheck: (i, s) => {
      const root = s.projectWorkspaces[i.projectId];
      if (!root) return 'This project has no folder yet.';
      if (checkCommands(root, i.kind).length) return null;
      if (i.kind !== 'install' && needsInstall(root, i.kind))
        return `The project’s dependencies are not installed, so there is no ${i.kind} tool yet: run files__check with kind "install" first.`;
      return `This project has no ${i.kind} tool Keo can run (no npm script and none installed). Check by reading the code (files__read, files__search) instead, and say which checks did not run.`;
    },
    preview: (i, s) => {
      const cmds = checkCommands(s.projectWorkspaces[i.projectId] ?? '', i.kind);
      return { summary: `Run the project’s ${i.kind}`, target: s.projectWorkspaces[i.projectId] ?? null, consequences: [...cmds.map((c) => `Command: ${c.label}`), `Stops after ${i.timeoutSeconds} s.`], dataExport: null };
    },
    auditView: (i) => ({ projectId: i.projectId, kind: i.kind }),
    async execute(i, ctx) {
      const root = rootOf(ctx.settings, i.projectId);
      const cmds = checkCommands(root, i.kind);
      if (!cmds.length) throw new CapabilityError('no_check', `This project has no ${i.kind} tool Keo can run.`, { dispatched: 'no' });
      const ran: Array<{ command: string; exitCode: number | null; timedOut: boolean; ms: number }> = [];
      let all = '';
      for (const c of cmds) {
        const r = await runCheck(root, c, i.timeoutSeconds * 1000, ctx.signal);
        ran.push({ command: c.label, exitCode: r.exitCode, timedOut: r.timedOut, ms: r.ms });
        all += `$ ${c.label}\n${r.output}\n`;
      }
      const problems = parseProblems(all, root);
      const passed = ran.every((r) => r.exitCode === 0 && !r.timedOut);
      return { kind: i.kind, ran, passed, problems: problems.slice(0, 150), output: redactSecrets(all.slice(-(problems.length ? 3000 : 8000))) };
    },
    // The check ran: that worked, whatever it found. Its problems are the result to act on.
    async verify(_i, o) {
      if (o.ran.some((r) => r.timedOut)) return { verified: false, detail: `The ${o.kind} hit its time limit before it finished.` };
      return { verified: true, detail: o.passed ? `${o.kind} passed.` : `${o.kind} ran and found ${o.problems.length || 'some'} problem${o.problems.length === 1 ? '' : 's'}: see problems (and output).` };
    },
  });

  const review = defineCapability({
    id: 'files.review',
    category: 'context',
    version: '1.0.0',
    title: 'Review code for bugs',
    description:
      'A careful review of code files for real bugs, the way a senior engineer reviews: each file is read whole (long files in overlapping parts) by itself, with the outlines of the files it uses, and every finding must quote its exact line — Keo checks each quote against the file and drops any that is not really there. Findings (file, line, severity, why, fix) are saved to the project notes. Give paths (up to 25 files) or dir (its code files, largest first); when remaining is not empty, call again with those. Use it for "review / find the bugs / what is wrong", then confirm the important findings yourself (read the lines, search the callers, files__check) before reporting them as certain. focus: the user\'s request, so the review looks hardest at what matters to it.',
    input: z
      .object({
        projectId: ProjectId,
        paths: z.array(RelPath).max(25).optional(),
        dir: z.string().trim().max(300).optional(),
        focus: z.string().max(500).optional(),
      })
      .strict(),
    output: z.object({
      reviewed: z.array(z.object({ path: z.string(), lines: z.number(), summary: z.string(), findings: z.number() })),
      findings: z.array(z.object({ file: z.string(), line: z.number(), severity: z.string(), title: z.string(), why: z.string(), fix: z.string(), evidence: z.string() })),
      dropped: z.number(),
      remaining: z.array(z.string()),
      failed: z.array(z.object({ path: z.string(), error: z.string() })),
    }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: true,
    timeoutMs: 1_200_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Each finding’s quoted line is checked against the file; findings that quote nothing real are dropped.',
    autonomy: () => ({ tier: 'routine' }),
    unavailableReason: () => (d.reviewCode ? null : 'Code review needs an AI model: set one up in Settings → Providers.'),
    preview: (i) => ({ summary: i.dir ? `Review the code in ${i.dir}` : `Review ${i.paths?.length ?? 0} file${i.paths?.length === 1 ? '' : 's'}`, target: null, consequences: [], dataExport: `The code is sent to ${d.activeProviderDestination()} for review.` }),
    auditView: (i) => ({ projectId: i.projectId, files: i.paths?.length ?? 0, dir: !!i.dir }),
    async execute(i, ctx) {
      if (!d.reviewCode) throw new CapabilityError('unavailable', 'Code review needs an AI model.', { dispatched: 'no' });
      const root = rootOf(ctx.settings, i.projectId);
      let files = i.paths ?? [];
      if (!files.length) {
        const found = walkProject(root, i.dir ?? '').files.filter((f) => CODE_EXT.test(f.path) && !/(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[jt]sx?$|\.d\.ts$|\.min\.js$/i.test(f.path));
        if (!found.length) throw new CapabilityError('no_code', `There are no code files in ${i.dir ?? 'the project'}.`, { dispatched: 'no' });
        files = found.sort((a, b) => b.size - a.size).map((f) => f.path);
      }
      // One call reviews as much as fits in about 40 parts; the rest is named for the next call.
      const work: Array<{ path: string; text: string; parts: Array<{ from: number; to: number }> }> = [];
      const remaining: string[] = [];
      const failed: Array<{ path: string; error: string }> = [];
      let parts = 0;
      for (const p of files) {
        if (parts >= 40 || work.length >= 25) {
          remaining.push(p);
          continue;
        }
        if (isSecretFile(p)) continue;
        let text: string | null;
        try {
          text = textOf(root, p);
        } catch (e) {
          failed.push({ path: p, error: (e as Error).message });
          continue;
        }
        if (text === null) {
          failed.push({ path: p, error: 'not a text file Keo can read' });
          continue;
        }
        const ps = reviewParts(text);
        parts += ps.length;
        work.push({ path: p, text, parts: ps });
      }
      const map = projectMap(root, { maxChars: 1500 }).map.split('\n\n').slice(0, 4).join(' ').slice(0, 900);
      const jobs = work.flatMap((w) => w.parts.map((part) => ({ w, part })));
      const results = new Map<string, { summary: string; kept: ReviewFinding[]; dropped: number }>();
      let next = 0;
      const worker = async () => {
        for (;;) {
          const job = jobs[next++];
          if (!job) return;
          if (ctx.signal.aborted) throw new CapabilityError('cancelled', 'Stopped.', { dispatched: 'no' });
          const total = job.w.text.split(/\r?\n/).length;
          const req = reviewRequest({ file: job.w.path, text: job.w.text, from: job.part.from, to: job.part.to, total, project: map, neighbours: neighbourOutlines(root, job.w.path, job.w.text), focus: i.focus });
          let raw = '';
          let error: Error | null = null;
          // A busy or briefly failing service is tried again after a wait; a used-up allowance is not.
          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              raw = await d.reviewCode!(REVIEW_SYSTEM, req, ctx.signal);
              error = null;
              break;
            } catch (e) {
              error = e as Error;
              if (ctx.signal.aborted || /allowance|paused|quota|top-?up|402/i.test(error.message) || attempt === 3) break;
              await new Promise((r) => setTimeout(r, attempt === 1 ? 8_000 : 25_000));
            }
          }
          if (error) {
            if (!failed.some((f) => f.path === job.w.path)) failed.push({ path: job.w.path, error: error.message.slice(0, 200) });
            if (/allowance|paused|quota|top-?up|402/i.test(error.message)) next = jobs.length;
            continue;
          }
          const parsed = parseReview(raw);
          const checked = checkFindings(job.w.path, job.w.text, parsed.findings, job.part);
          const r = results.get(job.w.path) ?? { summary: '', kept: [], dropped: 0 };
          if (!r.summary && parsed.summary) r.summary = parsed.summary.slice(0, 300);
          // Overlapping parts can report the same line twice (in other words): one finding, the more severe.
          const rank = { high: 0, medium: 1, low: 2 } as const;
          for (const f of checked.kept) {
            const same = r.kept.findIndex((k) => k.line === f.line);
            if (same < 0) r.kept.push(f);
            else if (rank[f.severity] < rank[r.kept[same]!.severity]) r.kept[same] = f;
          }
          r.dropped += checked.dropped;
          results.set(job.w.path, r);
        }
      };
      await Promise.all([worker(), worker()]);
      // Nothing could be reviewed (the AI service refused every part): that is a failure, not "no bugs".
      if (!results.size && failed.length) throw new CapabilityError('review_failed', `The review could not run: ${failed[0]!.error}`, { dispatched: 'no' });
      const order = { high: 0, medium: 1, low: 2 } as const;
      const findings = [...results.values()].flatMap((r) => r.kept).sort((a, b) => order[a.severity] - order[b.severity] || a.file.localeCompare(b.file) || a.line - b.line);
      if (findings.length) {
        try {
          noteStore.update(i.projectId, { add: findings.slice(0, 60).map((f) => ({ kind: 'finding' as const, file: f.file, line: f.line, text: `[${f.severity}, from review — confirm] ${f.title}: ${f.why}${f.fix ? ` Fix: ${f.fix}` : ''}` })) });
        } catch {
          /* notes are a help, never a reason to fail */
        }
      }
      return {
        reviewed: work.filter((w) => results.has(w.path)).map((w) => ({ path: w.path, lines: w.text.split(/\r?\n/).length, summary: results.get(w.path)!.summary, findings: results.get(w.path)!.kept.length })),
        findings: findings.slice(0, 80),
        dropped: [...results.values()].reduce((a, r) => a + r.dropped, 0),
        remaining: [...remaining, ...work.filter((w) => !results.has(w.path) && !failed.some((f) => f.path === w.path)).map((w) => w.path)],
        failed,
      };
    },
  });

  const ChangeFile = z
    .object({
      path: RelPath,
      expectedHash: z.string().regex(/^[0-9a-f]{16}$/).optional().describe('From files__read; required for an existing file'),
      edits: z.array(z.object({ find: z.string().min(1).max(60_000), replace: z.string().max(200_000), all: z.boolean().optional() }).strict()).max(40).optional(),
      content: z.string().max(1_000_000).optional().describe('The whole file: for a new file, or to replace one completely'),
    })
    .strict()
    .refine((f) => (f.edits?.length ? 1 : 0) + (f.content !== undefined ? 1 : 0) === 1, 'Each file needs either edits or content.');
  type ChangeFile = z.infer<typeof ChangeFile>;
  /** The new text of every file in a change, or the first reason it cannot be made. */
  const planChange = (root: string, files: ChangeFile[]): Array<{ path: string; before: string | null; after: string }> => {
    const seen = new Set<string>();
    return files.map((f) => {
      if (isSecretFile(f.path)) throw new CapabilityError('secret_file', `Keo does not write files that usually hold secrets (${f.path}).`, { dispatched: 'no' });
      const full = inside(root, f.path);
      if (seen.has(full)) throw new CapabilityError('twice', `${f.path} is in the change twice: put all its edits in one entry.`, { dispatched: 'no' });
      seen.add(full);
      const exists = fs.existsSync(full);
      if (exists && !fs.statSync(full).isFile()) throw new CapabilityError('not_a_file', `${f.path} is a folder.`, { dispatched: 'no' });
      const before = exists ? fs.readFileSync(full, 'utf8') : null;
      if (before !== null && (!f.expectedHash || hashText(before) !== f.expectedHash)) throw new CapabilityError('file_changed', `${f.path} changed since you read it, or you did not pass its hash: read it again (files__read).`, { dispatched: 'no' });
      if (f.edits?.length) {
        if (before === null) throw new CapabilityError('not_found', `There is no ${f.path} yet: give its content instead of edits.`, { dispatched: 'no' });
        try {
          return { path: f.path, before, after: applyEdits(before, f.edits).text };
        } catch (e) {
          throw new CapabilityError('edit_failed', `${f.path}: ${(e as Error).message}`, { dispatched: 'no' });
        }
      }
      return { path: f.path, before, after: f.content! };
    });
  };

  const change = defineCapability({
    id: 'files.change',
    version: '1.0.0',
    title: 'Change several project files at once',
    description:
      'One change across several files (up to 30) with a single approval: for each file either exact edits (find → replace, as in files__edit) or its whole content (new files, or a complete rewrite), with the hash from files__read for every existing file. All or nothing: if any file cannot be changed, none is. Backups are kept. Use it for a feature, fix or refactor that touches several files, so the user approves the whole change once; then files__check.',
    input: z.object({ projectId: ProjectId, summary: z.string().trim().min(1).max(300).describe('What this change does, in a sentence the user understands'), files: z.array(ChangeFile).min(1).max(30) }).strict(),
    output: z.object({ files: z.array(z.object({ path: z.string(), created: z.boolean(), backup: z.string().nullable(), hash: z.string() })) }),
    risk: 'medium',
    approval: 'always',
    permissions: [],
    consequential: true,
    idempotent: false,
    timeoutMs: 60000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Every file is read back and its hash compared; on a failure part-way, the files already written are put back.',
    autonomy: () => ({ tier: 'important' }),
    precheck: (i, s) => {
      const root = s.projectWorkspaces[i.projectId];
      if (!root) return 'This project has no folder yet. The user can choose one in Projects → Workspace folder.';
      try {
        planChange(root, i.files);
      } catch (e) {
        return (e as Error).message;
      }
      return null;
    },
    preview: (i, s) => {
      let consequences: string[] = [];
      try {
        const plan = planChange(s.projectWorkspaces[i.projectId]!, i.files);
        const per = Math.max(6, Math.floor(120 / plan.length));
        consequences = ['Backups of the current versions are kept in .keo-backups.', ...plan.flatMap((p) => [`── ${p.before === null ? 'New file' : 'Edit'} ${p.path}`, ...diffSummary(p.before ?? '', p.after, per)])];
      } catch {
        /* reported by precheck */
      }
      return { summary: `${i.summary} (${i.files.length} file${i.files.length === 1 ? '' : 's'})`, target: s.projectWorkspaces[i.projectId] ?? null, consequences, dataExport: null };
    },
    auditView: (i) => ({ projectId: i.projectId, files: i.files.length }),
    async execute(i, ctx) {
      const root = rootOf(ctx.settings, i.projectId);
      const plan = planChange(root, i.files);
      const done: Array<{ path: string; created: boolean; backup: string | null; hash: string; before: string | null }> = [];
      try {
        for (const p of plan) {
          const r = writeText(root, p.path, p.after, p.before === null ? null : hashText(p.before));
          done.push({ path: p.path, ...r, before: p.before });
        }
      } catch (e) {
        // Put back what was already written, so the project is never left half-changed.
        for (const w of done.reverse()) {
          const full = inside(root, w.path);
          if (w.before === null) fs.rmSync(full, { force: true });
          else fs.writeFileSync(full, w.before, 'utf8');
        }
        throw new CapabilityError('change_failed', `Nothing was changed: ${(e as Error).message}`, { dispatched: 'no' });
      }
      return { files: done.map(({ before: _b, ...f }) => f) };
    },
    async verify(i, o, ctx) {
      const root = rootOf(ctx.settings, i.projectId);
      const bad = o.files.filter((f) => hashText(fs.readFileSync(inside(root, f.path), 'utf8')) !== f.hash).map((f) => f.path);
      return bad.length ? { verified: false, detail: `These files differ from what was written: ${bad.join(', ')}` } : { verified: true, detail: o.files.map((f) => `${f.path} ${f.created ? 'created' : 'changed'}`).join('; ') };
    },
  });

  const move = defineCapability({
    id: 'files.move',
    version: '1.0.0',
    title: 'Move, rename or delete project files',
    description:
      'Move or rename files and folders in a project (moves: from → to; never overwrites), and delete them (remove). Deleting never destroys anything: the file or folder goes into .keo-backups, where the user can always get it back. The user approves the list. After moving or renaming code, files__search_code for the old path in imports and fix them with files__edit, then files__check.',
    input: z
      .object({
        projectId: ProjectId,
        moves: z.array(z.object({ from: RelPath, to: RelPath }).strict()).max(30).default([]),
        remove: z.array(RelPath).max(30).default([]),
      })
      .strict()
      .refine((i) => i.moves.length + i.remove.length > 0, 'Give moves or remove.'),
    output: z.object({
      moved: z.array(z.object({ from: z.string(), to: z.string(), type: z.string() })),
      removed: z.array(z.object({ path: z.string(), type: z.string(), backup: z.string() })),
    }),
    risk: 'medium',
    approval: 'always',
    permissions: [],
    consequential: true,
    idempotent: false,
    timeoutMs: 30000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Each moved item is at its new place and gone from the old; each deleted item is in .keo-backups.',
    autonomy: () => ({ tier: 'important' }),
    precheck: (i, s) => {
      const root = s.projectWorkspaces[i.projectId];
      if (!root) return 'This project has no folder yet. The user can choose one in Projects → Workspace folder.';
      try {
        for (const m of i.moves) {
          if (!fs.existsSync(inside(root, m.from))) return `There is no ${m.from} in the project.`;
          if (fs.existsSync(inside(root, m.to))) return `${m.to} already exists; Keo never overwrites by moving.`;
        }
        for (const r of i.remove) if (!fs.existsSync(inside(root, r))) return `There is no ${r} in the project.`;
      } catch (e) {
        return (e as Error).message;
      }
      return null;
    },
    preview: (i, s) => ({
      summary: [i.moves.length ? `Move ${i.moves.length} item${i.moves.length === 1 ? '' : 's'}` : '', i.remove.length ? `delete ${i.remove.length}` : ''].filter(Boolean).join(', '),
      target: s.projectWorkspaces[i.projectId] ?? null,
      consequences: [...i.moves.map((m) => `${m.from} → ${m.to}`), ...i.remove.map((r) => `Delete ${r} (kept in .keo-backups, can be brought back)`)].slice(0, 40),
      dataExport: null,
    }),
    auditView: (i) => ({ projectId: i.projectId, moves: i.moves.length, removes: i.remove.length }),
    async execute(i, ctx) {
      const root = rootOf(ctx.settings, i.projectId);
      const moved: Array<{ from: string; to: string; type: string }> = [];
      const removed: Array<{ path: string; type: string; backup: string }> = [];
      for (const m of i.moves) moved.push(moveEntry(root, m.from, m.to));
      for (const r of i.remove) removed.push(removeEntry(root, r));
      return { moved, removed };
    },
    async verify(i, o, ctx) {
      const root = rootOf(ctx.settings, i.projectId);
      const bad = [...o.moved.filter((m) => !fs.existsSync(inside(root, m.to)) || fs.existsSync(inside(root, m.from))).map((m) => m.from), ...o.removed.filter((r) => fs.existsSync(inside(root, r.path)) || !fs.existsSync(inside(root, r.backup))).map((r) => r.path)];
      return bad.length ? { verified: false, detail: `Not where expected: ${bad.join(', ')}` } : { verified: true, detail: [...o.moved.map((m) => `${m.from} → ${m.to}`), ...o.removed.map((r) => `${r.path} deleted (backup: ${r.backup})`)].join('; ') };
    },
  });

  const git = defineCapability({
    id: 'files.git',
    category: 'context',
    version: '1.0.0',
    title: 'Look at the project’s Git history',
    description:
      'Read-only Git in the project folder: status (what is changed now), diff (uncommitted changes; staged, or against a ref), log (recent commits, optionally for one path), show (one commit), blame (who changed lines startLine–endLine of a file, and when), branches. Use it to learn what changed recently, what the user was working on, and to show exactly what Keo changed. It never commits, pushes or changes anything.',
    input: z
      .object({
        projectId: ProjectId,
        action: z.enum(['status', 'diff', 'log', 'show', 'blame', 'branches']),
        path: RelPath.optional(),
        ref: z.string().trim().max(100).optional().describe('A commit id, branch or tag, e.g. "HEAD~3" or "main"'),
        staged: z.boolean().optional(),
        count: z.number().int().min(1).max(100).optional(),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
        fromChar: z.number().int().min(0).optional().describe('To read on in a long result: the nextChar it gave'),
      })
      .strict(),
    output: z.object({ output: z.string(), nextChar: z.number().nullable() }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: true,
    timeoutMs: 40000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Read only.',
    autonomy: () => ({ tier: 'routine' }),
    preview: (i) => ({ summary: `git ${i.action}${i.path ? ` ${i.path}` : ''}`, target: null, consequences: [], dataExport: null }),
    auditView: (i) => ({ projectId: i.projectId, action: i.action }),
    async execute(i, ctx) {
      const root = rootOf(ctx.settings, i.projectId);
      if (i.path) inside(root, i.path);
      if (i.path && isSecretFile(i.path)) throw new CapabilityError('secret_file', 'Keo does not show files that usually hold secrets.', { dispatched: 'no' });
      let args: string[];
      try {
        args = gitArgs(i);
      } catch (e) {
        throw new CapabilityError('bad_input', (e as Error).message, { dispatched: 'no' });
      }
      const r = await new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
        let out = '';
        let err = '';
        const p = spawn('git', args, { cwd: root, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } });
        const stop = () => p.kill();
        ctx.signal.addEventListener('abort', stop, { once: true });
        p.stdout.on('data', (b: Buffer) => {
          if (out.length < 2_000_000) out += b.toString('utf8');
        });
        p.stderr.on('data', (b: Buffer) => {
          if (err.length < 20_000) err += b.toString('utf8');
        });
        p.on('error', (e) => {
          ctx.signal.removeEventListener('abort', stop);
          reject(new CapabilityError('git_missing', `Git is not installed on this PC (${(e as Error).message}).`, { dispatched: 'no' }));
        });
        p.on('close', (code) => {
          ctx.signal.removeEventListener('abort', stop);
          resolve({ code, out, err });
        });
      });
      if (r.code !== 0) {
        if (/not a git repository/i.test(r.err)) throw new CapabilityError('not_git', 'This project folder is not a Git repository, so it has no history to look at.', { dispatched: 'yes' });
        throw new CapabilityError('git_failed', redactSecrets(r.err.trim()).slice(0, 600) || `git ${i.action} failed.`, { dispatched: 'yes' });
      }
      const all = redactSecrets(r.out);
      const from = i.fromChar ?? 0;
      const LIMIT = 16000;
      const piece = all.slice(from, from + LIMIT);
      return { output: piece || (from ? '(nothing more)' : '(nothing)'), nextChar: from + LIMIT < all.length ? from + LIMIT : null };
    },
  });

  const openFolder = defineCapability({
    id: 'files.open_project',
    version: '1.0.0',
    title: 'Work on a code folder',
    description:
      'When the user wants Keo to work on code in a folder that is not a project yet ("review the code in C:\\Users\\me\\shop-app", "continue my app in Documents\\app"): makes that folder a Keo project (or finds the project that already has it), joins this chat to it, and returns its projectId for files__map, files__read and the other files__ tools. The user approves it once. Use the folder the user named (files__search finds it when they give only its name).',
    input: z.object({ folder: z.string().trim().min(3).max(500).describe('The folder’s full path.'), name: z.string().trim().min(1).max(80).optional().describe('A name for the project (default: the folder’s name).') }).strict(),
    output: z.object({ projectId: z.string(), name: z.string(), created: z.boolean(), folder: z.string() }),
    risk: 'medium',
    approval: 'always',
    permissions: [],
    consequential: true,
    idempotent: true,
    timeoutMs: 10_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'The project has the folder afterwards.',
    autonomy: () => ({ tier: 'critical', reason: 'Lets Keo read the code in this folder (and change it, each change with your OK).' }),
    unavailableReason: () => (d.openCodeFolder ? null : 'Opening a folder as a project is not available here.'),
    precheck: (i) => codeFolderProblem(i.folder),
    preview: (i) => ({
      summary: `Work on the code in ${i.folder}`,
      target: i.folder,
      consequences: ['Keo can read the files in this folder (their text goes to your AI provider) and run checks on it with your OK.', 'Every change to a file asks you first, with a backup.'],
      dataExport: `File text is sent to ${d.activeProviderDestination()} when Keo reads it.`,
    }),
    auditView: () => ({}),
    async execute(i, ctx) {
      if (!d.openCodeFolder) throw new CapabilityError('unavailable', 'Opening a folder as a project is not available here.', { dispatched: 'no' });
      const dir = fs.realpathSync(i.folder);
      return { ...d.openCodeFolder(dir, i.name ?? null, ctx.conversationId ?? null), folder: dir };
    },
  });

  return [list, read, map, search, review, notes, git, write, editFile, change, move, check, run, openFolder];
}

/** The project lists the tool for this check (TypeScript, ESLint, Vitest, Jest) but it is not installed yet. */
function needsInstall(root: string, kind: string): boolean {
  if (!fs.existsSync(path.join(root, 'package.json'))) return false;
  if (!fs.existsSync(path.join(root, 'node_modules'))) return true;
  let deps: Record<string, unknown> = {};
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies?: object; devDependencies?: object };
    deps = { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    return false;
  }
  const tool = ({ typecheck: ['typescript'], lint: ['eslint'], test: ['vitest', 'jest'] } as Record<string, string[]>)[kind] ?? [];
  return tool.some((t) => t in deps && !fs.existsSync(path.join(root, 'node_modules', t)));
}

/** Why a folder cannot be a code project (missing, a file, a drive or system folder, the whole user folder), or null. */
export function codeFolderProblem(folder: string): string | null {
  if (!path.isAbsolute(folder)) return 'Give the folder’s full path (files__search finds it by name).';
  let st: fs.Stats;
  try {
    st = fs.statSync(folder);
  } catch {
    return `There is no folder ${folder}. files__search can find it by name.`;
  }
  if (!st.isDirectory()) return `${folder} is a file, not a folder: use its folder.`;
  const real = path.resolve(fs.realpathSync(folder)).replace(/[\\/]+$/, '');
  const lower = real.toLowerCase();
  const home = os.homedir().replace(/[\\/]+$/, '').toLowerCase();
  if (/^[a-z]:$/i.test(real) || real === '' || lower === home || path.dirname(real) === real) return 'That is a whole drive or the whole user folder: choose the project’s own folder.';
  const system = [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData, process.env.APPDATA, process.env.LOCALAPPDATA].filter(Boolean).map((p) => p!.toLowerCase());
  // Temp folders (downloads unpacked there, test projects) are fine.
  const temp = os.tmpdir().toLowerCase();
  if (!(lower === temp || lower.startsWith(`${temp}\\`)) && system.some((s) => lower === s || lower.startsWith(`${s}\\`))) return 'That is a system or app-data folder, not a code project.';
  return null;
}

/** Runs one check command in the project folder with a time limit (the whole process tree is stopped at the limit). */
export function runCheck(root: string, c: CheckCommand, timeoutMs: number, signal: AbortSignal, spawnImpl: typeof spawn = spawn): Promise<{ exitCode: number | null; timedOut: boolean; output: string; ms: number }> {
  const cwd = fs.realpathSync(root);
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    // npm is a .cmd file: cmd.exe starts it (its arguments are fixed words, never the user's text).
    const [prog, args] = c.program === 'npm' ? [process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `npm ${c.args.join(' ')}`]] : [c.program, c.args];
    const p = spawnImpl(prog, args, { cwd, shell: false, windowsHide: true, env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' } });
    let out = '';
    const add = (b: Buffer) => {
      out = (out + b.toString('utf8')).slice(-200_000);
    };
    p.stdout?.on('data', add);
    p.stderr?.on('data', add);
    let timedOut = false;
    const kill = () => {
      if (p.pid) spawnImpl('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, shell: false });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    signal.addEventListener('abort', kill, { once: true });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(new CapabilityError('run_failed', `Could not start ${c.program}: ${e.message}`, { dispatched: 'no' }));
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, timedOut, output: out, ms: Date.now() - t0 });
    });
  });
}
