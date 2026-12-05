#!/usr/bin/env python3
"""Local preview of _site/ with Cloudflare Pages-style clean URLs (/games/x -> games/x.html).
Usage: python tools/serve.py [port]   (default 8765)"""
import http.server
import os
import sys

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "_site")


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def send_head(self):
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        local = os.path.join(ROOT, path.lstrip("/"))
        if path != "/" and not path.endswith("/") and os.path.exists(local.rstrip("/") + ".html"):
            self.path = path.rstrip("/") + ".html" + (self.path[len(path):] if len(self.path) > len(path) else "")
        elif path != "/" and not os.path.exists(local):
            self.path = "/404.html"
        return super().send_head()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    print(f"Serving {ROOT} at http://localhost:{port}/")
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
