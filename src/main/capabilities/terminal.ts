import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { z } from 'zod';
import type { Settings } from '../../shared/settings';
import { inside, redactSecrets } from '../projects/workspace';
import { CapabilityError, defineCapability, type AnyCapability } from './types';

/**
 * A terminal inside a project's folder, like Claude Code's and Codex's: run a command (build tools,
 * tests, scripts, git add/commit/branch, node, python…) and get its exit code and output. The user
 * approves each command — unless Work mode is on for the project and the command is a safe one (see
 * riskyCommand). It starts in the project folder and never in Keo's own.
 */

/**
 * Why a command must always be approved by the user, or null when it only works inside the project.
 * Errs on the side of asking: anything that deletes, reaches the internet, publishes, changes the
 * system, stops programs, or names a place outside the project asks.
 */
export function riskyCommand(command: string): string | null {
  const c = ` ${command.replace(/\s+/g, ' ').trim()} `;
  const has = (re: RegExp) => re.test(c);
  if (/[\r\n]/.test(command)) return 'It has more than one line.';
  if (has(/(^|[\s;|&(])(rm|del|erase|rmdir|rd|remove-item|ri|rimraf|shred|unlink)(\s|$)/i) || has(/\bgit (clean|reset --hard|checkout --|restore|stash drop|branch -D|push|rebase|filter-branch)\b/i)) return 'It deletes or rewrites files or history.';
  if (has(/\b(format|diskpart|bcdedit|reg|regedit|sc|schtasks|netsh|setx|shutdown|takeown|icacls|cacls|attrib|bitsadmin|wmic|mountvol|cipher|vssadmin)(\s|\.exe|$)/i) || has(/\b(set-itemproperty|new-itemproperty|set-executionpolicy|restart-computer|stop-computer|set-service|new-service|register-scheduledtask|start-process|invoke-expression|iex|add-type)\b/i) || has(/(^|[\s;|&(])(enable|disable)-[a-z]+\b/i)) return 'It changes Windows settings or starts other programs.';
  if (has(/\b(stop-process|taskkill|kill|pkill|killall)\b/i)) return 'It stops programs.';
  if (has(/\b(curl|wget|invoke-webrequest|iwr|invoke-restmethod|irm|start-bitstransfer|ssh|scp|sftp|ftp|telnet|nc|ncat)\b/i) || has(/\bgit (clone|fetch|pull|push|remote add|submodule)\b/i)) return 'It reaches the internet.';
  if (has(/\b(npm|pnpm|yarn|bun) (i|install|add|ci|update|up|upgrade|remove|uninstall|rm|link|publish|unpublish|login|adduser|deprecate|dist-tag|owner|exec)\b/i) || has(/\b(pip3?|pipx|poetry|uv|conda|cargo|go|gem|composer|dotnet|winget|choco|scoop|brew|apt|apt-get) (install|add|update|upgrade|uninstall|remove|get|publish)\b/i) || has(/\bnpx (-y|--yes|-p|--package)\b/i)) return 'It installs, removes or publishes packages.';
  if (has(/\b(vercel|netlify|firebase|eas|gh|heroku|flyctl|wrangler|railway|aws|az|gcloud|docker|kubectl|terraform|surge)\b/i) || has(/\b(deploy|publish|release)\b/i)) return 'It publishes or deploys.';
  // Places outside the project: a drive, a network path, the home folder, environment folders, "..".
  if (has(/(^|[\s"'=(<>|])[a-z]:[\\/]/i) || has(/\\\\[\w.-]+\\/) || has(/(^|[\s"'=])(~|\/)[\\/]?/) || has(/\$env:|%[a-z_]+%|\$home\b|\$profile\b/i) || has(/(^|[\s"'\\/=])\.\.([\\/]|\s|$)/)) return 'It names a place outside the project folder.';
  if (has(/-enc(odedcommand)?\b/i) || has(/frombase64string/i)) return 'It hides what it runs.';
  return null;
}

const ProjectId = z.string().trim().min(1).max(80).describe('Project id from project__list');

function rootOf(s: Settings, projectId: string): string {
  const root = s.projectWorkspaces[projectId];
  if (!root) throw new CapabilityError('no_workspace', 'This project has no folder yet. The user can choose one in Projects → Workspace folder.', { dispatched: 'no' });
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new CapabilityError('workspace_missing', 'The project folder no longer exists. The user can choose it again in Projects.', { dispatched: 'no' });
  return root;
}

/** Keeps the start and the end of long output (where errors and summaries are). */
export function clip(out: string, max = 12_000): string {
  if (out.length <= max) return out;
  const head = Math.floor(max * 0.3);
  return `${out.slice(0, head)}\n… (${out.length - max} characters cut) …\n${out.slice(-(max - head))}`;
}

export interface RunResult {
  exitCode: number | null;
  timedOut: boolean;
  output: string;
  ms: number;
}

/** Runs one command in a folder (PowerShell on Windows, sh elsewhere), with a time limit. */
export function runCommand(cwd: string, command: string, timeoutMs: number, signal: AbortSignal, spawnImpl: typeof spawn = spawn): Promise<RunResult> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32';
    const exe = win ? `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe` : '/bin/sh';
    const args = win ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `$ProgressPreference='SilentlyContinue'; ${command}; exit $LASTEXITCODE`] : ['-c', command];
    // No prompts (git, npx, npm) and no colours; npx never downloads a package on its own.
    const p = spawnImpl(exe, args, { cwd, shell: false, windowsHide: true, env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0', npm_config_yes: 'false' } });
    let out = '';
    const add = (d: Buffer) => {
      out += d.toString('utf8');
      if (out.length > 400_000) out = `${out.slice(0, 50_000)}\n…\n${out.slice(-300_000)}`;
    };
    p.stdout?.on('data', add);
    p.stderr?.on('data', add);
    let timedOut = false;
    const kill = () => {
      if (!p.pid) return;
      if (win) spawnImpl('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, shell: false });
      else p.kill('SIGKILL');
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    signal.addEventListener('abort', kill, { once: true });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(new CapabilityError('run_failed', `Could not start the terminal: ${e.message}`, { dispatched: 'no' }));
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, timedOut, output: clip(redactSecrets(out)), ms: Date.now() - t0 });
    });
  });
}

export function terminalCapabilities(o: { spawnImpl?: typeof spawn } = {}): AnyCapability[] {
  const run = defineCapability({
    id: 'terminal.run',
    version: '1.0.0',
    title: 'Run a command in the project',
    description:
      'Run ONE terminal command in the project’s folder (PowerShell on Windows) and get its exit code and output: build tools, tests, linters, node/python scripts, git status/diff/add/commit/branch/switch, listing files. `cwd`: a sub-folder of the project to run in. Use it to build, test and prove changes; read the output, fix and run again. The user approves each command unless Work mode is on for the project; commands that delete, install, reach the internet, publish or touch places outside the project always ask. Never start servers that keep running (they are stopped at the time limit) — use the project’s check or a one-off command.',
    input: z
      .object({
        projectId: ProjectId,
        command: z.string().trim().min(1).max(2000),
        cwd: z.string().trim().max(300).optional().describe('Sub-folder of the project, e.g. "web"'),
        timeoutSeconds: z.number().int().min(5).max(900).default(180),
      })
      .strict(),
    output: z.object({ command: z.string(), exitCode: z.number().nullable(), timedOut: z.boolean(), output: z.string(), ms: z.number() }),
    risk: 'high',
    approval: 'always',
    permissions: [],
    consequential: true,
    idempotent: false,
    timeoutMs: 960_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Exit code 0 means the command succeeded.',
    autonomy: (i) => ({ tier: 'critical', reason: riskyCommand(i.command) ?? 'It runs a command on your computer.' }),
    precheck: (i, s) => {
      if (!s.projectWorkspaces[i.projectId]) return 'This project has no folder yet.';
      if (i.cwd) {
        try {
          inside(s.projectWorkspaces[i.projectId]!, i.cwd);
        } catch {
          return 'cwd must be a folder inside the project.';
        }
      }
      return null;
    },
    preview: (i, s) => {
      const risky = riskyCommand(i.command);
      return {
        summary: `Run “${i.command.length > 90 ? `${i.command.slice(0, 87)}…` : i.command}” in the project`,
        target: s.projectWorkspaces[i.projectId] ?? null,
        consequences: [`Command: ${i.command}`, ...(risky ? [`Asks first: ${risky}`] : []), `Stops after ${i.timeoutSeconds} s.`],
        dataExport: null,
      };
    },
    auditView: (i) => ({ projectId: i.projectId, command: i.command.slice(0, 300), cwd: i.cwd ?? null }),
    async execute(i, ctx) {
      const root = fs.realpathSync(rootOf(ctx.settings, i.projectId));
      const cwd = i.cwd ? inside(root, i.cwd) : root;
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new CapabilityError('not_found', `There is no folder ${i.cwd} in the project.`, { dispatched: 'no' });
      const r = await runCommand(cwd, i.command, i.timeoutSeconds * 1000, ctx.signal, o.spawnImpl);
      return { command: i.command, ...r };
    },
    async verify(_i, out) {
      if (out.timedOut) return { verified: false, detail: `Stopped after the time limit (${Math.round(out.ms / 1000)} s).` };
      return out.exitCode === 0 ? { verified: true, detail: `Finished in ${Math.round(out.ms / 1000)} s.` } : { verified: false, detail: `Failed with exit code ${out.exitCode}. Read the output, fix, and run it again.` };
    },
  });
  return [run];
}
