import { composes, parseLive, splitInstructions, type LiveCommand } from '../../shared/liveCommands';
import type { LiveRunResult } from './liveMode';

/**
 * What the user says to their PC on a phone call ("open Chrome and search for running shoes"), done at
 * once with Live's own steps, no AI in between. Only plain steps: whatever these cannot do (or what
 * sends, pays or deletes) is left to Keo's agent, which asks for approval as always.
 */
export type WhileBusy = 'change' | 'after' | 'new';
/**
 * Said while Keo is still on the last thing: a change to it ("no, the blue one"), something for when
 * it is done ("then email it to Ada"), or something new to do next to it.
 */
export function whileBusy(text: string): WhileBusy {
  const t = text.trim();
  if (/\b(when|once|after) (it|that|this|you|they)\b|^(and )?(then|after that|afterwards|next)\b/i.test(t)) return 'after';
  if (/^(no|nope|actually|sorry|wait|instead|make (it|that|them)|change|not |i meant|i mean)\b|\binstead\b/i.test(t)) return 'change';
  // About what Keo is making now ("email it to Ada"): it must exist first.
  return /\b(it|that|this|them|those)\b/i.test(t) ? 'after' : 'new';
}

export type PhoneSteps =
  /** All of it is done; what to say. */
  | { done: true; say: string }
  /** For the agent: what was already done (never to be done twice). */
  | { done: false; already: string[] };

/** Apps whose window shows one document: a new page when they were already open (as in Live mode). */
const DOC_APPS = /^(notepad|wordpad|winword|code|notepad\+\+|sublime_text|obsidian)$/i;

export async function phoneSteps(text: string, run: (capabilityId: string, input: unknown) => Promise<LiveRunResult>, settleMs = 900): Promise<PhoneSteps> {
  const steps = splitInstructions(text).map((p) => parseLive(p));
  // One part that is not a plain step: the agent does the whole request, in one go.
  if (!steps.length || steps.some((c) => !c || c.kind === 'control' || composes(c))) return { done: false, already: [] };
  const did: string[] = [];
  let opened = false;
  for (let i = 0; i < steps.length; i++) {
    const c = steps[i] as LiveCommand;
    if (opened && settleMs) await new Promise((r) => setTimeout(r, settleMs));
    opened = c.kind === 'open';
    const r = await one(c, run, steps[i + 1]?.kind === 'type');
    if (typeof r !== 'string') {
      if (r.ask) return { done: true, say: r.ask };
      return { done: false, already: did };
    }
    did.push(r);
  }
  return { done: true, say: did.length === 1 ? did[0]! : `Done. ${did[did.length - 1]}` };
}

/** One step: what was done, a question for the user, or nothing (it did not work). */
async function one(c: LiveCommand, run: (id: string, input: unknown) => Promise<LiveRunResult>, thenTypes: boolean): Promise<string | { ask?: string }> {
  switch (c.kind) {
    case 'open': {
      const r = await run('apps.open', { query: c.app, glance: false });
      if (!r.ok) return {};
      const res = r.result as { action?: string; window?: { processName?: string } | null } | null;
      // Words never go into a file the user did not name.
      if (thenTypes && res?.action === 'switched' && DOC_APPS.test(res.window?.processName ?? '') && !(await run('computer.keys', { combo: 'ctrl+n' })).ok) return {};
      return `Opened ${c.app}.`;
    }
    case 'search': {
      if (!(await run('computer.quick', { do: 'type', target: 'the search box', text: c.query, mode: 'replace' })).ok) return {};
      return (await run('computer.keys', { combo: 'enter' })).ok ? `Searched for ${c.query}.` : {};
    }
    case 'click': {
      const r = await run('computer.quick', { do: c.how, target: c.target });
      if (!r.ok) return {};
      const choices = (r.result as { choices?: string[] } | null)?.choices;
      if (choices?.length) return { ask: `I see ${choices.length} of those. Which one: ${choices.slice(0, 2).map((x) => x.replace(/^\w+ /, '').replace(/,.*$/, '')).join(', or ')}?` };
      return `Clicked ${c.target}.`;
    }
    case 'type':
      return (await run('computer.quick', { do: 'type', text: c.text, ...(c.target ? { target: c.target } : {}), ...(c.add ? { mode: 'add' } : {}) })).ok ? 'Typed it.' : {};
    case 'keys':
      return (await run('computer.keys', { combo: c.combo })).ok ? 'Done.' : {};
    case 'scroll':
      return (await run('computer.keys', { combo: c.direction === 'down' ? 'pagedown' : 'pageup', repeat: Math.max(1, Math.min(10, Math.round(c.amount / 3))) })).ok ? 'Done.' : {};
    default:
      return {};
  }
}
