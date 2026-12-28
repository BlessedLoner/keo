import { z } from 'zod';
import type { Outreach } from '../outreach/outreach';
import { CapabilityError, defineCapability, type AnyCapability } from './types';

/**
 * Outreach for the model: starting a search for businesses, adding the ones a research helper found,
 * and saying how a campaign is going. Approving and sending happen only on the Outreach page, where
 * the user reviews every email: there is no tool for either.
 */
export function outreachCapabilities(d: { outreach: () => Outreach }): AnyCapability[] {
  const add = defineCapability({
    id: 'outreach.add_contacts',
    category: 'context',
    version: '1.0.0',
    title: 'Add contacts to an outreach campaign',
    description:
      'Add businesses you found to an outreach campaign (the campaign id is in your task). For each: company, website, email, source = the exact page address where that email is shown on the business’s own site (Keo opens it to check; addresses not on it are refused, never guess one), does = what they do in a few words, fit = why the user’s offer suits them (one short honest sentence), fact = one real specific thing from their site, match = how likely they can say yes to this offer (strong, possible or weak), check = one rule on their site the user must be sure of first (empty when none), and name/role only when the page gives a contact person. When their site shows no address but has a contact form: leave email empty and give the form’s page as source. Nothing is emailed: the user reviews drafts later.',
    input: z
      .object({
        campaign: z.string().min(4).max(60),
        contacts: z
          .array(
            z
              .object({
                company: z.string().trim().min(1).max(120),
                website: z.string().trim().max(300).default(''),
                email: z.string().trim().max(254).default(''),
                source: z.string().trim().min(8).max(300),
                does: z.string().trim().max(160).default(''),
                fit: z.string().trim().max(240).default(''),
                fact: z.string().trim().max(400).default(''),
                match: z.enum(['strong', 'possible', 'weak']).optional(),
                check: z.string().trim().max(240).default(''),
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

  const begin = defineCapability({
    id: 'outreach.start_campaign',
    category: 'context',
    version: '1.0.0',
    title: 'Start an outreach campaign',
    description:
      'When the user asks you to find businesses or organisations to write to by email ("find me 20 bakeries in Lagos to offer my photos"): creates an outreach campaign and starts a helper that finds them with their public email. Needs who to reach and what the user offers or asks for — ask the user if they did not say. Nothing is emailed: they read, approve and send on the Outreach page (left bar). Only when the user asked for it in this conversation, once per request.',
    input: z
      .object({
        name: z.string().trim().min(1).max(60),
        audience: z.string().trim().min(4).max(500),
        offer: z.string().trim().min(8).max(1500),
        count: z.number().int().min(3).max(50).default(15),
      })
      .strict(),
    output: z.object({ campaign: z.string(), looking_for: z.number(), next: z.string() }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: false,
    timeoutMs: 30_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'The campaign is on the Outreach page and its search is running.',
    autonomy: () => ({ tier: 'routine' }),
    preview: (i) => ({ summary: `Look for ${i.count} businesses to write to: ${i.audience}`, target: null, consequences: ['Nothing is emailed; you review every email first.'], dataExport: null }),
    auditView: (i) => ({ count: i.count }),
    async execute(i) {
      try {
        const o = d.outreach();
        const c = o.create({ name: i.name, audience: i.audience, offer: i.offer });
        o.research(c.id, i.count);
        return { campaign: c.id, looking_for: i.count, next: 'The businesses appear on the Outreach page as they are found. There the user has Keo write the emails, reads them, and approves what is sent.' };
      } catch (e) {
        throw new CapabilityError('refused', e instanceof Error ? e.message : String(e), { dispatched: 'no' });
      }
    },
  });

  const status = defineCapability({
    id: 'outreach.status',
    category: 'context',
    version: '1.0.0',
    title: 'See how outreach is going',
    description: 'The user’s outreach campaigns: how many businesses were found, emails waiting for approval, sent, answered, and who replied.',
    input: z.object({}).strict(),
    output: z.object({
      campaigns: z.array(z.object({ name: z.string(), state: z.string(), businesses: z.number(), to_approve: z.number(), sent: z.number(), replied: z.array(z.object({ company: z.string(), means: z.string(), said: z.string() })), won: z.number() })),
    }),
    risk: 'low',
    approval: 'never',
    permissions: [],
    consequential: false,
    idempotent: true,
    timeoutMs: 10_000,
    maxAttempts: 1,
    modelVisible: true,
    verificationPolicy: 'Read from the saved campaigns.',
    autonomy: () => ({ tier: 'routine' }),
    preview: () => ({ summary: 'Look at your outreach campaigns', target: null, consequences: [], dataExport: null }),
    auditView: () => ({}),
    async execute() {
      return {
        campaigns: d
          .outreach()
          .overview()
          .campaigns.slice(0, 20)
          .map((c) => {
            const live = c.contacts.filter((k) => k.state !== 'removed');
            return {
              name: c.name,
              state: c.state,
              businesses: live.length,
              to_approve: live.filter((k) => k.state === 'drafted').length,
              sent: live.filter((k) => k.sentAt).length,
              replied: live.filter((k) => k.state === 'replied').slice(0, 20).map((k) => ({ company: k.company, means: k.interest ?? 'not sorted yet', said: (k.reply?.snippet ?? '').slice(0, 200) })),
              won: live.filter((k) => k.won).length,
            };
          }),
      };
    },
  });
  return [add, begin, status];
}
