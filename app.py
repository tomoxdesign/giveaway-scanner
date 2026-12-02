"""
Games Giveaway Scanner – lokální verze (zdroj pro .exe).

Spustí malý webový server jen na tomto počítači (127.0.0.1), naskenuje všechny
zdroje a otevře stránku v prohlížeči. Stejný frontend jako na GitHub Pages.
Bez externích závislostí – pouze standardní knihovna Pythonu.
"""
from __future__ import annotations

import json
import os
import sys
import threading
import time
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import scanner

PREFERRED_PORT = 5057
CACHE_SECONDS = 10 * 60


def site_dir() -> str:
    # PyInstaller rozbalí přibalené soubory do sys._MEIPASS.
    base = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, "docs")


class Store:
    def __init__(self):
        self.lock = threading.Lock()
        self.ready = threading.Event()
        self.payload: bytes = b""
        self.at = 0.0

    def refresh(self, force: bool = False) -> bytes:
        with self.lock:
            if not force and self.payload and time.time() - self.at < CACHE_SECONDS:
                return self.payload
            print(time.strftime("[%H:%M:%S]"), "Skenuji zdroje…")
            result = scanner.scan(log=lambda m: print(m))
            self.payload = json.dumps(result, ensure_ascii=False).encode("utf-8")
            self.at = time.time()
            self.ready.set()
            return self.payload


STORE = Store()


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".webmanifest": "application/manifest+json",
        ".js": "text/javascript",
        ".svg": "image/svg+xml",
    }

    def log_message(self, fmt, *args):  # tichý log, ať konzole zůstane čitelná
        pass

    def _send_json(self, body: bytes):
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split("?")[0] == "/data/giveaways.json":
            STORE.ready.wait(timeout=90)
            return self._send_json(STORE.refresh())
        return super().do_GET()

    def do_POST(self):
        if self.path.split("?")[0] == "/api/refresh":
            return self._send_json(STORE.refresh(force=True))
        self.send_error(404)


def make_server() -> ThreadingHTTPServer:
    handler = partial(Handler, directory=site_dir())
    for port in (PREFERRED_PORT, 0):  # 0 = libovolný volný port
        try:
            return ThreadingHTTPServer(("127.0.0.1", port), handler)
        except OSError:
            continue
    raise RuntimeError("Nepodařilo se spustit lokální server.")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    os.system("")  # zapne ANSI ve Windows konzoli
    print("=" * 46)
    print("        GAMES GIVEAWAY SCANNER")
    print("=" * 46)
    server = make_server()
    url = f"http://127.0.0.1:{server.server_address[1]}/"
    threading.Thread(target=STORE.refresh, daemon=True).start()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(f"Stránka běží na {url}")
    print("Toto okno nech otevřené. Zavřením okna program ukončíš.\n")
    webbrowser.open(url)
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        print("Ukončuji…")
        server.shutdown()


if __name__ == "__main__":
    main()
