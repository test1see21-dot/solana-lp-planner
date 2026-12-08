"""Headless end-to-end check. Usage: python3 scripts/e2e_check.py <dist_dir|url> <out_prefix> [phase]
phase 'pools' = search + table only; 'all' (default) = also plan, backtest and risk."""
import sys, time, os
sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright
from pwhelpers import serve, attach_api_cache, launch
target, out = sys.argv[1], sys.argv[2]
phase = sys.argv[3] if len(sys.argv) > 3 else 'all'
url = target if target.startswith('http') else serve(target)[1]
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
    pg.wait_for_selector('#poolsTable tbody tr', timeout=60000)
    t0 = time.time()
    while time.time() - t0 < 80:
        if pg.locator('#poolsTable .pending').count() == 0: break
        time.sleep(2)
    print('rows', pg.locator('#poolsTable tbody tr').count(), 'pending', pg.locator('#poolsTable .pending').count(), 'status:', pg.inner_text('#status'))
    print(pg.inner_text('#poolsTable'))
    pg.screenshot(path=out + '-pools.png')
    if phase == 'all':
        pg.locator('#poolsTable tbody tr[data-addr^="Czfq"]').click()
        pg.wait_for_selector('.kpi', timeout=60000)
        pg.wait_for_selector('#riskList li .why', timeout=60000)
        time.sleep(1.5)
        print('window:', pg.inner_text('#btWindow'))
        print(pg.inner_text('#kpis'))
        print(pg.inner_text('#riskList'))
        print(pg.inner_text('#sizing'))
        print(pg.inner_text('#assumptionStrip'))
        pg.screenshot(path=out + '-plan.png', full_page=True)
    print('ERRORS:', errs or 'none')
    b.close()
