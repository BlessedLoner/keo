/**
 * Keo Cloud — the shared library: Edit DNA blueprints and learned templates (recipes).
 *
 * A Keo user's Edit DNA and templates (the editing only: shots, timing, transitions, camera, text
 * styles, effects — never footage, music or file names) go to the library after the user said once
 * why they may share them (in Keo they can let it share each new one automatically, with Undo).
 * Every signed-in user can search the library, and save or apply an entry. The owner can remove an
 * entry at any time. Names, tags and descriptions are checked before they are kept; an entry three
 * different users report is hidden and waits in the review list (library_review in the database).
 *
 *   POST /v1/dna/list       { query, category }               → { items }
 *   POST /v1/dna/get        { id }                            → { blueprint }
 *   POST /v1/dna/publish    { blueprint, rights, sharedId? }  → { id }
 *   POST /v1/dna/unpublish  { id }                            → { removed }
 *   POST /v1/dna/report     { id, reason }                    → { sent }
 *   POST /v1/recipe/…       the same for templates, with { recipe } in place of { blueprint }
 */
import { fail, json, type Supabase } from './gateway';

const RIGHTS = ['own', 'licensed', 'technique-only'] as const;
type Rights = (typeof RIGHTS)[number];
const MAX_BYTES = 400_000;
const PER_DAY = 20;
const HIDE_AFTER = 3;

interface Row {
  id: string;
  user_id: string;
  name: string;
  category: string;
  tags: string;
  description: string;
  rights: string;
  seconds: number;
  shots: number;
  aspect: string;
  saves: number;
  published_at: string;
}

const shortId = () => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => abc[b % abc.length]).join('');
};
const okId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{6,40}$/.test(v);
/** Words for a search (letters, digits and spaces only: nothing reaches the query as syntax). */
const words = (v: unknown) =>
  String(v ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1)
    .slice(0, 6);

/** Links, e-mail addresses, @handles and phone numbers are taken out of what other users read. */
export function plainText(s: string): string {
  return s
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '')
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '')
    .replace(/(^|\s)@[\w.]{2,}/g, '$1')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Words never shown to other users in a library name, tag or description (abuse, sexual content, slurs). */
const BLOCKED = /\b(fuck\w*|shit\w*|cunt\w*|bitch\w*|whore\w*|slut\w*|porn\w*|nsfw|xxx|nude\w*|naked|onlyfans|hentai|rape\w*|n[i1]gg\w*|f[a4]gg?ot\w*|retard\w*|kys|kill\s+yourself|nazi\w*|hitler)\b/i;
/** Why a name, tag or description cannot be shared (null: it can). */
export function blockedWords(...texts: string[]): string | null {
  return texts.some((t) => BLOCKED.test(t)) ? 'The name, tags or description have words the shared library does not allow. Change them and try again.' : null;
}

/** The library's tables are missing (the database update was not run yet). */
const missingTable = (e: unknown) => /PGRST205|42P01|does not exist|Could not find the table/i.test(String((e as Error)?.message ?? e));
const notSetUp = () => fail(503, 'The shared library is not set up on Keo Cloud yet. Keo’s team has to run its database update; your work stays saved on your PC.', 'library_not_set_up', 'api_error');

/** "Your text 1", "Your text 2"…: the reference's own words never go up when only the technique is shared. */
const placeholder = (i: number) => `Your text ${i + 1}`;

/** A blueprint, checked loosely here (the app checks it fully before it is used), without the file name or history. */
function cleanBlueprint(v: unknown, rights: Rights): { ok: true; b: Record<string, unknown>; meta: { seconds: number; shots: number; aspect: unknown } } | { ok: false; why: string } {
  if (!v || typeof v !== 'object') return { ok: false, why: 'That is not an Edit DNA blueprint.' };
  const b = v as Record<string, unknown>;
  if (b.schema !== 1 || typeof b.name !== 'string' || !Array.isArray(b.shots) || b.shots.length < 1 || b.shots.length > 400) return { ok: false, why: 'That is not an Edit DNA blueprint Keo Cloud can keep.' };
  const source = (b.source && typeof b.source === 'object' ? b.source : {}) as Record<string, unknown>;
  const clean: Record<string, unknown> = { ...b, source: { ...source, fileName: 'reference' }, history: [], related: [], favorite: false };
  delete clean.sharing;
  if (rights === 'technique-only') {
    clean.texts = (Array.isArray(b.texts) ? b.texts : []).map((t, i) => (t && typeof t === 'object' ? { ...(t as object), text: placeholder(i) } : t));
    clean.shots = (b.shots as unknown[]).map((s) => (s && typeof s === 'object' ? { ...(s as object), about: '' } : s));
  }
  return { ok: true, b: clean, meta: { seconds: Number(b.seconds) || 0, shots: (b.shots as unknown[]).length, aspect: b.aspect } };
}

/** A learned template, without the file it was learned from or Keo's own notes about it. */
function cleanRecipe(v: unknown, rights: Rights): { ok: true; b: Record<string, unknown>; meta: { seconds: number; shots: number; aspect: unknown } } | { ok: false; why: string } {
  if (!v || typeof v !== 'object') return { ok: false, why: 'That is not a Keo template.' };
  const r = v as Record<string, unknown>;
  if (typeof r.name !== 'string' || !Array.isArray(r.shots) || r.shots.length < 1 || r.shots.length > 400 || !r.captions || typeof r.captions !== 'object') return { ok: false, why: 'That is not a template Keo Cloud can keep.' };
  const clean: Record<string, unknown> = { ...r, source: 'template', notes: '' };
  delete clean.sharing;
  if (rights === 'technique-only' && r.endCard && typeof r.endCard === 'object') clean.endCard = { ...(r.endCard as object), text: null };
  return { ok: true, b: clean, meta: { seconds: Number(r.seconds) || 0, shots: r.shots.length, aspect: r.aspect } };
}

const KINDS = {
  dna: { prefix: '/v1/dna/', table: 'dna_shared', reports: 'dna_reports', saved: 'rpc/dna_saved', field: 'blueprint', noun: 'Edit DNA', clean: cleanBlueprint },
  recipe: { prefix: '/v1/recipe/', table: 'recipes_shared', reports: 'recipe_reports', saved: 'rpc/recipe_saved', field: 'recipe', noun: 'template', clean: cleanRecipe },
} as const;

export async function handleDna(req: Request, route: string, deps: { db: Supabase; now: number; account: () => Promise<{ user: { id: string } } | Response>; waitUntil: (p: Promise<unknown>) => void }): Promise<Response | null> {
  const k = route.startsWith(KINDS.dna.prefix) ? KINDS.dna : route.startsWith(KINDS.recipe.prefix) ? KINDS.recipe : null;
  if (!k) return null;
  if (req.method !== 'POST') return fail(405, 'Use POST.', 'bad_request', 'invalid_request_error');
  const a = await deps.account();
  if (a instanceof Response) return a;
  const { db } = deps;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const me = a.user.id;
  const op = route.slice(k.prefix.length);
  const notOne = () => fail(400, `That is not a shared ${k.noun}.`, 'bad_request', 'invalid_request_error');
  try {
    if (op === 'list') {
      const q = words(body.query);
      const cat = typeof body.category === 'string' && /^[\p{L} &-]{1,40}$/u.test(body.category) ? body.category : '';
      const like = (w: string) => `or(name.ilike.*${encodeURIComponent(w)}*,tags.ilike.*${encodeURIComponent(w)}*,description.ilike.*${encodeURIComponent(w)}*)`;
      const where = ['hidden=eq.false', ...(cat ? [`category=eq.${encodeURIComponent(cat)}`] : []), ...(q.length ? [`and=(${q.map(like).join(',')})`] : [])];
      const rows = await db.rest<Row[]>(`${k.table}?${where.join('&')}&select=id,user_id,name,category,tags,description,rights,seconds,shots,aspect,saves,published_at&order=saves.desc,published_at.desc&limit=60`);
      return json(200, { items: rows.map(({ user_id, tags, ...r }) => ({ ...r, tags: tags.split(' ').filter(Boolean), mine: user_id === me })) });
    }

    if (op === 'get') {
      if (!okId(body.id)) return notOne();
      const rows = await db.rest<Array<Record<string, unknown> & { user_id: string }>>(`${k.table}?id=eq.${encodeURIComponent(body.id)}&hidden=eq.false&select=${k.field},user_id`);
      const row = rows[0];
      if (!row) return fail(404, `That ${k.noun} is no longer shared.`, 'not_found', 'invalid_request_error');
      if (row.user_id !== me) deps.waitUntil(db.rest(k.saved, { method: 'POST', body: JSON.stringify({ p_id: body.id }) }).catch(() => undefined));
      return json(200, { [k.field]: row[k.field] });
    }

    if (op === 'publish') {
      const rights = RIGHTS.find((r) => r === body.rights);
      if (!rights) return fail(400, 'Say why you may share it: you made the reference, you have a licence, or it is the technique only.', 'rights_needed', 'invalid_request_error');
      const c = k.clean(body[k.field], rights);
      if (!c.ok) return fail(400, c.why, k.field === 'blueprint' ? 'bad_blueprint' : 'bad_recipe', 'invalid_request_error');
      const b = c.b;
      const name = plainText(String(b.name)).slice(0, 80) || k.noun;
      const description = typeof b.description === 'string' ? plainText(b.description).slice(0, 400) : '';
      const tags = (Array.isArray(b.tags) ? b.tags : [])
        .filter((t): t is string => typeof t === 'string')
        .map((t) => plainText(t).toLowerCase().replace(/\s+/g, '-').slice(0, 30))
        .filter(Boolean)
        .slice(0, 16)
        .join(' ');
      const blocked = blockedWords(name, description, tags);
      if (blocked) return fail(400, blocked, 'words_not_allowed', 'invalid_request_error');
      const stored = { ...b, name, description, tags: tags.split(' ').filter(Boolean) };
      const text = JSON.stringify(stored);
      if (text.length > MAX_BYTES) return fail(400, `That ${k.noun} is too large to share.`, k.field === 'blueprint' ? 'bad_blueprint' : 'bad_recipe', 'invalid_request_error');
      const fields = {
        name,
        category: typeof b.category === 'string' ? plainText(b.category).slice(0, 40) || 'Experimental' : 'Experimental',
        tags,
        description,
        rights,
        seconds: Math.max(0, Math.min(36000, c.meta.seconds)),
        shots: c.meta.shots,
        aspect: c.meta.aspect === 'landscape' || c.meta.aspect === 'square' ? c.meta.aspect : 'vertical',
        [k.field]: stored,
        updated_at: new Date(deps.now).toISOString(),
      };
      // An update of the user's own shared entry keeps its id (and its saves).
      if (okId(body.sharedId)) {
        const own = await db.rest<Array<{ id: string }>>(`${k.table}?id=eq.${encodeURIComponent(body.sharedId)}&user_id=eq.${encodeURIComponent(me)}&select=id`);
        if (own[0]) {
          await db.rest(`${k.table}?id=eq.${encodeURIComponent(body.sharedId)}&user_id=eq.${encodeURIComponent(me)}`, { method: 'PATCH', body: JSON.stringify(fields) });
          return json(200, { id: body.sharedId });
        }
      }
      const since = new Date(deps.now - 24 * 60 * 60 * 1000).toISOString();
      const today = await db.rest<Array<{ id: string }>>(`${k.table}?user_id=eq.${encodeURIComponent(me)}&published_at=gte.${encodeURIComponent(since)}&select=id&limit=${PER_DAY + 1}`);
      if (today.length >= PER_DAY) return fail(429, `You have shared ${PER_DAY} of these today. Try again tomorrow.`, 'too_many_published', 'rate_limit_error');
      const id = shortId();
      const saved = await db.rest<Array<{ id: string }>>(k.table, { method: 'POST', headers: { prefer: 'return=representation' }, body: JSON.stringify({ id, user_id: me, ...fields }) });
      if (!saved?.[0]) return fail(502, 'It could not be shared. Try again in a minute.', 'publish_failed', 'api_error');
      return json(200, { id: saved[0].id });
    }

    if (op === 'unpublish') {
      if (!okId(body.id)) return notOne();
      await db.rest(`${k.table}?id=eq.${encodeURIComponent(body.id)}&user_id=eq.${encodeURIComponent(me)}`, { method: 'DELETE' });
      return json(200, { removed: true });
    }

    if (op === 'report') {
      if (!okId(body.id)) return notOne();
      const reason = String(body.reason ?? '').trim().slice(0, 500) || 'Reported';
      await db.rest(k.reports, { method: 'POST', headers: { prefer: 'resolution=ignore-duplicates' }, body: JSON.stringify({ shared_id: body.id, user_id: me, reason }) }).catch((e) => {
        if (missingTable(e)) throw e;
      });
      const count = await db.rest<Array<{ user_id: string }>>(`${k.reports}?shared_id=eq.${encodeURIComponent(body.id)}&select=user_id&limit=${HIDE_AFTER}`).catch(() => []);
      if (count.length >= HIDE_AFTER) await db.rest(`${k.table}?id=eq.${encodeURIComponent(body.id)}`, { method: 'PATCH', body: JSON.stringify({ hidden: true }) }).catch(() => undefined);
      return json(200, { sent: true });
    }
  } catch (e) {
    if (missingTable(e)) return notSetUp();
    return fail(502, 'The shared library could not be reached. Try again in a minute.', 'dna_unavailable', 'api_error');
  }

  return fail(404, 'Not found.', 'not_found', 'invalid_request_error');
}
