/**
 * Forward-looking simulation and range optimisation. Pure, deterministic (seeded), no DOM / network.
 * Covered by src/lib/sim.test.ts.
 *
 *  - Monte-Carlo: correlated GBM paths for the base and quote USD prices (vol + correlation estimated from
 *    the pool's daily OHLCV), daily volume bootstrapped from history, each path run through the same
 *    audited `backtest()` used for the historical result.
 *  - Range sweep: concentrated-liquidity range widths evaluated over rolling historical windows.
 */
import { Bar, backtest, logReturns, stdev } from './math';

/** Mulberry32: tiny, fast, seedable PRNG returning floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal sample (Box–Muller). */
export function gaussian(rng: () => number): number {
  let u = 0;
  while (u <= Number.EPSILON) u = rng();
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Linear-interpolated percentile (q in [0,1]) of an unsorted array. */
export function percentile(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** Pearson correlation of two equal-length series. */
export function correlation(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  const ma = a.slice(0, n).reduce((s, x) => s + x, 0) / n, mb = b.slice(0, n).reduce((s, x) => s + x, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const da = a[i] - ma, db = b[i] - mb; sab += da * db; saa += da * da; sbb += db * db; }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}

export interface Histogram { edges: number[]; counts: number[] }
/** Equal-width histogram of xs with `bins` bins between min and max. */
export function histogram(xs: number[], bins = 30): Histogram {
  const lo = Math.min(...xs), hi = Math.max(...xs);
  const w = hi > lo ? (hi - lo) / bins : 1;
  const counts = new Array(bins).fill(0);
  for (const x of xs) counts[Math.min(bins - 1, Math.max(0, Math.floor((x - lo) / w)))]++;
  return { edges: Array.from({ length: bins + 1 }, (_, i) => lo + i * w), counts };
}

// ---------------------------------------------------------------------------
// Monte-Carlo forward risk
// ---------------------------------------------------------------------------
export interface McInput {
  history: Bar[];          // complete daily bars, ascending (used for vol, correlation, volume bootstrap)
  depositUsd: number;
  tvlUsd: number;
  lpFeeRate: number;
  days?: number;           // horizon, default 30
  paths?: number;          // default 1000
  seed?: number;           // default 42
  rangeMult?: number;      // optional concentrated range (same approximation as the backtest)
  poolEfficiency?: number; // measured pool concentration (see math.poolConcentration)
  /** overrides of the estimated parameters (daily log-return stdevs and correlation) */
  sigmaB?: number; sigmaQ?: number; rho?: number; volumes?: number[];
}

export interface McPath { net: number; hodl: number; fees: number; pnlVsDepositPct: number; pnlVsHodlPct: number }
export interface McResult {
  paths: McPath[];
  days: number;
  sigmaBDaily: number; sigmaQDaily: number; rho: number;
  sigmaPairAnnual: number;        // annualised vol of the pair price implied by the parameters
  meanDailyVolumeUsd: number;
  p5: number; p50: number; p95: number;          // pnl vs deposit, fraction
  hodlP5: number; hodlP50: number; hodlP95: number;
  vsHodlP5: number; vsHodlP50: number; vsHodlP95: number;
  probLoss: number;               // P(net < deposit)
  probUnderHodl: number;          // P(net < HODL)
  meanFeesUsd: number;
}

/**
 * GBM with zero expected USD return for each token (martingale prices):
 *   ln S_{t+1} = ln S_t − σ²/2 + σ·Z,  Z_Q = ρ·Z_B + √(1−ρ²)·Z₂
 * Daily volume for each simulated day is drawn (with replacement) from the historical daily volumes.
 */
export function monteCarlo(inp: McInput): McResult {
  const days = inp.days ?? 30, n = inp.paths ?? 1000;
  const rng = mulberry32(inp.seed ?? 42);
  const h = inp.history;
  const rB = logReturns(h.map((b) => b.pB)), rQ = logReturns(h.map((b) => b.pQ));
  const sB = inp.sigmaB ?? (rB.length >= 2 ? stdev(rB) : 0);
  const sQ = inp.sigmaQ ?? (rQ.length >= 2 ? stdev(rQ) : 0);
  const rho = inp.rho ?? correlation(rB, rQ);
  const vols = inp.volumes ?? h.slice(1).map((b) => b.volUsd).filter((v) => v >= 0);
  if (!vols.length) throw new Error('need volume history');
  const last = h[h.length - 1] ?? { pB: 1, pQ: 1, t: 0, volUsd: 0 };
  const sq = Math.sqrt(Math.max(0, 1 - rho * rho));
  const paths: McPath[] = [];
  for (let k = 0; k < n; k++) {
    let lb = Math.log(last.pB), lq = Math.log(last.pQ);
    const bars: Bar[] = [{ t: 0, pB: last.pB, pQ: last.pQ, volUsd: 0 }];
    for (let d = 1; d <= days; d++) {
      const z1 = gaussian(rng), z2 = gaussian(rng);
      lb += -0.5 * sB * sB + sB * z1;
      lq += -0.5 * sQ * sQ + sQ * (rho * z1 + sq * z2);
      bars.push({ t: d * 86400, pB: Math.exp(lb), pQ: Math.exp(lq), volUsd: vols[Math.floor(rng() * vols.length)] });
    }
    const r = backtest({ bars, depositUsd: inp.depositUsd, tvlUsd: inp.tvlUsd, lpFeeRate: inp.lpFeeRate, rangeMult: inp.rangeMult, poolEfficiency: inp.poolEfficiency });
    const end = r.points[r.points.length - 1];
    paths.push({ net: r.netUsd, hodl: end.hodl, fees: r.feesUsd, pnlVsDepositPct: r.pnlVsDepositPct, pnlVsHodlPct: r.pnlVsHodlPct });
  }
  const pd = paths.map((p) => p.pnlVsDepositPct), ph = paths.map((p) => p.hodl / inp.depositUsd - 1), pv = paths.map((p) => p.pnlVsHodlPct);
  const pairVar = sB * sB + sQ * sQ - 2 * rho * sB * sQ;
  return {
    paths, days, sigmaBDaily: sB, sigmaQDaily: sQ, rho,
    sigmaPairAnnual: Math.sqrt(Math.max(0, pairVar) * 365),
    meanDailyVolumeUsd: vols.reduce((s, v) => s + v, 0) / vols.length,
    p5: percentile(pd, 0.05), p50: percentile(pd, 0.5), p95: percentile(pd, 0.95),
    hodlP5: percentile(ph, 0.05), hodlP50: percentile(ph, 0.5), hodlP95: percentile(ph, 0.95),
    vsHodlP5: percentile(pv, 0.05), vsHodlP50: percentile(pv, 0.5), vsHodlP95: percentile(pv, 0.95),
    probLoss: paths.filter((p) => p.net < inp.depositUsd).length / n,
    probUnderHodl: paths.filter((p) => p.net < p.hodl).length / n,
    meanFeesUsd: paths.reduce((s, p) => s + p.fees, 0) / n,
  };
}

// ---------------------------------------------------------------------------
// Concentrated-liquidity range optimiser
// ---------------------------------------------------------------------------
export const DEFAULT_WIDTHS = [0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 0.75, 1.0, 2.0];

export interface SweepRow {
  width: number;               // ± fraction around entry (range [P0/(1+w), P0·(1+w)]); Infinity = full range
  efficiency: number;          // capital-efficiency multiplier applied to fees while in range
  windows: number;
  medianVsHodl: number;        // median (LP + fees) / HODL − 1 over rolling windows
  p10VsHodl: number; p90VsHodl: number;
  medianFeesPct: number;       // median fees / deposit
  medianIlPct: number;         // median (LP − HODL) / HODL, without fees
  meanTimeInRange: number;
}
export interface SweepResult { rows: SweepRow[]; best: SweepRow; robust: SweepRow; windowDays: number; windows: number }

/**
 * For each width, run the (approximate) concentrated backtest on every rolling window of `windowBars`
 * bars in `bars` (start index step `step`), and aggregate. Full range (constant product) is included as a baseline.
 * best = highest median vs HODL; robust = highest 10th percentile vs HODL.
 */
export function rangeSweep(inp: { bars: Bar[]; depositUsd: number; tvlUsd: number; lpFeeRate: number; windowBars: number; widths?: number[]; step?: number; poolEfficiency?: number }): SweepResult {
  const { bars, windowBars } = inp;
  const step = Math.max(1, inp.step ?? 1);
  if (bars.length < windowBars + 1) throw new Error('not enough history for this window');
  const starts: number[] = [];
  for (let i = 0; i + windowBars < bars.length; i += step) starts.push(i);
  const widths = [...(inp.widths ?? DEFAULT_WIDTHS), Infinity];
  const rows: SweepRow[] = widths.map((w) => {
    const vsHodl: number[] = [], fees: number[] = [], il: number[] = [], tir: number[] = [];
    let eff = 1;
    for (const s of starts) {
      const r = backtest({ bars: bars.slice(s, s + windowBars + 1), depositUsd: inp.depositUsd, tvlUsd: inp.tvlUsd, lpFeeRate: inp.lpFeeRate, rangeMult: Number.isFinite(w) ? 1 + w : undefined, poolEfficiency: inp.poolEfficiency });
      vsHodl.push(r.pnlVsHodlPct); fees.push(r.feesUsd / inp.depositUsd);
      const end = r.points[r.points.length - 1];
      il.push(end.lp / end.hodl - 1);
      tir.push(r.timeInRange ?? 1);
      eff = r.efficiency ?? 1;
    }
    return {
      width: w, efficiency: eff, windows: starts.length,
      medianVsHodl: percentile(vsHodl, 0.5), p10VsHodl: percentile(vsHodl, 0.1), p90VsHodl: percentile(vsHodl, 0.9),
      medianFeesPct: percentile(fees, 0.5), medianIlPct: percentile(il, 0.5),
      meanTimeInRange: tir.reduce((a, b) => a + b, 0) / tir.length,
    };
  });
  const best = rows.reduce((a, b) => (b.medianVsHodl > a.medianVsHodl ? b : a));
  const robust = rows.reduce((a, b) => (b.p10VsHodl > a.p10VsHodl ? b : a));
  return { rows, best, robust, windowDays: windowBars, windows: starts.length };
}
