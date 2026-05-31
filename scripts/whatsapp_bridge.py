#!/usr/bin/env python3
"""WhatsApp Bridge — WuzAPI webhook → Abu WS → auto-reply"""
import sys, os, json, time, struct, hashlib, base64, socket, select, logging, threading
from http.server import HTTPServer, BaseHTTPRequestHandler

sys.path.insert(0, os.path.expanduser('~/Documents/workbuddy/20260414091025/wuzapi-cli'))

logging.basicConfig(level=logging.INFO, format='%(asctime)s [WA] %(message)s', datefmt='%H:%M:%S')
log = logging.getLogger(__name__)

# ── WebSocket client (same as telegram_bridge) ──
class WsClient:
    def __init__(self, url):
        from urllib.parse import urlparse
        p = urlparse(url)
        self.host, self.port, self.path = p.hostname or '127.0.0.1', p.port or 80, p.path or '/'
        self.sock, self._buf, self._running = None, b'', False

    def connect(self):
        try: self.sock = socket.create_connection((self.host, self.port), timeout=10)
        except OSError as e: log.error(f'WS: {e}'); return False
        key = base64.b64encode(hashlib.sha1(str(time.time()).encode()).digest()).decode()
        req = f'GET {self.path} HTTP/1.1\r\nHost: {self.host}:{self.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n'
        self.sock.sendall(req.encode())
        resp = b''; 
        while b'\r\n\r\n' not in resp:
            c = self.sock.recv(4096)
            if not c: return False
            resp += c
        if b'101' not in resp: log.error(f'WS handshake failed'); return False
        self._running = True; log.info(f'WS connected'); return True

    def send(self, msg):
        if not self.sock: return
        import os as _os
        f = bytearray([0x81]); d = msg.encode('utf-8'); n = len(d)
        if n < 126: f.append(0x80|n)
        elif n < 65536: f.append(0x80|126); f.extend(struct.pack('>H', n))
        else: f.append(0x80|127); f.extend(struct.pack('>Q', n))
        m = _os.urandom(4); f.extend(m); f.extend(bytes(b^m[i%4] for i,b in enumerate(d)))
        try: self.sock.sendall(bytes(f))
        except OSError: self._running = False

    def recv(self, timeout=0.1):
        if not self.sock or not self._running: return None
        try:
            r,_,_ = select.select([self.sock], [], [], timeout)
            if not r: return None
            d = self.sock.recv(65536)
            if not d: self._running = False; return None
            self._buf += d
        except OSError: self._running = False; return None
        return self._parse()

    def _parse(self):
        buf = self._buf
        if len(buf) < 2: return None
        op, masked, length = buf[0]&0xF, buf[1]&0x80, buf[1]&0x7F; off = 2
        if length == 126:
            if len(buf) < 4: return None
            length = struct.unpack('>H', buf[2:4])[0]; off = 4
        elif length == 127:
            if len(buf) < 10: return None
            length = struct.unpack('>Q', buf[2:10])[0]; off = 10
        if masked:
            if len(buf) < off+4: return None
            mask = buf[off:off+4]; off += 4
        if len(buf) < off+length: return None
        payload = buf[off:off+length]
        if masked: payload = bytes(b^mask[i%4] for i,b in enumerate(payload))
        self._buf = buf[off+length:]
        if op == 0x01: return payload.decode('utf-8', errors='replace')
        elif op == 0x08: self._running = False; return None
        elif op == 0x09: self._send(0x0A, payload); return None
        return None

    def _send(self, op, data):
        if not self.sock: return
        f = bytearray([0x80|op]); n = len(data)
        if n < 126: f.append(n)
        elif n < 65536: f.append(126); f.extend(struct.pack('>H', n))
        else: f.append(127); f.extend(struct.pack('>Q', n))
        f.extend(data)
        try: self.sock.sendall(bytes(f))
        except OSError: self._running = False

    def alive(self): return self._running and self.sock is not None
    def close(self):
        self._running = False
        if self.sock:
            try: self._send(0x08, b''); self.sock.close()
            except: pass

# ── Webhook handler ──
ws: WsClient = None
wuzapi_client = None

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        log.info(f'HTTP POST {self.path} from {self.client_address}')
        if self.path != '/webhook':
            self.send_error(404); return
        length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(length)
        self.send_response(200); self.end_headers()
        # WuzAPI sends as URL-encoded form data: instanceName=...&jsonData=...&userID=...
        from urllib.parse import parse_qs
        params = parse_qs(body.decode('utf-8'))
        json_data = params.get('jsonData', [None])[0]
        if not json_data: return
        try: inner = json.loads(json_data)
        except: return
        if inner.get('type') != 'Message': return
        msg = inner.get('event', {}).get('Message', {})
        if not msg: return
        info = inner.get('event', {}).get('Info', {})
        text = ''
        if 'conversation' in msg:
            text = msg['conversation']
        elif 'extendedTextMessage' in msg:
            text = msg['extendedTextMessage'].get('text', '')
        elif 'imageMessage' in msg:
            text = msg['imageMessage'].get('caption', '[Image]')
        elif 'videoMessage' in msg:
            text = msg['videoMessage'].get('caption', '[Video]')
        elif 'protocolMessage' in msg:
            pass  # skip history sync
        else:
            return
        phone = info.get('Chat', '').split('@')[0]
        if info.get('IsFromMe'):
            phone = (info.get('RecipientAlt') or info.get('Chat', '')).split('@')[0]
        if not text or not phone: return
        log.info(f'← WA {phone}: {text[:80]}')
        if ws and ws.alive():
            ws.send(text)
            deadline = time.time() + 120
            while time.time() < deadline:
                reply = ws.recv(timeout=1.0)
                if reply:
                    log.info(f'→ WA {phone}: {reply[:80]}')
                    threading.Thread(target=self._send_wa, args=(phone, reply), daemon=True).start()
                    break
            else:
                log.warning(f'No reply for: {text[:50]}')

    def _send_wa(self, phone, text):
        try:
            from api import WuzAPIClient; from config import load_config
            cfg = load_config()
            client = WuzAPIClient(cfg['base_url'], token=cfg['users'].get(cfg['active_user'], ''))
            client.send_text(phone, text)
        except Exception as e:
            log.error(f'Send error: {e}')

    def log_message(self, *args): pass


def main():
    global ws
    parser = __import__('argparse').ArgumentParser()
    parser.add_argument('--port', type=int, default=18082)
    parser.add_argument('--abu-ws', default='ws://127.0.0.1:18081')
    args = parser.parse_args()

    ws = WsClient(args.abu_ws)
    if not ws.connect():
        log.error('Abu WS not available'); sys.exit(1)

    log.info(f'Listening on port {args.port}')
    HTTPServer(('127.0.0.1', args.port), Handler).serve_forever()

if __name__ == '__main__':
    main()
