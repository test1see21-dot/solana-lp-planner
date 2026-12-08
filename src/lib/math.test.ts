import { describe, it, expect } from 'vitest';
import {
  impermanentLoss, feeApr, poolShare, cpmmValueRatio, hodlValueRatio, clmmValue, clmmAmounts,
  capitalEfficiency, annualisedVol, logReturns, stdev, maxDrawdown, volatilityDrag, backtest, mergeOhlcv, Bar,
} from './math';
import { decodeWhirlpool, decodeDlmm, decodeRaydiumClmmConfig, clmmConfigKey, lpFeeRate, assumedFee, assumptionFor } from './fees';
import { base58Encode, base58Decode, associatedTokenAddress } from './solana';
import { parseCreatedAt, normalisePools } from './coingecko';
import { assessRisk, impersonations } from './risk';

const b64 = (s: string) => Uint8Array.from(Buffer.from(s, 'base64'));

describe('impermanent loss', () => {
  it('is zero when price is unchanged', () => expect(impermanentLoss(1)).toBe(0));
  it('matches textbook values', () => {
    expect(impermanentLoss(4)).toBeCloseTo(-0.2, 12);          // 2x2/5 - 1
    expect(impermanentLoss(0.25)).toBeCloseTo(-0.2, 12);       // symmetric in log price
    expect(impermanentLoss(2)).toBeCloseTo(-0.0571909584, 9);  // 1.5x -> -2.02 %, 2x -> -5.72 %
    expect(impermanentLoss(1.5)).toBeCloseTo(-0.0202041029, 9);
    expect(impermanentLoss(5)).toBeCloseTo(-0.2546440075, 9);
  });
  it('is never positive', () => {
    for (const r of [0.01, 0.3, 0.9, 1.1, 3, 100]) expect(impermanentLoss(r)).toBeLessThanOrEqual(0);
  });
  it('rejects invalid ratios', () => {
    expect(() => impermanentLoss(0)).toThrow();
    expect(() => impermanentLoss(-1)).toThrow();
    expect(() => impermanentLoss(NaN)).toThrow();
  });
  it('equals CPMM value / HODL value - 1 for arbitrary USD moves of both tokens', () => {
    const cases = [[100, 1, 150, 1], [100, 1, 40, 1], [2, 0.5, 3, 0.4], [10, 20, 10, 25]];
    for (const [b0, q0, bt, qt] of cases) {
      const r = (bt / b0) / (qt / q0);
      expect(cpmmValueRatio(b0, q0, bt, qt) / hodlValueRatio(b0, q0, bt, qt) - 1).toBeCloseTo(impermanentLoss(r), 12);
    }
  });
  it('CPMM value formula matches an explicit x*y=k reserve simulation', () => {
    // pool: 1000 base @ $100, 100000 quote @ $1 -> k
    const x0 = 1000, y0 = 100_000, k = x0 * y0;
    const pB1 = 144, pQ1 = 1;                  // base rallies 44 %
    const P1 = pB1 / pQ1;                      // arbitrage sets pool price
    const x1 = Math.sqrt(k / P1), y1 = Math.sqrt(k * P1);
    expect(x1 * y1).toBeCloseTo(k, 6);
    const v0 = x0 * 100 + y0 * 1, v1 = x1 * pB1 + y1 * pQ1;
    expect(v1 / v0).toBeCloseTo(cpmmValueRatio(100, 1, pB1, pQ1), 12); // = sqrt(1.44) = 1.2
    expect(v1 / v0).toBeCloseTo(1.2, 12);
  });
});

describe('fees, APR and pool share', () => {
  it('fee APR = volume * fee / TVL * 365 / days', () => {
    expect(feeApr(1_000_000, 0.003, 10_000_000, 1)).toBeCloseTo(0.1095, 12);
    expect(feeApr(7_000_000, 0.003, 10_000_000, 7)).toBeCloseTo(0.1095, 12);
    expect(feeApr(78_848_916, 0.0004 * 0.87, 14_400_222, 1)).toBeCloseTo(78_848_916 * 0.000348 / 14_400_222 * 365, 9);
  });
  it('fee APR is NaN for invalid inputs', () => {
    expect(feeApr(1, 0.003, 0)).toBeNaN();
    expect(feeApr(-1, 0.003, 10)).toBeNaN();
  });
  it('pool share includes your own deposit', () => {
    expect(poolShare(1000, 9000)).toBeCloseTo(0.1, 12);
    expect(poolShare(0, 100)).toBe(0);
  });
  it('LP fee rate = swap fee × LP share', () => {
    expect(lpFeeRate({ swapFee: 0.0025, lpShare: 0.88, source: 'assumed', note: '' })).toBeCloseTo(0.0022, 12);
  });
  it('assumption table falls back sensibly', () => {
    expect(assumedFee('raydium').swapFee).toBe(0.0025);
    expect(assumedFee('orca', 0.05)).toMatchObject({ swapFee: 0.0005, source: 'api' });
    expect(assumptionFor('meteora-damm-v2').label).toBe('Meteora DAMM');
    expect(assumptionFor('some-new-dex').label).toBe('Other DEX');
  });
});

describe('on-chain fee decoding (real mainnet account bytes, SOL/USDC pools)', () => {
  it('Orca Whirlpool Czfq3x…: 0.04 %, 13 % protocol', () => {
    const f = decodeWhirlpool(b64('P5XRDOGAYwkT5EH4ORPKaLBjT7Al/eqohzfoQRDRJV41ezN33e4czf8EAAQAkAEUBXbECuM1GQEAAAAAAAAAAACkeXRodYjjPgAAAAAAAAAAUpL//wU0cwcAAAAA57JmAAAAAAAGm4hX/quBhPtof2NGGMA12sQ5'));
    expect(f.swapFee).toBeCloseTo(0.0004, 12);
    expect(f.lpShare).toBeCloseTo(0.87, 12);
  });
  it('Meteora DLMM 5rCf1D…: bin step 4 → base fee 0.04 %, 10 % protocol share', () => {
    const f = decodeDlmm(b64('IQsxYrVlsQ0QJx4AWAKIE8DUAQDgkwQAeFX+/4iqAQDoAwAAAAAAALsAAAC7AAAAleT//wAAAACB7BdrAAAAAAAAAAAAAAAA/wQAAJXk//8EAAAAAAAAAAabiFf+q4GE+2h/Yw=='));
    expect(f.swapFee).toBeCloseTo(0.0004, 12);
    expect(f.lpShare).toBeCloseTo(0.9, 12);
  });
  it('Raydium CLMM 3ucNos…: config key + 0.04 % trade fee, 12 % + 4 % protocol/fund', () => {
    const pool = b64('9+3j9dfD3kb/J/h1kZHXDyshRTJ1cBKA+75w9IwihSFNbCJrm2AsTU2n4L9mLmKy');
    expect(base58Encode(clmmConfigKey(pool))).toBe('3h2e43PunVA5K34vwKCLHWhZF4aZpyaC9RmxvshGAQpL');
    const f = decodeRaydiumClmmConfig(b64('2vQhaMvLK2/7CAAMQp0XD//kFvH0bshXTH95CgVQFr7cVCJx/Cp2eMCy6cDUAQCQAQAAAQBAnAAAAAAAAN2JaA=='));
    expect(f.swapFee).toBeCloseTo(0.0004, 12);
    expect(f.lpShare).toBeCloseTo(0.84, 12);
  });
  it('derives associated token accounts exactly like the ATA program (verified on mainnet)', () => {
    expect(associatedTokenAddress('5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe('BmeV7UWExZeSboQXYW4biUVEx2SyYDVTdWhHoQEQcUFu');
    expect(associatedTokenAddress('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe('FGETo8T8wMcN2wCjav8VK6eh3dLk63evNDPxzLSJra8B');
  });
  it('base58 round-trips', () => {
    const a = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
    expect(base58Encode(base58Decode(a))).toBe(a);
    expect(base58Decode(a).length).toBe(32);
  });
  it('base58 encodes leading zeros', () => {
    expect(base58Encode(new Uint8Array(32))).toBe('11111111111111111111111111111111');
  });
});

describe('concentrated liquidity', () => {
  it('capital efficiency of ±10 % range ≈ 21.5×', () => {
    expect(capitalEfficiency(1.1)).toBeCloseTo(1 / (1 - 1 / Math.sqrt(1.1)), 12);
    expect(capitalEfficiency(1.1)).toBeCloseTo(21.49, 2);
    expect(() => capitalEfficiency(1)).toThrow();
  });
  it('holds only base below range and only quote above range', () => {
    expect(clmmAmounts(1, 50, 80, 120).y).toBe(0);
    expect(clmmAmounts(1, 200, 80, 120).x).toBe(0);
  });
  it('value is continuous at the range edges', () => {
    const L = 10, pa = 80, pb = 125;
    expect(clmmValue(L, pa * (1 + 1e-12), pa, pb)).toBeCloseTo(clmmValue(L, pa, pa, pb), 6);
    expect(clmmValue(L, pb * (1 - 1e-12), pa, pb)).toBeCloseTo(clmmValue(L, pb, pa, pb), 6);
  });
  it('a very wide range converges to the full-range CPMM value', () => {
    const p0 = 100, p1 = 130, m = 1e8;
    const L = 1 / clmmValue(1, p0, p0 / m, p0 * m);
    expect(clmmValue(L, p1, p0 / m, p0 * m)).toBeCloseTo(Math.sqrt(p1 / p0), 3);
  });
});

describe('statistics', () => {
  it('log returns and stdev', () => {
    expect(logReturns([100, 110, 99])).toEqual([Math.log(1.1), Math.log(0.9)]);
    expect(stdev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.13809, 5);
  });
  it('annualised vol scales with sqrt(365)', () => {
    const s = [100, 101, 100, 101, 100];
    expect(annualisedVol(s, 1)).toBeCloseTo(stdev(logReturns(s)) * Math.sqrt(365), 12);
  });
  it('volatility drag σ²/8', () => expect(volatilityDrag(0.8)).toBeCloseTo(0.08, 12));
  it('max drawdown', () => {
    expect(maxDrawdown([100, 120, 90, 130, 117])).toBeCloseTo(-0.25, 12);
    expect(maxDrawdown([1, 2, 3])).toBe(0);
  });
});

describe('backtest', () => {
  const day = 86400;
  const flat: Bar[] = Array.from({ length: 31 }, (_, i) => ({ t: i * day, pB: 100, pQ: 1, volUsd: 1_000_000 }));

  it('flat price: no IL, fees = Σ volume × fee × share (entry bar excluded)', () => {
    const r = backtest({ bars: flat, depositUsd: 10_000, tvlUsd: 990_000, lpFeeRate: 0.0025 });
    expect(r.share).toBeCloseTo(0.01, 12);
    expect(r.ilPct).toBeCloseTo(0, 12);
    expect(r.feesUsd).toBeCloseTo(30 * 1_000_000 * 0.0025 * 0.01, 9); // 750
    expect(r.netUsd).toBeCloseTo(10_750, 9);
    expect(r.pnlVsHodlUsd).toBeCloseTo(750, 9);
    expect(r.days).toBe(30);
    expect(r.feeAprRealised).toBeCloseTo((750 / 10_000) * 365 / 30, 12);
    expect(r.maxDrawdown).toBe(0);
  });

  it('price doubles: IL matches the closed form and HODL is 1.5×', () => {
    const bars: Bar[] = [{ t: 0, pB: 100, pQ: 1, volUsd: 0 }, { t: day, pB: 200, pQ: 1, volUsd: 0 }];
    const r = backtest({ bars, depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.003 });
    const last = r.points[1];
    expect(last.hodl).toBeCloseTo(1500, 9);
    expect(last.lp).toBeCloseTo(1000 * Math.SQRT2, 9);
    expect(r.ilPct).toBeCloseTo(impermanentLoss(2), 12);
    expect(r.ilUsd).toBeCloseTo(1000 * Math.SQRT2 - 1500, 9);
  });

  it('net = LP value + fees at every step and drawdown uses net value', () => {
    const bars: Bar[] = [100, 120, 80, 90].map((p, i) => ({ t: i * day, pB: p, pQ: 1, volUsd: 500_000 }));
    const r = backtest({ bars, depositUsd: 5000, tvlUsd: 500_000, lpFeeRate: 0.002 });
    for (const p of r.points) expect(p.net).toBeCloseTo(p.lp + p.fees, 9);
    expect(r.maxDrawdown).toBeLessThan(0);
    expect(r.maxDrawdown).toBeCloseTo(maxDrawdown(r.points.map((p) => p.net)), 12);
  });

  it('concentrated mode: starts at deposit value, earns 0 fees out of range', () => {
    const bars: Bar[] = [100, 101, 150, 151].map((p, i) => ({ t: i * day, pB: p, pQ: 1, volUsd: 1_000_000 }));
    const r = backtest({ bars, depositUsd: 1000, tvlUsd: 1e6, lpFeeRate: 0.003, rangeMult: 1.2 });
    expect(r.points[0].lp).toBeCloseTo(1000, 9);
    expect(r.points[1].inRange).toBe(true);
    expect(r.points[2].inRange).toBe(false);
    expect(r.points[3].fees).toBeCloseTo(r.points[2].fees, 12);
    expect(r.timeInRange).toBeCloseTo(1 / 3, 12);
  });

  it('rejects bad input', () => {
    expect(() => backtest({ bars: flat.slice(0, 1), depositUsd: 1, tvlUsd: 1, lpFeeRate: 0 })).toThrow();
    expect(() => backtest({ bars: flat, depositUsd: 0, tvlUsd: 1, lpFeeRate: 0 })).toThrow();
  });

  it('mergeOhlcv aligns base/quote candles by timestamp and sorts ascending', () => {
    const base = [[200, 1, 1, 1, 150, 10], [100, 1, 1, 1, 140, 5], [300, 1, 1, 1, 160, 7]];
    const quote = [[100, 1, 1, 1, 1.0, 5], [200, 1, 1, 1, 0.999, 10]];
    expect(mergeOhlcv(base, quote)).toEqual([
      { t: 100, pB: 140, pQ: 1.0, volUsd: 5 },
      { t: 200, pB: 150, pQ: 0.999, volUsd: 10 },
    ]);
  });
});

describe('API normalisation', () => {
  it('parses ISO and localised pool_created_at', () => {
    expect(parseCreatedAt('2024-01-02T03:04:05Z')).toBe(Date.UTC(2024, 0, 2, 3, 4, 5));
    expect(parseCreatedAt('Mon 2026-12-07 10:33 PM (UTC+03:30)')).toBe(Date.UTC(2026, 11, 7, 19, 3));
    expect(parseCreatedAt(null)).toBeNull();
  });
  it('normalises a JSON:API pool list', () => {
    const rows = normalisePools({
      data: [{ id: 'solana_P1', type: 'pool', attributes: { address: 'P1', name: 'SOL / USDC', reserve_in_usd: '100', volume_usd: { h24: '50' }, base_token_price_usd: '200', quote_token_price_usd: '1', pool_created_at: '2024-01-01T00:00:00Z', transactions: { h24: { buys: 2, sells: 3 } } },
        relationships: { base_token: { data: { id: 'solana_So11111111111111111111111111111111111111112' } }, quote_token: { data: { id: 'solana_EPj' } }, dex: { data: { id: 'orca' } } } }],
      included: [{ id: 'orca', type: 'dex', attributes: { name: 'Orca' } }, { id: 'solana_So11111111111111111111111111111111111111112', type: 'token', attributes: { address: 'So11111111111111111111111111111111111111112', symbol: 'SOL', name: 'Wrapped SOL' } }],
    });
    expect(rows[0]).toMatchObject({ address: 'P1', dexName: 'Orca', tvlUsd: 100, vol24hUsd: 50, txns24h: 5 });
    expect(rows[0].base.symbol).toBe('SOL');
    expect(rows[0].quote.symbol).toBe('USDC');
    expect(rows[0].quote.address).toBe('EPj');
  });
});

describe('risk panel', () => {
  it('flags TVL larger than token FDV as red', () => {
    const r = assessRisk({ tvlUsd: 1.7e9, vol24hUsd: 3e6, fdvBase: 8.3e8, createdAt: Date.now() - 86400e3, dailyBars: [], feeAprFraction: 0.01, depositUsd: 1000 });
    expect(r.checks.find((c) => c.key === 'fdv')!.light).toBe('red');
    expect(r.overall).toBe('red');
  });
  it('flags a token that impersonates a major symbol', () => {
    expect(impersonations([{ symbol: 'SOL', address: 'So11111111111111111111111111111111111111112' }])).toEqual([]);
    expect(impersonations([{ symbol: 'SOL', address: 'FakeSo1111111111111111111111111111111111111' }]).length).toBe(1);
    const r = assessRisk({ tvlUsd: 1e9, vol24hUsd: 1e5, fdvBase: null, createdAt: null, dailyBars: [], feeAprFraction: 0, depositUsd: 1, tokens: [{ symbol: 'usdc', address: 'Fake' }] });
    expect(r.checks.find((c) => c.key === 'imp')!.light).toBe('red');
  });
  it('deep, old, high-turnover pool is green', () => {
    const bars: Bar[] = Array.from({ length: 31 }, (_, i) => ({ t: i * 86400, pB: 100 * (1 + 0.01 * Math.sin(i)), pQ: 1, volUsd: 5e6 }));
    const r = assessRisk({ tvlUsd: 1e7, vol24hUsd: 5e6, fdvBase: 1e11, createdAt: Date.now() - 400 * 86400e3, dailyBars: bars, feeAprFraction: 0.5, depositUsd: 1000 });
    expect(r.overall).toBe('green');
    expect(r.sigma).toBeGreaterThan(0);
  });
});
