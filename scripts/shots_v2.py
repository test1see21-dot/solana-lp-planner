"""README screenshots of the live site (v2). Usage: python3 scripts/shots_v2.py <url> <docs_dir> <storage.json>"""
import sys, os, json, time
sys.path.insert(0, os.path.dirname(__file__))
from playwright.sync_api import sync_playwright
from pwhelpers import attach_api_cache, launch
url, out, state = sys.argv[1], sys.argv[2], sys.argv[3]
ORCA = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'
WATCH = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9'
st = json.load(open(state)); now = int(time.time() * 1000)
for o in st.get('origins', []):
    for kv in o.get('localStorage', []):
        if kv['name'].startswith('cg:'):
            v = json.loads(kv['value']); v['at'] = now; kv['value'] = json.dumps(v)
json.dump(st, open('/tmp/shots-state.json', 'w'))
with sync_playwright() as p:
    b = launch(p); errs = []
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, device_scale_factor=1.25, color_scheme='dark', storage_state='/tmp/shots-state.json')
    attach_api_cache(ctx, errs)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(url, wait_until='networkidle')
    pg.click('.chip[data-q="SOL USDC"]'); pg.wait_for_selector('#poolsTable tbody tr', timeout=90000)
    t0 = time.time()
    while time.time() - t0 < 100 and pg.locator('#poolsTable .skel').count(): time.sleep(1)
    time.sleep(1); pg.locator('#poolsSection').screenshot(path=f'{out}/screenshot-pools.png')
    pg.click(f'#poolsTable tr[data-addr="{ORCA}"]')
    pg.wait_for_selector('#mcKpis .kpi .v', timeout=120000); pg.wait_for_selector('#riskList li .why', timeout=60000); time.sleep(1.5)
    pg.evaluate("window.scrollTo(0, document.querySelector('#planSection').getBoundingClientRect().top + window.scrollY - 78)"); time.sleep(0.6)
    pg.screenshot(path=f'{out}/screenshot-backtest.png')
    pg.locator('.card.risk').screenshot(path=f'{out}/screenshot-risk.png')
    pg.evaluate("document.querySelector('#rangeCard details').open = false")
    pg.locator('#rangeCard').scroll_into_view_if_needed(); time.sleep(0.5)
    g = pg.locator('#rangeCard').bounding_box(); g2 = pg.locator('#mcCard').bounding_box()
    pg.locator('#rangeCard >> xpath=..').screenshot(path=f'{out}/screenshot-range-mc.png')
    pg.click('#graveBtn'); pg.wait_for_selector('#graveOut .grave-head', timeout=240000); time.sleep(0.8)
    pg.locator('#graveCard').screenshot(path=f'{out}/screenshot-graveyard.png')
    pg.evaluate("window.scrollTo(0,0)"); pg.click('#walletBtn'); time.sleep(0.8)
    pg.screenshot(path=f'{out}/screenshot-wallet.png')
    pg.fill('#watchAddr', WATCH); pg.click('#watchBtn'); pg.wait_for_selector('#walletPanel table', timeout=60000)
    pg.click('#clusterSeg button[data-cluster="mainnet-beta"]'); pg.click('#simBtn'); pg.wait_for_selector('#receiptOut b', timeout=60000); time.sleep(0.8)
    pg.locator('#receiptCard >> xpath=..').screenshot(path=f'{out}/screenshot-receipt.png')
    print('shots ok', errs or 'no errors', flush=True)
    b.close()
