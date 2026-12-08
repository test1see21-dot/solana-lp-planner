/**
 * Solana LP Planner — command-line version (same math as the web app).
 *
 *   npm run cli -- "SOL USDC" --deposit 1000 --days 30 [--pool <address>]
 *
 * API back-end:
 *   COINGECKO_API_KEY=...       -> CoinGecko Pro  (https://pro-api.coingecko.com/api/v3/onchain, header x-cg-pro-api-key)
 *   COINGECKO_DEMO_API_KEY=...  -> CoinGecko Demo (https://api.coingecko.com/api/v3/onchain, header x-cg-demo-api-key)
 *   (none)                      -> keyless public GeckoTerminal API (https://api.geckoterminal.com/api/v2)
 *   SOLANA_RPC_URL=...          -> RPC used to read fee tiers on-chain (default: publicnode)
 */
import { CoinGeckoClient, normalisePools, ohlcvList, ApiConfig } from '../src/lib/coingecko';
import { assumedFee, isSupportedDex, lpFeeRate } from '../src/lib/fees';
import { backtest, feeApr, mergeOhlcv } from '../src/lib/math';
import { assessRisk } from '../src/lib/risk';
import { onchainFees } from '../src/lib/solana';

const args = process.argv.slice(2);
const opt = (name: string, def?: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const query = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--'))) ?? 'SOL USDC';
const deposit = Number(opt('deposit', '1000'));
const days = Number(opt('days', '30'));
const poolArg = opt('pool');

const cfg: ApiConfig = process.env.COINGECKO_API_KEY ? { kind: 'pro', key: process.env.COINGECKO_API_KEY }
  : process.env.COINGECKO_DEMO_API_KEY ? { kind: 'demo', key: process.env.COINGECKO_DEMO_API_KEY } : { kind: 'none' };
const client = new CoinGeckoClient(cfg, cfg.kind === 'none' ? 2100 : 250, null);
client.onStatus = (m) => { if (m) console.error(`  … ${m}`); };
if (process.env.SOLANA_RPC_URL) (globalThis as any).localStorage = { getItem: (k: string) => (k === 'lp.rpc' ? process.env.SOLANA_RPC_URL : null) };


const pct = (x: number, d = 2) => `${(x * 100).toFixed(d)}%`;
const usd = (x: number) => `$${x.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const now = Math.floor(Date.now() / 1000);

async function main() {
  console.log(`Solana LP Planner CLI · API: ${cfg.kind === 'none' ? 'GeckoTerminal public (keyless)' : `CoinGecko ${cfg.kind}`} · Data provided by CoinGecko\n`);
  let rows = poolArg ? normalisePools(await client.pool(poolArg)) : normalisePools(await client.searchPools(query));
  if (!poolArg) {
    const words = query.toUpperCase().split(/\s+/);
    const strict = rows.filter((r) => words.slice(0, 2).every((w) => [r.base.symbol.toUpperCase(), r.quote.symbol.toUpperCase()].includes(w)));
    rows = (strict.length ? strict : rows).filter((r) => isSupportedDex(r.dexId) && r.tvlUsd > 0).sort((a, b) => b.tvlUsd - a.tvlUsd).slice(0, 8);
  }
  if (!rows.length) { console.log('No pools found.'); return; }
  const fees = await onchainFees(rows.map((r) => r.address)).catch(() => rows.map(() => null));
  const table = rows.map((r, i) => {
    const fee = fees[i] ?? assumedFee(r.dexId, r.apiFeePct);
    return { dex: r.dexName, pool: r.name, address: r.address, fee: `${(fee.swapFee * 100).toFixed(3)}% (${fee.source})`, tvl: usd(r.tvlUsd), vol24h: usd(r.vol24hUsd), feeApr24h: pct(feeApr(r.vol24hUsd, lpFeeRate(fee), r.tvlUsd, 1), 1), _fee: fee, _row: r };
  });
  console.table(table.map(({ _fee, _row, ...t }) => t));

  // backtest the deepest pool that is not obviously broken
  const pick = table.find((t) => assessRisk({ tvlUsd: t._row.tvlUsd, vol24hUsd: t._row.vol24hUsd, fdvBase: t._row.fdvUsd, createdAt: t._row.createdAt, dailyBars: [], feeAprFraction: 0, depositUsd: deposit, tokens: [t._row.base, t._row.quote] }).overall !== 'red') ?? table[0];
  const p = pick._row;
  const tf = days <= 7 ? 'hour' : 'day';
  const per = tf === 'hour' ? 3600 : 86400;
  const [b, q] = [await client.ohlcv(p.address, tf, tf === 'hour' ? 200 : 100, 'base'), await client.ohlcv(p.address, tf, tf === 'hour' ? 200 : 100, 'quote')];
  const keep = (l: number[][]) => l.filter((r) => r[0] + per <= now);
  const bars = mergeOhlcv(keep(ohlcvList(b)), keep(ohlcvList(q))).slice(-(tf === 'hour' ? days * 24 + 1 : days + 1));
  const res = backtest({ bars, depositUsd: deposit, tvlUsd: p.tvlUsd, lpFeeRate: lpFeeRate(pick._fee) });
  console.log(`\nBacktest · ${p.dexName} ${p.name} (${p.address}) · ${usd(deposit)} · ${res.days.toFixed(1)} days, ${tf} candles`);
  console.log(`  LP fee used     ${(lpFeeRate(pick._fee) * 100).toFixed(4)}%  [${pick._fee.source}] ${pick._fee.note}`);
  console.log(`  Fees earned     ${usd(res.feesUsd)}  (${pct(res.feeAprRealised, 1)} APR realised)`);
  console.log(`  Impermanent loss ${usd(res.ilUsd)}  (${pct(res.ilPct)})`);
  console.log(`  LP vs HODL      ${usd(res.pnlVsHodlUsd)}  (${pct(res.pnlVsHodlPct)})`);
  console.log(`  P&L vs deposit  ${usd(res.pnlVsDepositUsd)}  (${pct(res.pnlVsDepositPct)})`);
  console.log(`  Max drawdown    ${pct(res.maxDrawdown)}`);
  console.log(`  Pool share      ${pct(res.share, 5)}`);
  console.log('\nAssumptions: full-range x*y=k, fee share = deposit/(TVL+deposit) constant, fees not compounded, no rebalancing, gas ignored.');
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
