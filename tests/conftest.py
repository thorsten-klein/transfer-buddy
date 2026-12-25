"""Shared test setup: a web server and a stand-in for the PeerJS server."""
import json
import re
import socket
import subprocess
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).parent.parent


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class FakePeerServer:
    """Passes messages between the pages. Tests never use the public server."""

    def __init__(self):
        self.peers = {}
        self.blocked = False
        self.relays_blocked = False
        self.topics = {}  # (relay address, topic) -> sockets
        self.relayed = []

    def attach(self, context):
        context.route_web_socket(re.compile(r"/mqtt$"), self.on_relay_socket)
        context.route_web_socket(re.compile(r"peerjs\.com"), self.on_socket)
        context.route(re.compile(r"peerjs\.com/.*/id"), lambda route: route.fulfill(
            body=uuid.uuid4().hex, headers={"access-control-allow-origin": "*"}))

    def on_relay_socket(self, socket):
        """A tiny MQTT relay."""
        if self.relays_blocked:
            socket.close(code=1013)
            return

        def on_message(data):
            size, pos, factor = 0, 1, 1
            while True:
                size += (data[pos] & 127) * factor
                factor *= 128
                pos += 1
                if not data[pos - 1] & 128:
                    break
            assert len(data) == pos + size
            kind, body = data[0], data[pos:]
            if kind == 0x10:  # Connect
                socket.send(bytes([0x20, 2, 0, 0]))
            elif kind == 0x82:  # Subscribe
                topic = body[4:4 + int.from_bytes(body[2:4], "big")]
                self.topics.setdefault((socket.url, topic), []).append(socket)
                socket.send(bytes([0x90, 3, body[0], body[1], 0]))
            elif kind == 0x30:  # Publish
                self.relayed.append(data)
                topic = body[2:2 + int.from_bytes(body[:2], "big")]
                for target in self.topics.get((socket.url, topic), []):
                    target.send(data)

        def on_close(*_):
            for sockets in self.topics.values():
                if socket in sockets:
                    sockets.remove(socket)

        socket.on_message(on_message)
        socket.on_close(on_close)

    def on_socket(self, socket):
        if self.blocked:
            socket.close(code=1013)
            return
        own_id = re.search(r"[?&]id=([^&]+)", socket.url).group(1)
        self.peers[own_id] = socket

        def on_message(text):
            message = json.loads(text)
            if message["type"] == "HEARTBEAT":
                return
            message["src"] = own_id
            target = self.peers.get(message.get("dst"))
            if target:
                target.send(json.dumps(message))
            elif message["type"] == "OFFER":
                socket.send(json.dumps({"type": "EXPIRE", "src": message["dst"], "dst": own_id}))

        socket.on_message(on_message)

        def on_close(*_):
            # After a reload, a newer socket may use the same id.
            if self.peers.get(own_id) is socket:
                del self.peers[own_id]

        socket.on_close(on_close)
        socket.send('{"type":"OPEN"}')


@contextmanager
def run_server(handler, folder):
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(handler, directory=folder))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://localhost:{server.server_port}"
    server.shutdown()


@pytest.fixture(scope="session")
def base_url():
    with run_server(QuietHandler, ROOT) as url:
        yield url


@pytest.fixture
def local_url():
    """The real local server, as started by serve.sh."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    process = subprocess.Popen([sys.executable, ROOT / "serve.py", str(port)], stderr=subprocess.DEVNULL)
    for _ in range(100):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=1).close()
            break
        except OSError:
            time.sleep(0.05)
    yield f"http://localhost:{port}"
    process.terminate()
    process.wait()


@pytest.fixture
def peer_server():
    return FakePeerServer()


@pytest.fixture
def open_page(new_context, peer_server):
    """Open a page as its own device. Fails the test on script errors."""
    errors = []

    def open_page(path="/", init_script=None):
        context = new_context(viewport={"width": 600, "height": 900})
        peer_server.attach(context)
        page = context.new_page()
        page.set_default_timeout(15000)
        page.on("pageerror", lambda error: errors.append(str(error)))
        if init_script:
            page.add_init_script(init_script)
        page.goto(path)
        return page

    yield open_page
    assert errors == []


@pytest.fixture
def books(tmp_path):
    """A folder like on a real PC, with a subfolder and hidden files."""
    root = tmp_path / "Books"
    (root / "Fantasy").mkdir(parents=True)
    (root / ".hidden").mkdir()
    (root / "Fantasy" / "dragon.epub").write_bytes(bytes(range(256)) * 6000)
    (root / "note.txt").write_text("hello")
    (root / "empty.txt").write_text("")
    (root / ".hidden" / "secret.txt").write_text("x")
    (root / "Thumbs.db").write_text("x")
    return root
