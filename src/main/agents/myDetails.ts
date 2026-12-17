import fs from 'node:fs';
import path from 'node:path';
import { emptyDetails, MyDetailsSchema, type MyDetails } from '../../shared/myDetails';

export { emptyDetails, MyDetailsSchema, type MyDetails };

/**
 * "My details": what the user is happy for Keo Agents to put into forms for them — name, contact
 * details, address, work history, links and their CV. Kept only on this computer (a file in Keo's
 * data folder). Never passwords, card numbers or ID numbers: those are refused when saved, and the
 * user types them into a form themselves.
 */


/** True when a number of 13–19 digits passes the card check (Luhn): a payment card number. */
function looksLikeCard(s: string): boolean {
  for (const m of s.matchAll(/(?:\d[ -]?){13,19}/g)) {
    const d = m[0].replace(/\D/g, '');
    if (d.length < 13 || d.length > 19) continue;
    let sum = 0;
    for (let i = 0; i < d.length; i++) {
      let n = Number(d[d.length - 1 - i]);
      if (i % 2 === 1) {
        n *= 2;
        if (n > 9) n -= 9;
      }
      sum += n;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

const SECRET_LABEL = /\b(pass(word|code|phrase)?|pin|otp|one[- ]time|security (code|answer|question)|cvv|cvc|card (number|no)|iban|sort code|routing|account number|ssn|social security|national insurance|\bnin\b|bvn|passport|driv(er|ing)'?s? licen[cs]e|tax (id|number)|tin)\b/i;

/** Why a value may not be kept in My details, or null when it is fine. */
export function refusedValue(label: string, value: string): string | null {
  if (!value) return null;
  if (SECRET_LABEL.test(label)) return `“${label}” looks like a password, code or ID number. Keo never keeps those; you type them into a form yourself.`;
  if (looksLikeCard(value)) return `“${label}” looks like a card number. Keo never keeps card numbers.`;
  return null;
}

/** Every refusal in a set of details (empty when all can be kept). */
export function refusals(d: MyDetails): string[] {
  const out: string[] = [];
  const check = (label: string, v: string) => {
    const r = refusedValue(label, v);
    if (r) out.push(r);
  };
  for (const [k, v] of Object.entries(d)) if (typeof v === 'string' && k !== 'updatedAt' && k !== 'cvFile' && k !== 'coverLetterFile') check(k, v);
  for (const [k, v] of Object.entries(d.address)) check(`address ${k}`, v);
  for (const l of d.links) check(l.label || 'link', l.url);
  for (const w of d.work) check('work details', w.details);
  for (const e of d.extra) check(e.label || 'extra', e.value);
  return out;
}

export class MyDetailsStore {
  private cache: MyDetails | null = null;

  constructor(private readonly file: string) {}

  get(): MyDetails {
    if (this.cache) return this.cache;
    try {
      this.cache = MyDetailsSchema.parse(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      this.cache = emptyDetails();
    }
    return this.cache;
  }

  /** Saves the whole set (the Settings page sends it all); refused values stop the save. */
  set(next: unknown): MyDetails {
    const d = MyDetailsSchema.parse({ ...(next as object), updatedAt: new Date().toISOString() });
    const no = refusals(d);
    if (no.length) throw new Error(no[0]);
    for (const f of [d.cvFile, d.coverLetterFile]) if (f && !path.isAbsolute(f)) throw new Error('Choose the CV and cover letter with the Choose button.');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(d, null, 2));
    fs.renameSync(`${this.file}.tmp`, this.file);
    this.cache = d;
    return d;
  }

  /** Has the user saved anything yet? */
  filled(): boolean {
    const d = this.get();
    return !!(d.fullName || d.email || d.phone);
  }

  /**
   * The details as plain lines for a helper filling a form (only what is filled in). Files are named,
   * with whether they still exist, so the helper can upload them.
   */
  forForms(): string {
    const d = this.get();
    const l: string[] = [];
    const add = (k: string, v: string) => v && l.push(`${k}: ${v}`);
    add('Full name', d.fullName);
    add('Preferred name', d.preferredName);
    add('Email', d.email);
    add('Phone', d.phone);
    const a = d.address;
    add('Address', [a.line1, a.line2, a.city, a.region, a.postcode, a.country].filter(Boolean).join(', '));
    if (a.city) add('City', a.city);
    if (a.postcode) add('Postcode / ZIP', a.postcode);
    if (a.country) add('Country', a.country);
    add('Headline', d.headline);
    add('About me', d.summary);
    for (const k of d.links) add(k.label || 'Link', k.url);
    d.work.forEach((w, i) => add(`Job ${i + 1}`, [w.title, w.company, [w.from, w.to].filter(Boolean).join(' – '), w.details].filter(Boolean).join(' · ')));
    d.education.forEach((e, i) => add(`Education ${i + 1}`, [e.course, e.school, [e.from, e.to].filter(Boolean).join(' – ')].filter(Boolean).join(' · ')));
    add('Skills', d.skills);
    for (const e of d.extra) add(e.label, e.value);
    for (const [k, f] of [['CV file', d.cvFile], ['Cover letter file', d.coverLetterFile]] as const) if (f) l.push(`${k}: ${f}${fs.existsSync(f) ? '' : ' (missing: ask the user)'}`);
    return l.join('\n');
  }
}
