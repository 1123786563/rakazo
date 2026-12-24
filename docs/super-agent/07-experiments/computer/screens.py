"""只对断网容器里的合成页面发送按键。用标题读回浏览器实际收到的字符。"""

import json
import os
import struct
import subprocess
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.request import urlopen

from websockets.exceptions import ConnectionClosed, InvalidStatus, InvalidMessage
from websockets.sync.client import connect

assert os.getuid() == 1000
assert os.listdir("/sys/class/net") == ["lo"]
commands = json.loads(Path("/probe/screens.json").read_text())


def run(key):
    subprocess.run(["bash", "-c", commands[key]], check=True, stdout=subprocess.DEVNULL, timeout=60)


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"""<title>ready</title><input autofocus>
        <script>addEventListener('keydown',e=>{if(e.key.length===1)document.title+=e.key})</script>""")

    def log_message(self, *_):
        pass


def title():
    with urlopen("http://127.0.0.1:" + str(commands["debugPort"]) + "/json/list", timeout=1) as response:
        for page in json.load(response):
            if page["url"].endswith("/demo"):
                return page["title"]


def await_title(expected):
    seen = None
    for _ in range(120):
        try:
            seen = title()
        except OSError:
            pass
        if seen == expected:
            return seen
        time.sleep(0.1)
    raise AssertionError((seen, expected))


def rfb(port, token):
    ws = connect(f"ws://127.0.0.1:{port}/websockify?token={token}", proxy=None, open_timeout=5)
    stream = bytearray()

    def read(size):
        while len(stream) < size:
            stream.extend(ws.recv(timeout=4))
        chunk = bytes(stream[:size])
        del stream[:size]
        return chunk

    version = read(12)
    assert version == b"RFB 003.008\n", version
    ws.send(version)
    assert 1 in read(read(1)[0])
    ws.send(b"\x01")
    assert read(4) == bytes(4)
    ws.send(b"\x01")
    header = read(24)
    assert all(struct.unpack(">HH", header[:4]))
    read(int.from_bytes(header[20:], "big"))
    ws.send(struct.pack(">BBHHHH", 3, 0, 0, 0, 1, 1))
    assert read(1) == bytes(1)
    # 等待初始画面和 X11 输入焦点就绪。
    time.sleep(0.5)
    return ws


def key(ws, char):
    for pressed in (1, 0):
        ws.send(struct.pack(">BBHI", 4, pressed, 0, ord(char)))


http = ThreadingHTTPServer(("127.0.0.1", 8090), Page)
Thread(target=http.serve_forever, daemon=True).start()
run("open")
try:
    run("launch")
    await_title("ready")
    run("take")
    with rfb(commands["viewPort"], "view") as viewer, rfb(commands["controlPort"], "first") as control:
        key(viewer, "x")
        time.sleep(0.2)
        key(control, "a")
        before = await_title("readya")
        run("revoke")
        try:
            while True:
                control.recv(timeout=4)
        except ConnectionClosed:
            pass
        try:
            rfb(commands["controlPort"], "first").close()
            raise AssertionError("已撤销凭据仍可连接")
        except (InvalidStatus, InvalidMessage, ConnectionClosed):
            pass
        run("retake")
        with rfb(commands["controlPort"], "second") as next_control:
            key(viewer, "y")
            time.sleep(0.2)
            key(next_control, "b")
            after = await_title("readyab")
        print(json.dumps({"firstTitle": before, "afterRegrant": after, "viewerInputIgnored": True,
                          "oldSocketClosed": True, "oldTokenRejected": True}))
finally:
    run("release")
    http.shutdown()
