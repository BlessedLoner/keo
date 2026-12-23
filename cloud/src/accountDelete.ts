import { fail, json, type Env, type Supabase } from './gateway';
import { stopRenewal, type BillingProfile } from './billing';
import { wipeRelay, type RemoteEnv } from './remote/relay';
import { removeSites } from './sites';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * POST /v1/account/delete {confirm: "DELETE", email}: the signed-in user deletes their Keo account.
 *
 * The order matters. A paid plan is stopped first, and nothing is deleted if that fails: nobody may
 * be charged for an account they can no longer open. Then the published sites, then the synced chats,
 * devices and waiting files, and the account itself last (its rows go with it; receipts stay without
 * a name, as the law asks). Every step can be repeated, so after a failure the user just tries again.
 */
export async function handleAccountDelete(req: Request, route: string, env: Env, d: { fetch: Fetch; db: Supabase }): Promise<Response | null> {
  if (route !== '/v1/account/delete') return null;
  if (req.method !== 'POST') return fail(405, 'Method not allowed.', 'method', 'invalid_request_error');
  const token = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1]?.trim();
  if (!token) return fail(401, 'Sign in to Keo first.', 'not_signed_in', 'authentication_error');
  const user = await d.db.user(token);
  if (!user) return fail(401, 'Your Keo sign-in has expired. Sign in again.', 'sign_in_expired', 'authentication_error');
  const body = (await req.json().catch(() => null)) as { confirm?: unknown; email?: unknown } | null;
  if (body?.confirm !== 'DELETE') return fail(400, 'Type DELETE to confirm.', 'not_confirmed', 'invalid_request_error');
  // The account on the user's screen must be the one that is deleted.
  if (String(body.email ?? '').trim().toLowerCase() !== (user.email ?? '').toLowerCase()) return fail(400, 'This is not the account you are signed in to.', 'other_account', 'invalid_request_error');

  const again = (what: string, code: string) => fail(502, `${what} Try again in a moment, or write to ${env.KEO_SUPPORT_EMAIL ?? 'support@heykeo.com'}.`, code, 'api_error');

  const profile = (await d.db.profile(user.id)) as unknown as BillingProfile | null;
  if (profile && !(await stopRenewal(env, d.fetch, profile))) return again('Your paid plan could not be stopped, so your account was not deleted.', 'plan_not_stopped');
  if (!(await removeSites(env, d.fetch, d.db, user.id))) return again('Your published sites could not be removed, so your account was not deleted yet.', 'sites_not_removed');
  if (!(await wipeRelay(env as RemoteEnv, user.id))) return again('Your synced chats could not be removed, so your account was not deleted yet.', 'chats_not_removed');
  if (user.email) await d.db.rest(`waitlist?email=eq.${encodeURIComponent(user.email.toLowerCase())}`, { method: 'DELETE' }).catch(() => undefined);

  const r = await d
    .fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(user.id)}`, { method: 'DELETE', headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` } })
    .catch(() => null);
  // 404: it was already deleted by a try whose answer was lost.
  if (!r || (!r.ok && r.status !== 404)) return again('Your account could not be deleted yet.', 'not_deleted');
  return json(200, { deleted: true });
}
