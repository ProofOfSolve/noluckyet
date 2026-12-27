# stand-in for Slipstream and mempool.space: records submissions, serves fixed answers
import json, sys, hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse, parse_qs
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, code, obj):
        b = json.dumps(obj).encode(); self.send_response(code); self.send_header('content-type', 'application/json'); self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_POST(self):
        n = int(self.headers.get('content-length', 0)); body = self.rfile.read(n).decode()
        if self.path == '/api/transactions':
            open('submitted.jsonl', 'a').write(body + '\n'); self.send(200, {"message": "Transaction submitted successfully.", "status": "success"})
        else: self.send(404, {})
    def do_GET(self):
        u = urlparse(self.path)
        if u.path == '/api/rates': self.send(200, {"submit_fee_rate": 2.0, "slipstream_rate": 2.0, "market_rate": 1.0})
        elif u.path == '/api/transactions/status': self.send(200, {"message": "Transaction pending", "transaction": {"txid": parse_qs(u.query)['tx_id'][0], "status": {"confirmed": False}}})
        elif u.path == '/api/v1/fees/recommended': self.send(200, {"fastestFee": 12, "halfHourFee": 8, "hourFee": 5})
        elif u.path.startswith('/api/address/') and u.path.endswith('/utxo'):
            try: self.send(200, json.load(open('utxos.json')))
            except Exception: self.send(200, [])
        elif u.path.startswith('/api/tx/') and u.path.endswith('/status'):
            txid = u.path.split('/')[3]; mined = False
            try:
                for line in open('submitted.jsonl'):
                    h = json.loads(line)['tx_hex']; t = hashlib.sha256(hashlib.sha256(bytes.fromhex(h)).digest()).digest()[::-1].hex()
                    if t == txid: mined = True
            except Exception: pass
            self.send(200, {"confirmed": True, "block_height": 981234} if mined else {"confirmed": False})
        else: self.send(404, {})
HTTPServer(('127.0.0.1', 8791), H).serve_forever()
