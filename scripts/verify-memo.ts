/**
 * Proves the hand-built plan-receipt transaction is valid for the real Solana runtime without spending
 * anything: builds the memo transaction with src/lib/memo.ts and runs `simulateTransaction` on a public
 * RPC (sigVerify=false, replaceRecentBlockhash=true), printing the program logs.
 *
 *   npx tsx scripts/verify-memo.ts [payerAddress] [mainnet-beta|devnet]
 * The payer must exist on that cluster (any funded address works for a simulation).
 */
import { isoUtc, buildMemoMessage, unsignedTransaction, planMemo, CLUSTER_RPC, Cluster } from '../src/lib/memo';

const payer = process.argv[2] || '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9';
const cluster = (process.argv[3] || 'mainnet-beta') as Cluster;
const url = CLUSTER_RPC[cluster];
const call = async (method: string, params: unknown[]) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j: any = await r.json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  return j.result;
};
const { value: { blockhash } } = await call('getLatestBlockhash', [{ commitment: 'finalized' }]);
const memo = planMemo({ pool: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE', pair: 'SOL/USDC', dex: 'Orca', depositUsd: 1000, days: 30 }, isoUtc());
const msg = buildMemoMessage(payer, blockhash, memo);
const tx = Buffer.from(unsignedTransaction(msg)).toString('base64');
const fee = await call('getFeeForMessage', [Buffer.from(msg).toString('base64'), { commitment: 'processed' }]);
const sim = await call('simulateTransaction', [tx, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'processed' }]);
console.log(JSON.stringify({ cluster, payer, txBytes: Buffer.from(tx, 'base64').length, feeLamports: fee.value, err: sim.value.err, unitsConsumed: sim.value.unitsConsumed, logs: sim.value.logs }, null, 2));
if (sim.value.err) process.exit(1);
