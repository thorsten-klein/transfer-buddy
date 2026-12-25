"""Local server for the site. Use it through serve.sh.

It also helps the devices find each other, like the public PeerJS server.
So local use does not need that server.
"""
import base64
import hashlib
import json
import struct
import sys
import threading
import uuid
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).parent
MAX_MESSAGE = 1024 * 1024
TIMEOUT = 60  # Seconds. Pages send a sign of life every 5 seconds.
CONFIG = b"""var PEER_OPTIONS = {
  host: location.hostname, port: Number(location.port) || 80, path: '/', secure: false
};
"""

peers = {}  # id -> (token, WebSocket)
peers_lock = threading.Lock()


class WebSocket:
    """The small part of WebSocket that PeerJS needs."""

    def __init__(self, reader, connection):
        self.reader = reader
        self.connection = connection
        self.lock = threading.Lock()

    def read(self, size):
        data = self.reader.read(size)
        if len(data) < size:
            raise ConnectionError
        return data

    def send_frame(self, kind, data):
        size = len(data)
        if size < 126:
            head = struct.pack("!BB", 0x80 | kind, size)
        elif size < 65536:
            head = struct.pack("!BBH", 0x80 | kind, 126, size)
        else:
            head = struct.pack("!BBQ", 0x80 | kind, 127, size)
        with self.lock:
            self.connection.sendall(head + data)

    def send(self, message):
        self.send_frame(1, json.dumps(message).encode())

    def messages(self):
        parts = b""
        while True:
            first, second = self.read(2)
            kind, size = first & 15, second & 127
            if size == 126:
                size, = struct.unpack("!H", self.read(2))
            elif size == 127:
                size, = struct.unpack("!Q", self.read(8))
            if not second & 128 or len(parts) + size > MAX_MESSAGE:
                raise ConnectionError
            mask = self.read(4)
            data = bytes(b ^ mask[i % 4] for i, b in enumerate(self.read(size)))
            if kind == 8:  # Close
                self.send_frame(8, data[:2])
                return
            if kind == 9:  # Ping
                self.send_frame(10, data)
            elif kind in (0, 1):  # Text, maybe in parts
                parts += data
                if first & 128:
                    yield json.loads(parts)
                    parts = b""


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        # No caching: devices always load the current files.
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/config.js":
            self.send_text(CONFIG, "text/javascript")
        elif path == "/peerjs/id":
            self.send_text(str(uuid.uuid4()).encode(), "text/plain")
        elif path == "/peerjs":
            self.serve_peer()
        else:
            super().do_GET()

    def send_head(self):
        # Keep hidden files like .git private.
        if "/." in self.translate_path(self.path)[len(str(ROOT)):]:
            self.send_error(404)
            return None
        return super().send_head()

    def send_text(self, body, kind):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def serve_peer(self):
        query = parse_qs(urlsplit(self.path).query)
        key = self.headers.get("Sec-WebSocket-Key")
        own_id = query.get("id", [""])[0]
        token = query.get("token", [""])[0]
        if not key or not own_id:
            self.send_error(400)
            return
        self.close_connection = True
        accept = hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()
        self.connection.settimeout(TIMEOUT)
        self.connection.sendall(
            b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            b"Sec-WebSocket-Accept: " + base64.b64encode(accept) + b"\r\n\r\n")
        socket = WebSocket(self.rfile, self.connection)

        with peers_lock:
            known = peers.get(own_id)
            taken = known is not None and known[0] != token
            if not taken:
                peers[own_id] = (token, socket)
        try:
            if taken:
                socket.send({"type": "ID-TAKEN", "payload": {"msg": "ID is taken"}})
                return
            socket.send({"type": "OPEN"})
            for message in socket.messages():
                self.pass_on(message, own_id, socket)
        except (OSError, ValueError):
            pass  # The page is gone or sent nonsense.
        finally:
            with peers_lock:
                if peers.get(own_id) == (token, socket):
                    del peers[own_id]

    @staticmethod
    def pass_on(message, own_id, socket):
        if not isinstance(message, dict) or message.get("type") == "HEARTBEAT":
            return
        target_id = str(message.get("dst"))
        with peers_lock:
            target = peers.get(target_id)
        if target:
            try:
                target[1].send({**message, "src": own_id})
                return
            except OSError:
                pass  # The target is gone.
        if message.get("type") == "OFFER":
            socket.send({"type": "EXPIRE", "src": target_id, "dst": own_id})


class Server(ThreadingHTTPServer):
    daemon_threads = True


if __name__ == "__main__":
    Server(("0.0.0.0", int(sys.argv[1])), partial(Handler, directory=ROOT)).serve_forever()
