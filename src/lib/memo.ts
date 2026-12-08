/**
 * "Plan receipt": a Solana transaction with one SPL Memo instruction that writes a compact, human-readable
 * summary of the user's LP plan on-chain, signed by the user's wallet. Built by hand (legacy transaction
 * format, no web3.js) so the bytes are fully under test (src/lib/memo.test.ts).
 *
 * Wire format (https://solana.com/docs/core/transactions):
 *   tx      = compact_u16(numSigs) | 64-byte signatures | message
 *   message = header[3] | compact_u16(nKeys) | keys(32 each) | recentBlockhash(32) | compact_u16(nIx) | ixs
 *   ix      = programIdIndex(u8) | compact_u16(nAcc) | accIdx(u8…) | compact_u16(dataLen) | data
 * Keys: [payer (writable signer), Memo program (read-only, unsigned)]. The payer is also passed to the Memo
 * instruction so the Memo program verifies it signed (the receipt is attributable to the wallet).
 */
import { base58Decode, base58Encode } from './solana';

export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const MEMO_PREFIX = 'lp-planner/v1';
export type Cluster = 'devnet' | 'mainnet-beta';
export const CLUSTER_RPC: Record<Cluster, string> = {
  devnet: 'https://api.devnet.solana.com',
  'mainnet-beta': 'https://solana-rpc.publicnode.com',
};
export const explorerTx = (sig: string, c: Cluster) => `https://explorer.solana.com/tx/${sig}${c === 'devnet' ? '?cluster=devnet' : ''}`;
export const solscanTx = (sig: string, c: Cluster) => `https://solscan.io/tx/${sig}${c === 'devnet' ? '?cluster=devnet' : ''}`;

export function compactU16(n: number): number[] {
  if (!(n >= 0 && n <= 0xffff && Number.isInteger(n))) throw new RangeError('compact-u16 out of range');
  const out: number[] = [];
  let v = n;
  for (;;) {
    let b = v & 0x7f;
    v >>= 7;
    if (v === 0) { out.push(b); return out; }
    b |= 0x80; out.push(b);
  }
}

export function decodeCompactU16(bytes: Uint8Array, offset: number): [number, number] {
  let v = 0, shift = 0, i = offset;
  for (;;) {
    const b = bytes[i++];
    v |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return [v, i - offset];
    shift += 7;
  }
}

function key32(addr: string): Uint8Array {
  const k = base58Decode(addr);
  if (k.length !== 32) throw new Error(`not a 32-byte public key: ${addr}`);
  return k;
}

/** Serialised legacy message with a single Memo instruction signed by `payer`. */
export function buildMemoMessage(payer: string, recentBlockhash: string, memo: string): Uint8Array {
  const data = new TextEncoder().encode(memo);
  if (data.length > 566) throw new RangeError('memo too long for one transaction');
  const bytes: number[] = [1, 0, 1]; // 1 required signature, 0 read-only signed, 1 read-only unsigned (Memo program)
  bytes.push(...compactU16(2), ...key32(payer), ...key32(MEMO_PROGRAM));
  bytes.push(...key32(recentBlockhash));
  bytes.push(...compactU16(1));                       // one instruction
  bytes.push(1, ...compactU16(1), 0);                  // program = keys[1]; accounts = [keys[0]] (signer)
  bytes.push(...compactU16(data.length), ...data);
  return Uint8Array.from(bytes);
}

/** Wire transaction with one empty (zero) signature slot, ready for a wallet to sign. */
export function unsignedTransaction(message: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + 64 + message.length);
  out[0] = 1;
  out.set(message, 65);
  return out;
}

/** Insert a 64-byte signature into slot 0. */
export function withSignature(message: Uint8Array, sig: Uint8Array): Uint8Array {
  if (sig.length !== 64) throw new Error('signature must be 64 bytes');
  const tx = unsignedTransaction(message);
  tx.set(sig, 1);
  return tx;
}

/** Parse our own memo transaction back (used by tests and to show the user exactly what will be signed). */
export function parseMemoTransaction(tx: Uint8Array): { signatures: number; payer: string; program: string; blockhash: string; memo: string; signerAccounts: string[] } {
  const [nSig, l0] = decodeCompactU16(tx, 0);
  let o = l0 + 64 * nSig;
  const header = tx.slice(o, o + 3); o += 3;
  const [nKeys, l1] = decodeCompactU16(tx, o); o += l1;
  const keys: string[] = [];
  for (let i = 0; i < nKeys; i++) { keys.push(base58Encode(tx.slice(o, o + 32))); o += 32; }
  const blockhash = base58Encode(tx.slice(o, o + 32)); o += 32;
  const [nIx, l2] = decodeCompactU16(tx, o); o += l2;
  if (nIx !== 1) throw new Error('expected one instruction');
  const prog = tx[o++];
  const [nAcc, l3] = decodeCompactU16(tx, o); o += l3;
  const accs = Array.from(tx.slice(o, o + nAcc)); o += nAcc;
  const [dl, l4] = decodeCompactU16(tx, o); o += l4;
  const memo = new TextDecoder().decode(tx.slice(o, o + dl));
  if (o + dl !== tx.length) throw new Error('trailing bytes');
  return { signatures: header[0], payer: keys[0], program: keys[prog], blockhash, memo, signerAccounts: accs.map((i) => keys[i]) };
}

/** UTC timestamp "YYYY-MM-DDTHH:MM:SSZ" built from UTC fields (independent of locale / toISOString overrides). */
export function isoUtc(d: Date = new Date()): string {
  const z = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${z(d.getUTCMonth() + 1)}-${z(d.getUTCDate())}T${z(d.getUTCHours())}:${z(d.getUTCMinutes())}:${z(d.getUTCSeconds())}Z`;
}

export interface PlanSummary {
  pool: string; pair: string; dex: string; depositUsd: number; days: number;
  feeApr7?: number; ilPct?: number; netVsHodlPct?: number; mcP50?: number; mcProbLoss?: number; rangePct?: number | null;
}

/** Compact, deterministic, human-readable memo text. Percentages rounded to 0.01 %. */
export function planMemo(p: PlanSummary, isoTime: string): string {
  const pc = (x?: number) => (x == null || !Number.isFinite(x) ? 'na' : `${(x * 100).toFixed(2)}%`);
  const parts = [
    MEMO_PREFIX,
    `pair=${p.pair.replace(/[|=\s]+/g, '')}`,
    `dex=${p.dex.replace(/[|=\s]+/g, '-')}`,
    `pool=${p.pool}`,
    `deposit=$${Math.round(p.depositUsd)}`,
    `window=${p.days}d`,
    `range=${p.rangePct ? `±${p.rangePct}%` : 'full'}`,
    `avgLpAPR7d=${pc(p.feeApr7)}`,
    `IL=${pc(p.ilPct)}`,
    `netVsHODL=${pc(p.netVsHodlPct)}`,
    `mc30dP50=${pc(p.mcP50)}`,
    `mcPLoss=${pc(p.mcProbLoss)}`,
    `t=${isoTime}`,
  ];
  return parts.join('|');
}
