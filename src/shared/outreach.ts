/**
 * Outreach: the user reaches businesses by email from their own account. Keo finds public business
 * contacts (with where each was found), writes a personal email for each, and sends only what the
 * user approved, spread through their working hours under a daily limit. It watches for replies,
 * honours "no thanks" for good, and sends at most one follow-up.
 */

export type ContactState =
  | 'new' // added, no draft yet
  | 'drafted' // draft written, waiting for the user's approval
  | 'approved' // approved, waiting in the send queue
  | 'sent' // first email sent, no answer yet
  | 'followed_up' // the one follow-up was sent, no answer yet
  | 'replied' // they answered: Keo stops and tells the user
  | 'auto_reply' // an out-of-office answer (the follow-up still goes)
  | 'opted_out' // "no thanks": never emailed again
  | 'bounced' // the address did not take the email
  | 'failed' // sending failed (see error)
  | 'removed'; // the user took it out

export interface OutreachContact {
  id: string;
  company: string;
  website: string;
  name: string;
  role: string;
  email: string;
  /** Where the address was found (a page address), or "your list". */
  source: string;
  /** Something real about the business (from its site), used to make the email personal. */
  fact: string;
  addedBy: 'you' | 'research';
  state: ContactState;
  subject: string;
  body: string;
  /** The one follow-up's text (sent in the same thread only if there is no answer). */
  followBody: string;
  /** Fingerprint of the exact text the user approved; any edit clears it. */
  approvedHash: string | null;
  sentAt: string | null;
  messageId: string | null;
  followedUpAt: string | null;
  reply: { at: string; kind: 'replied' | 'auto_reply' | 'opted_out' | 'bounced'; from: string; snippet: string; ref?: string } | null;
  error: string | null;
  /** Addresses of theirs that already came back. */
  dead?: string[];
  /** Keo looked for more addresses after this one failed. */
  looked?: boolean;
  /** Other addresses of theirs that their own page shows. */
  others?: string[];
  /** How well they suit what the user offers. */
  match?: Match;
  /** Something on their site the user must check first ("only backs founders aged 18–25"); empty = nothing found. */
  check?: string;
  /** Their contact form's page, for a business that shows no address. */
  form?: string;
  /** The helper filling in their form, and that the message went that way. */
  formJobId?: string | null;
  via?: 'form';
  /** The second follow-up, sent only when the campaign has two and it was approved with the email. */
  followBody2?: string;
  approved2?: string | null;
  followedUp2At?: string | null;
  /** What the business does, in a few words (from its own site). */
  does?: string;
  /** Why what the user offers suits them. */
  fit?: string;
  /** Keo read their site before writing (so `fact` is their own words). */
  siteRead?: boolean;
  /** The conversation since they answered, oldest first (each person's own words, without quotes). */
  thread?: OutreachMail[];
  /** What their latest answer means (null = not sorted yet). */
  interest?: Interest | null;
  /** An answer Keo wrote for the user to read, change and send. */
  answer?: string;
  /** They answered and the user has not opened it yet. */
  unread?: boolean;
  /** The user marked it: this one became a customer (or a yes). */
  won?: boolean;
}

export type Match = 'strong' | 'possible' | 'weak';

/** What makes the emails convincing: short answers from the user, a link, and a file for those who answer. */
export interface OutreachPitch {
  asks: Array<{ q: string; a: string }>;
  link: string;
  file: { path: string; name: string } | null;
  /** Unfinished places found in the file ("[target users]"): nobody should send it like that. */
  gaps?: string[];
}

export type Interest = 'interested' | 'question' | 'later' | 'no';

export interface OutreachMail {
  who: 'you' | 'them';
  at: string;
  text: string;
}

/** What Keo made of the user's one sentence, for them to check before anything starts. */
export interface OutreachPlan {
  name: string;
  audience: string;
  offer: string;
  tone: string;
  /** One question when something important is missing ("What do you offer them?"). */
  question: string | null;
}

/** What is going on in a campaign right now. */
export interface OutreachActivity {
  finding: { state: 'working' | 'waiting' | 'done' | 'failed'; note: string | null; target: number } | null;
  writing: { done: number; total: number } | null;
}

export type CampaignState = 'setup' | 'sending' | 'paused' | 'stopped' | 'done';

export interface OutreachCampaign {
  id: string;
  name: string;
  /** Who to reach ("bakeries in Lagos"). */
  audience: string;
  /** What the user offers or asks for. */
  offer: string;
  /** How the emails should sound ("friendly", "formal"…). */
  tone: string;
  /** Emails a day (first emails and follow-ups together). */
  dailyLimit: number;
  /** Sending days (0 = Sunday … 6 = Saturday) and hours, in the user's own time. */
  days: number[];
  startHour: number;
  endHour: number;
  followUpDays: number;
  /** One follow-up (the default) or two. */
  followUps?: 1 | 2;
  pitch?: OutreachPitch;
  state: CampaignState;
  createdAt: string;
  updatedAt: string;
  researchJobId: string | null;
  /** How many businesses the last search was asked for. */
  findTarget?: number;
  /** How many the campaign held when that search started. */
  findFrom?: number;
  nextSendAt: string | null;
  /** Errors in a row from the mail account; three pause the campaign. */
  failStreak: number;
  /** How many were not delivered when the user last pressed Send (see BOUNCE_PAUSE). */
  bouncedBefore?: number;
  note: string | null;
  contacts: OutreachContact[];
}

export interface OutreachOverview {
  campaigns: OutreachCampaign[];
  /** Addresses never emailed again ("no thanks", or added by the user). */
  doNotEmail: string[];
  /** The account emails go from, or null when no email account is connected. */
  account: string | null;
  /** Emails sent today (all campaigns). */
  sentToday: number;
  /** Today's most (the user's limits, and the plan's). */
  planCap: number;
  planNote: string | null;
  /** Keo web searches left today in the plan (null = no such limit). */
  searchesLeft: number | null;
  /** What the footer will say (name, address, opt-out line), or why it cannot yet. */
  footer: string | null;
  footerMissing: string | null;
  /** By campaign id. */
  activity: Record<string, OutreachActivity>;
  /** The helpers filling in contact forms now (job ids). */
  formsRunning: string[];
}

/** A row of "Today": what is worth doing first, and where it is. */
export interface OutreachTodo {
  campaignId: string;
  tab: 'businesses' | 'emails' | 'replies';
  kind: 'reply' | 'undelivered' | 'approve' | 'write' | 'send';
  text: string;
}

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

/** What is worth doing today, most valuable first: people who answered, then what did not arrive, then the rest. */
export function outreachToday(campaigns: OutreachCampaign[]): OutreachTodo[] {
  const rank = { reply: 0, undelivered: 1, approve: 2, send: 3, write: 4 } as const;
  const out: OutreachTodo[] = [];
  for (const c of campaigns) {
    if (c.state === 'stopped') continue;
    const add = (kind: OutreachTodo['kind'], tab: OutreachTodo['tab'], text: string) => out.push({ campaignId: c.id, kind, tab, text });
    // Answered by them and not yet by the user.
    const open = c.contacts.filter((k) => k.state === 'replied' && k.interest !== 'no' && !k.won && (k.unread || (k.thread ?? []).at(-1)?.who !== 'you'));
    const keen = open.filter((k) => k.interest === 'interested' || k.interest === 'question');
    const first = keen[0] ?? open[0];
    if (first) add('reply', 'replies', open.length === 1 ? `${first.company} answered: write back` : `${first.company} and ${open.length - 1} more answered: write back`);
    const lost = c.contacts.filter((k) => (k.state === 'bounced' || k.state === 'failed') && !k.formJobId).length;
    if (lost) add('undelivered', 'emails', `${many(lost, 'email', 'emails')} did not arrive: try another way`);
    const wait = c.contacts.filter((k) => k.state === 'drafted' && !k.formJobId).length;
    if (wait) add('approve', 'emails', `${many(wait, 'message needs', 'messages need')} your OK`);
    const ready = c.contacts.filter((k) => k.state === 'approved').length;
    if (ready && c.state !== 'sending') add('send', 'emails', `${many(ready, 'approved email is', 'approved emails are')} not sent yet`);
    const fresh = c.contacts.filter((k) => k.state === 'new').length;
    if (fresh) add('write', 'businesses', `${many(fresh, 'business has', 'businesses have')} no email yet`);
  }
  return out.sort((a, b) => rank[a.kind] - rank[b.kind]);
}

/** Late December to the first days of January: many offices are empty. */
const holidays = (d: Date) => (d.getMonth() === 11 && d.getDate() >= 20) || (d.getMonth() === 0 && d.getDate() <= 3);

/**
 * A better day to start than today, or null when today is fine: not in the holidays, not a Friday or
 * weekend, on one of the campaign's days, at its first hour.
 */
export function betterStart(c: Pick<OutreachCampaign, 'days' | 'startHour' | 'endHour'>, now: Date): { at: Date; why: string } | null {
  const good = (d: Date) => !holidays(d) && d.getDay() >= 1 && d.getDay() <= 4;
  if (good(now)) return null;
  const why = holidays(now) ? 'Many people are away for the holidays.' : now.getDay() === 5 ? 'Emails sent on a Friday are often forgotten over the weekend.' : 'Most people read work email from Monday.';
  const d = new Date(now);
  for (let i = 0; i < 30; i++) {
    d.setDate(d.getDate() + 1);
    // The first morning back is for the pile that waited: the day after is better.
    const before = new Date(d);
    before.setDate(d.getDate() - 1);
    if (!good(d) || !c.days.includes(d.getDay()) || before.getDay() === 0 || holidays(before)) continue;
    d.setHours(c.startHour, 0, 0, 0);
    return { at: d, why };
  }
  return null;
}

export const CAMPAIGN_DEFAULTS = { dailyLimit: 40, days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17, followUpDays: 4, tone: 'friendly and short' };

export const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/;
