/**
 * Pure LP math. Everything here is deterministic and covered by unit tests
 * (src/lib/math.test.ts). No network, no DOM.
 *
 * Notation
 *  - pB, pQ : USD price of the base / quote token
 *  - P      : price of base in quote units = pB / pQ
 *  - r      : relative price change of base vs quote since entry
 *             r = (pB_t / pB_0) / (pQ_t / pQ_0) = P_t / P_0
 */

export const DAYS_PER_YEAR = 365;

/** Impermanent loss of a full-range constant-product (x*y=k) position vs HODL.
 *  IL(r) = 2*sqrt(r)/(1+r) - 1   (always <= 0, zero at r = 1). */
export function impermanentLoss(r: number): number {
  if (!(r > 0) || !Number.isFinite(r)) throw new RangeError('price ratio must be a positive finite number');
  return (2 * Math.sqrt(r)) / (1 + r) - 1;
}

/** Fee APR (as a fraction, 0.25 = 25 %) from volume over a window.
 *  feeAPR = (volume * feeRate / TVL) * (365 / windowDays) */
export function feeApr(volumeUsd: number, feeRate: number, tvlUsd: number, windowDays = 1): number {
  if (!(tvlUsd > 0) || !(windowDays > 0)) return NaN;
  if (!(volumeUsd >= 0) || !(feeRate >= 0)) return NaN;
  return ((volumeUsd * feeRate) / tvlUsd) * (DAYS_PER_YEAR / windowDays);
}

/** Your share of pool liquidity after adding `deposit` to a pool worth `tvl`.
 *  share = deposit / (tvl + deposit)  (your own capital dilutes the pool). */
export function poolShare(depositUsd: number, tvlUsd: number): number {
  if (!(depositUsd > 0)) return 0;
  if (!(tvlUsd >= 0)) return NaN;
  return depositUsd / (tvlUsd + depositUsd);
}

/** USD value of a full-range CPMM position relative to entry:
 *  V_t / V_0 = sqrt( (pB_t*pQ_t) / (pB_0*pQ_0) ).
 *  Derivation: x = sqrt(k/P), y = sqrt(kP) => V = x*pB + y*pQ = 2*sqrt(k)*sqrt(pB*pQ). */
export function cpmmValueRatio(pB0: number, pQ0: number, pBt: number, pQt: number): number {
  return Math.sqrt((pBt * pQt) / (pB0 * pQ0));
}

/** HODL (50/50 at entry, never rebalanced) value relative to entry. */
export function hodlValueRatio(pB0: number, pQ0: number, pBt: number, pQt: number): number {
  return 0.5 * (pBt / pB0) + 0.5 * (pQt / pQ0);
}

/** Token amounts for liquidity L in a concentrated range [pa, pb] at price p (Uniswap v3 maths, price in quote units). */
export function clmmAmounts(L: number, p: number, pa: number, pb: number): { x: number; y: number } {
  if (!(pa > 0 && pb > pa)) throw new RangeError('range must satisfy 0 < pa < pb');
  const sp = Math.sqrt(p), sa = Math.sqrt(pa), sb = Math.sqrt(pb);
  if (p <= pa) return { x: L * (1 / sa - 1 / sb), y: 0 };
  if (p >= pb) return { x: 0, y: L * (sb - sa) };
  return { x: L * (1 / sp - 1 / sb), y: L * (sp - sa) };
}

/** Value (in quote units) of a concentrated position with liquidity L at price p. */
export function clmmValue(L: number, p: number, pa: number, pb: number): number {
  const { x, y } = clmmAmounts(L, p, pa, pb);
  return x * p + y;
}

/** Capital efficiency of a symmetric (geometric) range [P/m, P*m] vs full range:
 *  1 / (1 - 1/sqrt(m)). Example: +/-10 % (m = 1.1) => ~21.5x. */
export function capitalEfficiency(m: number): number {
  if (!(m > 1)) throw new RangeError('range multiplier must be > 1');
  return 1 / (1 - 1 / Math.sqrt(m));
}

/** Natural-log returns of a positive series. */
export function logReturns(series: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1], b = series[i];
    if (a > 0 && b > 0) out.push(Math.log(b / a));
  }
  return out;
}

/** Sample standard deviation (n-1). */
export function stdev(xs: number[]): number {
  if (xs.length < 2) return NaN;
  const m = xs.reduce((s, v) => s + v, 0) / xs.length;
  const v = xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
  return Math.sqrt(v);
}

/** Annualised volatility from log returns sampled every `periodDays` days. */
export function annualisedVol(series: number[], periodDays = 1): number {
  return stdev(logReturns(series)) * Math.sqrt(DAYS_PER_YEAR / periodDays);
}

/** Expected yearly IL drag of a full-range CPMM LP for a GBM price with annual vol sigma: ~ sigma^2 / 8.
 *  (Second-order expansion of IL; widely used rule of thumb, e.g. Milionis et al. "LVR".) */
export function volatilityDrag(sigmaAnnual: number): number {
  return (sigmaAnnual * sigmaAnnual) / 8;
}

/** Maximum drawdown of a value series, returned as a negative fraction (e.g. -0.12 = -12 %). */
export function maxDrawdown(values: number[]): number {
  let peak = -Infinity, mdd = 0;
  for (const v of values) {
    if (v > peak) peak = v;
    if (peak > 0) mdd = Math.min(mdd, v / peak - 1);
  }
  return mdd;
}

/** Coefficient of variation (stdev / mean) — used for volume stability. */
export function coefVar(xs: number[]): number {
  if (xs.length < 2) return NaN;
  const m = xs.reduce((s, v) => s + v, 0) / xs.length;
  return m > 0 ? stdev(xs) / m : NaN;
}

// ---------------------------------------------------------------------------
// Backtest
// ---------------------------------------------------------------------------

export interface Bar {
  t: number;      // unix seconds (start of candle)
  pB: number;     // base token USD close
  pQ: number;     // quote token USD close
  volUsd: number; // pool volume in USD during the candle
}

export interface BacktestInput {
  bars: Bar[];          // ascending, first bar = entry (its close is the entry price)
  depositUsd: number;
  tvlUsd: number;       // current pool TVL (used for constant fee share)
  lpFeeRate: number;    // fee rate that goes to LPs (e.g. 0.0025 * 0.88)
  /** optional concentrated range multiplier m: range [P0/m, P0*m]. */
  rangeMult?: number;
  /** Measured concentration of the pool's active liquidity vs a full-range position of the same TVL
   *  (see poolConcentration). When given, fee share = your liquidity ÷ (pool active liquidity + yours):
   *    full range:   D / (c·TVL + D)
   *    range m:      e·D / (c·TVL + e·D),  e = capitalEfficiency(m), only while in range.
   *  When omitted, the pool is treated as if all its liquidity were full range (exact for constant-product
   *  pools; an upper bound on fees for concentrated pools). */
  poolEfficiency?: number;
}

export interface BacktestPoint {
  t: number;
  hodl: number;      // USD
  lp: number;        // USD, position value without fees
  fees: number;      // USD, cumulative fees earned (not compounded)
  net: number;       // lp + fees
  il: number;        // lp / hodl - 1
  inRange?: boolean; // concentrated mode only
}

export interface BacktestResult {
  points: BacktestPoint[];
  share: number;
  feesUsd: number;
  ilUsd: number;      // lp - hodl at the end (negative = loss)
  ilPct: number;      // IL as fraction at the end
  netUsd: number;     // final net value
  pnlVsHodlUsd: number;
  pnlVsHodlPct: number;
  pnlVsDepositUsd: number;
  pnlVsDepositPct: number;
  maxDrawdown: number;      // on net value
  feeAprRealised: number;   // fees / deposit annualised over the window
  days: number;
  timeInRange?: number;     // concentrated mode only, fraction of bars in range
  efficiency?: number;      // concentrated mode only
}

/**
 * Full-range constant-product LP backtest.
 *  - Enter at the close of bars[0] with depositUsd split 50/50 by value.
 *  - Each subsequent bar earns  fee_i = volUsd_i * lpFeeRate * share,
 *    share = deposit / (TVL + deposit), held constant (no other LPs join/leave).
 *  - Fees are accumulated in USD at the time earned (not re-invested).
 *  - Position value follows the exact CPMM formula; no rebalancing; gas/rent ignored.
 *  Optional concentrated mode (APPROXIMATION): range [P0/m, P0*m]; fees multiplied by the
 *  capital-efficiency factor while price is in range and 0 outside; value follows the exact CLMM formula.
 */
export function backtest(inp: BacktestInput): BacktestResult {
  const { bars, depositUsd, tvlUsd, lpFeeRate, rangeMult, poolEfficiency } = inp;
  if (bars.length < 2) throw new Error('need at least 2 bars');
  if (!(depositUsd > 0)) throw new Error('deposit must be > 0');
  const b0 = bars[0];
  const share = poolShare(depositUsd, tvlUsd);
  const P0 = b0.pB / b0.pQ;

  // concentrated set-up
  let L = 0, pa = 0, pb = 0, eff = 1;
  if (rangeMult && rangeMult > 1) {
    pa = P0 / rangeMult; pb = P0 * rangeMult;
    const valueQuotePerL = clmmValue(1, P0, pa, pb);       // quote units per unit L
    L = depositUsd / b0.pQ / valueQuotePerL;
    eff = capitalEfficiency(rangeMult);
  }
  const c = poolEfficiency != null && poolEfficiency > 0 ? poolEfficiency : null;
  // fee share of the liquidity that is active at the current price
  const feeShare = c == null ? share * (L > 0 ? eff : 1) : (eff * depositUsd) / (c * tvlUsd + eff * depositUsd);

  const points: BacktestPoint[] = [];
  let fees = 0, inRangeBars = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const hodl = depositUsd * hodlValueRatio(b0.pB, b0.pQ, b.pB, b.pQ);
    let lp: number, inRange: boolean | undefined;
    if (L > 0) {
      const P = b.pB / b.pQ;
      lp = clmmValue(L, P, pa, pb) * b.pQ;
      inRange = P > pa && P < pb;
    } else {
      lp = depositUsd * cpmmValueRatio(b0.pB, b0.pQ, b.pB, b.pQ);
    }
    if (i > 0) {
      fees += L > 0 && !inRange ? 0 : b.volUsd * lpFeeRate * feeShare;
      if (inRange) inRangeBars++;
    }
    points.push({ t: b.t, hodl, lp, fees, net: lp + fees, il: lp / hodl - 1, inRange });
  }
  const last = points[points.length - 1];
  const days = (bars[bars.length - 1].t - b0.t) / 86400;
  const res: BacktestResult = {
    points,
    share: c == null ? share : feeShare,
    feesUsd: last.fees,
    ilUsd: last.lp - last.hodl,
    ilPct: last.il,
    netUsd: last.net,
    pnlVsHodlUsd: last.net - last.hodl,
    pnlVsHodlPct: last.net / last.hodl - 1,
    pnlVsDepositUsd: last.net - depositUsd,
    pnlVsDepositPct: last.net / depositUsd - 1,
    maxDrawdown: maxDrawdown(points.map((p) => p.net)),
    feeAprRealised: days > 0 ? (last.fees / depositUsd) * (DAYS_PER_YEAR / days) : NaN,
    days,
  };
  if (L > 0) {
    res.timeInRange = inRangeBars / (bars.length - 1);
    res.efficiency = eff;
  }
  return res;
}

/** Concentration of a CLMM pool: active liquidity L (raw, as stored on-chain) divided by the liquidity a
 *  full-range x·y=k position holding the whole TVL would have, L_full = √(x·y) with x, y the raw token
 *  amounts of a 50/50 split of TVL. 1 = like a constant-product pool; 10 = active liquidity is 10× deeper,
 *  so a full-range LP earns ~1/10 of the average-LP fee APR. */
export function poolConcentration(activeL: number, tvlUsd: number, pBUsd: number, pQUsd: number, decBase: number, decQuote: number): number {
  if (!(activeL > 0 && tvlUsd > 0 && pBUsd > 0 && pQUsd > 0)) return NaN;
  const x = (tvlUsd / 2 / pBUsd) * 10 ** decBase, y = (tvlUsd / 2 / pQUsd) * 10 ** decQuote;
  return activeL / Math.sqrt(x * y);
}

/** Merge base/quote USD OHLCV lists (GeckoTerminal format [t,o,h,l,c,v]) into aligned bars, ascending. */
export function mergeOhlcv(baseList: number[][], quoteList: number[][]): Bar[] {
  const q = new Map<number, number[]>();
  for (const row of quoteList) q.set(row[0], row);
  const bars: Bar[] = [];
  for (const row of baseList) {
    const qr = q.get(row[0]);
    if (!qr) continue;
    const pB = Number(row[4]), pQ = Number(qr[4]), v = Number(row[5]);
    if (pB > 0 && pQ > 0 && v >= 0) bars.push({ t: row[0], pB, pQ, volUsd: v });
  }
  bars.sort((a, b) => a.t - b.t);
  return bars;
}
