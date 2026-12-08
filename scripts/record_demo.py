"""Scripted walkthrough of the live app with Playwright: screenshots and a screen recording.

  python3 scripts/record_demo.py warm   <url>          # load everything once, save browser storage (app cache)
  python3 scripts/record_demo.py shots  <url> <outdir> # README screenshots
  python3 scripts/record_demo.py video  <url> <outdir> # webm + captions.json (burned in with ffmpeg afterwards)

All numbers on screen come from real CoinGecko on-chain API responses and Solana mainnet RPC. The warm step
exists only because the recording sandbox shares a rate-limited IP; it fills the app's own response cache.
"""
import sys, os, json, time
sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright
from pwhelpers import attach_api_cache, launch

mode, url = sys.argv[1], sys.argv[2]
out = sys.argv[3] if len(sys.argv) > 3 else '/tmp'
STATE = '/tmp/lp-storage.json'
ORCA = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'

def fresh_state():
    """Re-stamp cached entries so the app treats its cache as fresh."""
    if not os.path.exists(STATE): return None
    st = json.load(open(STATE))
    now = int(time.time() * 1000)
    for o in st.get('origins', []):
        for kv in o.get('localStorage', []):
            if kv['name'].startswith('cg:'):
                v = json.loads(kv['value']); v['at'] = now; kv['value'] = json.dumps(v)
    json.dump(st, open(STATE, 'w'))
    return STATE

def wait_pools(pg, limit=95):
    pg.wait_for_selector('#poolsTable tbody tr', timeout=60000)
    t0 = time.time()
    while time.time() - t0 < limit and pg.locator('#poolsTable .pending').count():
        time.sleep(1)

def wait_plan(pg):
    pg.wait_for_selector('.kpi', timeout=60000)
    pg.wait_for_selector('#riskList li .why', timeout=60000)

with sync_playwright() as p:
    b = launch(p)
    errs = []
    if mode == 'warm':
        ctx = b.new_context(viewport={'width': 1440, 'height': 900}, color_scheme='dark', storage_state=fresh_state())
        attach_api_cache(ctx, errs)
        pg = ctx.new_page()
        pg.goto(url, wait_until='networkidle')
        pg.click('.chip[data-q="SOL USDC"]'); wait_pools(pg)
        pg.click(f'#poolsTable tr[data-addr="{ORCA}"]'); wait_plan(pg)
        pg.click('#period button[data-days="7"]'); time.sleep(1); pg.wait_for_function("!document.querySelector('#runBtn').disabled", timeout=60000)
        pg.click('#period button[data-days="90"]'); time.sleep(1); pg.wait_for_function("!document.querySelector('#runBtn').disabled", timeout=60000)
        ctx.storage_state(path=STATE)
        print('warm ok; pending cells:', pg.locator('#poolsTable .pending').count(), 'errors:', errs or 'none')

    elif mode == 'shots':
        os.makedirs(out, exist_ok=True)
        ctx = b.new_context(viewport={'width': 1440, 'height': 900}, device_scale_factor=1.5, color_scheme='dark', storage_state=fresh_state())
        attach_api_cache(ctx, errs)
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(url, wait_until='networkidle')
        pg.click('.chip[data-q="SOL USDC"]'); wait_pools(pg); time.sleep(1)
        pg.evaluate("window.scrollTo(0,0)")
        pg.locator('#poolsSection').screenshot(path=f'{out}/screenshot-pools.png')
        pg.click(f'#poolsTable tr[data-addr="{ORCA}"]'); wait_plan(pg); time.sleep(1.5)
        pg.evaluate("window.scrollTo(0, document.querySelector('#planSection').getBoundingClientRect().top + window.scrollY - 78)"); time.sleep(0.5)
        pg.screenshot(path=f'{out}/screenshot-backtest.png', clip={'x': 0, 'y': 0, 'width': 1440, 'height': 900})
        pg.locator('.card.risk').screenshot(path=f'{out}/screenshot-risk.png')
        pg.evaluate("window.scrollTo(0,0)")
        pg.click('#walletBtn'); time.sleep(0.8)
        pg.screenshot(path=f'{out}/screenshot-wallet.png')
        print('shots ok; errors:', errs or 'none')

    elif mode == 'video':
        os.makedirs(out, exist_ok=True)
        W, H = 1280, 720
        ctx = b.new_context(viewport={'width': W, 'height': H}, color_scheme='dark', storage_state=fresh_state(),
                            record_video_dir=out, record_video_size={'width': W, 'height': H})
        attach_api_cache(ctx, errs)
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: errs.append(str(e)))
        t0 = time.time()
        caps = []
        def cap(text, hold):
            caps.append({'start': round(time.time() - t0, 2), 'text': text})
            time.sleep(hold)
        def scroll_to(sel, offset=-70):
            pg.evaluate("([s,o]) => { const el=document.querySelector(s); window.scrollTo({top: el.getBoundingClientRect().top + window.scrollY + o, behavior: 'smooth'}); }", [sel, offset])
            time.sleep(1.2)
        pg.goto(url, wait_until='networkidle')
        cap('Solana LP Planner: which Raydium / Orca / Meteora pool to enter, and how big', 3)
        pg.click('#q'); pg.keyboard.type('SOL USDC', delay=90)
        cap('Search a pair. Pools come from the CoinGecko on-chain API (network: solana)', 1.2)
        pg.click('#searchForm button'); wait_pools(pg, 40)
        cap('Top pools by TVL: real fee tiers decoded on-chain, 24h and 7d volume, fee APR', 4.5)
        pg.hover('#poolsTable tbody tr:first-child')
        cap('Risk check: this "SOL / USDC" pool uses a fake SOL token, so its $1.6B TVL is flagged red', 4.5)
        pg.hover('#poolsTable .badge.best')
        cap('"Top pick" = highest 7-day fee APR among pools with no red flags', 3)
        pg.click(f'#poolsTable tr[data-addr="{ORCA}"]'); wait_plan(pg)
        time.sleep(1)
        cap('30-day backtest of $1,000 in Orca SOL/USDC: fees vs impermanent loss vs HODL', 4.5)
        scroll_to('#valueChart', -160)
        cap('Net value (LP + fees) vs HODL over time, plus cumulative fees vs IL in dollars', 4.5)
        scroll_to('#assumptionStrip', -300)
        cap('Every result shows its assumptions: fee source, full range, no rebalancing, no compounding', 4)
        scroll_to('#planSection', -10)
        pg.fill('#deposit', '25000'); time.sleep(0.4)
        cap('Change the deposit: pool share, sizing guide and backtest update', 3)
        pg.wait_for_function("!document.querySelector('#runBtn').disabled", timeout=30000)
        scroll_to('#sizing', -420)
        cap('Sizing: stay under 1% of the pool; expected fees per month vs expected IL drag (sigma^2/8)', 4.5)
        scroll_to('.card.risk', -80)
        cap('Risk panel: traffic lights with the reasoning visible (TVL, size, FDV, turnover, volatility, age)', 5)
        pg.mouse.wheel(0, 320); time.sleep(1)
        cap('Token security: mint and freeze authority read from Solana mainnet', 3)
        scroll_to('#planSection', -10)
        pg.check('#concToggle'); pg.wait_for_function("!document.querySelector('#runBtn').disabled", timeout=30000); time.sleep(0.8)
        cap('Optional concentrated-range estimate (+/-10%), clearly labelled as an approximation', 4.5)
        pg.uncheck('#concToggle'); time.sleep(0.3)
        pg.click('#period button[data-days="7"]'); pg.wait_for_function("!document.querySelector('#runBtn').disabled", timeout=30000); time.sleep(0.8)
        cap('7-day window uses hourly candles; 90 days uses daily candles', 3)
        pg.click('#period button[data-days="90"]'); pg.wait_for_function("!document.querySelector('#runBtn').disabled", timeout=30000); time.sleep(0.8)
        cap('90-day backtest', 3)
        pg.evaluate("window.scrollTo({top:0, behavior:'smooth'})"); time.sleep(1)
        pg.click('#walletBtn'); time.sleep(0.6)
        cap('Connect Phantom or Solflare (Wallet Standard, read-only) or watch any address', 4.5)
        cap('Balances are read from Solana mainnet to prefill the deposit and show your pool share', 3)
        pg.keyboard.press('Escape'); time.sleep(0.5)
        scroll_to('#planSection', -10)
        pg.hover('#dexLink')
        cap('Open the pool on the DEX, or copy a shareable plan link', 3)
        pg.evaluate("window.scrollTo({top: document.body.scrollHeight, behavior: 'smooth'})"); time.sleep(1.2)
        cap('Formulas are listed in the app and unit-tested. Data provided by CoinGecko.', 4)
        total = round(time.time() - t0, 2)
        vpath = pg.video.path()
        ctx.close()
        json.dump({'captions': caps, 'total': total, 'video': str(vpath)}, open(f'{out}/captions.json', 'w'), indent=1)
        print('video', vpath, total, 'errors:', errs or 'none')
    b.close()
