/**
 * Work mode (opt-in, per project, off by default): like Claude Code's accept-edits/auto mode. Inside a
 * project the user switched it on for, Keo edits files, runs the project's checks and scripts, runs
 * safe terminal commands and commits — without a click each time — so it can change, test and fix
 * until the goal is done. Anything outside the project, or that sends, publishes, deploys, pushes,
 * installs from the internet or deletes, still asks. Every action is in the activity log.
 */

/** Settings this reads (Settings.work). */
export interface WorkSettings {
  projects: Record<string, boolean>;
}

/** Script names that reach outside the computer (publish, deploy, push…): always a click. */
const OUTWARD_SCRIPT = /(deploy|publish|release|push|upload|ship|prod|submit|send|sync|login|logout|migrate)/i;

/** Tools Work mode may run on its own inside the project (with the checks below). */
const WORK_TOOLS = new Set(['files.write', 'files.edit', 'files.change', 'files.check', 'files.run_script', 'terminal.run']);

/** True when the project has Work mode on and this action may run without asking. */
export function workModeAllows(capabilityId: string, input: unknown, work: WorkSettings | undefined, risky?: (command: string) => string | null): boolean {
  if (!work || !WORK_TOOLS.has(capabilityId) || !input || typeof input !== 'object') return false;
  const i = input as Record<string, unknown>;
  const projectId = typeof i.projectId === 'string' ? i.projectId : null;
  if (!projectId || work.projects[projectId] !== true) return false;
  switch (capabilityId) {
    case 'files.check':
      // Installing downloads code from the internet and runs its install scripts: the user says yes.
      return i.kind !== 'install';
    case 'files.run_script':
      return typeof i.script === 'string' && !OUTWARD_SCRIPT.test(i.script);
    case 'terminal.run':
      return typeof i.command === 'string' && !!risky && risky(i.command) === null;
    default:
      return true;
  }
}
