/**
 * CoinGecko on-chain API client (network id `solana`).
 *
 * Two interchangeable back-ends with identical paths:
 *  - keyless public: https://api.geckoterminal.com/api/v2           (CoinGecko's GeckoTerminal API, ~30 req/min)
 *  - CoinGecko Pro:  https://pro-api.coingecko.com/api/v3/onchain    (header x-cg-pro-api-key)
 *  - CoinGecko Demo: https://api.coingecko.com/api/v3/onchain        (header x-cg-demo-api-key)
 *
 * Endpoints used:
 *  GET /search/pools?query=…&network=solana
 *  GET /networks/solana/tokens/{token}/pools
 *  GET /networks/solana/pools/{pool}
 *  GET /networks/solana/pools/{pool}/ohlcv/{day|hour}?token={base|quote}&currency=usd
 *  GET /networks/solana/tokens/{token}/info
 *
 * Rate limiting: a single serial queue (min spacing), response cache (memory + localStorage when
 * available) and exponential back-off on HTTP 429 / 5xx.
 */

export type KeyKind = 'none' | 'pro' | 'demo';
export interface ApiConfig { key?: string; kind: KeyKind }

export const PUBLIC_BASE = 'https://api.geckoterminal.com/api/v2';
export const PRO_BASE = 'https://pro-api.coingecko.com/api/v3/onchain';
export const DEMO_BASE = 'https://api.coingecko.com/api/v3/onchain';

export function baseFor(cfg: ApiConfig): { base: string; headers: Record<string, string> } {
  if (cfg.kind === 'pro' && cfg.key) return { base: PRO_BASE, headers: { 'x-cg-pro-api-key': cfg.key } };
  if (cfg.kind === 'demo' && cfg.key) return { base: DEMO_BASE, headers: { 'x-cg-demo-api-key': cfg.key } };
  return { base: PUBLIC_BASE, headers: {} };
}

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

type Listener = (msg: string | null) => void;

export class CoinGeckoClient {
  private queue: Promise<unknown> = Promise.resolve();
  private last = 0;
  private mem = new Map<string, { at: number; data: unknown }>();
  onStatus: Listener = () => {};
  /** called when a request could not be refreshed and an older cached copy (fetched at `at`) was served */
  onStale: (at: number) => void = () => {};
  /** number of network requests actually sent (for the status bar) */
  sent = 0;

  constructor(public cfg: ApiConfig = { kind: 'none' }, private minGapMs = 2100,
              private storage: Storage | null = typeof localStorage !== 'undefined' ? localStorage : null) {
    if (cfg.kind !== 'none') this.minGapMs = 250;
  }

  private cacheGet(k: string, ttl: number): unknown | undefined {
    const m = this.mem.get(k);
    if (m && Date.now() - m.at < ttl) return m.data;
    if (!this.storage) return undefined;
    try {
      const raw = this.storage.getItem('cg:' + k);
      if (!raw) return undefined;
      const v = JSON.parse(raw);
      if (Date.now() - v.at < ttl) { this.mem.set(k, v); return v.data; }
    } catch { /* ignore */ }
    return undefined;
  }

  private cacheSet(k: string, data: unknown) {
    const v = { at: Date.now(), data };
    this.mem.set(k, v);
    if (!this.storage) return;
    try { this.storage.setItem('cg:' + k, JSON.stringify(v)); }
    catch {
      // storage full: drop old cg: entries and retry once
      try {
        Object.keys(this.storage).filter((x) => x.startsWith('cg:')).slice(0, 40).forEach((x) => this.storage!.removeItem(x));
        this.storage.setItem('cg:' + k, JSON.stringify(v));
      } catch { /* give up on persistence */ }
    }
  }

  /** GET a path (relative to the base), cached for ttlMs. */
  async get<T = any>(path: string, ttlMs = 5 * 60_000): Promise<T> {
    const key = `${this.cfg.kind}:${path}`;
    const hit = this.cacheGet(key, ttlMs);
    if (hit !== undefined) return hit as T;
    const run = async () => {
      const again = this.cacheGet(key, ttlMs);
      if (again !== undefined) return again as T;
      const { base, headers } = baseFor(this.cfg);
      let delay = 4000;
      for (let attempt = 0; attempt < 6; attempt++) {
        const wait = this.last + this.minGapMs - Date.now();
        if (wait > 0) await sleep(wait);
        this.last = Date.now();
        this.sent++;
        let res: Response;
        try {
          res = await fetch(base + path, { headers: { accept: 'application/json', ...headers } });
        } catch (e) {
          if (attempt === 5) {
            const stale = this.cacheGet(key, Infinity) as T | undefined;
            if (stale !== undefined) { this.onStale(this.mem.get(key)?.at ?? Date.now()); return stale; }
            throw new ApiError('Network error reaching CoinGecko API', 0);
          }
          await sleep(delay); delay *= 1.8; continue;
        }
        if (res.status === 429 || res.status >= 500) {
          this.onStatus(`CoinGecko rate limit reached — retrying in ${Math.round(delay / 1000)} s…`);
          await sleep(delay); delay = Math.min(delay * 1.8, 30_000); continue;
        }
        this.onStatus(null);
        if (!res.ok) {
          let msg = `CoinGecko API error ${res.status}`;
          try { const j = await res.json(); msg = j?.errors?.[0]?.title || j?.status?.error_message || msg; } catch { /* */ }
          throw new ApiError(msg, res.status);
        }
        const data = await res.json();
        this.cacheSet(key, data);
        return data as T;
      }
      const stale = this.cacheGet(key, Infinity) as T | undefined;
      if (stale !== undefined) {
        const at = this.mem.get(key)?.at;
        this.onStale(at ?? Date.now());
        this.onStatus(null);
        return stale;
      }
      this.onStatus(null);
      throw new ApiError('CoinGecko API is rate-limiting this connection. Please wait a minute and try again (cached results stay available).', 429);
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p as Promise<T>;
  }

  searchPools(query: string, page = 1) {
    return this.get(`/search/pools?query=${encodeURIComponent(query)}&network=solana&include=base_token,quote_token,dex&page=${page}`);
  }
  /** true when the response for this path is already cached (no request needed) */
  has(path: string, ttlMs = 5 * 60_000) { return this.cacheGet(`${this.cfg.kind}:${path}`, ttlMs) !== undefined; }
  tokenPools(token: string) {
    return this.get(`/networks/solana/tokens/${token}/pools?include=base_token,quote_token,dex&page=1`);
  }
  pool(addr: string) {
    return this.get(`/networks/solana/pools/${addr}?include=base_token,quote_token,dex`, 2 * 60_000);
  }
  ohlcv(addr: string, tf: 'day' | 'hour', limit: number, token: 'base' | 'quote', aggregate = 1) {
    return this.get(`/networks/solana/pools/${addr}/ohlcv/${tf}?aggregate=${aggregate}&limit=${limit}&currency=usd&token=${token}`, 20 * 60_000);
  }
  tokenInfo(token: string) {
    return this.get(`/networks/solana/tokens/${token}/info`, 60 * 60_000);
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Normalisation of JSON:API responses
// ---------------------------------------------------------------------------

export interface TokenRef { address: string; symbol: string; name: string; decimals?: number }

export interface PoolRow {
  address: string;
  name: string;
  dexId: string;
  dexName: string;
  base: TokenRef;
  quote: TokenRef;
  basePriceUsd: number;
  quotePriceUsd: number;
  tvlUsd: number;
  vol24hUsd: number;
  vol6hUsd: number;
  priceChange24h: number;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  createdAt: number | null; // ms
  txns24h: number;
  apiFeePct: number | null;
  lockedLiquidityPct: number | null;
}

const num = (v: unknown): number => (v == null || v === '' ? NaN : Number(v));
const strip = (id: string) => id.replace(/^solana_/, '');

/** Parse pool_created_at. The API returns ISO-8601; some proxies localise it, so we also accept
 *  "Mon 2026-12-07 10:33 PM (UTC+03:30)". */
export function parseCreatedAt(s: unknown): number | null {
  if (typeof s !== 'string' || !s) return null;
  const m = s.match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})\s*(AM|PM)?\s*\(UTC([+-])(\d{2}):(\d{2})\)/i);
  if (!m) { const d = Date.parse(s); return Number.isNaN(d) ? null : d; }
  let h = Number(m[4]) % 12;
  if (m[6]?.toUpperCase() === 'PM') h += 12;
  if (!m[6]) h = Number(m[4]);
  const off = (Number(m[8]) * 60 + Number(m[9])) * (m[7] === '+' ? 1 : -1);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, Number(m[5])) - off * 60_000;
}

export function normalisePools(resp: any): PoolRow[] {
  const inc = new Map<string, any>();
  for (const i of resp?.included ?? []) inc.set(`${i.type}:${i.id}`, i);
  const data = Array.isArray(resp?.data) ? resp.data : resp?.data ? [resp.data] : [];
  return data.map((p: any) => {
    const a = p.attributes ?? {};
    const rel = p.relationships ?? {};
    const tok = (r: any): TokenRef => {
      const id = r?.data?.id ?? '';
      const t = inc.get(`token:${id}`);
      const dec = Number(t?.attributes?.decimals);
      return { address: t?.attributes?.address ?? strip(id), symbol: t?.attributes?.symbol ?? '', name: t?.attributes?.name ?? '', decimals: Number.isInteger(dec) ? dec : undefined };
    };
    const base = tok(rel.base_token), quote = tok(rel.quote_token);
    const [bs, qs] = String(a.name ?? '').split(' / ');
    if (!base.symbol) base.symbol = bs ?? '?';
    if (!quote.symbol) quote.symbol = (qs ?? '?').split(' ')[0];
    const dexId = rel.dex?.data?.id ?? 'unknown';
    const tx = a.transactions?.h24 ?? {};
    return {
      address: a.address ?? strip(p.id),
      name: a.name ?? `${base.symbol} / ${quote.symbol}`,
      dexId,
      dexName: inc.get(`dex:${dexId}`)?.attributes?.name ?? dexId,
      base, quote,
      basePriceUsd: num(a.base_token_price_usd),
      quotePriceUsd: num(a.quote_token_price_usd),
      tvlUsd: num(a.reserve_in_usd),
      vol24hUsd: num(a.volume_usd?.h24),
      vol6hUsd: num(a.volume_usd?.h6),
      priceChange24h: num(a.price_change_percentage?.h24),
      fdvUsd: Number.isFinite(num(a.fdv_usd)) ? num(a.fdv_usd) : null,
      marketCapUsd: Number.isFinite(num(a.market_cap_usd)) ? num(a.market_cap_usd) : null,
      createdAt: parseCreatedAt(a.pool_created_at),
      txns24h: (tx.buys ?? 0) + (tx.sells ?? 0),
      apiFeePct: a.pool_fee_percentage != null ? num(a.pool_fee_percentage) : null,
      lockedLiquidityPct: a.locked_liquidity_percentage != null ? num(a.locked_liquidity_percentage) : null,
    } as PoolRow;
  });
}

export function ohlcvList(resp: any): number[][] {
  return (resp?.data?.attributes?.ohlcv_list ?? []).map((r: any[]) => r.map(Number));
}
