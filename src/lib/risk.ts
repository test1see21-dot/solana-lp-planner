/**
 * Risk panel: each check returns a traffic light plus the reasoning shown to the user.
 * Thresholds are deliberately simple and visible in the UI.
 */
import { annualisedVol, coefVar, volatilityDrag, Bar } from './math';

export type Light = 'green' | 'amber' | 'red' | 'grey';
export interface RiskCheck { key: string; label: string; light: Light; value: string; reason: string }

export interface RiskInput {
  tvlUsd: number;
  vol24hUsd: number;
  fdvBase: number | null;
  createdAt: number | null;
  dailyBars: Bar[];           // complete daily bars, ascending (may be empty)
  dailyVolumes?: number[];    // overrides dailyBars volumes (when only volume history is loaded)
  feeAprFraction: number;     // average-LP fee APR (7d preferred)
  depositUsd: number;
  mints?: { symbol: string; mintAuthority: string | null; freezeAuthority: string | null; known: boolean }[];
  gtScore?: { symbol: string; score: number }[];
  tokens?: { symbol: string; address: string }[];  // pool tokens, checked for symbol impersonation
  now?: number;
}

const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)} %`;
const usd = (x: number) => x >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}k` : `$${x.toFixed(0)}`;

/** Well-known issuer-controlled tokens whose authorities are expected (stablecoins, LSTs, wrapped assets). */
export const KNOWN_MINTS: Record<string, string> = {
  So11111111111111111111111111111111111111112: 'SOL',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 'JUP',
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 'BONK',
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 'JitoSOL',
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 'mSOL',
  '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4': 'JLP',
};

const KNOWN_BY_SYMBOL = new Map(Object.entries(KNOWN_MINTS).map(([a, s]) => [s.toUpperCase(), a]));

/** Tokens whose symbol equals a well-known asset's symbol but whose mint is different. */
export function impersonations(tokens: { symbol: string; address: string }[]): string[] {
  const out: string[] = [];
  for (const t of tokens) {
    const canon = KNOWN_BY_SYMBOL.get(t.symbol.toUpperCase());
    if (canon && canon !== t.address) out.push(`"${t.symbol}" here is mint ${t.address.slice(0, 4)}…${t.address.slice(-4)}, not the canonical ${t.symbol} (${canon.slice(0, 4)}…${canon.slice(-4)})`);
  }
  return out;
}

export function lightRank(l: Light): number { return { green: 0, grey: 0, amber: 1, red: 2 }[l]; }

export function assessRisk(inp: RiskInput): { checks: RiskCheck[]; overall: Light; summary: string; sigma: number } {
  const checks: RiskCheck[] = [];
  const now = inp.now ?? Date.now();

  // 0. Symbol impersonation: a token using a major symbol (SOL, USDC…) with a different mint
  const fakes = impersonations(inp.tokens ?? []);
  if (inp.tokens?.length) {
    checks.push({ key: 'imp', label: 'Token identity', light: fakes.length ? 'red' : 'green', value: fakes.length ? 'IMPOSTOR' : 'OK',
      reason: fakes.length ? fakes.join('; ') + '. Pool metrics (TVL, price) are meaningless for the real asset — avoid.'
        : 'Major-asset symbols in this pool resolve to their canonical mints.' });
  }

  // 1. TVL depth
  {
    const t = inp.tvlUsd;
    const light: Light = t >= 1_000_000 ? 'green' : t >= 100_000 ? 'amber' : 'red';
    checks.push({ key: 'tvl', label: 'TVL depth', light, value: usd(t),
      reason: light === 'green' ? 'Deep pool (≥ $1M): exits and rebalancing should have low slippage.'
        : light === 'amber' ? 'Moderate depth ($100k–$1M): large exits may move the price.'
        : 'Thin pool (< $100k): high slippage and easy to manipulate.' });
  }

  // 2. Position size vs pool
  if (inp.depositUsd > 0 && inp.tvlUsd > 0) {
    const s = inp.depositUsd / (inp.tvlUsd + inp.depositUsd);
    const light: Light = s < 0.01 ? 'green' : s < 0.05 ? 'amber' : 'red';
    checks.push({ key: 'size', label: 'Your size vs pool', light, value: pct(s, 2),
      reason: light === 'green' ? 'Under 1 % of the pool: your deposit barely dilutes fees.'
        : light === 'amber' ? '1–5 % of the pool: your own capital noticeably dilutes the fee yield.'
        : 'Over 5 % of the pool: you would be a dominant LP — fee yield and exit liquidity drop.' });
  }

  // 3. Liquidity sanity: TVL vs FDV of the base token
  if (inp.fdvBase && inp.fdvBase > 0) {
    const ratio = inp.tvlUsd / inp.fdvBase;
    const light: Light = ratio > 1 ? 'red' : ratio > 0.5 ? 'amber' : 'green';
    checks.push({ key: 'fdv', label: 'TVL vs token FDV', light, value: `${(ratio * 100).toFixed(ratio < 0.01 ? 3 : 1)} %`,
      reason: light === 'red' ? 'Reported TVL exceeds the base token\'s whole FDV — reserves are likely mis-priced or fake liquidity. Avoid.'
        : light === 'amber' ? 'Pool holds a large part of the token\'s value; pricing relies heavily on this pool.'
        : 'TVL is a plausible fraction of the token\'s fully-diluted value.' });
  }

  // 4. Volume / TVL level & stability
  const vols = inp.dailyVolumes ?? inp.dailyBars.map((b) => b.volUsd);
  {
    const turnover = inp.tvlUsd > 0 ? inp.vol24hUsd / inp.tvlUsd : 0;
    const cv = coefVar(vols);
    let light: Light = 'green';
    const notes: string[] = [];
    if (turnover < 0.02) { light = 'red'; notes.push('turnover < 2 %/day: little fee income relative to TVL'); }
    else if (turnover < 0.1) { light = 'amber'; notes.push('turnover 2–10 %/day: modest fee income'); }
    else notes.push('healthy turnover ≥ 10 %/day');
    if (Number.isFinite(cv)) {
      if (cv > 1) { light = lightRank(light) < 2 ? 'amber' : light; notes.push(`daily volume very unstable (CV ${cv.toFixed(2)}) — fee APR is unreliable`); }
      else notes.push(`daily volume CV ${cv.toFixed(2)}`);
    }
    if (turnover > 20) { light = 'amber'; notes.push('turnover > 20×/day is unusual (possible wash trading / bot volume)'); }
    checks.push({ key: 'vol', label: 'Volume / TVL', light, value: `${(turnover * 100).toFixed(0)} %/day`, reason: capitalise(notes.join('; ')) + '.' });
  }

  // 5. Price volatility (of base vs quote) and fee coverage
  let sigma = NaN;
  if (inp.dailyBars.length >= 8) {
    sigma = annualisedVol(inp.dailyBars.map((b) => b.pB / b.pQ), 1);
    const drag = volatilityDrag(sigma);
    const cover = inp.feeAprFraction / drag;
    const light: Light = cover >= 1.5 ? 'green' : cover >= 0.8 ? 'amber' : 'red';
    checks.push({ key: 'sigma', label: 'Volatility vs fees', light, value: `σ ${pct(sigma, 0)}/yr`,
      reason: `Annualised volatility of the pair price (stdev of daily log returns × √365) is ${pct(sigma, 0)}. Expected full-range IL drag ≈ σ²/8 = ${pct(drag)}/yr vs fee APR ${pct(inp.feeAprFraction)} → fees cover ${cover.toFixed(1)}× the expected IL.` });
  } else {
    checks.push({ key: 'sigma', label: 'Volatility vs fees', light: 'grey', value: 'n/a', reason: 'Not enough daily history (< 8 days) to estimate volatility.' });
  }

  // 6. Pool age
  if (inp.createdAt) {
    const days = (now - inp.createdAt) / 86_400_000;
    const light: Light = days >= 30 ? 'green' : days >= 7 ? 'amber' : 'red';
    checks.push({ key: 'age', label: 'Pool age', light, value: `${Math.floor(days)} d`,
      reason: light === 'green' ? 'Pool has ≥ 30 days of history.' : light === 'amber' ? 'Young pool (7–30 days): limited track record.' : 'Brand-new pool (< 7 days): highest rug / mis-pricing risk, backtest has little data.' });
  }

  // 7. Token security (on-chain mint/freeze authority + GeckoTerminal score)
  if (inp.mints?.length) {
    const issues: string[] = [];
    let light: Light = 'green';
    for (const m of inp.mints) {
      if (m.known) continue;
      if (m.mintAuthority) { issues.push(`${m.symbol}: mint authority active (supply can be inflated)`); light = 'red'; }
      if (m.freezeAuthority) { issues.push(`${m.symbol}: freeze authority active (accounts can be frozen)`); if (light === 'green') light = 'amber'; }
    }
    for (const g of inp.gtScore ?? []) {
      if (g.score < 30) { issues.push(`${g.symbol}: low GeckoTerminal trust score ${g.score.toFixed(0)}/100`); light = 'red'; }
      else if (g.score < 60) { issues.push(`${g.symbol}: GeckoTerminal trust score ${g.score.toFixed(0)}/100`); if (light === 'green') light = 'amber'; }
    }
    const knownNames = inp.mints.filter((m) => m.known).map((m) => m.symbol);
    checks.push({ key: 'sec', label: 'Token security', light, value: light === 'green' ? 'OK' : `${issues.length} flag${issues.length > 1 ? 's' : ''}`,
      reason: (issues.length ? issues.join('; ') + '. ' : 'No active mint/freeze authority on non-major tokens. ')
        + (knownNames.length ? `${knownNames.join(', ')}: well-known asset (issuer authorities expected, not flagged).` : '') });
  }

  const worst = checks.reduce((w, c) => (lightRank(c.light) > lightRank(w) ? c.light : w), 'green' as Light);
  const reds = checks.filter((c) => c.light === 'red').length;
  const ambers = checks.filter((c) => c.light === 'amber').length;
  const overall: Light = reds > 0 ? 'red' : ambers >= 2 ? 'amber' : worst === 'amber' ? 'amber' : 'green';
  const summary = overall === 'green' ? 'Low risk on all checks shown.'
    : overall === 'amber' ? `${ambers} caution flag${ambers > 1 ? 's' : ''} — size carefully.`
    : `${reds} red flag${reds > 1 ? 's' : ''} — not recommended without further research.`;
  return { checks, overall, summary, sigma };
}

function capitalise(s: string) { return s.charAt(0).toUpperCase() + s.slice(1); }
