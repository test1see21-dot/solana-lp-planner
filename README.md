# Solana LP Planner

**Pick the right Raydium / Orca / Meteora pool for a token pair, size your position, and see fees vs impermanent loss — with the risk visible.**

🔗 **Live demo:** https://test1see21-dot.github.io/solana-lp-planner/
📦 **Source:** https://github.com/test1see21-dot/solana-lp-planner

Built for the **Long Tail** hackathon (CoinGecko API × Superteam), *Trading & Financial Markets* track. Built from 1 Dec 2026.

![Pool comparison for SOL/USDC](docs/screenshot-pools.png)

---

## What it does

1. **Find pools** — search a pair (`SOL USDC`) or paste a token / pool mint. Lists the top pools by TVL across Raydium (AMM v4, CPMM, CLMM), Orca Whirlpools and Meteora (DLMM, DAMM).
2. **Compare** — per pool: TVL, 24 h and 7 d volume, **real fee tier** (decoded from the pool account on Solana mainnet when possible), and fee APR on 24 h and 7 d volume. A "top pick" badge marks the highest 7 d fee APR among the lowest-risk pools.
3. **Backtest** — for your deposit and a 7 / 30 / 90-day window, simulates a full-range constant-product LP from the pool's OHLCV: fee income vs impermanent loss vs HODL, net result, max drawdown, chart over time. Optional **concentrated-range estimate**, clearly labelled as an approximation.
4. **Risk panel** — traffic lights with the reasoning shown: token identity (symbol impersonation), TVL depth, your size vs pool, TVL vs token FDV, volume/TVL level and stability, volatility vs fee yield (σ²/8 IL drag), pool age, and token security (mint/freeze authority read on-chain + GeckoTerminal trust score).
5. **Sizing** — how big before you dilute the pool (< 1 % of TVL), expected fees per month vs expected IL drag per month.
6. **Wallet** — connect Phantom / Solflare (Wallet Standard) or watch any address read-only; reads SOL + SPL/Token-2022 balances from mainnet, prefills the deposit (balanced max without a swap, or total), and shows your planned pool share and your cut of the last 24 h fees. "Open pool on DEX" deep links and a shareable plan link.

![Backtest, risk panel and sizing](docs/screenshot-backtest.png)

## Run it locally

Requirements: Node.js 20+.

```bash
git clone https://github.com/test1see21-dot/solana-lp-planner.git
cd solana-lp-planner
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests for IL / fee / APR / backtest / on-chain decoders
npm run build      # static site in dist/ (deployable anywhere, e.g. GitHub Pages)
```

No API key is needed: the browser app uses CoinGecko's keyless on-chain endpoint (GeckoTerminal API). Optionally paste a CoinGecko **Demo** or **Pro** key in ⚙ Settings (stored only in your browser's localStorage) for higher rate limits, and set your own Solana RPC URL there.

### CLI (Node) with a CoinGecko Pro key

```bash
cp .env.example .env            # fill in COINGECKO_API_KEY (Pro) or COINGECKO_DEMO_API_KEY — never commit it
export $(grep -v '^#' .env | xargs)
npm run cli -- "SOL USDC" --deposit 1000 --days 30
```

The CLI uses the same library code as the web app: it lists pools with on-chain fee tiers, then backtests the deepest pool that has no red flag.

`.env.example`:

```
COINGECKO_API_KEY=
COINGECKO_DEMO_API_KEY=
SOLANA_RPC_URL=
```

## How CoinGecko API is used

All market data comes from the **CoinGecko on-chain API** (network id `solana`). The same paths work on three bases:

| Mode | Base URL | Auth |
|---|---|---|
| Keyless (default in the browser) | `https://api.geckoterminal.com/api/v2` | none |
| CoinGecko Demo | `https://api.coingecko.com/api/v3/onchain` | `x-cg-demo-api-key` |
| CoinGecko Pro | `https://pro-api.coingecko.com/api/v3/onchain` | `x-cg-pro-api-key` |

Endpoints:

| Endpoint | Used for |
|---|---|
| `GET /search/pools?query={pair}&network=solana&include=base_token,quote_token,dex` | find pools for a pair |
| `GET /networks/solana/tokens/{token}/pools?include=…` | all pools of a token (when a mint is pasted) |
| `GET /networks/solana/pools/{pool}?include=…` | a single pool (pool address search, shared plan links): TVL (`reserve_in_usd`), volume, prices, FDV, `pool_created_at`, `pool_fee_percentage` |
| `GET /networks/solana/pools/{pool}/ohlcv/day?aggregate=1&limit=100&currency=usd&token=base` | 7 d volume, 30 / 90-day backtests, volatility |
| `GET /networks/solana/pools/{pool}/ohlcv/day?…&token=quote` | quote-token USD prices → exact pair price ratio for IL |
| `GET /networks/solana/pools/{pool}/ohlcv/hour?aggregate=1&limit=200&currency=usd&token=base|quote` | 7-day backtest on hourly candles |
| `GET /networks/solana/tokens/{token}/info` | GeckoTerminal trust score (`gt_score`) for the risk panel |

Rate limits are handled with a single serial request queue (≈ 2 s spacing on the keyless endpoint), a response cache (memory + localStorage, 2–60 min TTL depending on the endpoint) and exponential back-off on HTTP 429 / 5xx, with a visible status message. Only candles that have fully closed are used.

Attribution ("Data provided by CoinGecko", "On-chain data provided by GeckoTerminal", "Powered by CoinGecko API", with links) is shown next to every data block, per the [CoinGecko attribution guide](https://brand.coingecko.com/resources/attribution-guide).

## How Solana is used

- **Wallet Standard connection** (`@wallet-standard/app`, with fallback to `window.phantom.solana` / `window.solflare`): Phantom, Solflare, Backpack… Read-only — only the public key is requested; the app never asks for a signature.
- **Balances from mainnet RPC**: `getBalance` + one `getMultipleAccounts` call on the wallet's associated token accounts for the pool's two mints (classic SPL and Token-2022). ATA addresses are derived locally (PDA: sha256 + ed25519 off-curve check) because public RPCs block the heavy `getTokenAccountsByOwner` scan. Native SOL counts towards wSOL, minus a 0.05 SOL reserve for fees/rent.
- **Fee tiers decoded on-chain** (one batched `getMultipleAccounts` for all listed pools + one for Raydium config accounts):

  | Program | Account / field | Decoding |
  |---|---|---|
  | Orca Whirlpool `whirLbMi…` | Whirlpool: `fee_rate` u16 @45, `protocol_fee_rate` u16 @47 | fee = fee_rate / 1e6; LP share = 1 − protocol / 1e4 |
  | Raydium CLMM `CAMMCzo5…` | PoolState `amm_config` @9 → AmmConfig: `protocol_fee_rate` u32 @43, `trade_fee_rate` u32 @47, `fund_fee_rate` u32 @53 | all / 1e6 |
  | Raydium CPMM `CPMMoo8L…` | PoolState `amm_config` @8 → AmmConfig: `trade_fee_rate` u64 @12, `protocol_fee_rate` @20, `fund_fee_rate` @28 | all / 1e6 |
  | Meteora DLMM `LBUZKhRx…` | LbPair: `base_factor` u16 @8, `protocol_share` u16 @32, `base_fee_power_factor` u8 @34, `bin_step` u16 @80 | base fee = base_factor × bin_step × 10 × 10^power / 1e9 |
  | Raydium AMM v4 `675kPX9M…` | program detected | fixed 0.25 %, 0.22 % to LPs |

  Unit tests decode real mainnet account bytes of the SOL/USDC pools (Orca 0.04 %, Raydium CLMM 0.04 %, Meteora DLMM 0.04 %). The Raydium CPMM decoder follows the program's published account layout but has not yet been checked against a live pool in the tests.
- **Token security**: `getAccountInfo` (jsonParsed) on both mints → active mint / freeze authority flags (well-known assets such as USDC are not flagged).
- **Deep links** to add liquidity on Raydium / Orca / Meteora, plus a **shareable plan link** (`#pool=…&d=…&days=…`) that re-opens the same plan.

Default RPC: `https://solana-rpc.publicnode.com` (the official `api.mainnet-beta.solana.com` answers 403 to browser origins). Any RPC can be set in ⚙ Settings.

## Formulas & assumptions (shown next to every result in the app)

| Quantity | Formula |
|---|---|
| Fee APR | volume × swap fee × LP share ÷ TVL × 365 ÷ window days (average-LP estimate) |
| Pool share | deposit ÷ (TVL + deposit), held constant |
| Fees per candle | candle volume (USD) × LP fee rate × pool share — not compounded |
| LP value (full range, x·y=k) | deposit × √(p<sub>B,t</sub>·p<sub>Q,t</sub> ÷ p<sub>B,0</sub>·p<sub>Q,0</sub>) |
| HODL value | deposit × ½ (p<sub>B,t</sub>/p<sub>B,0</sub> + p<sub>Q,t</sub>/p<sub>Q,0</sub>) |
| Impermanent loss | 2√r ÷ (1 + r) − 1, r = (p<sub>B,t</sub>/p<sub>B,0</sub>) ÷ (p<sub>Q,t</sub>/p<sub>Q,0</sub>) |
| Max drawdown | worst peak-to-trough fall of LP value + fees |
| Volatility | stdev of daily log returns of the pair price × √365 |
| Expected IL drag | σ² / 8 per year (second-order approximation) |
| Concentrated estimate (optional) | range [P₀/m, P₀·m], exact CLMM value, fees × 1/(1 − 1/√m) while in range, 0 outside — **an upper bound** |

Assumptions: entry at the close of the first candle, 50/50 by value; no rebalancing; fee share constant (other LPs don't join or leave); fees counted in USD when earned; swap fees, priority fees and rent ignored; Meteora's dynamic (volatility) fee is not modelled, so DLMM fees are a lower bound. In concentrated-liquidity pools the "average-LP" fee APR is what an average LP in that pool earned, not what a full-range position would earn. When a fee tier cannot be read on-chain or from the API, the app uses the per-DEX assumption table (visible under the pool list) and labels the fee **assumed**; you can override the fee and LP share for any pool.

The math lives in `src/lib/math.ts` and is checked by `src/lib/math.test.ts` (textbook IL values, an explicit x·y=k reserve simulation, closed-form backtest cases, edge cases, real on-chain decoder fixtures). The 30-day SOL/USDC Orca backtest shown in the screenshots was also recomputed independently in Python from the same OHLCV and matched to the cent.

![Risk panel](docs/screenshot-risk.png)

![Wallet connection](docs/screenshot-wallet.png)

Screenshots were taken with headless Chromium (Playwright, `scripts/record_demo.py`) on the live GitHub Pages site. Because the machine that took them shares a rate-limited IP, the CoinGecko responses were fetched once and replayed from a local cache during the capture (see `scripts/pwhelpers.py`); all values are real API data from 8 Dec 2026.

## Project layout

```
index.html, src/main.ts, src/style.css   UI (vanilla TypeScript + Vite, Chart.js)
src/lib/coingecko.ts                     CoinGecko on-chain API client (queue, cache, back-off, normalisation)
src/lib/math.ts                          IL, APR, CPMM/CLMM value, backtest, statistics
src/lib/fees.ts                          fee resolution, assumption table, on-chain decoders
src/lib/solana.ts                        JSON-RPC, PDA/ATA derivation, balances, mint authorities
src/lib/risk.ts                          risk checks and traffic lights
src/wallet.ts                            Wallet Standard / injected-provider connection
scripts/lp-cli.ts                        CLI (supports CoinGecko Pro / Demo keys)
scripts/*.py                             Playwright helpers used to take the screenshots
.github/workflows/deploy.yml             test + build + deploy to GitHub Pages
```

## Limitations

- Keyless CoinGecko access is rate-limited (~30 requests/min per IP); loading 7-day data for 10 pools takes ~20 s on first load and is cached afterwards. A Demo/Pro key removes most of the wait.
- When the keyless endpoint rate-limits, GeckoTerminal's HTTP 429 response carries no CORS header, so the browser console shows a CORS error for that request; the app retries with back-off and the data fills in (cached afterwards).
- Wallet balances cover SOL and the associated token accounts of the pool's two mints (the standard account wallets use), not every token account.
- Historical TVL is not available per day, so the fee share uses today's TVL for the whole window.
- Not financial advice. Past fees and price moves do not predict future returns.

## License

MIT — see `LICENSE`. Data © CoinGecko / GeckoTerminal, used under their API terms with attribution.
