#!/usr/bin/env python3
"""Development server for a static Econumo app (no dependencies).

usage: serve.py <dir> <port> <econumo-origin>
example: python3 serve.py . 5173 http://localhost:8181

Serves <dir> on localhost:<port>. Under /app/ an existing file comes first;
any other path gets /app/index.html, but only for a navigation (it accepts
HTML and the path has no file extension), so every in-app path the app reports
with `route` (Econumo opens the frame at <origin><path>) loads the app, while a
missing script is a 404 and never HTML. Outside /app/ only files are served.

Sends `Content-Security-Policy: frame-ancestors <econumo-origin>` so no other
page can frame the app, and `Cache-Control: no-cache` for the service worker's
script, `no-store` for everything else (the reset page needs it). For
production, use any static host that does the same.
"""
import http.server
import os
import sys
from urllib.parse import urlsplit

root, port, econumo = sys.argv[1], int(sys.argv[2]), sys.argv[3]


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".json": "application/json",
        ".svg": "image/svg+xml",
        ".png": "image/png",
    }

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=root, **kw)

    def is_page_navigation(self):
        path = urlsplit(self.path).path
        return (
            path.startswith("/app/")
            and not path.startswith("/app/api/")
            and "." not in os.path.basename(path)
            and "text/html" in self.headers.get("Accept", "")
        )

    def send_head(self):
        # Last-Modified counts whole seconds: a 304 could hide a second edit of the worker's script.
        del self.headers["If-Modified-Since"]
        if not os.path.exists(self.translate_path(self.path)) and self.is_page_navigation():
            self.path = "/app/index.html"
        return super().send_head()

    def list_directory(self, path):
        self.send_error(404)
        return None

    def end_headers(self):
        # A request line that cannot be parsed is answered before there is a path.
        worker = urlsplit(getattr(self, "path", "")).path == "/app/sw.js"
        self.send_header("Content-Security-Policy", f"frame-ancestors {econumo}")
        self.send_header("Cache-Control", "no-cache" if worker else "no-store")
        super().end_headers()


httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
print(f"serving {root} on http://localhost:{port}", flush=True)
httpd.serve_forever()
