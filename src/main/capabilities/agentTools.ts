import { z } from 'zod';
import type { Agents } from '../agents/agents';
import type { MyDetailsStore } from '../agents/myDetails';
import { CapabilityError, defineCapability, type AnyCapability } from './types';

/**
 * Keo Agents for the model: start a helper (its own browser window, in the background) for a task
 * on websites, such as applying for jobs or signing up for an event with the user's saved details.
 */
export function agentCapabilities(d: { agents: () => Agents; details: MyDetailsStore; webOn: () => boolean; inJob: (conversationId: string | null) => boolean }): AnyCapability[] {
  const start = defineCapability({
    id: 'agents.start',
    category: 'context',
    version: '1.0.0',
    title: 'Start a Keo Agent',
    description:
      'Start a Keo Agent: a helper that works on websites in its OWN window of Keo’s browser, in the background, while the user does other things — filling forms with the user’s saved details (Settings → My details), applying for jobs, signing up for events, collecting information across sites. Use one helper per site or per independent task (up to a few at once); give each a complete task in plain words, with the web address when known. The user can watch, take over and hand back in Tasks → Agents. Anything that submits, sends, signs up or pays still asks the user first; helpers never do CAPTCHAs, codes, passwords or sign-ins. Not for work on the user’s desktop apps.',
    input: z
      .object({
        title: z.string().trim().min(3).max(80).describe('Short name for the Agents panel, e.g. "Apply: Acme marketing role"'),
        task: z.string().trim().min(10).max(4000).describe('The whole task for the helper, in plain words, with the site address when known'),
      })
      .strict(),
    output: z.object({ helper: z.string(), title: z.string(), state: z.string(), detailsSaved: z.boolean(), note: z.string() }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: false,
    timeoutMs: 10_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'The helper is queued as a background job; its own steps go through the usual approvals.',
    unavailableReason: () => (d.webOn() ? null : 'Keo Agents work in Keo’s browser, which is off. The user can turn it on in Settings → Web (“Let Keo work in websites”).'),
    autonomy: () => ({ tier: 'routine' }),
    preview: (i) => ({ summary: `Start a helper: ${i.title}`, target: null, consequences: ['A helper works in its own window of Keo’s browser; anything it submits asks you first.'], dataExport: 'Your saved details go to the AI with the task.' }),
    auditView: (i) => ({ titleLength: i.title.length, taskLength: i.task.length }),
    async execute(i, ctx) {
      if (d.inJob(ctx.conversationId)) throw new CapabilityError('nested_job', 'A helper cannot start another helper. Do the work here, or report back so the user can start more.', { dispatched: 'no' });
      if (!ctx.conversationId) throw new CapabilityError('no_conversation', 'Helpers are started from a conversation.', { dispatched: 'no' });
      const job = d.agents().start(i.task, i.title, ctx.conversationId);
      const saved = d.details.filled();
      return {
        helper: job.id,
        title: job.title,
        state: job.state,
        detailsSaved: saved,
        note: `${job.state === 'queued' ? 'Waiting for a free helper; it starts by itself.' : 'Working now.'} The user can watch it in Tasks → Agents; its report comes back here.${saved ? '' : ' The user has not saved their details yet (Settings → My details): the helper will ask for what forms need.'}`,
      };
    },
  });
  return [start];
}
