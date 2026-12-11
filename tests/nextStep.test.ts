import { describe, expect, it } from 'vitest';
import { nextStepCapabilities } from '../src/main/capabilities/nextStep';
import { syncMeta } from '../src/main/sync/chatSync';

const show = nextStepCapabilities()[0]!;
const ctx = {} as never;

describe('next-step box', () => {
  it('shows a recap with one question and up to three answer buttons, recommendation first', async () => {
    const input = show.input.parse({ recap: 'The painting is done; 2 spots still differ.', question: 'Repaint those spots?', options: ['Repaint them', 'Leave it'] });
    const out = (await show.execute(input as never, ctx)) as { nextStep: { recap: string; question?: string; options: string[] } };
    expect(out.nextStep).toEqual({ recap: 'The painting is done; 2 spots still differ.', question: 'Repaint those spots?', options: ['Repaint them', 'Leave it'] });
    expect(show.approval).toBe('never');
  });

  it('has no buttons without a question, and never more than three', async () => {
    const out = (await show.execute(show.input.parse({ recap: 'Saved to Documents.', options: ['Open it'] }) as never, ctx)) as { nextStep: { options: string[] } };
    expect(out.nextStep.options).toEqual([]);
    expect(() => show.input.parse({ recap: 'Done.', question: 'Which?', options: ['a', 'b', 'c', 'd'] })).toThrow();
  });

  it('goes to the phone with the synced chat (trimmed), next to the step it belongs to', () => {
    const meta = syncMeta(JSON.stringify({ tools: [{ callId: 'c', capabilityId: 'keo.next_step', summary: 'Ask', outcome: 'executed', detail: 'x', nextStep: { recap: 'Done.', question: 'Publish it?', options: ['Publish', 'Not yet'] } }] }));
    expect(meta.tools).toEqual([{ capabilityId: 'keo.next_step', summary: 'Ask', outcome: 'executed', nextStep: { recap: 'Done.', question: 'Publish it?', options: ['Publish', 'Not yet'] } }]);
  });
});
