"""Record the v2 demo (≤3 min) of the live app, with captions built from the values on screen.

  python3 scripts/record_v2.py <url> <outdir>

1. warm pass: runs the whole flow once so the app's own localStorage cache holds every CoinGecko response
   (the recording machine shares a rate-limited IP; responses are real, fetched via pwhelpers' disk cache);
2. recording pass: same flow in a fresh context with that storage, recorded at 1280×720.
Writes <outdir>/captions.json (start times + text) and the raw .webm. Burn captions with scripts/burn_captions.py.
"""
import sys, os, json, time, re
sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright
from pwhelpers import attach_api_cache, launch

url, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
STATE = os.path.join(out, 'storage.json')
ORCA = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'
HOLD = float(os.environ.get('HOLD', '1.4'))  # caption hold multiplier (readability)
WATCH = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9'   # a public, funded mainnet address (read-only watch)

def restamp():
    st = json.load(open(STATE)); now = int(time.time() * 1000)
    for o in st.get('origins', []):
        for kv in o.get('localStorage', []):
            if kv['name'].startswith('cg:'):
                v = json.loads(kv['value']); v['at'] = now; kv['value'] = json.dumps(v)
    json.dump(st, open(STATE, 'w'))

def txt(pg, sel):
    try: return pg.inner_text(sel, timeout=5000)
    except Exception: return ''

def flow(pg, cap, scroll_to, rec):
    pg.goto(url, wait_until='networkidle')
    cap('LP dashboards show one APR. Solana LP Planner checks whether the numbers are right, and what can go wrong.', 5)
    pg.click('#q'); pg.keyboard.type('SOL USDC', delay=80)
    pg.click('#searchForm button')
    pg.wait_for_selector('#poolsTable tbody tr', timeout=90000)
    t0 = time.time()
    while time.time() - t0 < 150 and pg.locator('#poolsTable .skel').count(): time.sleep(1)
    cap('Pools across Raydium, Orca and Meteora from the CoinGecko on-chain API; fee tiers decoded from each pool account on Solana', 5)
    if pg.locator('#poolsTable .light.red').count():
        pg.locator('#poolsTable .light.red').first.hover()
        cap('Risk check: a pool whose "SOL" is a different mint reports billions of "TVL"; it is flagged red and never picked', 4.5)
    pg.click(f'#poolsTable tr[data-addr="{ORCA}"]')
    pg.wait_for_selector('#kpis .kpi .v', timeout=120000)
    pg.wait_for_selector('#mcKpis .kpi .v', timeout=120000)
    pg.wait_for_selector('#riskList li .why', timeout=120000)
    time.sleep(1)
    k = [x.strip() for x in txt(pg, '#kpis').split('\n') if x.strip()]
    kv = {k[i].upper(): k[i + 1] for i in range(0, len(k) - 1)}
    cap(f"Backtest: $1,000 full range in Orca SOL/USDC over the last 30 days: fees {kv.get('FEES EARNED','?')}, impermanent loss {kv.get('IMPERMANENT LOSS','?')}, vs HODL {kv.get('LP VS HODL','?')}", 6)
    scroll_to('#assumptionStrip', -330)
    strip = txt(pg, '#assumptionStrip')
    m = re.search(r'is ([\d.]+)× a full-range pool.*?earns ≈ ([\d.,]+ %) APR, not the ([\d.,]+ %)', strip, re.S)
    if m: cap(f'Are the numbers right? Active liquidity read on-chain is {m.group(1)}× concentrated, so a full-range LP earns ~{m.group(2)} APR, not the {m.group(3)} headline', 7)
    else: cap('Every result lists its assumptions: fee source, fee share, no rebalancing, no compounding', 5)
    scroll_to('#rangeCard', -70)
    ro = [x.strip() for x in txt(pg, '#rangeOut').split('\n') if x.strip()]
    win = re.search(r'of (\d+) windows', txt(pg, '#rangeOut'))
    cap(f"Range optimizer (Orca/Raydium CLMM/Meteora DLMM): ±2% to ±200% replayed over {win.group(1) if win else 'all'} rolling 30-day windows", 5.5)
    if len(ro) >= 6: cap(f"Best median width {ro[1]} ({ro[2]}); 10–90% band {ro[4]}. Narrow ranges exit and stop earning. Labelled as an approximation", 6.5)
    scroll_to('#mcCard', -70)
    mc = [x.strip() for x in txt(pg, '#mcKpis').split('\n') if x.strip()]
    if len(mc) >= 8: cap(f"Monte-Carlo: 1,000 seeded price paths from 90-day volatility and correlation. Median {mc[1]}, bad case P5 {mc[4]}, P(losing money) {mc[7]}", 7)
    scroll_to('#graveCard', -70)
    pg.click('#graveBtn')
    cap('Graveyard: rankings show only survivors. Scan up to 60 pools CoinGecko indexes for the same pair…', 3)
    pg.wait_for_selector('#graveOut .grave-head, #graveOut .empty', timeout=240000)
    time.sleep(0.5)
    scroll_to('#graveCard', -70)
    head = txt(pg, '#graveOut .tomb-big').replace('🪦', '').strip()
    cap(f'{head}: drained, ghost, collapsed or impostor pools', 5)
    rows = pg.locator('#graveOut .grave-table tbody tr')
    if rows.count():
        scroll_to('#graveOut .grave-table', -260)
        cells = [c.strip() for c in rows.first.inner_text().split('\t')]
        cells = [c for c in re.split(r'\t|\n', rows.first.inner_text()) if c.strip()]
        try:
            fate = next(c for c in cells if c.strip().upper() in ('COLLAPSED', 'DRAINED', 'GHOST'))
            i = cells.index(fate)
            cap(f"{cells[0].strip()} pool, {fate.lower()}: weekly volume {cells[i+3].strip()} → {cells[i+4].strip()}. $1,000 LP'd at its best week is {cells[i+5].strip()} today (fees excluded)", 7)
        except Exception: pass
    scroll_to('#explainCard', -70)
    cap('Explain this plan: a plain-language verdict written by fixed rules from the numbers, no AI key needed', 5)
    pg.click('#langSeg button[data-lang="fa"]'); time.sleep(0.3)
    cap('…and in Persian (فارسی) for Persian-speaking LPs', 3.5)
    pg.click('#langSeg button[data-lang="en"]')
    pg.evaluate("window.scrollTo({top:0, behavior:'smooth'})"); time.sleep(1)
    pg.click('#walletBtn'); time.sleep(0.6)
    cap('Wallet: Phantom, Solflare or Backpack via Wallet Standard, or watch any address read-only', 4)
    pg.fill('#watchAddr', WATCH); time.sleep(0.4); pg.click('#watchBtn')
    pg.wait_for_selector('#walletPanel table', timeout=60000)
    scroll_to('.wallet-card', -90)
    cap('Watching a public mainnet address: balances read from Solana RPC prefill the deposit and show your pool share', 5)
    scroll_to('#receiptCard', -70)
    pg.click('#clusterSeg button[data-cluster="mainnet-beta"]')
    cap('On-chain plan receipt: the plan\'s numbers written with the SPL Memo program, signed by your wallet, verifiable later', 5)
    pg.click('#simBtn')
    pg.wait_for_selector('#receiptOut b', timeout=60000); time.sleep(0.8)
    sim = txt(pg, '#receiptOut b')
    cap(f'{sim} on mainnet: the Memo program logs the plan; fee 5,000 lamports. Nothing is sent without your signature', 6)
    pg.hover('#signBtn')
    cap('This recording browser has no wallet extension, so we stop at the simulation; with Phantom, "Sign & record" sends it (devnet or mainnet)', 6)
    pg.evaluate("window.scrollTo({top: document.querySelector('.about').getBoundingClientRect().top + window.scrollY - 70, behavior: 'smooth'})"); time.sleep(1.2)
    cap('Formulas and assumptions are in the app and README; 78 unit tests. Data provided by CoinGecko.', 5)

with sync_playwright() as p:
    b = launch(p)
    errs = []
    # warm pass
    ctx = b.new_context(viewport={'width': 1280, 'height': 720}, color_scheme='dark')
    attach_api_cache(ctx, errs)
    pg = ctx.new_page()
    def nocap(t, h): pass
    def scr(sel, off=-70):
        pg.evaluate("([s,o]) => { const el=document.querySelector(s); window.scrollTo({top: el.getBoundingClientRect().top + window.scrollY + o}); }", [sel, off])
    flow(pg, nocap, scr, False)
    ctx.storage_state(path=STATE); ctx.close()
    print('warm done', errs, flush=True)
    restamp()
    # recording pass
    ctx = b.new_context(viewport={'width': 1280, 'height': 720}, color_scheme='dark', storage_state=STATE, record_video_dir=out, record_video_size={'width': 1280, 'height': 720})
    attach_api_cache(ctx, errs)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    caps = []; T0 = [time.time()]
    def cap(text, hold):
        caps.append({'start': round(time.time() - T0[0], 2), 'text': text}); time.sleep(hold * HOLD)
    def scroll_to(sel, off=-70):
        pg.evaluate("([s,o]) => { const el=document.querySelector(s); window.scrollTo({top: el.getBoundingClientRect().top + window.scrollY + o, behavior: 'smooth'}); }", [sel, off]); time.sleep(1.1)
    flow(pg, cap, scroll_to, True)
    total = round(time.time() - T0[0], 2)
    vpath = pg.video.path(); ctx.close()
    json.dump({'captions': caps, 'total': total, 'video': str(vpath)}, open(f'{out}/captions.json', 'w'), indent=1)
    print('video', vpath, total, 'errors:', errs or 'none', flush=True)
    b.close()
