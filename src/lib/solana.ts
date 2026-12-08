/**
 * Minimal Solana mainnet JSON-RPC client (no web3.js needed for read-only use).
 * Used for: wallet balances (SOL + SPL + Token-2022), decoding pool fee tiers from pool accounts,
 * and reading mint/freeze authorities of the pool tokens (risk panel).
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  PROGRAMS, FeeInfo, decodeWhirlpool, clmmConfigKey, decodeRaydiumClmmConfig,
  cpmmConfigKey, decodeRaydiumCpmmConfig, decodeDlmm, raydiumV4Fee, decodeClmmLiquidity,
} from './fees';

/** Browser-friendly public mainnet RPC (api.mainnet-beta.solana.com answers 403 to browser origins).
 *  Users can set their own RPC (Helius, Triton, QuickNode…) in settings. */
export const DEFAULT_RPC = 'https://solana-rpc.publicnode.com';
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022 = 'TokenzQdBNbLqP7VEhdkAS6EPFLC1PQnoCFoHvCfB2';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) + BigInt(b);
  let s = '';
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = '1' + s; else break; }
  return s;
}

export function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error('invalid base58');
    n = n * 58n + BigInt(i);
  }
  const bytes: number[] = [];
  while (n > 0n) { bytes.unshift(Number(n % 256n)); n /= 256n; }
  for (const c of s) { if (c === '1') bytes.unshift(0); else break; }
  return Uint8Array.from(bytes);
}

function isOnCurve(b: Uint8Array): boolean {
  try { ed25519.Point.fromBytes(b); return true; } catch { return false; }
}

/** Solana findProgramAddress (PDA): sha256(seeds | bump | programId | "ProgramDerivedAddress"), first off-curve bump from 255. */
export function findProgramAddress(seeds: Uint8Array[], programId: string): [string, number] {
  const pid = base58Decode(programId);
  const marker = new TextEncoder().encode('ProgramDerivedAddress');
  for (let bump = 255; bump >= 0; bump--) {
    const parts = [...seeds, Uint8Array.of(bump), pid, marker];
    const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { buf.set(p, o); o += p.length; }
    const h = sha256(buf);
    if (!isOnCurve(h)) return [base58Encode(h), bump];
  }
  throw new Error('no viable bump');
}

/** Associated token account address for (owner, mint, token program). */
export function associatedTokenAddress(owner: string, mint: string, tokenProgram = TOKEN_PROGRAM): string {
  return findProgramAddress([base58Decode(owner), base58Decode(tokenProgram), base58Decode(mint)], ATA_PROGRAM)[0];
}

export function isSolanaAddress(s: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim());
}

export function getRpcUrl(): string {
  try { return localStorage.getItem('lp.rpc') || DEFAULT_RPC; } catch { return DEFAULT_RPC; }
}

let rpcId = 0;
// Send JSON-RPC as a CORS "simple request" (text/plain) to skip the pre-flight round-trip;
// fall back to application/json for RPC providers that insist on it.
let rpcContentType = 'text/plain';
export async function rpc<T = any>(method: string, params: unknown[], url = getRpcUrl()): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': rpcContentType },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
      });
      if ((res.status === 415 || res.status === 400) && rpcContentType === 'text/plain') { rpcContentType = 'application/json'; continue; }
      if (res.status === 429 || res.status >= 500) throw new Error(`RPC HTTP ${res.status}`);
      const j = await res.json();
      if (j.error) {
        const e = new Error(`RPC ${method}: ${j.error.message}`);
        if ([429, -32005, -32429].includes(j.error.code)) throw e; // retry
        lastErr = e; break;
      }
      return j.result as T;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 600 * 2 ** attempt));
    }
  }
  throw lastErr;
}

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function getAccount(addr: string, length = 200): Promise<{ owner: string; data: Uint8Array } | null> {
  const r = await rpc<any>('getAccountInfo', [addr, { encoding: 'base64', dataSlice: { offset: 0, length } }]);
  if (!r?.value) return null;
  return { owner: r.value.owner, data: b64ToBytes(r.value.data[0]) };
}

const feeCache = new Map<string, Promise<FeeInfo | null>>();

/** Decode the real fee tier of a pool from its on-chain account. Returns null for unknown programs. */
export function onchainFee(poolAddr: string): Promise<FeeInfo | null> {
  if (!feeCache.has(poolAddr)) onchainFees([poolAddr]);
  return feeCache.get(poolAddr)!;
}

/** Batch version: 1 getMultipleAccounts for the pools + 1 for any Raydium config accounts. */
export function onchainFees(pools: string[]): Promise<(FeeInfo | null)[]> {
  const todo = pools.filter((p) => !feeCache.has(p));
  if (todo.length) {
    const batch = (async () => {
      const accs = await getAccounts(todo, 200);
      const cfgKeys = new Map<string, string>();
      accs.forEach((a, i) => {
        if (a?.owner === PROGRAMS.RAYDIUM_CLMM) cfgKeys.set(todo[i], base58Encode(clmmConfigKey(a.data)));
        if (a?.owner === PROGRAMS.RAYDIUM_CPMM) cfgKeys.set(todo[i], base58Encode(cpmmConfigKey(a.data)));
      });
      const uniq = [...new Set(cfgKeys.values())];
      const cfgAccs = uniq.length ? await getAccounts(uniq, 64) : [];
      const cfgMap = new Map(uniq.map((k, i) => [k, cfgAccs[i]]));
      return todo.map((_, i): FeeInfo | null => {
        const a = accs[i];
        if (!a) return null;
        switch (a.owner) {
          case PROGRAMS.ORCA_WHIRLPOOL: return decodeWhirlpool(a.data);
          case PROGRAMS.METEORA_DLMM: return decodeDlmm(a.data);
          case PROGRAMS.RAYDIUM_AMM_V4: return raydiumV4Fee();
          case PROGRAMS.RAYDIUM_CLMM: { const c = cfgMap.get(cfgKeys.get(todo[i])!); return c ? decodeRaydiumClmmConfig(c.data) : null; }
          case PROGRAMS.RAYDIUM_CPMM: { const c = cfgMap.get(cfgKeys.get(todo[i])!); return c ? decodeRaydiumCpmmConfig(c.data) : null; }
          default: return null;
        }
      });
    })();
    todo.forEach((p, i) => feeCache.set(p, batch.then((r) => r[i]).catch(() => { feeCache.delete(p); return null; })));
  }
  return Promise.all(pools.map((p) => feeCache.get(p)!));
}

export async function getAccounts(addrs: string[], length = 200): Promise<({ owner: string; data: Uint8Array } | null)[]> {
  const out: ({ owner: string; data: Uint8Array } | null)[] = [];
  for (let i = 0; i < addrs.length; i += 100) {
    const r = await rpc<any>('getMultipleAccounts', [addrs.slice(i, i + 100), { encoding: 'base64', dataSlice: { offset: 0, length } }]);
    for (const v of r?.value ?? []) out.push(v ? { owner: v.owner, data: b64ToBytes(v.data[0]) } : null);
  }
  return out;
}

export interface MintInfo { mint: string; decimals: number; mintAuthority: string | null; freezeAuthority: string | null; program: string; supply: number }

export async function getMintInfo(mint: string): Promise<MintInfo | null> {
  const r = await rpc<any>('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
  const info = r?.value?.data?.parsed?.info;
  if (!info) return null;
  return {
    mint,
    decimals: info.decimals,
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
    program: r.value.owner,
    supply: Number(info.supply) / 10 ** info.decimals,
  };
}

export interface WalletBalances { owner: string; sol: number; tokens: Map<string, number> }

/** SOL balance + balances of the given mints, read from the wallet's associated token accounts
 *  (classic SPL and Token-2022) with one getMultipleAccounts call. Public RPCs block the heavier
 *  getTokenAccountsByOwner scan, so we derive the ATA addresses locally (PDA) instead. */
export async function getBalances(owner: string, mints: string[]): Promise<WalletBalances> {
  const uniq = [...new Set(mints)];
  const atas = uniq.flatMap((m) => [associatedTokenAddress(owner, m, TOKEN_PROGRAM), associatedTokenAddress(owner, m, TOKEN_2022)]);
  const [bal, accs] = await Promise.all([
    rpc<any>('getBalance', [owner]),
    rpc<any>('getMultipleAccounts', [atas, { encoding: 'jsonParsed' }]),
  ]);
  const tokens = new Map<string, number>();
  uniq.forEach((m) => tokens.set(m, 0));
  for (const v of accs?.value ?? []) {
    const info = v?.data?.parsed?.info;
    if (!info || info.owner !== owner) continue;
    const amt = Number(info.tokenAmount.uiAmountString ?? info.tokenAmount.uiAmount ?? 0);
    tokens.set(info.mint, (tokens.get(info.mint) ?? 0) + amt);
  }
  return { owner, sol: Number(bal.value) / 1e9, tokens };
}

/** Spendable amount of a mint; native SOL counts toward wSOL, keeping 0.05 SOL for fees/rent. */
export function holdingOf(b: WalletBalances, mint: string): number {
  const t = b.tokens.get(mint) ?? 0;
  if (mint === WSOL_MINT) return t + Math.max(0, b.sol - 0.05);
  return t;
}

/** Active liquidity + implied raw price of an Orca Whirlpool / Raydium CLMM pool (null for other programs). */
export async function clmmLiquidity(pool: string): Promise<{ liquidity: number; priceRaw: number; owner: string } | null> {
  const a = await getAccount(pool, 270);
  if (!a) return null;
  const d = decodeClmmLiquidity(a.owner, a.data);
  return d ? { ...d, owner: a.owner } : null;
}
