/**
 * Solana Action (Blink) endpoint for an LP plan card — deployable as a Cloudflare Worker (see blink/README.md).
 *
 *  GET  /api/plan?pool=…&pair=…&dex=…&d=…&days=…&apr=…&il=…&net=…&p50=…&ploss=…
 *       → ActionGetResponse: a card with the plan's numbers and one button "Record plan on-chain"
 *  POST /api/plan?…   body {"account": "<wallet>"}
 *       → ActionPostResponse: base64 unsigned transaction with one Memo instruction (same builder as the web app)
 *  GET  /actions.json → rules mapping the planner's share links to this API
 *
 * The numbers come from the planner's share link (the web app computed them from CoinGecko data); the
 * transaction only writes a memo signed by the user — no funds move except the network fee.
 * Spec: https://solana.com/docs/advanced/actions
 */
import { isoUtc, buildMemoMessage, unsignedTransaction, planMemo, CLUSTER_RPC, Cluster } from '../src/lib/memo';
import { isSolanaAddress } from '../src/lib/solana';

export const ACTION_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Content-Encoding, Accept-Encoding',
  'Access-Control-Expose-Headers': 'X-Action-Version, X-Blockchain-Ids',
  'X-Action-Version': '2.4',
  'X-Blockchain-Ids': 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
  'Content-Type': 'application/json',
};
const DEVNET_ID = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1';
const MAINNET_ID = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';

export interface Env { APP_URL?: string; ICON_URL?: string; CLUSTER?: Cluster; RPC_URL?: string }

const json = (body: unknown, status = 200, cluster: Cluster = 'devnet') =>
  new Response(JSON.stringify(body), { status, headers: { ...ACTION_HEADERS, 'X-Blockchain-Ids': cluster === 'devnet' ? DEVNET_ID : MAINNET_ID } });

const pc = (v: string | null) => (v == null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));
const fmt = (x?: number) => (x == null ? 'n/a' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(2)}%`);

function readPlan(u: URL) {
  const pool = u.searchParams.get('pool') ?? '';
  if (!isSolanaAddress(pool)) throw new Error('missing or invalid pool address');
  return {
    pool,
    pair: (u.searchParams.get('pair') ?? 'pool').slice(0, 24),
    dex: (u.searchParams.get('dex') ?? 'dex').slice(0, 24),
    depositUsd: pc(u.searchParams.get('d')) ?? 1000,
    days: pc(u.searchParams.get('days')) ?? 30,
    feeApr7: pc(u.searchParams.get('apr')), ilPct: pc(u.searchParams.get('il')), netVsHodlPct: pc(u.searchParams.get('net')),
    mcP50: pc(u.searchParams.get('p50')), mcProbLoss: pc(u.searchParams.get('ploss')),
    rangePct: pc(u.searchParams.get('range')) ?? null,
  };
}

export async function handle(req: Request, env: Env = {}, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const u = new URL(req.url);
  const cluster: Cluster = env.CLUSTER ?? 'devnet';
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: ACTION_HEADERS });
  if (u.pathname === '/actions.json') return json({ rules: [{ pathPattern: '/plan', apiPath: '/api/plan' }, { pathPattern: '/api/plan', apiPath: '/api/plan' }] }, 200, cluster);
  if (u.pathname !== '/api/plan') return json({ message: 'not found' }, 404, cluster);
  let plan;
  try { plan = readPlan(u); } catch (e) { return json({ message: (e as Error).message }, 400, cluster); }

  if (req.method === 'GET') {
    return json({
      type: 'action',
      icon: env.ICON_URL ?? 'https://test1see21-dot.github.io/solana-lp-planner/blink-card.png',
      title: `LP plan: ${plan.pair} on ${plan.dex}`,
      description: `$${Math.round(plan.depositUsd)} for ${plan.days} d · fee APR (7d) ${fmt(plan.feeApr7)} · IL ${fmt(plan.ilPct)} · net vs HODL ${fmt(plan.netVsHodlPct)} · Monte-Carlo median ${fmt(plan.mcP50)}, P(loss) ${plan.mcProbLoss == null ? 'n/a' : `${(plan.mcProbLoss * 100).toFixed(0)}%`}. Data: CoinGecko on-chain API. Recording writes a signed memo (${cluster}); no funds move except the network fee.`,
      label: 'Record plan on-chain',
      links: { actions: [{ type: 'transaction', label: 'Record plan on-chain', href: `${u.pathname}${u.search}` }] },
    }, 200, cluster);
  }
  if (req.method === 'POST') {
    let account = '';
    try { account = String(((await req.json()) as any)?.account ?? ''); } catch { /* */ }
    if (!isSolanaAddress(account)) return json({ message: 'invalid "account" in request body' }, 400, cluster);
    const r = await fetchImpl(env.RPC_URL ?? CLUSTER_RPC[cluster], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestBlockhash', params: [{ commitment: 'confirmed' }] }) });
    const bh = ((await r.json()) as any)?.result?.value?.blockhash;
    if (!bh) return json({ message: 'could not fetch a recent blockhash' }, 502, cluster);
    const memo = planMemo(plan, isoUtc());
    const tx = unsignedTransaction(buildMemoMessage(account, bh, memo));
    let bin = ''; tx.forEach((b) => (bin += String.fromCharCode(b)));
    return json({ type: 'transaction', transaction: btoa(bin), message: `Plan receipt recorded: ${memo.slice(0, 80)}…` }, 200, cluster);
  }
  return json({ message: 'method not allowed' }, 405, cluster);
}

export default { fetch: (req: Request, env: Env) => handle(req, env) };
