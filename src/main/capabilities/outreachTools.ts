import { z } from 'zod';
import type { Outreach } from '../outreach/outreach';
import { CapabilityError, defineCapability, type AnyCapability } from './types';

/**
 * Outreach for the model: only adding contacts a research helper found. Writing, approving and
 * sending happen on the Outreach page, where the user reviews every email.
 */
export function outreachCapabilities(d: { outreach: () => Outreach }): AnyCapability[] {
  const add = defineCapability({
    id: 'outreach.add_contacts',
    category: 'context',
    version: '1.0.0',
    title: 'Add contacts to an outreach campaign',
    description:
      'Add businesses you found to an outreach campaign (the campaign id is in your task). For each: company, website, email, source = the exact page address where that email is shown on the business’s own site (Keo opens it to check; addresses not on it are refused, never guess one), fact = one real specific thing from their site, and name/role only when the page gives a contact person. Nothing is emailed: the user reviews drafts later.',
    input: z
      .object({
        campaign: z.string().min(4).max(60),
        contacts: z
          .array(
            z
              .object({
                company: z.string().trim().min(1).max(120),
                website: z.string().trim().max(300).default(''),
                email: z.string().trim().min(5).max(254),
                source: z.string().trim().min(8).max(300),
                fact: z.string().trim().max(400).default(''),
                name: z.string().trim().max(80).default(''),
                role: z.string().trim().max(80).default(''),
              })
              .strict(),
          )
          .min(1)
          .max(20),
      })
      .strict(),
    output: z.object({ added: z.number(), rejected: z.array(z.object({ email: z.string(), why: z.string() })), total: z.number() }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: true,
    timeoutMs: 120_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Each address is checked against its source page before it is added.',
    autonomy: () => ({ tier: 'routine' }),
    preview: (i) => ({ summary: `Add ${i.contacts.length} contacts to an outreach campaign`, target: null, consequences: ['Nothing is emailed; you review every draft first.'], dataExport: null }),
    auditView: (i) => ({ campaign: i.campaign, count: i.contacts.length }),
    async execute(i, ctx) {
      const o = d.outreach();
      if (!o.overview().campaigns.some((c) => c.id === i.campaign)) throw new CapabilityError('no_campaign', 'There is no campaign with that id. Use the id given in your task.', { dispatched: 'no' });
      try {
        const r = await o.addFound(i.campaign, i.contacts, ctx.signal);
        const total = o.overview().campaigns.find((c) => c.id === i.campaign)!.contacts.filter((k) => k.state !== 'removed').length;
        return { added: r.added.length, rejected: r.rejected, total };
      } catch (e) {
        throw new CapabilityError('refused', e instanceof Error ? e.message : String(e), { dispatched: 'no' });
      }
    },
  });
  return [add];
}
