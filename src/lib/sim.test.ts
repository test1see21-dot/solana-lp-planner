import { describe, it, expect } from 'vitest';
import { mulberry32, gaussian, percentile, histogram, correlation, monteCarlo, rangeSweep } from './sim';
import { Bar, backtest } from './math';

const flat = (n: number, vol = 1_000_000, pB = 100, pQ = 1): Bar[] => Array.from({ length: n }, (_, i) => ({ t: i * 86400, pB, pQ, volUsd: vol }));

describe('PRNG and statistics helpers', () => {
  it('mulberry32 is deterministic and uniform-ish', () => {
    const a = mulberry32(7), b = mulberry32(7);
    const xs = Array.from({ length: 20000 }, () => a());
    expect(xs.slice(0, 5)).toEqual(Array.from({ length: 5 }, () => b()));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    expect(xs.reduce((s, x) => s + x, 0) / xs.length).toBeCloseTo(0.5, 2);
  });
  it('gaussian has mean 0 and stdev 1', () => {
    const r = mulberry32(1);
    const xs = Array.from({ length: 40000 }, () => gaussian(r));
    const m = xs.reduce((s, x) => s + x, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
    expect(Math.abs(m)).toBeLessThan(0.02);
    expect(sd).toBeCloseTo(1, 1);
  });
  it('percentile interpolates linearly', () => {
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(percentile([5, 1, 4, 2, 3], 0)).toBe(1);
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(percentile([0, 10], 0.05)).toBeCloseTo(0.5, 12);
    expect(percentile([], 0.5)).toBeNaN();
  });
  it('histogram counts every sample', () => {
    const h = histogram([0, 0.1, 0.5, 0.9, 1], 4);
    expect(h.counts.reduce((a, b) => a + b, 0)).toBe(5);
    expect(h.edges).toHaveLength(5);
    expect(h.counts).toEqual([2, 0, 1, 2]);
  });
  it('correlation of a series with itself is 1 and with its negation -1', () => {
    const a = [1, 3, 2, 5, 4];
    expect(correlation(a, a)).toBeCloseTo(1, 12);
    expect(correlation(a, a.map((x) => -x))).toBeCloseTo(-1, 12);
  });
});

describe('Monte-Carlo forward risk', () => {
  it('is reproducible for a given seed', () => {
    const h = flat(40);
    const a = monteCarlo({ history: h, depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.003, sigmaB: 0.04, sigmaQ: 0, rho: 0, paths: 200, seed: 9 });
    const b = monteCarlo({ history: h, depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.003, sigmaB: 0.04, sigmaQ: 0, rho: 0, paths: 200, seed: 9 });
    expect(a.p50).toBe(b.p50);
    expect(a.paths.map((p) => p.net)).toEqual(b.paths.map((p) => p.net));
  });
  it('with zero volatility every path equals the deterministic fee income', () => {
    const r = monteCarlo({ history: flat(31), depositUsd: 1000, tvlUsd: 999_000, lpFeeRate: 0.002, paths: 50, days: 30 });
    // share = 1000 / 1e6 = 0.001; fees/day = 1e6 * 0.002 * 0.001 = $2 -> $60 over 30 days
    for (const p of r.paths) expect(p.fees).toBeCloseTo(60, 9);
    expect(r.p5).toBeCloseTo(0.06, 9);
    expect(r.p95).toBeCloseTo(0.06, 9);
    expect(r.probLoss).toBe(0);
    expect(r.probUnderHodl).toBe(0);
  });
  it('matches the closed form E[LP/deposit] = exp(-σ²T/8) for a GBM base and a stable quote (no fees)', () => {
    const sigma = 0.05, T = 30;
    const r = monteCarlo({ history: flat(31, 0), depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0, sigmaB: sigma, sigmaQ: 0, rho: 0, paths: 20000, days: T, seed: 3 });
    const meanLp = r.paths.reduce((s, p) => s + p.net, 0) / r.paths.length / 1000;
    const meanHodl = r.paths.reduce((s, p) => s + p.hodl, 0) / r.paths.length / 1000;
    expect(meanLp).toBeCloseTo(Math.exp(-(sigma * sigma * T) / 8), 2);
    expect(meanHodl).toBeCloseTo(1, 2);   // martingale prices -> HODL has no drift
    expect(r.probUnderHodl).toBe(1);      // without fees an LP can never beat HODL (IL <= 0)
  });
  it('estimates volatility and correlation from history', () => {
    const rng = mulberry32(5);
    let pB = 100; const h: Bar[] = [];
    for (let i = 0; i < 200; i++) { pB *= Math.exp(0.03 * gaussian(rng)); h.push({ t: i * 86400, pB, pQ: 1, volUsd: 5e5 }); }
    const r = monteCarlo({ history: h, depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.0025, paths: 10 });
    expect(r.sigmaBDaily).toBeGreaterThan(0.025);
    expect(r.sigmaBDaily).toBeLessThan(0.035);
    expect(r.sigmaQDaily).toBe(0);
    expect(r.sigmaPairAnnual).toBeCloseTo(r.sigmaBDaily * Math.sqrt(365), 9);
  });
  it('percentiles are ordered', () => {
    const r = monteCarlo({ history: flat(31), depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.002, sigmaB: 0.05, sigmaQ: 0.01, rho: 0.3, paths: 500 });
    expect(r.p5).toBeLessThan(r.p50);
    expect(r.p50).toBeLessThan(r.p95);
    expect(r.probLoss).toBeGreaterThan(0);
    expect(r.probLoss).toBeLessThan(1);
  });
});

describe('range optimizer', () => {
  it('full-range row equals the plain backtest on each window', () => {
    const bars = flat(20).map((b, i) => ({ ...b, pB: 100 * (1 + 0.01 * Math.sin(i)) }));
    const s = rangeSweep({ bars, depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.003, windowBars: 7, widths: [0.1] });
    const full = s.rows.find((r) => !Number.isFinite(r.width))!;
    expect(full.windows).toBe(13);
    const one = backtest({ bars: bars.slice(0, 8), depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.003 });
    const vals = Array.from({ length: 13 }, (_, i) => backtest({ bars: bars.slice(i, i + 8), depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.003 }).pnlVsHodlPct).sort((a, b) => a - b);
    expect(full.medianVsHodl).toBeCloseTo(vals[6], 12);
    expect(full.meanTimeInRange).toBe(1);
    expect(one.points).toHaveLength(8);
  });
  it('with a constant price the narrowest range earns the most (always in range)', () => {
    const s = rangeSweep({ bars: flat(15), depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.003, windowBars: 7 });
    expect(s.best.width).toBe(0.02);
    for (const r of s.rows) expect(r.meanTimeInRange).toBe(1);
    const narrow = s.rows[0], wide = s.rows[s.rows.length - 2];
    expect(narrow.medianFeesPct).toBeGreaterThan(wide.medianFeesPct);
    expect(narrow.efficiency).toBeCloseTo(1 / (1 - 1 / Math.sqrt(1.02)), 9);
  });
  it('a price that leaves narrow ranges penalises them (no fees out of range, larger IL)', () => {
    const bars = flat(15).map((b, i) => ({ ...b, pB: 100 * 1.04 ** i, volUsd: 50_000 }));
    const s = rangeSweep({ bars, depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.003, windowBars: 7 });
    const narrow = s.rows.find((r) => r.width === 0.02)!, wide = s.rows.find((r) => r.width === 0.5)!;
    expect(narrow.meanTimeInRange).toBeLessThan(0.2);
    expect(narrow.medianIlPct).toBeLessThan(wide.medianIlPct);
    expect(s.best.width).not.toBe(0.02);
  });
  it('rejects too-short history', () => {
    expect(() => rangeSweep({ bars: flat(5), depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.003, windowBars: 7 })).toThrow();
  });
});
