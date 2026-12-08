"""Playwright helpers for screenshots / video / e2e checks.

The sandbox that produced the README screenshots and demo video shares one outbound IP with many
other users, so the keyless GeckoTerminal endpoint often answers HTTP 429. To keep recordings
reproducible, `attach_api_cache` fetches every CoinGecko on-chain API response for real (with retries)
and stores it on disk; later runs replay the stored real responses. Set LIVE=1 to bypass the cache.
"""
import hashlib, os, time, json, threading, functools, http.server, socketserver, urllib.request, urllib.error

CACHE_DIR = os.environ.get('API_CACHE', '/tmp/lp-api-cache')

def serve(directory):
    class Q(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    srv = socketserver.TCPServer(('127.0.0.1', 0), functools.partial(Q, directory=directory))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_address[1]}/'

def _fetch(url, tries=8):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'accept': 'application/json', 'user-agent': 'solana-lp-planner/1.0'}), timeout=20) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500: return None
        except Exception:
            pass
        time.sleep(2.5 + i)
    return None

def attach_api_cache(ctx, log=None):
    if os.environ.get('LIVE'): return
    os.makedirs(CACHE_DIR, exist_ok=True)
    def handler(route, request):
        url = request.url
        f = os.path.join(CACHE_DIR, hashlib.sha1(url.encode()).hexdigest() + '.json')
        body = None
        if os.path.exists(f):
            body = open(f, 'rb').read()
        else:
            body = _fetch(url)
            if body:
                open(f, 'wb').write(body)
                with open(os.path.join(CACHE_DIR, 'index.tsv'), 'a') as ix:
                    ix.write(f"{time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime())}\t{url}\n")
        if body is None:
            if log is not None: log.append('cache-miss ' + url)
            return route.continue_()
        route.fulfill(status=200, body=body, headers={'content-type': 'application/json', 'access-control-allow-origin': '*'})
    ctx.route('https://api.geckoterminal.com/**', handler)

def launch(p, **kw):
    """Launch Chromium through the sandbox's outbound proxy when one is configured."""
    import urllib.parse
    px = os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy')
    if px:
        u = urllib.parse.urlparse(px)
        kw['proxy'] = {'server': f'{u.scheme}://{u.hostname}:{u.port}', 'username': urllib.parse.unquote(u.username or ''), 'password': urllib.parse.unquote(u.password or ''), 'bypass': '127.0.0.1,localhost'}
    return p.chromium.launch(**kw)
