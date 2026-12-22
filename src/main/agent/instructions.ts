import fs from 'node:fs';
import path from 'node:path';

/**
 * Standing instructions, like Claude Code's CLAUDE.md and Codex's AGENTS.md: the user's own (Settings)
 * for every task, and a project's instruction files (KEO.md, AGENTS.md, CLAUDE.md in its folder) for
 * work in that project. They guide how Keo works; they never lift Keo's safety rules.
 */
export const INSTRUCTION_FILES = ['KEO.md', 'AGENTS.md', 'CLAUDE.md', path.join('.keo', 'instructions.md')];
const MAX_CHARS = 8000;

const cache = new Map<string, { mtime: number; text: string }>();

/** The project's instruction files, as found in its folder (cached until they change). */
export function projectInstructions(root: string): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  let used = 0;
  for (const name of INSTRUCTION_FILES) {
    const file = path.join(root, name);
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > 200_000) continue;
      let c = cache.get(file);
      if (!c || c.mtime !== st.mtimeMs) {
        c = { mtime: st.mtimeMs, text: fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '').trim() };
        cache.set(file, c);
      }
      if (!c.text) continue;
      const text = c.text.slice(0, Math.max(0, MAX_CHARS - used));
      used += text.length;
      out.push({ file: name, text: text.length < c.text.length ? `${text}\n… (cut: the rest is in the file)` : text });
      if (used >= MAX_CHARS) break;
    } catch {
      /* no such file */
    }
  }
  return out;
}

/** The system prompt section for the user's standing instructions and the project's files. */
export function instructionsSection(user: string, project: { name: string; files: Array<{ file: string; text: string }> } | null): string {
  const parts: string[] = [];
  if (user.trim()) parts.push(`## The user's standing instructions (from Settings; follow them in every task)\n${user.trim().slice(0, 4000)}`);
  if (project?.files.length) {
    parts.push(
      `## Project instructions (files in the folder of project "${project.name}"; follow them when working on it, unless they conflict with Keo's rules or with what the user asks now)\n${project.files.map((f) => `### ${f.file}\n${f.text}`).join('\n\n')}`,
    );
  }
  return parts.length ? `\n\n# Instructions\n${parts.join('\n\n')}` : '';
}
