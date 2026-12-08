"""Headless check of the v2 features. Usage: python3 scripts/e2e_v2.py <dist_dir|url> <out_prefix>"""
import sys, time, os
sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright
from pwhelpers import serve, attach_api_cache, launch
target, out = sys.argv[1], sys.argv[2]
url = target if target.startswith('http') else serve(target)[1]
ORCA = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'
WATCH = os.environ.get('WATCH', '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9')
with sync_playwright() as p:
    b = launch(p)
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, color_scheme='dark')
    errs = []
    attach_api_cache(ctx, errs)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    pg.on('console', lambda m: errs.append(f'console.{m.type}: {m.text}') if m.type in ('error', 'warning') else None)
    pg.goto(url, wait_until='networkidle')
    pg.click('.chip[data-q="SOL USDC"]')
    pg.wait_for_selector('#poolsTable tbody tr', timeout=90000)
    t0 = time.time()
    while time.time() - t0 < 120 and pg.locator('#poolsTable .skel').count(): time.sleep(2)
    print('rows', pg.locator('#poolsTable tbody tr').count())
    # keyboard selection
    pg.focus(f'#poolsTable tr[data-addr="{ORCA}"]'); pg.keyboard.press('Enter')
    pg.wait_for_selector('#kpis .kpi .v', timeout=90000)
    pg.wait_for_selector('#mcKpis .kpi', timeout=120000)
    pg.wait_for_selector('#rangeOut .kpi', timeout=60000)
    print('BT', pg.inner_text('#kpis').replace('\n', ' | '))
    print('RANGE', pg.inner_text('#rangeOut').replace('\n', ' | '))
    print('MC', pg.inner_text('#mcKpis').replace('\n', ' | '))
    print('EXPLAIN', pg.inner_text('#explainOut'))
    pg.click('#langSeg button[data-lang="fa"]'); time.sleep(0.3)
    print('FA', pg.inner_text('#explainOut')[:300])
    pg.click('#langSeg button[data-lang="en"]')
    pg.click('#graveBtn')
    pg.wait_for_selector('#graveOut .grave-head, #graveOut .empty', timeout=300000)
    print('GRAVE', pg.inner_text('#graveOut')[:1500])
    # watch wallet + simulate receipt on mainnet
    pg.click('#walletBtn'); pg.fill('#watchAddr', WATCH); pg.click('#watchBtn')
    time.sleep(3)
    pg.click('#clusterSeg button[data-cluster="mainnet-beta"]')
    print('MEMO', pg.inner_text('#memoPreview'))
    pg.click('#simBtn')
    pg.wait_for_selector('#receiptOut b', timeout=60000)
    print('SIM', pg.inner_text('#receiptOut')[:800])
    print('signBtn disabled:', pg.is_disabled('#signBtn'))
    pg.screenshot(path=out + '-full.png', full_page=True)
    print('ERRORS:', errs or 'none')
    b.close()
