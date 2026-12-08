/**
 * Survivorship-bias check ("Graveyard"). A pool list ranked by TVL only shows survivors. For the same
 * pair we scan more of CoinGecko's on-chain pool index and classify the pools that are no longer worth
 * LPing, then show what an LP who entered at the pool's busiest week would hold today.
 * Pure functions, covered by src/lib/graveyard.test.ts. Thresholds are shown in the UI.
 */
import { Bar, cpmmValueRatio, hodlValueRatio } from './math';

export type Fate = 'alive' | 'drained' | 'ghost' | 'collapsed' | 'impostor';

export const GRAVE = {
  drainedTvlUsd: 1_000,        // liquidity withdrawn: TVL below $1k
  ghostMinTvlUsd: 10_000,      // liquidity parked but nobody trades:
  ghostTurnover: 0.002,        //   24h volume < 0.2 % of TVL (fee APR < ~0.2 % even at a 0.3 % fee)
  collapseRatio: 0.1,          // last-7-day volume < 10 % of the pool's own best 7-day volume
  collapseMinPeakUsd: 10_000,  //   …and the peak week was real (≥ $10k)
};

export interface Snapshot { tvlUsd: number; vol24hUsd: number; impostor?: boolean }

/** Classification from the pool snapshot alone (no history needed). */
export function classifySnapshot(s: Snapshot): Fate {
  if (s.impostor) return 'impostor';
  if (!(s.tvlUsd >= GRAVE.drainedTvlUsd)) return 'drained';
  if (s.tvlUsd >= GRAVE.ghostMinTvlUsd && !(s.vol24hUsd >= s.tvlUsd * GRAVE.ghostTurnover)) return 'ghost';
  return 'alive';
}

export interface Collapse { peak7: number; last7: number; ratio: number; peakStart: number; collapsed: boolean }

/** Rolling 7-bar volume: best window vs the latest window. `peakStart` is the index of the first bar of the best week. */
export function volumeCollapse(vols: number[], win = 7): Collapse {
  if (vols.length < win) {
    const s = vols.reduce((a, b) => a + b, 0);
    return { peak7: s, last7: s, ratio: s > 0 ? 1 : NaN, peakStart: 0, collapsed: false };
  }
  let sum = 0;
  for (let i = 0; i < win; i++) sum += vols[i];
  let best = sum, bestStart = 0;
  for (let i = win; i < vols.length; i++) {
    sum += vols[i] - vols[i - win];
    if (sum > best) { best = sum; bestStart = i - win + 1; }
  }
  const last7 = vols.slice(-win).reduce((a, b) => a + b, 0);
  const ratio = best > 0 ? last7 / best : NaN;
  return { peak7: best, last7, ratio, peakStart: bestStart, collapsed: best >= GRAVE.collapseMinPeakUsd && ratio < GRAVE.collapseRatio };
}

export interface Tombstone {
  entryT: number; endT: number;
  lpValueRatio: number;       // full-range LP value today / at entry (fees excluded)
  hodlValueRatio: number;     // 50/50 HODL today / at entry
  ilPct: number;              // LP / HODL − 1
  basePriceChange: number;    // base token USD price change since entry
  volumeSinceEntryUsd: number;
}

/** What a full-range LP who entered at the close of bars[entryIdx] holds at the last bar (fees excluded). */
export function lpSince(bars: Bar[], entryIdx: number): Tombstone {
  const b0 = bars[Math.max(0, Math.min(entryIdx, bars.length - 1))], bt = bars[bars.length - 1];
  const lp = cpmmValueRatio(b0.pB, b0.pQ, bt.pB, bt.pQ), hodl = hodlValueRatio(b0.pB, b0.pQ, bt.pB, bt.pQ);
  return {
    entryT: b0.t, endT: bt.t, lpValueRatio: lp, hodlValueRatio: hodl, ilPct: lp / hodl - 1,
    basePriceChange: bt.pB / b0.pB - 1,
    volumeSinceEntryUsd: bars.slice(bars.indexOf(b0) + 1).reduce((s, b) => s + b.volUsd, 0),
  };
}

export interface GraveSummary { scanned: number; dead: number; deadShare: number; byFate: Record<Fate, number>; deadTvlUsd: number; aliveTvlUsd: number }

export function summarise(rows: { fate: Fate; tvlUsd: number }[]): GraveSummary {
  const byFate: Record<Fate, number> = { alive: 0, drained: 0, ghost: 0, collapsed: 0, impostor: 0 };
  let deadTvl = 0, aliveTvl = 0;
  for (const r of rows) {
    byFate[r.fate]++;
    const t = Number.isFinite(r.tvlUsd) ? r.tvlUsd : 0;
    if (r.fate === 'alive') aliveTvl += t; else if (r.fate !== 'impostor') deadTvl += t;
  }
  const dead = rows.length - byFate.alive;
  return { scanned: rows.length, dead, deadShare: rows.length ? dead / rows.length : 0, byFate, deadTvlUsd: deadTvl, aliveTvlUsd: aliveTvl };
}

export const FATE_TEXT: Record<Fate, string> = {
  alive: 'alive',
  drained: `drained — TVL under $${GRAVE.drainedTvlUsd.toLocaleString('en-US')} (liquidity withdrawn)`,
  ghost: `ghost — liquidity parked, 24 h volume < ${GRAVE.ghostTurnover * 100} % of TVL (fees ≈ 0)`,
  collapsed: `collapsed — last 7 d volume < ${GRAVE.collapseRatio * 100} % of its best week`,
  impostor: 'impostor — a token uses a major symbol with a different mint (its TVL is not real liquidity of the pair)',
};
