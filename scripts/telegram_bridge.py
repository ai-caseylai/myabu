#!/usr/bin/env python3
"""
Telegram Bridge — connects Telegram Bot API to Abu's WebSocket server.

Flow:
  Telegram → long-poll getUpdates → here → ws://127.0.0.1:18081 → Abu Agent
  Abu Agent reply → ws → here → Telegram sendMessage

Setup:
  1. Create bot via @BotFather → get token
  2. python3 telegram_bridge.py --token YOUR_BOT_TOKEN

No dependencies — pure Python stdlib.
"""

import argparse
import json
import time
import sys
import struct
import hashlib
import base64
import socket
import select
import logging
from urllib.request import Request, urlopen
from urllib.parse import urlencode
from urllib.error import URLError

logging.basicConfig(
    level=logging.DEBUG,
    format='%(asctime)s [TelegramBridge] %(message)s',
    datefmt='%H:%M:%S',
)
log = logging.getLogger(__name__)


# ── Minimal WebSocket client (same as whatsapp_bridge.py) ──

class WsClient:
    """Minimal WebSocket client (RFC 6455)."""

    def __init__(self, url: str):
        from urllib.parse import urlparse
        parsed = urlparse(url)
        self.host = parsed.hostname or '127.0.0.1'
        self.port = parsed.port or 80
        self.path = parsed.path or '/'
        self.sock: socket.socket | None = None
        self._recv_buf = b''
        self._running = False

    def connect(self) -> bool:
        try:
            self.sock = socket.create_connection((self.host, self.port), timeout=10)
        except OSError as e:
            log.error(f"WS connect failed: {e}")
            return False

        key = base64.b64encode(hashlib.sha1(str(time.time()).encode()).digest()).decode()
        req = (
            f"GET {self.path} HTTP/1.1\r\n"
            f"Host: {self.host}:{self.port}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n"
            f"\r\n"
        )
        self.sock.sendall(req.encode())

        resp = b''
        while b'\r\n\r\n' not in resp:
            chunk = self.sock.recv(4096)
            if not chunk:
                return False
            resp += chunk

        if b'101' not in resp:
            log.error(f"WS handshake failed: {resp[:200]}")
            return False

        self._running = True
        log.info(f"Connected to Abu WS {self.host}:{self.port}")
        return True

    def send_text(self, msg: str):
        if not self.sock:
            return
        import os
        frame = bytearray()
        frame.append(0x81)
        data = msg.encode('utf-8')
        length = len(data)
        if length < 126:
            frame.append(0x80 | length)
        elif length < 65536:
            frame.append(0x80 | 126)
            frame.extend(struct.pack('>H', length))
        else:
            frame.append(0x80 | 127)
            frame.extend(struct.pack('>Q', length))
        mask = os.urandom(4)
        frame.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        frame.extend(masked)
        try:
            self.sock.sendall(bytes(frame))
        except OSError as e:
            log.error(f"WS send error: {e}")
            self._running = False

    def recv_text(self, timeout: float = 0.1) -> str | None:
        if not self.sock or not self._running:
            return None
        try:
            ready, _, _ = select.select([self.sock], [], [], timeout)
            if not ready:
                return None
            data = self.sock.recv(65536)
            if not data:
                self._running = False
                return None
            self._recv_buf += data
        except OSError:
            self._running = False
            return None

        result = self._parse_frame()
        if result:
            log.debug(f"WS recv: {result[:50]}")
        elif self._recv_buf:
            log.debug(f"WS buffer ({len(self._recv_buf)} bytes): {self._recv_buf[:20].hex()}")
        return result

    def _parse_frame(self) -> str | None:
        buf = self._recv_buf
        if len(buf) < 2:
            return None

        opcode = buf[0] & 0x0F
        masked = buf[1] & 0x80
        length = buf[1] & 0x7F
        offset = 2

        if length == 126:
            if len(buf) < 4:
                return None
            length = struct.unpack('>H', buf[2:4])[0]
            offset = 4
        elif length == 127:
            if len(buf) < 10:
                return None
            length = struct.unpack('>Q', buf[2:10])[0]
            offset = 10

        if masked:
            if len(buf) < offset + 4:
                return None
            mask = buf[offset:offset + 4]
            offset += 4

        if len(buf) < offset + length:
            return None

        payload = buf[offset:offset + length]
        if masked:
            payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))

        self._recv_buf = buf[offset + length:]

        if opcode == 0x01:
            return payload.decode('utf-8', errors='replace')
        elif opcode == 0x08:
            self._running = False
            return None
        elif opcode == 0x09:
            self._send_frame(0x0A, payload)
            return None
        return None

    def _send_frame(self, opcode: int, data: bytes):
        if not self.sock:
            return
        frame = bytearray()
        frame.append(0x80 | opcode)
        length = len(data)
        if length < 126:
            frame.append(length)
        elif length < 65536:
            frame.append(126)
            frame.extend(struct.pack('>H', length))
        else:
            frame.append(127)
            frame.extend(struct.pack('>Q', length))
        frame.extend(data)
        try:
            self.sock.sendall(bytes(frame))
        except OSError:
            self._running = False

    def is_connected(self) -> bool:
        return self._running and self.sock is not None

    def close(self):
        self._running = False
        if self.sock:
            try:
                self._send_frame(0x08, b'')
                self.sock.close()
            except OSError:
                pass
            self.sock = None


# ── Telegram Bot API ──

class TelegramBot:
    def __init__(self, token: str):
        self.base = f"https://api.telegram.org/bot{token}"

    def _call(self, method: str, params: dict | None = None) -> dict:
        url = f"{self.base}/{method}"
        data = json.dumps(params or {}).encode() if params else None
        headers = {'Content-Type': 'application/json'} if data else {}
        req = Request(url, data=data, headers=headers)
        try:
            resp = urlopen(req, timeout=15)
            return json.loads(resp.read())
        except URLError as e:
            log.error(f"Telegram API error ({method}): {e}")
            return {'ok': False}

    def get_updates(self, offset: int = 0, timeout: int = 30) -> list:
        result = self._call('getUpdates', {
            'offset': offset,
            'timeout': timeout,
            'allowed_updates': ['message'],
        })
        return result.get('result', [])

    def send_message(self, chat_id: int, text: str) -> bool:
        result = self._call('sendMessage', {
            'chat_id': chat_id,
            'text': text,
        })
        return result.get('ok', False)


# ── Main ──

def main():
    parser = argparse.ArgumentParser(description='Telegram-to-Abu bridge')
    parser.add_argument('--token', required=True, help='Telegram Bot token (from @BotFather)')
    parser.add_argument('--abu-ws', default='ws://127.0.0.1:18081', help='Abu WebSocket server URL')
    args = parser.parse_args()

    log.info(f"Starting Telegram Bridge")
    log.info(f"  Abu WS: {args.abu_ws}")

    # Connect to Abu
    ws = WsClient(args.abu_ws)
    if not ws.connect():
        log.error("Cannot connect to Abu WebSocket. Start Abu's server first.")
        sys.exit(1)

    bot = TelegramBot(args.token)

    # Verify bot token
    me = bot._call('getMe')
    if me.get('ok'):
        bot_name = me['result']['username']
        log.info(f"Telegram bot @{bot_name} connected")
    else:
        log.error(f"Invalid bot token: {me}")
        ws.close()
        sys.exit(1)

    log.info("Listening for Telegram messages...")

    offset = 0
    pending: dict[str, int] = {}  # msg_text → chat_id

    try:
        while ws.is_connected():
            # 1. Poll Telegram for new messages
            updates = bot.get_updates(offset=offset, timeout=5)
            for upd in updates:
                offset = max(offset, upd['update_id'] + 1)
                msg = upd.get('message', {})
                text = msg.get('text', '')
                chat_id = msg.get('chat', {}).get('id', 0)

                if text and chat_id:
                    sender = msg.get('from', {}).get('first_name', 'Unknown')
                    log.info(f"← Telegram @{sender}: {text[:80]}")

                    # Send to Abu via WebSocket
                    ws.send_text(text)
                    log.info(f"→ Abu WS: {text[:50]}")

                    # Send to Abu and wait for reply (LLM via wsAutoReply)
                    deadline = time.time() + 120
                    got_reply = False
                    while time.time() < deadline:
                        reply = ws.recv_text(timeout=1.0)
                        if reply:
                            log.info(f"→ Telegram: {reply[:80]}")
                            bot.send_message(chat_id, reply)
                            got_reply = True
                            break
                    if not got_reply:
                        log.warning(f"No reply from Abu for: {text[:50]}")

            # 2. Drain any remaining WS messages
            while True:
                leftover = ws.recv_text(timeout=0.5)
                if not leftover:
                    break
                log.info(f"Drain WS: {leftover[:80]}")

    except KeyboardInterrupt:
        log.info("Shutting down...")
        ws.close()


if __name__ == '__main__':
    main()
