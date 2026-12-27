# Stand-in for p71.site's documented API, for the local tests. Reads cleared.txt (one stretch
# number a line, oldest first) on every request and answers newest first, 100 to a page, as p71.site does.
import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse, parse_qs
HERE = sys.argv[1] if len(sys.argv) > 1 else '.'
R0, SB = 1 << 70, 44
def nums():
    try: return [int(l) for l in open(HERE + '/cleared.txt') if l.strip().isdigit()]
    except FileNotFoundError: return []
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, obj, code=200):
        b = json.dumps(obj).encode(); self.send_response(code); self.send_header('content-type', 'application/json'); self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query); L = nums()
        if u.path.endswith('/meta'): return self.send({'collectionName': 'puzzle71', 'clearedCountDecimal': str(len(L))})
        if u.path.endswith('/cleared'):
            page, limit = int(q.get('page', ['1'])[0]), int(q.get('limit', ['100'])[0])
            newest = list(reversed(L))[(page - 1) * limit: page * limit]
            hx = lambda n: format(R0 + (n - 1) * (1 << SB), 'x')
            return self.send([{'rangeNumber': str(n), 'startHex': hx(n), 'endHex': hx(n + 1), 'clearedAt': '20/12/2026 - 12:00'} for n in newest])
        if u.path.endswith('/cleared-download'):
            body = ('\n'.join(str(n) for n in L) + '\n').encode()
            self.send_response(200); self.send_header('content-type', 'text/plain'); self.send_header('content-length', str(len(body))); self.end_headers(); self.wfile.write(body); return
        self.send({'error': 'not found'}, 404)
HTTPServer(('127.0.0.1', 8790), H).serve_forever()
