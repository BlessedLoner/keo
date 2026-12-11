import type { SearchResult } from './chatEngine';

/**
 * Keo Cloud helpers for the phone's chat: which models the account's plan allows (Keo Cloud decides,
 * the phone only reads it) and web search (the plan's daily searches, counted by Keo Cloud).
 */
export interface CloudToolsDeps {
  gatewayUrl: string;
  token: () => Promise<string | null>;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
}

const MODELS_TTL_MS = 10 * 60_000;

export interface AccountInfo {
  plan: string;
  /** Percent of this month's AI allowance used. */
  monthUsed: number;
  resetsAt: string | null;
  /** Left today (null when the plan has no daily number for it). */
  searchesLeft: number | null;
  picturesLeft: number | null;
  /** Studio credits the plan gives each month. */
  studioCredits: number | null;
}

export class CloudTools {
  private models: { ids: string[]; at: number } | null = null;
  private loading: Promise<void> | null = null;

  constructor(private readonly d: CloudToolsDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** The models the plan allows, as last read (empty until read; refreshed in the background). */
  allowedModels(): string[] {
    if (!this.models || this.now() - this.models.at > MODELS_TTL_MS) void this.refresh();
    return this.models?.ids ?? [];
  }

  /** Reads the plan's models now (at sign-in and when a plan may have changed). */
  refresh(): Promise<void> {
    this.loading ??= (async () => {
      try {
        const token = await this.d.token();
        if (!token) return;
        const r = await this.d.fetch(`${this.d.gatewayUrl}/models`, { headers: { authorization: `Bearer ${token}` } });
        if (!r.ok) return;
        const body = (await r.json()) as { data?: Array<{ id?: unknown }> };
        const ids = (body.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean);
        this.models = { ids, at: this.now() };
      } catch {
        /* offline: keep what we had (Keo Cloud still enforces the plan) */
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  /** The account's plan and what is left of it (Keo Cloud's own figures; null when it can't be reached). */
  async me(): Promise<AccountInfo | null> {
    try {
      const token = await this.d.token();
      if (!token) return null;
      const r = await this.d.fetch(`${this.d.gatewayUrl}/me`, { headers: { authorization: `Bearer ${token}` } });
      if (!r.ok) return null;
      const b = (await r.json()) as {
        plan?: { name?: string; features?: Record<string, number> };
        usage?: { monthUsed?: number; web_searches?: number; images?: number; windows?: Array<{ window: string; resetsAt?: string }> };
      };
      const f = b.plan?.features ?? {};
      const left = (max: unknown, used: unknown) => (typeof max === 'number' ? Math.max(0, max - (Number(used) || 0)) : null);
      return {
        plan: b.plan?.name ?? 'Keo',
        monthUsed: Math.max(0, Math.min(100, Number(b.usage?.monthUsed) || 0)),
        resetsAt: b.usage?.windows?.find((w) => w.window === 'month')?.resetsAt ?? null,
        searchesLeft: left(f.web_search, b.usage?.web_searches),
        picturesLeft: left(f.images, b.usage?.images),
        studioCredits: typeof f.studio_credits === 'number' ? f.studio_credits : null,
      };
    } catch {
      return null;
    }
  }

  /** Web search; throws Keo Cloud's own reason when it refuses (not in the plan, today's searches used). */
  async search(query: string, signal: AbortSignal): Promise<SearchResult[]> {
    const token = await this.d.token();
    if (!token) throw new Error('Sign in to your Keo account first.');
    const r = await this.d.fetch(`${this.d.gatewayUrl}/search`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, count: 6 }),
      signal,
    });
    const body = (await r.json().catch(() => ({}))) as { results?: SearchResult[]; error?: { message?: string } };
    if (!r.ok) throw new Error(body.error?.message ?? `Keo Cloud answered ${r.status}.`);
    return (body.results ?? []).filter((x) => x && typeof x.url === 'string');
  }
}
