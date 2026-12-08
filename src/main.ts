import './style.css';
import {
  Chart, LineController, LineElement, PointElement, LinearScale, CategoryScale, Filler, Legend, Tooltip, BarController, BarElement,
} from 'chart.js';
import { CoinGeckoClient, PoolRow, normalisePools, ohlcvList, ApiError, KeyKind } from './lib/coingecko';
import { DEX_ASSUMPTIONS, FeeInfo, assumedFee, assumptionFor, isSupportedDex, lpFeeRate } from './lib/fees';
import { Bar, backtest, BacktestResult, feeApr, mergeOhlcv, poolShare, volatilityDrag } from './lib/math';
import { assessRisk, KNOWN_MINTS, Light, lightRank } from './lib/risk';
import { onchainFee, onchainFees, getMintInfo, getBalances, holdingOf, isSolanaAddress, WalletBalances, DEFAULT_RPC } from './lib/solana';
import { detectWallets, INSTALL_LINKS } from './wallet';

Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, Filler, Legend, Tooltip, BarController, BarElement);
Chart.defaults.color = '#8b97ad';
Chart.defaults.borderColor = '#1c2638';
Chart.defaults.font.family = 'Inter, ui-sans-serif, system-ui, sans-serif';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
function fmtUsd(x: number, compact = true): string {
  if (!Number.isFinite(x)) return '—';
  const a = Math.abs(x), sign = x < 0 ? '−' : '';
  if (compact && a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (compact && a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (compact && a >= 1e4) return `${sign}$${(a / 1e3).toFixed(1)}k`;
  return `${sign}$${a.toLocaleString('en-US', { minimumFractionDigits: a < 100 ? 2 : 0, maximumFractionDigits: a < 100 ? 2 : 0 })}`;
}
const fmtPct = (x: number, d = 2) => (Number.isFinite(x) ? `${x < 0 ? '−' : ''}${Math.abs(x * 100).toFixed(d)} %` : '—');
const signed = (x: number, f: (n: number) => string) => (x > 0 ? '+' : '') + f(x);
const cls = (x: number) => (x > 1e-12 ? 'pos' : x < -1e-12 ? 'neg' : '');
const fmtAmt = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: x < 1 ? 6 : x < 1000 ? 4 : 2 });
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const DEX_COLORS: Record<string, string> = { raydium: '#6b8cff', orca: '#ffd15c', meteora: '#ff6b3d' };
const dexColor = (id: string) => DEX_COLORS[id.split('-')[0]] ?? '#8b97ad';

function setStatus(msg: string, err = false) {
  const el = $('status');
  el.textContent = msg;
  el.classList.toggle('err', err);
}

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------
interface PoolState extends PoolRow {
  fee: FeeInfo;
  daily?: number[][];          // base-token USD daily OHLCV (complete candles only, ascending)
  vol7d?: number;
  apr24?: number;
  apr7?: number;
  rowLight?: Light;
  rowWhy?: string;
  feePending?: boolean;        // on-chain fee lookup still running
}

const settings = {
  kind: (localStorage.getItem('lp.kind') as KeyKind) || 'none',
  key: localStorage.getItem('lp.key') || '',
};
let client = new CoinGeckoClient({ kind: settings.kind, key: settings.key });
client.onStatus = (m) => { if (m) setStatus(m); };

let pools: PoolState[] = [];
let selected: PoolState | null = null;
let days = 30;
let wallet: WalletBalances | null = null;
let walletOwner: string | null = null;
let walletDisconnect: (() => Promise<void>) | undefined;
let feeOverride: FeeInfo | null = null;
let valueChart: Chart | null = null;
let feeChart: Chart | null = null;
let searchSeq = 0;


const nowSec = () => Math.floor(Date.now() / 1000);
/** keep only candles that have fully closed */
const complete = (list: number[][], periodSec: number) => list.filter((r) => r[0] + periodSec <= nowSec()).sort((a, b) => a[0] - b[0]);

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------
async function search(q: string) {
  q = q.trim();
  if (!q) return;
  const seq = ++searchSeq;
  setStatus('Searching pools on Solana…');
  $('poolsSection').classList.remove('hidden');
  $('planSection').classList.add('hidden');
  selected = null;
  pools = [];
  renderPools();
  try {
    let rows: PoolRow[] = [];
    if (isSolanaAddress(q)) {
      try { rows = normalisePools(await client.tokenPools(q)); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; }
      if (!rows.length) {
        const single = normalisePools(await client.pool(q));
        if (single.length) { await loadPoolsFromRows(single, seq, `pool ${short(q)}`); await selectPool(single[0].address); return; }
      }
    } else {
      rows = normalisePools(await client.searchPools(q));
      const words = q.toUpperCase().split(/[\s/\-,]+/).filter(Boolean);
      if (words.length >= 2) {
        const strict = rows.filter((r) => {
          const syms = [r.base.symbol.toUpperCase(), r.quote.symbol.toUpperCase()];
          return words.slice(0, 2).every((w) => syms.includes(w));
        });
        if (strict.length) rows = strict;
      }
    }
    if (seq !== searchSeq) return;
    await loadPoolsFromRows(rows, seq, q);
  } catch (e) {
    if (seq !== searchSeq) return;
    setStatus((e as Error).message || 'Search failed', true);
  }
}

async function loadPoolsFromRows(rows: PoolRow[], seq: number, title: string) {
  const onlyMajor = $<HTMLInputElement>('onlyMajor').checked;
  let list = rows.filter((r) => Number.isFinite(r.tvlUsd) && r.tvlUsd > 0);
  const hiddenCount = list.filter((r) => !isSupportedDex(r.dexId)).length;
  if (onlyMajor) list = list.filter((r) => isSupportedDex(r.dexId));
  list.sort((a, b) => b.tvlUsd - a.tvlUsd);
  list = list.slice(0, 10);
  pools = list.map((r) => ({ ...r, fee: assumedFee(r.dexId, r.apiFeePct), feePending: true }));
  for (const p of pools) p.apr24 = feeApr(p.vol24hUsd, lpFeeRate(p.fee), p.tvlUsd, 1);
  $('poolsTitle').textContent = `· ${title}`;
  $('poolsNote').textContent = pools.length
    ? `Top ${pools.length} by TVL${onlyMajor && hiddenCount ? ` · ${hiddenCount} pool(s) on other DEXes hidden` : ''} · click a row to plan`
    : '';
  renderPools();
  if (!pools.length) {
    setStatus(onlyMajor && hiddenCount ? 'No Raydium / Orca / Meteora pools found — untick the filter to see other DEXes.' : 'No pools found for this search.', true);
    return;
  }
  setStatus('Reading fee tiers on-chain and loading 90-day history…');
  // fee tiers from Solana RPC (parallel, independent of the CoinGecko queue)
  await Promise.all([
    onchainFees(pools.map((p) => p.address)).then((fees) => {
      if (seq !== searchSeq) return;
      fees.forEach((f, i) => {
        const p = pools[i];
        if (p) p.feePending = false;
        if (!f || !p) return;
        p.fee = f; p.apr24 = feeApr(p.vol24hUsd, lpFeeRate(f), p.tvlUsd, 1);
        if (p.vol7d != null) p.apr7 = feeApr(p.vol7d, lpFeeRate(f), p.tvlUsd, Math.min(7, p.daily?.length ?? 7));
        if (selected?.address === p.address) { syncFeeInputs(); updateSizing(); }
      });
      renderPools();
    }).catch(() => { /* RPC unavailable: keep assumed fees */ }).finally(() => {
      if (seq !== searchSeq) return;
      pools.forEach((p) => { p.feePending = false; });
      renderPools();
    }),
    (async () => {
      for (const p of pools) {
        if (seq !== searchSeq) return;
        try {
          const list = complete(ohlcvList(await client.ohlcv(p.address, 'day', 100, 'base')), 86400);
          p.daily = list;
          const last7 = list.slice(-7);
          if (last7.length) {
            p.vol7d = last7.reduce((s, r) => s + r[5], 0);
            p.apr7 = feeApr(p.vol7d, lpFeeRate(p.fee), p.tvlUsd, last7.length);
          }
          p.rowLight = rowRisk(p);
          renderPools();
        } catch (e) {
          if (e instanceof ApiError && e.status === 429) { setStatus(e.message, true); return; }
        }
      }
    })(),
  ]);
  if (seq !== searchSeq) return;
  markBest();
  renderPools();
  setStatus('');
}

function rowRisk(p: PoolState): Light {
  const r = assessRisk({
    tvlUsd: p.tvlUsd, vol24hUsd: p.vol24hUsd, fdvBase: p.fdvUsd, createdAt: p.createdAt,
    dailyBars: [], dailyVolumes: (p.daily ?? []).slice(-30).map((r) => r[5]), feeAprFraction: p.apr7 ?? p.apr24 ?? 0, depositUsd: currentDeposit(),
    tokens: [p.base, p.quote],
  });
  const flagged = r.checks.filter((c) => c.light === r.overall && c.light !== 'green');
  p.rowWhy = flagged.length ? flagged.map((c) => `${c.label}: ${c.reason}`).join('\n') : r.summary;
  return r.overall;
}

let bestAddr: string | null = null;
function markBest() {
  // prefer pools with no flags (green), then caution (amber); never red. Within a tier: highest 7d fee APR.
  const cands = pools.filter((p) => p.rowLight && p.rowLight !== 'red' && Number.isFinite(p.apr7 ?? NaN));
  cands.sort((a, b) => lightRank(a.rowLight!) - lightRank(b.rowLight!) || (b.apr7! - a.apr7!));
  bestAddr = cands[0]?.address ?? null;
}

function renderPools() {
  const tb = $('poolsTable').querySelector('tbody')!;
  tb.innerHTML = pools.map((p) => {
    const age = p.createdAt ? Math.floor((Date.now() - p.createdAt) / 86_400_000) : null;
    const pend = '<span class="pending">…</span>';
    return `<tr data-addr="${p.address}" class="${selected?.address === p.address ? 'sel' : ''}">
      <td><span class="dex"><span class="dot" style="background:${dexColor(p.dexId)}"></span>${esc(p.dexName)}</span></td>
      <td><b>${esc(p.name)}</b> ${p.address === bestAddr ? '<span class="badge best" title="Highest 7d fee APR among the lowest-risk pools (no red flags)">top pick</span>' : ''}<div class="muted small mono">${short(p.address)}</div></td>
      <td>${p.feePending ? '<span class="pending">reading on-chain…</span>' : `${(p.fee.swapFee * 100).toFixed(p.fee.swapFee < 0.001 ? 3 : 2)}%<span class="badge ${p.fee.source}" title="${esc(p.fee.note)}">${p.fee.source}</span>`}</td>
      <td class="num">${fmtUsd(p.tvlUsd)}</td>
      <td class="num">${fmtUsd(p.vol24hUsd)}</td>
      <td class="num">${p.vol7d != null ? fmtUsd(p.vol7d) : pend}</td>
      <td class="num">${p.feePending ? pend : fmtPct(p.apr24 ?? NaN, 1)}</td>
      <td class="num">${p.apr7 != null && !p.feePending ? fmtPct(p.apr7, 1) : pend}</td>
      <td class="num">${age != null ? `${age} d` : '—'}</td>
      <td>${p.rowLight ? `<span class="light ${p.rowLight}" title="${esc(p.rowWhy ?? '')}">${p.rowLight}</span>` : pend}</td>
    </tr>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// pool plan
// ---------------------------------------------------------------------------
async function selectPool(addr: string, opts: { run?: boolean } = { run: true }) {
  let p = pools.find((x) => x.address === addr);
  if (!p) return;
  selected = p;
  feeOverride = null;
  renderPools();
  $('planSection').classList.remove('hidden');
  $('planDex').textContent = `${p.dexName} · ${assumptionFor(p.dexId).label}`;
  $('planTitle').textContent = p.name;
  $('planAddr').textContent = p.address;
  $<HTMLAnchorElement>('dexLink').href = assumptionFor(p.dexId).deepLink(p.address);
  $<HTMLAnchorElement>('gtLink').href = `https://www.geckoterminal.com/solana/pools/${p.address}?utm_source=solana-lp-planner&utm_medium=referral`;
  syncFeeInputs();
  renderWallet();
  updateSizing();
  if (opts.run !== false) await runBacktest();
  $('planSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function syncFeeInputs() {
  if (!selected) return;
  const f = feeOverride ?? selected.fee;
  $<HTMLInputElement>('feeInput').value = String(+(f.swapFee * 100).toFixed(4));
  $<HTMLInputElement>('lpShareInput').value = String(+(f.lpShare * 100).toFixed(2));
  const src = $('feeSrc');
  src.textContent = f.source;
  src.className = `badge ${f.source}`;
  $('feeNote').textContent = f.note;
}

function currentFee(): FeeInfo {
  return feeOverride ?? selected?.fee ?? assumedFee('unknown');
}

function currentDeposit(): number {
  const v = Number($<HTMLInputElement>('deposit').value);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

async function loadBars(p: PoolState, d: number): Promise<{ bars: Bar[]; tf: 'day' | 'hour' }> {
  if (d <= 7) {
    const [b, q] = await Promise.all([client.ohlcv(p.address, 'hour', 200, 'base'), client.ohlcv(p.address, 'hour', 200, 'quote')]);
    const bars = mergeOhlcv(complete(ohlcvList(b), 3600), complete(ohlcvList(q), 3600));
    return { bars: bars.slice(-(d * 24 + 1)), tf: 'hour' };
  }
  const [b, q] = await Promise.all([client.ohlcv(p.address, 'day', 100, 'base'), client.ohlcv(p.address, 'day', 100, 'quote')]);
  const bars = mergeOhlcv(complete(ohlcvList(b), 86400), complete(ohlcvList(q), 86400));
  return { bars: bars.slice(-(d + 1)), tf: 'day' };
}

async function loadDailyBars(p: PoolState): Promise<Bar[]> {
  const [b, q] = await Promise.all([client.ohlcv(p.address, 'day', 100, 'base'), client.ohlcv(p.address, 'day', 100, 'quote')]);
  return mergeOhlcv(complete(ohlcvList(b), 86400), complete(ohlcvList(q), 86400));
}

let runSeq = 0;
async function runBacktest() {
  const p = selected;
  if (!p) return;
  const seq = ++runSeq;
  const dep = currentDeposit();
  if (!dep) { $('kpis').innerHTML = '<div class="empty">Enter a deposit amount.</div>'; return; }
  $('btWindow').textContent = `· loading ${days}-day history…`;
  $('runBtn').setAttribute('disabled', '');
  try {
    const { bars, tf } = await loadBars(p, days);
    if (seq !== runSeq) return;
    if (bars.length < 2) {
      $('kpis').innerHTML = '<div class="empty">Not enough price history for this pool yet.</div>';
      $('btWindow').textContent = '';
      clearCharts();
    } else {
      const conc = $<HTMLInputElement>('concToggle').checked;
      const rangePct = Number($<HTMLInputElement>('rangeInput').value);
      const fee = currentFee();
      const res = backtest({ bars, depositUsd: dep, tvlUsd: p.tvlUsd, lpFeeRate: lpFeeRate(fee), rangeMult: conc ? 1 + rangePct / 100 : undefined });

      const actualDays = Math.round(res.days * 10) / 10;
      const from = new Date(bars[0].t * 1000), to = new Date(bars[bars.length - 1].t * 1000 + (tf === 'day' ? 86400e3 : 3600e3));
      $('btWindow').textContent = `· ${actualDays} days, ${tf === 'day' ? 'daily' : 'hourly'} candles · ${from.toISOString().slice(0, 10)} → ${to.toISOString().slice(0, 10)}${actualDays + 0.01 < days ? ' (pool history is shorter than the period)' : ''}`;
      renderKpis(res, conc, rangePct);
      renderCharts(res, tf);
      renderAssumptions(fee, conc, rangePct, tf, p);
    }
    await renderRisk(p);
    updateSizing();
  } catch (e) {
    if (seq !== runSeq) return;
    $('btWindow').textContent = '';
    $('kpis').innerHTML = `<div class="empty">${esc((e as Error).message || 'Could not load history')}</div>`;
  } finally {
    if (seq === runSeq) $('runBtn').removeAttribute('disabled');
  }
}

function renderKpis(r: BacktestResult, conc: boolean, rangePct: number) {
  const k = (label: string, v: string, s: string, c = '') => `<div class="kpi"><div class="k">${label}</div><div class="v ${c}">${v}</div><div class="s">${s}</div></div>`;
  $('kpis').innerHTML = [
    k('LP vs HODL', signed(r.pnlVsHodlUsd, (x) => fmtUsd(x, false)), signed(r.pnlVsHodlPct, (x) => fmtPct(x)), cls(r.pnlVsHodlUsd)),
    k('Fees earned', fmtUsd(r.feesUsd, false), `${fmtPct(r.feeAprRealised, 1)} APR realised`, 'pos'),
    k('Impermanent loss', fmtUsd(r.ilUsd, false), fmtPct(r.ilPct), cls(r.ilUsd)),
    k('P&L vs deposit', signed(r.pnlVsDepositUsd, (x) => fmtUsd(x, false)), `end value ${fmtUsd(r.netUsd, false)}`, cls(r.pnlVsDepositUsd)),
    k('Max drawdown', fmtPct(r.maxDrawdown), 'of LP value + fees', r.maxDrawdown < 0 ? 'neg' : ''),
    k('Pool share', fmtPct(r.share, r.share < 0.0001 ? 5 : 3), 'deposit ÷ (TVL + deposit)'),
    k('HODL end value', fmtUsd(r.points[r.points.length - 1].hodl, false), '50/50 at entry'),
    conc ? k('Time in range', fmtPct(r.timeInRange ?? NaN, 0), `±${rangePct}% · ${r.efficiency!.toFixed(1)}× efficiency`) : k('Mode', 'Full range', 'constant-product x·y=k'),
  ].join('');
}

function clearCharts() { valueChart?.destroy(); feeChart?.destroy(); valueChart = feeChart = null; }

function renderCharts(r: BacktestResult, tf: 'day' | 'hour') {
  clearCharts();
  const labels = r.points.map((p) => {
    const d = new Date(p.t * 1000 + (tf === 'day' ? 86400e3 : 3600e3)); // candle close
    return tf === 'day' ? d.toISOString().slice(5, 10) : `${d.toISOString().slice(5, 10)} ${d.toISOString().slice(11, 13)}h`;
  });
  const pt = r.points.length > 60 ? 0 : 2;
  valueChart = new Chart($<HTMLCanvasElement>('valueChart'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'LP + fees (net)', data: r.points.map((p) => p.net), borderColor: '#14f195', backgroundColor: 'rgba(20,241,149,.08)', fill: true, tension: 0.2, pointRadius: pt, borderWidth: 2 },
        { label: 'HODL 50/50', data: r.points.map((p) => p.hodl), borderColor: '#9945ff', tension: 0.2, pointRadius: pt, borderWidth: 2 },
        { label: 'LP without fees', data: r.points.map((p) => p.lp), borderColor: '#60a5fa', borderDash: [5, 4], tension: 0.2, pointRadius: 0, borderWidth: 1.5 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, animation: { duration: 300 },
      plugins: { legend: { labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmtUsd(c.parsed.y as number, false)}` } } },
      scales: { x: { ticks: { maxTicksLimit: 8 } }, y: { ticks: { callback: (v) => fmtUsd(Number(v)) } } },
    },
  });
  feeChart = new Chart($<HTMLCanvasElement>('feeChart'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'Cumulative fees ($)', data: r.points.map((p) => p.fees), borderColor: '#22c55e', backgroundColor: 'rgba(34,197,94,.12)', fill: true, pointRadius: 0, borderWidth: 2 },
        { label: 'Impermanent loss ($)', data: r.points.map((p) => p.lp - p.hodl), borderColor: '#ef4444', backgroundColor: 'rgba(239,68,68,.12)', fill: true, pointRadius: 0, borderWidth: 2 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, animation: { duration: 300 },
      plugins: { legend: { labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmtUsd(c.parsed.y as number, false)}` } } },
      scales: { x: { ticks: { maxTicksLimit: 8 } }, y: { ticks: { callback: (v) => fmtUsd(Number(v)) } } },
    },
  });
}

function renderAssumptions(fee: FeeInfo, conc: boolean, rangePct: number, tf: string, p: PoolState) {
  $('assumptionStrip').innerHTML = `<b>Assumptions:</b> swap fee ${(fee.swapFee * 100).toFixed(4)} % × LP share ${(fee.lpShare * 100).toFixed(1)} % = LP fee ${(lpFeeRate(fee) * 100).toFixed(4)} % <span class="badge ${fee.source}">${fee.source}</span> ·
    fee share = deposit ÷ (current TVL ${fmtUsd(p.tvlUsd)} + deposit), constant · fees accrue per ${tf === 'day' ? 'daily' : 'hourly'} candle volume, not compounded ·
    ${conc ? `<b>concentrated APPROXIMATION</b>: range ±${rangePct} % around entry, fees × capital-efficiency while in range (upper bound), exact CLMM value` : 'full-range constant-product position (no concentrated range)'} ·
    entry at first candle close, no rebalancing, gas &amp; rent ignored${p.dexId.startsWith('meteora') ? ' · Meteora dynamic fee not included (fees are a lower bound)' : ''}.`;
}

async function renderRisk(p: PoolState) {
  $('riskList').innerHTML = '<li class="muted">Loading risk data…</li>';
  let daily: Bar[] = [];
  try { daily = (await loadDailyBars(p)).slice(-90); } catch { /* show without volatility */ }
  const mints: { symbol: string; mintAuthority: string | null; freezeAuthority: string | null; known: boolean }[] = [];
  await Promise.all([p.base, p.quote].map(async (t) => {
    try {
      const m = await getMintInfo(t.address);
      if (m) mints.push({ symbol: t.symbol, mintAuthority: m.mintAuthority, freezeAuthority: m.freezeAuthority, known: t.address in KNOWN_MINTS });
    } catch { /* RPC unavailable */ }
  }));
  const gtScore: { symbol: string; score: number }[] = [];
  for (const t of [p.base, p.quote]) {
    if (t.address in KNOWN_MINTS) continue;
    try {
      const info = await client.tokenInfo(t.address);
      const s = Number(info?.data?.attributes?.gt_score);
      if (Number.isFinite(s)) gtScore.push({ symbol: t.symbol, score: s });
    } catch { /* optional */ }
  }
  if (selected !== p) return;
  const last7 = daily.slice(-7);
  const apr7 = last7.length ? feeApr(last7.reduce((s, b) => s + b.volUsd, 0), lpFeeRate(currentFee()), p.tvlUsd, last7.length) : feeApr(p.vol24hUsd, lpFeeRate(currentFee()), p.tvlUsd, 1);
  const r = assessRisk({ tvlUsd: p.tvlUsd, vol24hUsd: p.vol24hUsd, fdvBase: p.fdvUsd, createdAt: p.createdAt, dailyBars: daily.slice(-30), feeAprFraction: apr7, depositUsd: currentDeposit(), mints, gtScore, tokens: [p.base, p.quote] });
  riskSigma = r.sigma;
  const o = $('riskOverall');
  o.className = `light ${r.overall}`;
  o.textContent = r.overall.toUpperCase();
  $('riskSummary').textContent = r.summary;
  $('riskList').innerHTML = r.checks.map((c) => `<li><div class="top"><span class="light ${c.light}">${esc(c.label)}</span><span>${esc(c.value)}</span></div><div class="why">${esc(c.reason)}</div></li>`).join('');
  p.rowLight = r.overall;
  const flagged = r.checks.filter((c) => c.light === r.overall && c.light !== 'green');
  p.rowWhy = flagged.length ? flagged.map((c) => `${c.label}: ${c.reason}`).join('\n') : r.summary;
  renderPools();
}
let riskSigma = NaN;

function updateSizing() {
  const p = selected;
  if (!p) return;
  const dep = currentDeposit();
  const fee = currentFee();
  const apr = feeApr(p.vol7d ?? p.vol24hUsd, lpFeeRate(fee), p.tvlUsd + dep, p.vol7d != null ? 7 : 1);
  const max1 = p.tvlUsd * 0.01 / 0.99;
  const monthlyFees = dep * apr / 12;
  const drag = Number.isFinite(riskSigma) ? volatilityDrag(riskSigma) : NaN;
  $('sizing').innerHTML = `<b>Sizing</b><br>
    Keep under 1 % of the pool: <b>≤ ${fmtUsd(max1)}</b>.<br>
    At ${fmtUsd(dep, false)}: share ${fmtPct(poolShare(dep, p.tvlUsd), 4)}, expected fees ≈ <b>${fmtUsd(monthlyFees, false)}/month</b> (${fmtPct(apr, 1)} APR on ${p.vol7d != null ? '7d' : '24h'} volume, average-LP estimate)${Number.isFinite(drag) ? `, expected IL drag ≈ ${fmtUsd(dep * drag / 12, false)}/month (σ²/8)` : ''}.`;
}

// ---------------------------------------------------------------------------
// wallet
// ---------------------------------------------------------------------------
function openWalletDialog() {
  const list = $('walletList');
  const ws = detectWallets();
  list.innerHTML = '';
  if (!ws.length) {
    list.innerHTML = `<div class="muted small">No Solana wallet extension detected in this browser. Install one:</div>` +
      INSTALL_LINKS.map((l) => `<a class="btn wallet-opt" href="${l.url}" target="_blank" rel="noopener">Get ${l.name} ↗</a>`).join('');
  }
  for (const w of ws) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn wallet-opt';
    b.innerHTML = `${w.icon ? `<img src="${w.icon}" alt="">` : ''}<span>${esc(w.name)}</span>`;
    b.onclick = async () => {
      try {
        const addr = await w.connect();
        walletDisconnect = w.disconnect;
        ($('walletDialog') as HTMLDialogElement).close();
        await loadWallet(addr, w.name);
      } catch (e) { setStatus(`Wallet connection failed: ${(e as Error).message}`, true); }
    };
    list.appendChild(b);
  }
  ($('walletDialog') as HTMLDialogElement).showModal();
}

let walletLabel = '';
async function loadWallet(addr: string, label: string) {
  walletLabel = label;
  walletOwner = addr;
  $('walletBtn').textContent = `${label === 'watch' ? '👁 ' : ''}${short(addr)}`;
  await refreshBalances();
}

async function refreshBalances() {
  if (!walletOwner) return;
  const owner = walletOwner;
  const mints = selected ? [selected.base.address, selected.quote.address] : [];
  $('walletPanel').textContent = 'Reading balances from Solana mainnet…';
  try {
    const b = await getBalances(owner, mints);
    if (owner !== walletOwner) return;
    wallet = b;
    renderWallet();
  } catch (e) {
    wallet = null;
    $('walletPanel').textContent = `Could not read balances from Solana RPC (${(e as Error).message}). You can set your own RPC URL in ⚙ settings.`;
  }
}

function renderWallet() {
  const panel = $('walletPanel');
  const btn = $<HTMLButtonElement>('useWallet');
  const p = selected;
  if (!wallet) { btn.disabled = true; $('holdings').textContent = ''; return; }
  btn.disabled = !p;
  if (!p) { panel.textContent = `Connected ${short(wallet.owner)} (${fmtAmt(wallet.sol)} SOL) — select a pool to see your pair balances.`; return; }
  if (!wallet.tokens.has(p.base.address) || !wallet.tokens.has(p.quote.address)) { refreshBalances(); return; }
  const hb = holdingOf(wallet, p.base.address), hq = holdingOf(wallet, p.quote.address);
  const vb = hb * p.basePriceUsd, vq = hq * p.quotePriceUsd;
  const dep = currentDeposit();
  const share = poolShare(dep, p.tvlUsd);
  panel.innerHTML = `<div class="small muted">${walletLabel === 'watch' ? 'Watching (read-only)' : `Connected via ${esc(walletLabel)}`}: <span class="mono">${wallet.owner}</span></div>
    <table><tbody>
      <tr><td>SOL balance</td><td class="num">${fmtAmt(wallet.sol)} SOL</td></tr>
      <tr><td>${esc(p.base.symbol)}${p.base.address.startsWith('So111') ? ' (SOL + wSOL, minus 0.05 SOL reserve)' : ''}</td><td class="num">${fmtAmt(hb)} · ${fmtUsd(vb, false)}</td></tr>
      <tr><td>${esc(p.quote.symbol)}${p.quote.address.startsWith('So111') ? ' (SOL + wSOL, minus 0.05 SOL reserve)' : ''}</td><td class="num">${fmtAmt(hq)} · ${fmtUsd(vq, false)}</td></tr>
      <tr><td>Planned position share</td><td class="num">${fmtPct(share, 4)} of pool</td></tr>
      <tr><td>Your cut of last 24h fees</td><td class="num">${fmtUsd(p.vol24hUsd * lpFeeRate(currentFee()) * share, false)}</td></tr>
    </tbody></table>
    <div class="inline" style="margin-top:8px"><button class="btn small" id="useBalanced" ${vb && vq ? '' : 'disabled'}>Use balanced max (${fmtUsd(2 * Math.min(vb, vq), false)}, no swap)</button>
    <button class="btn small ghost" id="useTotal" ${vb + vq ? '' : 'disabled'}>Use total (${fmtUsd(vb + vq, false)})</button></div>
    <div class="muted small" style="margin-top:6px">Balances read live from Solana mainnet RPC (SOL + associated token accounts, SPL &amp; Token-2022); USD values use the pool's CoinGecko prices.</div>`;
  $('holdings').textContent = `Wallet holds ${fmtUsd(vb + vq, false)} of ${p.base.symbol}+${p.quote.symbol}`;
  $('useBalanced').onclick = () => setDeposit(2 * Math.min(vb, vq));
  $('useTotal').onclick = () => setDeposit(vb + vq);
}

function setDeposit(v: number) {
  if (!(v > 0)) return;
  $<HTMLInputElement>('deposit').value = String(Math.floor(v * 100) / 100);
  renderWallet();
  updateSizing();
  runBacktest();
}

// ---------------------------------------------------------------------------
// share link
// ---------------------------------------------------------------------------
function planLink(): string {
  const p = selected!;
  const f = feeOverride;
  const params = new URLSearchParams({ pool: p.address, d: String(currentDeposit()), days: String(days) });
  if (f) { params.set('fee', String(f.swapFee * 100)); params.set('lp', String(f.lpShare * 100)); }
  if ($<HTMLInputElement>('concToggle').checked) params.set('range', $<HTMLInputElement>('rangeInput').value);
  return `${location.origin}${location.pathname}#${params}`;
}

async function loadFromHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const pool = h.get('pool');
  if (h.get('q')) { $<HTMLInputElement>('q').value = h.get('q')!; await search(h.get('q')!); return; }
  if (!pool || !isSolanaAddress(pool)) return;
  if (h.get('d')) $<HTMLInputElement>('deposit').value = h.get('d')!;
  const dd = Number(h.get('days'));
  if ([7, 30, 90].includes(dd)) setDays(dd);
  if (h.get('range')) { $<HTMLInputElement>('concToggle').checked = true; $('concBox').classList.remove('hidden'); $<HTMLInputElement>('rangeInput').value = h.get('range')!; $('rangeVal').textContent = h.get('range')!; }
  $('poolsSection').classList.remove('hidden');
  setStatus('Loading shared plan…');
  try {
    const rows = normalisePools(await client.pool(pool));
    if (!rows.length) throw new Error('Pool not found');
    const seq = ++searchSeq;
    pools = rows.map((r) => ({ ...r, fee: assumedFee(r.dexId, r.apiFeePct) }));
    pools[0].apr24 = feeApr(pools[0].vol24hUsd, lpFeeRate(pools[0].fee), pools[0].tvlUsd, 1);
    $('poolsTitle').textContent = '· shared plan';
    renderPools();
    const f = await onchainFee(pool);
    if (f) pools[0].fee = f;
    if (h.get('fee')) feeOverride = { swapFee: Number(h.get('fee')) / 100, lpShare: Number(h.get('lp') ?? 100) / 100, source: 'user', note: 'Fee set in the shared plan link.' };
    if (seq !== searchSeq) return;
    const keep = feeOverride;
    await selectPool(pool, { run: false });
    feeOverride = keep; syncFeeInputs();
    await runBacktest();
    setStatus('');
  } catch (e) { setStatus((e as Error).message, true); }
}

function setDays(d: number) {
  days = d;
  document.querySelectorAll<HTMLButtonElement>('#period button').forEach((b) => b.classList.toggle('on', Number(b.dataset.days) === d));
}

// ---------------------------------------------------------------------------
// wiring
// ---------------------------------------------------------------------------
$('searchForm').addEventListener('submit', (e) => { e.preventDefault(); search($<HTMLInputElement>('q').value); });
$('chips').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.chip');
  if (!b) return;
  $<HTMLInputElement>('q').value = b.dataset.q!;
  search(b.dataset.q!);
});
$('onlyMajor').addEventListener('change', () => { const q = $<HTMLInputElement>('q').value; if (q) search(q); });
$('poolsTable').addEventListener('click', (e) => {
  const tr = (e.target as HTMLElement).closest<HTMLTableRowElement>('tr[data-addr]');
  if (tr) selectPool(tr.dataset.addr!);
});
$('period').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!b) return;
  setDays(Number(b.dataset.days));
  runBacktest();
});
$('runBtn').addEventListener('click', () => runBacktest());
let depTimer: number | undefined;
$('deposit').addEventListener('input', () => { renderWallet(); updateSizing(); clearTimeout(depTimer); depTimer = window.setTimeout(runBacktest, 600); });
function onFeeEdit() {
  const fee = Number($<HTMLInputElement>('feeInput').value), share = Number($<HTMLInputElement>('lpShareInput').value);
  if (!(fee >= 0) || !(share >= 0 && share <= 100)) return;
  feeOverride = { swapFee: fee / 100, lpShare: share / 100, source: 'user', note: 'Fee entered by you (overrides on-chain / assumed value).' };
  const src = $('feeSrc'); src.textContent = 'user'; src.className = 'badge user';
  $('feeNote').textContent = feeOverride.note;
  clearTimeout(depTimer); depTimer = window.setTimeout(() => { runBacktest(); renderWallet(); }, 500);
}
$('feeInput').addEventListener('input', onFeeEdit);
$('lpShareInput').addEventListener('input', onFeeEdit);
$('concToggle').addEventListener('change', () => { $('concBox').classList.toggle('hidden', !$<HTMLInputElement>('concToggle').checked); runBacktest(); });
$('rangeInput').addEventListener('input', () => { $('rangeVal').textContent = $<HTMLInputElement>('rangeInput').value; clearTimeout(depTimer); depTimer = window.setTimeout(runBacktest, 400); });
$('shareBtn').addEventListener('click', async () => {
  const link = planLink();
  history.replaceState(null, '', link);
  try { await navigator.clipboard.writeText(link); $('shareBtn').textContent = 'Link copied ✓'; }
  catch { $('shareBtn').textContent = 'Link in address bar ✓'; }
  setTimeout(() => ($('shareBtn').textContent = 'Copy plan link'), 2000);
});
$('useWallet').addEventListener('click', () => {
  if (!wallet || !selected) return;
  const vb = holdingOf(wallet, selected.base.address) * selected.basePriceUsd, vq = holdingOf(wallet, selected.quote.address) * selected.quotePriceUsd;
  setDeposit(vb + vq);
});
$('walletBtn').addEventListener('click', async () => {
  if (walletOwner) {
    if (confirm('Disconnect wallet?')) { await walletDisconnect?.().catch(() => {}); wallet = null; walletOwner = null; $('walletBtn').textContent = 'Connect wallet'; $('walletPanel').textContent = 'Wallet disconnected.'; renderWallet(); }
    return;
  }
  openWalletDialog();
});
$('watchBtn').addEventListener('click', async () => {
  const a = $<HTMLInputElement>('watchAddr').value.trim();
  if (!isSolanaAddress(a)) { $<HTMLInputElement>('watchAddr').setCustomValidity('Not a valid Solana address'); $<HTMLInputElement>('watchAddr').reportValidity(); return; }
  ($('walletDialog') as HTMLDialogElement).close();
  walletDisconnect = undefined;
  await loadWallet(a, 'watch');
});
$('watchAddr').addEventListener('input', () => $<HTMLInputElement>('watchAddr').setCustomValidity(''));

// settings
let pendingKind: KeyKind = settings.kind;
$('settingsBtn').addEventListener('click', () => {
  $<HTMLInputElement>('cgKey').value = settings.key;
  $<HTMLInputElement>('rpcUrl').value = localStorage.getItem('lp.rpc') || '';
  $<HTMLInputElement>('rpcUrl').placeholder = DEFAULT_RPC;
  pendingKind = settings.kind;
  document.querySelectorAll<HTMLButtonElement>('#keyKind button').forEach((b) => b.classList.toggle('on', b.dataset.kind === pendingKind));
  ($('settingsDialog') as HTMLDialogElement).showModal();
});
$('keyKind').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
  if (!b) return;
  pendingKind = b.dataset.kind as KeyKind;
  document.querySelectorAll<HTMLButtonElement>('#keyKind button').forEach((x) => x.classList.toggle('on', x === b));
});
$('saveSettings').addEventListener('click', () => {
  settings.key = $<HTMLInputElement>('cgKey').value.trim();
  settings.kind = settings.key ? pendingKind : 'none';
  if (settings.kind === 'none') settings.key = '';
  localStorage.setItem('lp.kind', settings.kind);
  if (settings.key) localStorage.setItem('lp.key', settings.key); else localStorage.removeItem('lp.key');
  const rpcUrl = $<HTMLInputElement>('rpcUrl').value.trim();
  if (rpcUrl) localStorage.setItem('lp.rpc', rpcUrl); else localStorage.removeItem('lp.rpc');
  client = new CoinGeckoClient({ kind: settings.kind, key: settings.key });
  client.onStatus = (m) => { if (m) setStatus(m); };
  setStatus(`Using ${settings.kind === 'none' ? 'keyless GeckoTerminal endpoint' : `CoinGecko ${settings.kind} API`}.`);
});
$('clearCache').addEventListener('click', () => {
  Object.keys(localStorage).filter((k) => k.startsWith('cg:')).forEach((k) => localStorage.removeItem(k));
  $('clearCache').textContent = 'Cache cleared ✓';
});

// assumption table
$('assumptionTable').querySelector('tbody')!.innerHTML = DEX_ASSUMPTIONS.map((a) =>
  `<tr><td>${a.label}<div class="muted small">${a.dexIds.join(', ')}</div></td><td class="num">${(a.swapFee * 100).toFixed(2)} %</td><td class="num">${(a.lpShare * 100).toFixed(0)} %</td><td class="small">${esc(a.note)}</td></tr>`).join('');

window.addEventListener('hashchange', () => { if (location.hash.length > 1 && !selected) loadFromHash(); });
if (location.hash.length > 1) loadFromHash();
