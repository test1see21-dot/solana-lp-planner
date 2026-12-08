import { describe, it, expect } from 'vitest';
import { poolConcentration, backtest, capitalEfficiency, Bar } from './math';
import { decodeClmmLiquidity, PROGRAMS } from './fees';

const b64 = (s: string) => Uint8Array.from(Buffer.from(s, 'base64'));
// first bytes of real mainnet pool accounts (slot ~479,005,408): Orca Whirlpool SOL/USDC and Raydium CLMM SOL/USDC
const ORCA = b64('P5XRDOGAYwkT5EH4ORPKaLBjT7Al/eqohzfoQRDRJV41ezN33e4czf8EAAQAkAEUBdBwjkPpAwEAAAAAAAAAAACoQMMarjCgPgAAAAAAAAAA');
const RAY = b64('9+3j9dfD3kb/J/h1kZHXDyshRTJ1cBKA+75w9IwihSFNbCJrm2AsTU2n4L9mLmKyVEpBQSbsZYZslSyLgLfqrjxPjwNPsqt58AabiFf+q4GE+2h/Y0YYwDXaxDncGus7VZig8AAAAAABxvp6877brTo9ZfNqq8l0MbG75MLS9uDkfKYCA0UvXWE1xC8EegCgoA4uXlAv1Mq8Ujt5easRI0mT0Kd5/M0SaUYpXTwujyqOjii0GtMaFsBn/mlkafyZcZXVyvv1WhbIJa4wmFjRjYV3XU2tkbL5lj49adulPU/iZbZpnkdbsRkJBgEA/98U4MUyAAAAAAAAAAAAAKp8U9YFpaA+AAAAAAAAAAA=');

describe('pool concentration (active liquidity read on-chain)', () => {
  it('decodes liquidity and sqrt price from real Whirlpool and Raydium CLMM accounts', () => {
    const o = decodeClmmLiquidity(PROGRAMS.ORCA_WHIRLPOOL, ORCA)!;
    const r = decodeClmmLiquidity(PROGRAMS.RAYDIUM_CLMM, RAY)!;
    expect(o.liquidity).toBeGreaterThan(1e13);
    expect(r.liquidity).toBeGreaterThan(1e12);
    // raw price USDC-units per lamport -> USDC per SOL: × 10^(9-6). Both pools must agree on the SOL price.
    const po = o.priceRaw * 1e3, pr = r.priceRaw * 1e3;
    expect(po).toBeGreaterThan(20); expect(po).toBeLessThan(500);
    expect(Math.abs(po / pr - 1)).toBeLessThan(0.005);
    expect(RAY[233]).toBe(9); expect(RAY[234]).toBe(6);   // mint decimals stored right before tick_spacing
    expect(decodeClmmLiquidity('11111111111111111111111111111111', ORCA)).toBeNull();
  });
  it('is exactly 1 for a full-range x·y=k pool holding the TVL', () => {
    const tvl = 2_000_000, pB = 150, pQ = 1, dB = 9, dQ = 6;
    const x = (tvl / 2 / pB) * 10 ** dB, y = (tvl / 2 / pQ) * 10 ** dQ;
    expect(poolConcentration(Math.sqrt(x * y), tvl, pB, pQ, dB, dQ)).toBeCloseTo(1, 12);
    expect(poolConcentration(10 * Math.sqrt(x * y), tvl, pB, pQ, dB, dQ)).toBeCloseTo(10, 10);
    expect(poolConcentration(0, tvl, pB, pQ, dB, dQ)).toBeNaN();
  });
  it('the real Orca SOL/USDC pool is several times more concentrated than full range', () => {
    const o = decodeClmmLiquidity(PROGRAMS.ORCA_WHIRLPOOL, ORCA)!;
    const solUsd = o.priceRaw * 1e3;
    const c = poolConcentration(o.liquidity, 14_373_289, solUsd, 1, 9, 6);   // TVL from the CoinGecko snapshot of 8 Dec 2026
    expect(c).toBeGreaterThan(2);
    expect(c).toBeLessThan(100);
  });
});

describe('backtest with measured pool concentration', () => {
  const bars: Bar[] = Array.from({ length: 11 }, (_, i) => ({ t: i * 86400, pB: 100, pQ: 1, volUsd: 1_000_000 }));
  it('without it, matches the constant-product share (backward compatible)', () => {
    const a = backtest({ bars, depositUsd: 1000, tvlUsd: 999_000, lpFeeRate: 0.003 });
    const b = backtest({ bars, depositUsd: 1000, tvlUsd: 999_000, lpFeeRate: 0.003, poolEfficiency: 1 });
    expect(a.feesUsd).toBeCloseTo(30, 9);           // 10 days × $1M × 0.3 % × 0.1 %
    expect(b.feesUsd).toBeCloseTo(a.feesUsd, 9);
  });
  it('a full-range LP in a 10× concentrated pool earns ~1/10 of the fees', () => {
    const r = backtest({ bars, depositUsd: 1000, tvlUsd: 999_000, lpFeeRate: 0.003, poolEfficiency: 10 });
    expect(r.feesUsd).toBeCloseTo(10 * 1e6 * 0.003 * 1000 / (10 * 999_000 + 1000), 9);
    expect(r.share).toBeCloseTo(1000 / (10 * 999_000 + 1000), 12);
  });
  it('a concentrated LP matching the pool\'s own concentration earns the average-LP share', () => {
    const m = 1.1, e = capitalEfficiency(m);
    const r = backtest({ bars, depositUsd: 1000, tvlUsd: 999_000, lpFeeRate: 0.003, rangeMult: m, poolEfficiency: e });
    expect(r.feesUsd).toBeCloseTo(30, 9);
    expect(r.timeInRange).toBe(1);
  });
});
