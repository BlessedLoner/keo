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
  reply: { at: string; kind: 'replied' | 'auto_reply' | 'opted_out' | 'bounced'; from: string; snippet: string } | null;
  error: string | null;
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
  state: CampaignState;
  createdAt: string;
  updatedAt: string;
  researchJobId: string | null;
  nextSendAt: string | null;
  /** Errors in a row from the mail account; three pause the campaign. */
  failStreak: number;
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
  /** What the footer will say (name, address, opt-out line), or why it cannot yet. */
  footer: string | null;
  footerMissing: string | null;
}

export const CAMPAIGN_DEFAULTS = { dailyLimit: 40, days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17, followUpDays: 4, tone: 'friendly and short' };

export const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/;
