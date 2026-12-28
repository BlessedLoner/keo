import { extractProduct, imageCandidates, type PageProduct } from './productData';
import dns from 'node:dns/promises';
import net from 'node:net';
import { CapabilityError } from '../capabilities/types';
import type { Logger } from '../logging/logger';

export interface SearchResult {
  title: string;
  url: string;
  description: string;
  age: string | null;
}

export interface FetchedPage {
  url: string;
  finalUrl: string;
  title: string;
  text: string;
  truncated: boolean;
  contentType: string;
  fetchedAt: string;
  /** Product facts the page declares about itself (structured data / meta tags), when present. */
  product?: PageProduct;
}

/** A page Keo actually fetched in this session (provenance for research cards). */
export interface VisitedPage {
  finalUrl: string;
  title: string;
  fetchedAt: string;
  text: string;
  product: PageProduct;
  /** Pictures the page offers for its product, best first. */
  images?: string[];
}

type FetchImpl = typeof fetch;
type Lookup = (host: string) => Promise<Array<{ address: string; family: number }>>;

const BRAVE_ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';
const DDG_ENDPOINT = 'https://html.duckduckgo.com/html/';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

export type SearchEngine = 'auto' | 'keo' | 'brave' | 'duckduckgo';
export type SearchSource = 'Keo Search' | 'Brave Search' | 'DuckDuckGo';

/** Web search through Keo Cloud with the user's Keo account. */
export interface CloudSearch {
  signedIn(): boolean;
  search(query: string, count: number, signal: AbortSignal): Promise<SearchResult[]>;
}
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_CHARS = 20000;
const MAX_REDIRECTS = 4;
const USER_AGENT = 'Keo/0.1 (personal desktop assistant)';

/**
 * Outbound web access for research. Search goes to Brave's API with the user's
 * own key, or — without a key, or when the user picks it — to DuckDuckGo's
 * plain-HTML results page (no key, no account). Page fetching refuses
 * private-network destinations (SSRF protection) and returns plain text only —
 * never executes page content.
 */
export class WebService {
  constructor(
    private readonly getKey: () => string | null,
    private readonly log: Logger,
    private readonly fetchImpl: FetchImpl = fetch,
    private readonly lookup: Lookup = (h) => dns.lookup(h, { all: true, verbatim: true }),
  ) {}

  private cloud: CloudSearch | null = null;
  /** DuckDuckGo refused: asking again soon only makes it longer (and spends the user's AI on tries). */
  private restUntil = 0;

  /** Lets search go through Keo Cloud when the user is signed in to their Keo account. */
  useCloud(c: CloudSearch): void {
    this.cloud = c;
  }

  hasKey(): boolean {
    return !!this.getKey();
  }

  /**
   * Which search the engine setting resolves to right now (null: the chosen engine is not set up).
   * 'auto': the user's own Brave key, else Keo Search with a Keo account, else DuckDuckGo.
   */
  sourceFor(engine: SearchEngine): SearchSource | null {
    if (engine === 'duckduckgo') return 'DuckDuckGo';
    if (engine === 'keo') return this.cloud?.signedIn() ? 'Keo Search' : null;
    if (this.hasKey()) return 'Brave Search';
    if (engine === 'auto') return this.cloud?.signedIn() ? 'Keo Search' : 'DuckDuckGo';
    return null;
  }

  /** Search with the engine the user chose (see sourceFor). */
  async find(query: string, opts: { count: number; freshness?: string; safesearch: 'off' | 'moderate' | 'strict'; engine: SearchEngine }, signal: AbortSignal): Promise<{ results: SearchResult[]; source: SearchSource }> {
    const source = this.sourceFor(opts.engine);
    if (!source) throw new CapabilityError('unconfigured', opts.engine === 'keo' ? 'Web search is set to Keo Search: sign in to your Keo account (Settings → Providers).' : 'Web search is set to Brave Search but no key is stored (Settings → Web search).');
    if (source === 'Keo Search') {
      try {
        return { results: await this.searchKeo(query, opts.count, signal), source };
      } catch (e) {
        // Today's Keo searches used up (or not in the plan): 'auto' carries on with DuckDuckGo.
        if (opts.engine === 'auto' && e instanceof CapabilityError && e.code === 'rate_limit') return { results: await this.searchDuckDuckGo(query, opts, signal), source: 'DuckDuckGo' };
        throw e;
      }
    }
    const results = source === 'Brave Search' ? await this.search(query, opts, signal) : await this.searchDuckDuckGo(query, opts, signal);
    return { results, source };
  }

  private async searchKeo(query: string, count: number, signal: AbortSignal): Promise<SearchResult[]> {
    if (!this.cloud) throw new CapabilityError('unconfigured', 'Keo Search needs a Keo account.');
    try {
      const results = (await this.cloud.search(query, Math.min(10, Math.max(1, count)), signal)).slice(0, 10);
      this.log.info('web.search', { engine: 'keo', results: results.length, queryLength: query.length });
      return results;
    } catch (e) {
      if (signal.aborted) throw new CapabilityError('cancelled', 'Search cancelled.');
      const status = (e as { status?: number }).status ?? 0;
      const message = (e as Error).message;
      if (status === 403 || status === 429) throw new CapabilityError('rate_limit', message, { retryable: false });
      if (status === 401) throw new CapabilityError('auth', message);
      throw new CapabilityError(status ? 'search_failed' : 'network', message, { retryable: !status || status >= 500 });
    }
  }

  /** DuckDuckGo's HTML results page (a fixed public host), parsed to titles, links and snippets; ads are skipped. */
  async searchDuckDuckGo(query: string, opts: { count: number; freshness?: string; safesearch: 'off' | 'moderate' | 'strict' }, signal: AbortSignal): Promise<SearchResult[]> {
    if (Date.now() < this.restUntil) throw new CapabilityError('rate_limit', 'Web search is refusing Keo for now. Do not search again in this task: work with pages you can open directly, or finish and say that web search ran out.', { retryable: false });
    const form = new URLSearchParams({ q: query, kl: 'wt-wt', kp: opts.safesearch === 'strict' ? '1' : opts.safesearch === 'off' ? '-2' : '-1' });
    const df = { pd: 'd', pw: 'w', pm: 'm', py: 'y' }[opts.freshness ?? ''];
    if (df) form.set('df', df);
    let res: Response;
    try {
      res = await this.fetchImpl(DDG_ENDPOINT, { method: 'POST', body: form.toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': BROWSER_UA, Accept: 'text/html' }, signal });
    } catch (e) {
      if (signal.aborted) throw new CapabilityError('cancelled', 'Search cancelled.');
      throw new CapabilityError('network', `Could not reach DuckDuckGo: ${(e as Error).message}`, { retryable: true });
    }
    if (res.status === 429 || res.status === 202) this.restUntil = Date.now() + 5 * 60_000;
    if (res.status === 429 || res.status === 202) throw new CapabilityError('rate_limit', 'DuckDuckGo is limiting searches right now. Wait a minute, or add a Brave Search key in Settings → Web search.', { retryable: true });
    if (!res.ok) throw new CapabilityError('search_failed', `DuckDuckGo returned HTTP ${res.status}.`, { retryable: res.status >= 500 });
    const { text: html } = await readCapped(res, MAX_PAGE_BYTES);
    const results = parseDuckDuckGo(html).slice(0, Math.min(20, Math.max(1, opts.count)));
    if (!results.length && /anomaly|captcha|challenge/i.test(html)) this.restUntil = Date.now() + 5 * 60_000;
    if (!results.length && /anomaly|captcha|challenge/i.test(html)) throw new CapabilityError('rate_limit', 'DuckDuckGo asked for a human check, so Keo stopped. Try again later, or add a Brave Search key in Settings → Web search.', { retryable: false });
    this.log.info('web.search', { engine: 'duckduckgo', results: results.length, queryLength: query.length });
    return results;
  }

  async search(query: string, opts: { count: number; freshness?: string; safesearch: 'off' | 'moderate' | 'strict' }, signal: AbortSignal): Promise<SearchResult[]> {
    const key = this.getKey();
    if (!key) throw new CapabilityError('unconfigured', 'Web search needs a Brave Search API key (Settings → Web search).');
    const url = new URL(BRAVE_ENDPOINT);
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(Math.min(20, Math.max(1, opts.count))));
    url.searchParams.set('safesearch', opts.safesearch);
    if (opts.freshness) url.searchParams.set('freshness', opts.freshness);
    let res: Response;
    try {
      res = await this.fetchImpl(url, { headers: { Accept: 'application/json', 'X-Subscription-Token': key }, signal });
    } catch (e) {
      if (signal.aborted) throw new CapabilityError('cancelled', 'Search cancelled.');
      throw new CapabilityError('network', `Could not reach Brave Search: ${(e as Error).message}`, { retryable: true });
    }
    if (res.status === 401 || res.status === 403) throw new CapabilityError('auth', 'Brave Search rejected the API key.');
    if (res.status === 429) throw new CapabilityError('rate_limit', 'Brave Search rate limit or monthly quota reached.', { retryable: true });
    if (!res.ok) throw new CapabilityError('search_failed', `Brave Search returned HTTP ${res.status}.`, { retryable: res.status >= 500 });
    const body = (await res.json().catch(() => null)) as { web?: { results?: unknown[] } } | null;
    const raw = Array.isArray(body?.web?.results) ? body.web.results : [];
    const results: SearchResult[] = [];
    for (const r of raw) {
      if (!r || typeof r !== 'object') continue;
      const o = r as Record<string, unknown>;
      if (typeof o.url !== 'string' || typeof o.title !== 'string') continue;
      results.push({
        title: stripTags(o.title).slice(0, 300),
        url: o.url.slice(0, 2000),
        description: typeof o.description === 'string' ? stripTags(o.description).slice(0, 600) : '',
        age: typeof o.age === 'string' ? o.age.slice(0, 60) : typeof o.page_age === 'string' ? o.page_age.slice(0, 60) : null,
      });
    }
    this.log.info('web.search', { results: results.length, queryLength: query.length });
    return results;
  }

  async fetchPage(rawUrl: string, signal: AbortSignal): Promise<FetchedPage> {
    let current = await this.assertPublicUrl(rawUrl);
    let res: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      try {
        res = await this.fetchImpl(current, {
          redirect: 'manual',
          signal,
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8' },
        });
      } catch (e) {
        if (signal.aborted) throw new CapabilityError('cancelled', 'Fetch cancelled.');
        throw new CapabilityError('network', `Could not load the page: ${(e as Error).message}`, { retryable: true });
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) throw new CapabilityError('fetch_failed', 'Redirect without a location.');
        current = await this.assertPublicUrl(new URL(loc, current).toString());
        continue;
      }
      break;
    }
    if (!res || (res.status >= 300 && res.status < 400)) throw new CapabilityError('fetch_failed', 'Too many redirects.');
    if (!res.ok) throw new CapabilityError('fetch_failed', `The page returned HTTP ${res.status}.`, { retryable: res.status >= 500 });
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    const isHtml = contentType.includes('html');
    if (!isHtml && !contentType.startsWith('text/') && !contentType.includes('json')) {
      throw new CapabilityError('unsupported_content', `Keo can only read text pages (got ${contentType || 'unknown type'}).`);
    }
    const { text: raw, truncatedBytes } = await readCapped(res, MAX_PAGE_BYTES);
    const title = isHtml ? decodeEntities((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw)?.[1] ?? '').trim()).slice(0, 300) : '';
    let text = isHtml ? htmlToText(raw) : raw.replace(/\s+\n/g, '\n').trim();
    let truncated = truncatedBytes;
    if (text.length > MAX_TEXT_CHARS) {
      text = text.slice(0, MAX_TEXT_CHARS);
      truncated = true;
    }
    this.log.info('web.fetch', { host: current.host, chars: text.length, truncated });
    const product = isHtml ? extractProduct(raw, current.toString()) : {};
    const fetchedAt = new Date().toISOString();
    const images = isHtml ? imageCandidates(raw, current.toString()) : [];
    this.remember({ finalUrl: current.toString(), title, fetchedAt, text: text.slice(0, 60_000), product, images }, rawUrl);
    return { url: rawUrl, finalUrl: current.toString(), title, text, truncated, contentType: contentType.split(';')[0] ?? '', fetchedAt, ...(Object.keys(product).length ? { product } : {}) };
  }

  /** Pages fetched in this session, newest last (bounded; kept in memory only, for one hour). */
  private readonly visited = new Map<string, VisitedPage>();

  private remember(p: VisitedPage, requested: string): void {
    for (const k of [p.finalUrl, requested]) {
      this.visited.delete(k);
      this.visited.set(k, p);
    }
    while (this.visited.size > 200) this.visited.delete(this.visited.keys().next().value!);
  }

  /** The fetched page for this address, if Keo really read it in the last hour. */
  visitedPage(url: string): VisitedPage | null {
    const p = this.visited.get(url) ?? this.visited.get(url.replace(/\/$/, '')) ?? this.visited.get(`${url}/`);
    return p && Date.now() - Date.parse(p.fetchedAt) < 60 * 60_000 ? p : null;
  }

  /** Downloads a product image from a public address (size- and type-limited). */
  async fetchImage(rawUrl: string, signal: AbortSignal): Promise<{ bytes: Buffer; contentType: string } | null> {
    const u = await this.assertPublicUrl(rawUrl).catch(() => null);
    if (!u) return null;
    try {
      // Redirects are followed by hand so every hop is checked to be public (no private-network access).
      let cur = u;
      const headers = { 'User-Agent': USER_AGENT, Accept: 'image/jpeg,image/png;q=0.9' };
      let res = await this.fetchImpl(cur, { redirect: 'manual', signal, headers });
      for (let hop = 0; hop < 3 && res.status >= 300 && res.status < 400; hop++) {
        const loc = res.headers.get('location');
        if (!loc) return null;
        cur = await this.assertPublicUrl(new URL(loc, cur).toString());
        res = await this.fetchImpl(cur, { redirect: 'manual', signal, headers });
      }
      const type = (res.headers.get('content-type') ?? '').toLowerCase().split(';')[0] ?? '';
      // PNG and JPEG are opened directly; WebP, AVIF and GIF are converted to PNG by Keo's own window.
      if (!res.ok || !/^image\/(png|jpe?g|webp|avif|gif)$/.test(type)) return null;
      const { truncatedBytes, bytes } = await readCappedBytes(res, 6_000_000);
      return truncatedBytes ? null : { bytes, contentType: type };
    } catch {
      return null;
    }
  }

  /**
   * The main picture of the Wikipedia article that best matches a product name (Wikipedia's own
   * API; for cards whose page offers no usable picture). Returns its address and the article.
   */
  async wikipediaImage(name: string, signal: AbortSignal): Promise<{ url: string; article: string } | null> {
    const q = new URL('https://en.wikipedia.org/w/api.php');
    for (const [k, v] of Object.entries({ action: 'query', format: 'json', generator: 'search', gsrsearch: name.slice(0, 200), gsrlimit: '3', prop: 'pageimages', piprop: 'thumbnail', pithumbsize: '800', origin: '*' })) q.searchParams.set(k, v);
    try {
      const res = await this.fetchImpl(q, { signal, headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
      if (!res.ok) return null;
      const j = (await res.json()) as { query?: { pages?: Record<string, { title?: string; index?: number; thumbnail?: { source?: string } }> } };
      const pages = Object.values(j.query?.pages ?? {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
      const hit = pages.find((p) => p.thumbnail?.source && !/\.svg/i.test(p.thumbnail.source));
      return hit?.thumbnail?.source ? { url: hit.thumbnail.source, article: hit.title ?? '' } : null;
    } catch {
      return null;
    }
  }

  /** Allows only http(s) to hosts that resolve exclusively to public addresses. */
  async assertPublicUrl(raw: string): Promise<URL> {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new CapabilityError('invalid_url', 'That is not a valid URL.');
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new CapabilityError('invalid_url', 'Only http and https pages can be read.');
    if (u.username || u.password) throw new CapabilityError('invalid_url', 'URLs with embedded credentials are not allowed.');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
      throw new CapabilityError('blocked_destination', 'Keo does not read pages on this computer or the local network.');
    }
    const addrs = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await this.lookup(host).catch(() => []);
    if (!addrs.length) throw new CapabilityError('dns_failed', `Could not resolve ${host}.`, { retryable: true });
    if (addrs.some((a) => isPrivateAddress(a.address))) {
      throw new CapabilityError('blocked_destination', 'Keo does not read pages on this computer or the local network.');
    }
    return u;
  }
}

/** True for loopback, private, link-local, CGNAT, multicast, unspecified and similar non-public ranges. */
export function isPrivateAddress(addr: string): boolean {
  const ip = addr.toLowerCase();
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
    if (mapped) return isPrivateAddress(mapped[1] as string);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(ip) || ip.startsWith('64:ff9b:') || ip.startsWith('2001:db8');
  }
  return true; // unknown format: refuse
}

async function readCappedBytes(res: Response, max: number): Promise<{ bytes: Buffer; truncatedBytes: boolean }> {
  if (!res.body) {
    const b = Buffer.from(await res.arrayBuffer());
    return { bytes: b.subarray(0, max), truncatedBytes: b.length > max };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return { bytes: Buffer.alloc(0), truncatedBytes: true };
    }
    chunks.push(value);
  }
  return { bytes: Buffer.concat(chunks), truncatedBytes: false };
}

async function readCapped(res: Response, max: number): Promise<{ text: string; truncatedBytes: boolean }> {
  if (!res.body) return { text: await res.text(), truncatedBytes: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > max) {
      chunks.push(value.subarray(0, max - total));
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks)), truncatedBytes: truncated };
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, ''));
}

/** Readable text from HTML: drops scripts/styles/navigation chrome, keeps block structure. */
export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|head|nav|footer|form)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|li|h[1-6]|tr|blockquote|pre|header|main|table)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<h[1-6]\b[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  return s
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Results from DuckDuckGo's HTML page: links come wrapped as /l/?uddg=<target>; ads point to y.js and are dropped. */
export function parseDuckDuckGo(html: string): SearchResult[] {
  const out: SearchResult[] = [];
  const seen = new Set<string>();
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1);
  for (const b of blocks) {
    if (/result--ad\b/.test(b.slice(0, 200))) continue;
    const a = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(b);
    if (!a) continue;
    let href = decodeEntities(a[1]!);
    if (href.startsWith('//')) href = `https:${href}`;
    try {
      const u = new URL(href, 'https://duckduckgo.com');
      if (u.hostname.endsWith('duckduckgo.com')) {
        if (u.pathname.startsWith('/y.js')) continue;
        const target = u.searchParams.get('uddg');
        if (!target) continue;
        href = target;
      }
      const t = new URL(href);
      if (t.protocol !== 'https:' && t.protocol !== 'http:') continue;
      href = t.toString();
    } catch {
      continue;
    }
    if (seen.has(href)) continue;
    seen.add(href);
    const snip = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(b);
    out.push({ title: decodeEntities(stripTags(a[2]!)).trim().slice(0, 300), url: href.slice(0, 2000), description: snip ? decodeEntities(stripTags(snip[1]!)).trim().slice(0, 600) : '', age: null });
  }
  return out.filter((r) => r.title);
}
