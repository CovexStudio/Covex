"""Run the two site cache policies against a private, changing HTTP origin."""
import http.client
import re
import socket
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


class Origin(BaseHTTPRequestHandler):
    value = b"before"
    status = 200

    def do_GET(self):
        self.send_response(self.status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(self.value)))
        if self.headers.get("X-Test-Set-Cookie"):
            self.send_header("Set-Cookie", "fixture=1")
        self.end_headers()
        self.wfile.write(self.value)

    do_POST = do_GET

    def log_message(self, *_):
        pass


def exercise(directory, port, origin, policy, directives):
    directory.joinpath("nginx.conf").write_text(f"""
daemon off;
worker_processes 1;
pid nginx.pid;
error_log error.log notice;
events {{}}
http {{
    access_log off;
    proxy_temp_path tmp;
    proxy_cache_path cache keys_zone=covex_api_cache:1m;
    {policy}
    server {{
        listen 127.0.0.1:{port};
        location /api/ {{
            proxy_pass http://127.0.0.1:{origin}/;
            {directives}
        }}
    }}
}}
""")
    p = subprocess.Popen(["nginx", "-p", str(directory), "-c", "nginx.conf", "-e", "stderr"])
    try:
        for _ in range(100):
            if p.poll() is not None:
                raise RuntimeError("Nginx failed to start")
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=.2):
                    break
            except OSError:
                time.sleep(.02)

        def fetch(route, status=200, method="GET", **headers):
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
            try:
                c.request(method, "/api/" + route, headers=headers)
                response = c.getresponse()
                assert response.status == status, (route, response.status)
                return response.read()
            finally:
                c.close()

        for route in ("status", "status?network=mainnet", "health", "address/balances?addresses=test",
                      "paid-status", "terminal-config/example", "covenants/example", "chess-table/1"):
            Origin.value = b"before"
            assert fetch(route) == b"before"
            Origin.value = b"after"
            assert fetch(route) == b"after", route
            Origin.status = 503
            assert fetch(route, 503) == b"after"
            Origin.status = 200
        for route in ("event-index", "covenants?page=1", "markets", "chess-tables"):
            Origin.value = b"public"
            assert fetch(route) == b"public"
            Origin.value = b"new"
            assert fetch(route) == b"public", route
            assert fetch(route + ("&" if "?" in route else "?") + "other=1") == b"new"
            for header in ("Authorization", "Cookie"):
                assert fetch(route, **{header: "fixture"}) == b"new"
            assert fetch(route, method="POST") == b"new"
        Origin.value = b"private"
        assert fetch("covenants?session=1", **{"X-Test-Set-Cookie": "yes"}) == b"private"
        Origin.value = b"public"
        assert fetch("covenants?session=1") == b"public"
        print("Fresh status and balances, upstream errors, public GET cache and isolation passed")
    finally:
        p.terminate()
        p.wait(timeout=4)


if __name__ == "__main__":
    config = (Path(__file__).resolve().parents[1] / "deploy/nginx-covex-site.conf").read_text()
    policy = re.search(r"map \$request_method\$request_uri \$covex_api_skip_cache \{[\s\S]*?\n\}", config)[0]
    blocks = re.findall(r"location /api/ \{([\s\S]*?)\n    \}", config)
    assert len(blocks) == 2
    with HTTPServer(("127.0.0.1", 0), Origin) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        for block in blocks:
            directives = "\n".join(line for line in block.splitlines() if
                                   line.strip().startswith(("proxy_cache", "proxy_no_cache", "proxy_ignore_headers")))
            with tempfile.TemporaryDirectory() as tmp:
                with socket.socket() as reserve:
                    reserve.bind(("127.0.0.1", 0))
                    port = reserve.getsockname()[1]
                exercise(Path(tmp), port, server.server_port, policy, directives)
        server.shutdown()
