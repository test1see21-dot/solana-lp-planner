import { describe, it, expect } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { VersionedTransaction, PublicKey } from '@solana/web3.js';
import { isoUtc, buildMemoMessage, unsignedTransaction, withSignature, parseMemoTransaction, compactU16, decodeCompactU16, planMemo, MEMO_PROGRAM } from './memo';
import { base58Encode } from './solana';

const sk = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const payer = base58Encode(ed25519.getPublicKey(sk));
const blockhash = 'GmR7NKaYs4jFyJXQJ8JHrcH9YPpe6KrThKAybZ3KczR2';

describe('memo plan receipt transaction', () => {
  it('compact-u16 round-trips', () => {
    for (const n of [0, 1, 127, 128, 300, 16383, 16384, 65535]) {
      const b = Uint8Array.from(compactU16(n));
      expect(decodeCompactU16(b, 0)).toEqual([n, b.length]);
    }
    expect(compactU16(128)).toEqual([0x80, 0x01]);
    expect(() => compactU16(70000)).toThrow();
  });
  it('builds a legacy transaction that @solana/web3.js decodes identically', () => {
    const memo = 'lp-planner/v1|pair=SOL/USDC|deposit=$1000';
    const msg = buildMemoMessage(payer, blockhash, memo);
    const tx = VersionedTransaction.deserialize(unsignedTransaction(msg));
    const m = tx.message;
    expect(m.version).toBe('legacy');
    expect(m.header).toEqual({ numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 });
    expect(m.staticAccountKeys.map((k) => k.toBase58())).toEqual([payer, MEMO_PROGRAM]);
    expect(m.recentBlockhash).toBe(blockhash);
    expect(m.compiledInstructions).toHaveLength(1);
    const ix = m.compiledInstructions[0];
    expect(m.staticAccountKeys[ix.programIdIndex].equals(new PublicKey(MEMO_PROGRAM))).toBe(true);
    expect(ix.accountKeyIndexes).toEqual([0]);
    expect(Buffer.from(ix.data).toString('utf8')).toBe(memo);
    expect(m.isAccountSigner(0) && m.isAccountWritable(0)).toBe(true);
    expect(m.isAccountWritable(1)).toBe(false);
  });
  it('a signature over the message verifies and lands in slot 0', () => {
    const msg = buildMemoMessage(payer, blockhash, 'hello');
    const sig = ed25519.sign(msg, sk);
    const tx = withSignature(msg, sig);
    const vt = VersionedTransaction.deserialize(tx);
    expect(Buffer.from(vt.signatures[0]).equals(Buffer.from(sig))).toBe(true);
    expect(ed25519.verify(vt.signatures[0], vt.message.serialize(), ed25519.getPublicKey(sk))).toBe(true);
  });
  it('parses back what it built', () => {
    const p = parseMemoTransaction(unsignedTransaction(buildMemoMessage(payer, blockhash, 'résumé ✓')));
    expect(p).toEqual({ signatures: 1, payer, program: MEMO_PROGRAM, blockhash, memo: 'résumé ✓', signerAccounts: [payer] });
  });
  it('rejects bad keys and oversized memos', () => {
    expect(() => buildMemoMessage('abc', blockhash, 'x')).toThrow();
    expect(() => buildMemoMessage(payer, blockhash, 'x'.repeat(600))).toThrow();
  });
  it('plan memo is compact, deterministic and fits in one transaction', () => {
    const m = planMemo({ pool: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE', pair: 'SOL / USDC', dex: 'Orca', depositUsd: 1000.4, days: 30, feeApr7: 0.1234, ilPct: -0.00567, netVsHodlPct: 0.0042, mcP50: 0.001, mcProbLoss: 0.48, rangePct: null }, '2026-12-08T12:00:00Z');
    expect(m).toBe('lp-planner/v1|pair=SOL/USDC|dex=Orca|pool=Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE|deposit=$1000|window=30d|range=full|avgLpAPR7d=12.34%|IL=-0.57%|netVsHODL=0.42%|mc30dP50=0.10%|mcPLoss=48.00%|t=2026-12-08T12:00:00Z');
    expect(new TextEncoder().encode(m).length).toBeLessThan(400);
    expect(buildMemoMessage(payer, blockhash, m).length).toBeLessThan(1232 - 65);
  });
});

describe('isoUtc', () => {
  it('formats UTC from fields', () => expect(isoUtc(new Date(Date.UTC(2026, 11, 8, 3, 4, 5)))).toBe('2026-12-08T03:04:05Z'));
});
