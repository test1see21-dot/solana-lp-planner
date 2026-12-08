"""Warm the API cache used by the recordings (real responses, fetched with retries).
Usage: python3 scripts/prefetch.py "SOL USDC" [maxseconds]"""
import sys, os, json, hashlib, time
sys.path.insert(0, os.path.dirname(__file__))
from pwhelpers import CACHE_DIR, _fetch
B = 'https://api.geckoterminal.com/api/v2'
q = sys.argv[1]; limit = float(sys.argv[2]) if len(sys.argv) > 2 else 100
t0 = time.time()
def get(url):
    f = os.path.join(CACHE_DIR, hashlib.sha1(url.encode()).hexdigest() + '.json')
    if os.path.exists(f): return json.load(open(f))
    if time.time() - t0 > limit: return None
    body = _fetch(url, tries=4)
    if not body: return None
    open(f, 'wb').write(body)
    open(os.path.join(CACHE_DIR, 'index.tsv'), 'a').write(f"{time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime())}\t{url}\n")
    return json.loads(body)
os.makedirs(CACHE_DIR, exist_ok=True)
from urllib.parse import quote
s = get(f"{B}/search/pools?query={quote(q)}&network=solana&include=base_token,quote_token,dex&page=1")
inc = {(i['type'], i['id']): i for i in s.get('included', [])}
words = q.upper().split()
rows = []
for p in s['data']:
    a = p['attributes']; dex = p['relationships']['dex']['data']['id']
    bt = inc.get(('token', p['relationships']['base_token']['data']['id']), {}).get('attributes', {})
    qt = inc.get(('token', p['relationships']['quote_token']['data']['id']), {}).get('attributes', {})
    syms = [bt.get('symbol', '').upper(), qt.get('symbol', '').upper()]
    if not any(dex == x or dex.startswith(x + '-') for x in ('raydium', 'orca', 'meteora')): continue
    if not float(a.get('reserve_in_usd') or 0) > 0: continue
    rows.append((float(a['reserve_in_usd']), a['address'], dex, syms, all(w in syms for w in words[:2])))
strict = [r for r in rows if r[4]]
rows = sorted(strict or rows, reverse=True)[:10]
urls = [f"{B}/networks/solana/pools/{r[1]}/ohlcv/day?aggregate=1&limit=100&currency=usd&token=base" for r in rows]
for r in rows[:3]:
    urls += [f"{B}/networks/solana/pools/{r[1]}/ohlcv/day?aggregate=1&limit=100&currency=usd&token=quote",
             f"{B}/networks/solana/pools/{r[1]}/ohlcv/hour?aggregate=1&limit=200&currency=usd&token=base",
             f"{B}/networks/solana/pools/{r[1]}/ohlcv/hour?aggregate=1&limit=200&currency=usd&token=quote",
             f"{B}/networks/solana/pools/{r[1]}?include=base_token,quote_token,dex"]
missing = 0
for u in urls:
    if get(u) is None: missing += 1
print('pools', [(r[1][:6], r[2], round(r[0])) for r in rows]); print('missing', missing, 'of', len(urls))
