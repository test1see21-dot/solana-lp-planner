import { describe, it, expect } from 'vitest';
import { classifySnapshot, volumeCollapse, lpSince, summarise, GRAVE } from './graveyard';
import { impermanentLoss } from './math';

describe('graveyard classification', () => {
  it('classifies from the snapshot', () => {
    expect(classifySnapshot({ tvlUsd: 500, vol24hUsd: 1e6 })).toBe('drained');
    expect(classifySnapshot({ tvlUsd: NaN, vol24hUsd: 0 })).toBe('drained');
    expect(classifySnapshot({ tvlUsd: 200_000, vol24hUsd: 100 })).toBe('ghost');     // 0.05 % turnover
    expect(classifySnapshot({ tvlUsd: 200_000, vol24hUsd: 5_000 })).toBe('alive');   // 2.5 %
    expect(classifySnapshot({ tvlUsd: 5_000, vol24hUsd: 0 })).toBe('alive');         // too small to call ghost
    expect(classifySnapshot({ tvlUsd: 1e9, vol24hUsd: 1e5, impostor: true })).toBe('impostor');
  });
  it('detects a volume collapse against the pool\'s own best week', () => {
    const vols = [...Array(10).fill(100_000), ...Array(20).fill(1_000)];
    const c = volumeCollapse(vols);
    expect(c.peak7).toBe(700_000);
    expect(c.last7).toBe(7_000);
    expect(c.ratio).toBeCloseTo(0.01, 12);
    expect(c.peakStart).toBe(0);
    expect(c.collapsed).toBe(true);
  });
  it('does not call a steady pool collapsed, nor a tiny one', () => {
    expect(volumeCollapse(Array(30).fill(50_000)).collapsed).toBe(false);
    expect(volumeCollapse([...Array(10).fill(1000), ...Array(10).fill(1)]).collapsed).toBe(false); // peak < $10k
    expect(volumeCollapse([1, 2]).collapsed).toBe(false);
  });
  it('finds the busiest week in the middle of the series', () => {
    const vols = [...Array(5).fill(10), ...Array(7).fill(GRAVE.collapseMinPeakUsd), ...Array(10).fill(10)];
    expect(volumeCollapse(vols).peakStart).toBe(5);
  });
  it('LP outcome since entry uses the exact CPMM / IL formulas', () => {
    const bars = [
      { t: 0, pB: 1, pQ: 1, volUsd: 0 },
      { t: 1, pB: 0.5, pQ: 1, volUsd: 10 },
      { t: 2, pB: 0.25, pQ: 1, volUsd: 20 },
    ];
    const s = lpSince(bars, 0);
    expect(s.lpValueRatio).toBeCloseTo(0.5, 12);          // sqrt(0.25)
    expect(s.hodlValueRatio).toBeCloseTo(0.625, 12);      // (0.25 + 1) / 2
    expect(s.ilPct).toBeCloseTo(impermanentLoss(0.25), 12);
    expect(s.basePriceChange).toBeCloseTo(-0.75, 12);
    expect(s.volumeSinceEntryUsd).toBe(30);
  });
  it('summarises the scan', () => {
    const s = summarise([{ fate: 'alive', tvlUsd: 100 }, { fate: 'ghost', tvlUsd: 50 }, { fate: 'drained', tvlUsd: 1 }, { fate: 'impostor', tvlUsd: 1e9 }]);
    expect(s.scanned).toBe(4);
    expect(s.dead).toBe(3);
    expect(s.deadTvlUsd).toBe(51);       // impostor TVL is not counted as real liquidity
    expect(s.aliveTvlUsd).toBe(100);
  });
});
