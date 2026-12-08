/**
 * Fee tiers.
 *
 * The CoinGecko / GeckoTerminal pool object has a `pool_fee_percentage` field, but for most Solana
 * pools it is null. We therefore resolve the fee in this order:
 *   1. on-chain: read the pool (and its config) account from Solana mainnet RPC and decode the fee
 *      (Orca Whirlpool, Raydium CLMM, Raydium CPMM, Meteora DLMM)            -> source "on-chain"
 *   2. API: pool_fee_percentage when CoinGecko provides it                    -> source "api"
 *   3. the per-DEX assumption table below                                       -> source "assumed"
 * The user can always override the fee in the UI.
 *
 * `swapFee` is what traders pay. `lpShare` is the fraction of that fee paid to LPs
 * (the rest is protocol / fund fee).
 */

export type FeeSource = 'on-chain' | 'api' | 'assumed' | 'user';

export interface FeeInfo {
  swapFee: number;  // fraction, 0.0025 = 0.25 %
  lpShare: number;  // fraction of swap fee that goes to LPs
  source: FeeSource;
  note: string;
}

export interface DexAssumption {
  dexIds: string[];
  label: string;
  swapFee: number;
  lpShare: number;
  note: string;
  deepLink: (pool: string) => string;
}

/** Assumption table, shown next to every result that uses it. */
export const DEX_ASSUMPTIONS: DexAssumption[] = [
  {
    dexIds: ['raydium'],
    label: 'Raydium AMM v4',
    swapFee: 0.0025, lpShare: 0.88,
    note: 'Fixed 0.25 % swap fee; 0.22 % to LPs, 0.03 % to RAY buy-back (Raydium docs).',
    deepLink: (p) => `https://raydium.io/liquidity/increase/?mode=add&pool_id=${p}`,
  },
  {
    dexIds: ['raydium-clmm'],
    label: 'Raydium CLMM',
    swapFee: 0.0025, lpShare: 0.84,
    note: 'Tier varies per pool (0.01–2 %); read on-chain from AmmConfig when possible. Fallback 0.25 %, LP share 84 % (12 % protocol + 4 % fund).',
    deepLink: (p) => `https://raydium.io/clmm/create-position/?pool_id=${p}`,
  },
  {
    dexIds: ['raydium-cp', 'raydium-cpmm', 'raydium-cp-swap'],
    label: 'Raydium CPMM',
    swapFee: 0.0025, lpShare: 0.84,
    note: 'Tier varies per pool; read on-chain from AmmConfig when possible. Fallback 0.25 %, LP share 84 %.',
    deepLink: (p) => `https://raydium.io/liquidity/increase/?mode=add&pool_id=${p}`,
  },
  {
    dexIds: ['orca'],
    label: 'Orca Whirlpool',
    swapFee: 0.003, lpShare: 0.87,
    note: 'Tier varies per pool (0.01–2 %); read on-chain from the Whirlpool account when possible. Fallback 0.30 %, LP share 87 % (13 % protocol).',
    deepLink: (p) => `https://www.orca.so/pools/${p}`,
  },
  {
    dexIds: ['meteora'],
    label: 'Meteora DLMM',
    swapFee: 0.0025, lpShare: 0.95,
    note: 'Base fee = base_factor × bin_step (read on-chain when possible) plus a dynamic fee that rises with volatility (not modelled → fees are a lower bound). Fallback 0.25 %, LP share 95 %.',
    deepLink: (p) => `https://app.meteora.ag/dlmm/${p}`,
  },
  {
    dexIds: ['meteora-damm-v2', 'meteora-damm', 'meteora-dyn'],
    label: 'Meteora DAMM',
    swapFee: 0.0025, lpShare: 0.8,
    note: 'Fee set per pool (often with a decaying fee schedule). Not decoded on-chain here; fallback 0.25 %, LP share 80 %. Override if you know the pool fee.',
    deepLink: (p) => `https://app.meteora.ag/pools/${p}`,
  },
];

export const DEFAULT_ASSUMPTION: DexAssumption = {
  dexIds: [],
  label: 'Other DEX',
  swapFee: 0.003, lpShare: 1,
  note: 'Unknown fee model: assumes 0.30 % entirely to LPs. Override with the real fee.',
  deepLink: (p) => `https://www.geckoterminal.com/solana/pools/${p}`,
};

export const SUPPORTED_DEX_PREFIXES = ['raydium', 'orca', 'meteora'];

export function isSupportedDex(dexId: string): boolean {
  return SUPPORTED_DEX_PREFIXES.some((p) => dexId === p || dexId.startsWith(p + '-'));
}

export function assumptionFor(dexId: string): DexAssumption {
  return DEX_ASSUMPTIONS.find((a) => a.dexIds.includes(dexId))
    ?? (dexId.startsWith('meteora') ? DEX_ASSUMPTIONS.find((a) => a.label === 'Meteora DAMM')! : undefined)
    ?? (dexId.startsWith('raydium') ? DEX_ASSUMPTIONS.find((a) => a.label === 'Raydium CPMM')! : undefined)
    ?? DEFAULT_ASSUMPTION;
}

export function assumedFee(dexId: string, apiFeePct?: number | null): FeeInfo {
  const a = assumptionFor(dexId);
  if (apiFeePct != null && Number.isFinite(Number(apiFeePct)) && Number(apiFeePct) > 0) {
    return { swapFee: Number(apiFeePct) / 100, lpShare: a.lpShare, source: 'api', note: `Fee from CoinGecko pool_fee_percentage; LP share per ${a.label} assumption.` };
  }
  return { swapFee: a.swapFee, lpShare: a.lpShare, source: 'assumed', note: a.note };
}

export function lpFeeRate(f: FeeInfo): number {
  return f.swapFee * f.lpShare;
}

// ---------------------------------------------------------------------------
// On-chain decoding (pure functions over account bytes; network code lives in solana.ts)
// ---------------------------------------------------------------------------

export const PROGRAMS = {
  ORCA_WHIRLPOOL: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc',
  RAYDIUM_CLMM: 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK',
  RAYDIUM_CPMM: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C',
  RAYDIUM_AMM_V4: '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8',
  METEORA_DLMM: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo',
} as const;

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const u64 = (b: Uint8Array, o: number) => u32(b, o) + u32(b, o + 4) * 2 ** 32;

/** Orca Whirlpool: fee_rate u16 @45 (hundredths of a bp, /1e6), protocol_fee_rate u16 @47 (bp of the fee, /1e4). */
export function decodeWhirlpool(b: Uint8Array): FeeInfo {
  const fee = u16(b, 45) / 1e6, proto = u16(b, 47) / 1e4;
  return { swapFee: fee, lpShare: 1 - proto, source: 'on-chain', note: `Orca Whirlpool account: fee_rate ${(fee * 100).toFixed(4)} %, protocol ${(proto * 100).toFixed(1)} % of fees.` };
}

/** Raydium CLMM PoolState: amm_config pubkey @9..41. */
export function clmmConfigKey(b: Uint8Array): Uint8Array { return b.slice(9, 41); }

/** Raydium CLMM AmmConfig: protocol_fee_rate u32 @43, trade_fee_rate u32 @47, fund_fee_rate u32 @53 (all /1e6). */
export function decodeRaydiumClmmConfig(b: Uint8Array): FeeInfo {
  const proto = u32(b, 43) / 1e6, fee = u32(b, 47) / 1e6, fund = u32(b, 53) / 1e6;
  return { swapFee: fee, lpShare: 1 - proto - fund, source: 'on-chain', note: `Raydium CLMM AmmConfig: trade fee ${(fee * 100).toFixed(4)} %, protocol ${(proto * 100).toFixed(1)} % + fund ${(fund * 100).toFixed(1)} % of fees.` };
}

/** Raydium CPMM PoolState: amm_config pubkey @8..40. */
export function cpmmConfigKey(b: Uint8Array): Uint8Array { return b.slice(8, 40); }

/** Raydium CPMM AmmConfig: trade_fee_rate u64 @12, protocol_fee_rate u64 @20, fund_fee_rate u64 @28 (/1e6). */
export function decodeRaydiumCpmmConfig(b: Uint8Array): FeeInfo {
  const fee = u64(b, 12) / 1e6, proto = u64(b, 20) / 1e6, fund = u64(b, 28) / 1e6;
  return { swapFee: fee, lpShare: 1 - proto - fund, source: 'on-chain', note: `Raydium CPMM AmmConfig: trade fee ${(fee * 100).toFixed(4)} %, protocol ${(proto * 100).toFixed(1)} % + fund ${(fund * 100).toFixed(1)} % of fees.` };
}

/** Meteora DLMM LbPair: base_factor u16 @8, protocol_share u16 @32 (bp), base_fee_power_factor u8 @34, bin_step u16 @80.
 *  base fee = base_factor * bin_step * 10 * 10^power / 1e9. Dynamic (variable) fee not included. */
export function decodeDlmm(b: Uint8Array): FeeInfo {
  const bf = u16(b, 8), share = u16(b, 32) / 1e4, pw = b[34], step = u16(b, 80);
  const fee = (bf * step * 10 * 10 ** pw) / 1e9;
  return { swapFee: fee, lpShare: 1 - share, source: 'on-chain', note: `Meteora DLMM LbPair: bin_step ${step}, base fee ${(fee * 100).toFixed(4)} % (dynamic fee excluded → lower bound), protocol ${(share * 100).toFixed(1)} % of fees.` };
}

/** Raydium AMM v4 has a fixed fee (no config to read). */
export function raydiumV4Fee(): FeeInfo {
  return { swapFee: 0.0025, lpShare: 0.88, source: 'on-chain', note: 'Raydium AMM v4 program detected on-chain: fixed 0.25 % fee, 0.22 % to LPs.' };
}

/** Active (in-range) liquidity and sqrt price of a concentrated pool, read from the pool account.
 *  Orca Whirlpool: liquidity u128 @49, sqrt_price u128 (Q64.64) @65.
 *  Raydium CLMM PoolState: liquidity u128 @237, sqrt_price_x64 u128 @253 (after mint decimals @233/234, tick_spacing @235).
 *  Returns the raw price token1/token0 implied by the sqrt price (raw units) for a sanity check. */
export function decodeClmmLiquidity(owner: string, data: Uint8Array): { liquidity: number; priceRaw: number } | null {
  const u128 = (o: number) => { let v = 0n; for (let i = 15; i >= 0; i--) v = (v << 8n) | BigInt(data[o + i]); return v; };
  let lo: number, so: number;
  if (owner === PROGRAMS.ORCA_WHIRLPOOL) { lo = 49; so = 65; }
  else if (owner === PROGRAMS.RAYDIUM_CLMM) { lo = 237; so = 253; }
  else return null;
  if (data.length < so + 16) return null;
  const L = Number(u128(lo)), sp = Number(u128(so)) / 2 ** 64;
  return { liquidity: L, priceRaw: sp * sp };
}
