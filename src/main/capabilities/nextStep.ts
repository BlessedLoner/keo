import { z } from 'zod';
import { defineCapability, type AnyCapability } from './types';

/** The box at the end of a piece of work: what is done, and the one decision left to the user, as buttons. */
export const NextStep = z
  .object({
    recap: z.string().trim().min(2).max(400).describe('Two or three short sentences: what is now done or changed, and what is not (not checked, not saved, not sent).'),
    question: z.string().trim().min(2).max(140).optional().describe('The ONE decision or go-ahead left to the user, as a short question. Leave out when nothing waits on them.'),
    options: z.array(z.string().trim().min(1).max(40)).max(3).default([]).describe('1–3 short answers as buttons (1–4 words), your recommendation first. Each button sends its words as the user’s reply.'),
  })
  .strict();
export type NextStepCard = z.infer<typeof NextStep>;

export const NEXT_STEP_HOW_TO =
  'Show the user a next-step box under your reply: a short recap of what is done and, when the user has a decision or a go-ahead to give, ONE question with 1–3 answer buttons (your recommendation first). Use it as the LAST step when you finish a piece of work for the user — a drawing or painting, a build or website, a Studio video or edit, a document, a long task — and something waits on them: repaint the spots Keo found, save or export it, publish it, try another version, continue. It also shows on the user’s phone. Never use it for safety approvals (Keo asks for those itself, with Approve), for small talk, or to ask more than one thing. Without a question it is just the recap. Keep your reply short when you use it: the box says the rest.';

export function nextStepCapabilities(): AnyCapability[] {
  const show = defineCapability({
    id: 'keo.next_step',
    version: '1.0.0',
    title: 'Show the next step',
    description: NEXT_STEP_HOW_TO,
    input: NextStep,
    output: z.object({ shown: z.boolean(), note: z.string(), nextStep: NextStep }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: true,
    maxAttempts: 1,
    modelVisible: true,
    timeoutMs: 5_000,
    verificationPolicy: 'Shown in Keo and on the phone only; a button only sends its words as the user’s reply.',
    autonomy: () => ({ tier: 'routine' }),
    preview: (i) => ({ summary: i.question ? `Ask: ${i.question}` : 'Show what is done', target: null, consequences: ['Shown in Keo only.'], dataExport: null }),
    auditView: (i) => ({ question: !!i.question, options: i.options.length }),
    async execute(i) {
      // Buttons need a question; a question needs nothing more (the user can type an answer).
      const card: NextStepCard = { recap: i.recap, ...(i.question ? { question: i.question } : {}), options: i.question ? i.options : [] };
      return { shown: true, note: 'The user sees this box under your reply (and on their phone). End your turn now; their answer comes as their next message.', nextStep: card };
    },
  });
  return [show];
}
