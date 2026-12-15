#!/usr/bin/env python3
"""Shared chess-table JSON for both seated wallets. Bind 127.0.0.1 only; nginx fronts it."""
from __future__ import annotations

import ipaddress
import json
import os
import re
import socket
import tempfile
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

DIR = Path(os.environ.get("COVEX_CHESS_DIR", "/var/lib/covex/chess-tables"))
EVENT_DIR = Path(os.environ.get("COVEX_CHESS_EVENT_DIR", "/var/lib/covex/chess-events"))
ID_RE = re.compile(r"^[0-9a-fA-F]{64}$")
RANK = {
    "seeking": 0,
    "matched": 1,
    "seated": 1,
    "live": 2,
    "claimable": 3,
    "draw": 3,
    "white_win": 4,
    "black_win": 4,
}


def merge(old, new):
    if not old:
        return new
    if not new:
        return old
    out = dict(old)
    out.update({k: v for k, v in new.items() if v is not None})
    ready = {}
    ready.update(old.get("ready") or {})
    ready.update(new.get("ready") or {})
    out["ready"] = ready
    om = old.get("moves") or []
    nm = new.get("moves") or []
    if len(nm) >= len(om):
        out["moves"] = nm
        if new.get("fen"):
            out["fen"] = new["fen"]
        if new.get("turn"):
            out["turn"] = new["turn"]
        if new.get("deadlineDaa") is not None:
            out["deadlineDaa"] = new["deadlineDaa"]
    else:
        out["moves"] = om
        if old.get("fen"):
            out["fen"] = old["fen"]
        if old.get("turn"):
            out["turn"] = old["turn"]
        if old.get("deadlineDaa") is not None:
            out["deadlineDaa"] = old["deadlineDaa"]
    os_ = old.get("status") or "seeking"
    ns = new.get("status") or os_
    out["status"] = ns if RANK.get(ns, 0) >= RANK.get(os_, 0) else os_
    if out.get("white") and out.get("black") and out["status"] == "seeking":
        out["status"] = "matched"
    r = out.get("ready") or {}
    w, b = out.get("white"), out.get("black")
    if w and b and r.get(w) and r.get(b) and out["status"] in ("seeking", "matched"):
        out["status"] = "live"
    return out


def merge_event(old, new):
    if not old:
        new = dict(new or {})
        new["kind"] = "kaspa-chess-event"
        return new
    if not new:
        return old
    out = dict(old)
    for k, v in new.items():
        if v is None:
            continue
        if k in ("log", "ready", "status"):
            continue
        out[k] = v
    ready = {}
    ready.update(old.get("ready") or {})
    ready.update(new.get("ready") or {})
    out["ready"] = ready
    out["hostLocked"] = bool(old.get("hostLocked") or new.get("hostLocked"))
    out["joinerLocked"] = bool(old.get("joinerLocked") or new.get("joinerLocked"))
    if old.get("p2sh") and not new.get("p2sh"):
        out["p2sh"] = old["p2sh"]
    if old.get("redeemHex") and not new.get("redeemHex"):
        out["redeemHex"] = old["redeemHex"]
    ol = (old.get("log") or {}).get("plies") or []
    nl = (new.get("log") or {}).get("plies") or []
    if len(nl) >= len(ol):
        out["log"] = new.get("log") or old.get("log")
        if new.get("fen"):
            out["fen"] = new["fen"]
        if new.get("whiteMs") is not None:
            out["whiteMs"] = new["whiteMs"]
        if new.get("blackMs") is not None:
            out["blackMs"] = new["blackMs"]
    else:
        out["log"] = old.get("log")
        if old.get("fen"):
            out["fen"] = old["fen"]
    os_ = old.get("status") or "seeking"
    ns = new.get("status") or os_
    out["status"] = ns if RANK.get(ns, 0) >= RANK.get(os_, 0) else os_
    out["kind"] = "kaspa-chess-event"
    out["potId"] = (new.get("potId") or old.get("potId") or "").lower()
    return out


def path_for(tid: str, event: bool = False) -> Path:
    root = EVENT_DIR if event else DIR
    root.mkdir(parents=True, exist_ok=True)
    return root / f"{tid.lower()}.json"


def atomic_write(p: Path, obj) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(p.parent), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, separators=(",", ":"))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, p)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _json_pick(obj, path):
    if not path:
        if isinstance(obj, dict):
            if obj.get("price") is not None:
                return obj.get("price")
            rnd = obj.get("round") or {}
            if isinstance(rnd, dict) and rnd.get("price") is not None:
                return rnd.get("price")
        return None
    cur = obj
    for part in str(path).split("."):
        if cur is None:
            return None
        if isinstance(cur, list) and part.isdigit():
            cur = cur[int(part)]
        elif isinstance(cur, dict):
            cur = cur.get(part)
        else:
            return None
    return cur


def _safe_https(url: str) -> str:
    u = urlparse(url)
    if u.scheme != "https" or not u.hostname:
        raise ValueError("https URL required")
    host = u.hostname.lower()
    if host in ("localhost", "127.0.0.1", "::1", "0.0.0.0") or host.endswith(".local"):
        raise ValueError("private host refused")
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError as e:
        raise ValueError(f"dns failed: {e}") from e
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
            raise ValueError("private address refused")
    return url


def fetch_oracle(url: str, path: str):
    safe = _safe_https(url)
    req = urllib.request.Request(safe, headers={"Accept": "application/json", "User-Agent": "covex-studio-feed/1"})
    with urllib.request.urlopen(req, timeout=8) as resp:
        raw = resp.read(200_001)
    if len(raw) > 200_000:
        raise ValueError("payload too large")
    data = json.loads(raw.decode("utf-8", errors="replace"))
    price = _json_pick(data, path)
    return {"success": True, "json": data, "price": price, "url": safe}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def _event(self):
        raw = self.path.split("?", 1)[0]
        return "/chess-event/" in raw or raw.startswith("/chess-event")

    def _id(self):
        raw = self.path.split("?", 1)[0].strip("/")
        if raw.startswith("chess-table/") or raw.startswith("chess-event/"):
            raw = raw.split("/", 1)[-1]
        raw = raw.split("/")[0]
        if not ID_RE.match(raw or ""):
            return None
        return raw.lower()

    def _send(self, code, obj, extra=None):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204, {}, {
            "Access-Control-Allow-Origin": "https://covex.studio",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
        })

    def do_GET(self):
        if self.path in ("/health", "health"):
            self._send(200, {"ok": True})
            return
        parsed = urlparse(self.path)
        if parsed.path.rstrip("/") in ("/feed", "feed"):
            qs = parse_qs(parsed.query)
            url = (qs.get("url") or [""])[0]
            path = (qs.get("path") or [""])[0]
            try:
                self._send(200, fetch_oracle(url, path))
            except Exception as e:
                self._send(400, {"success": False, "error": str(e)})
            return
        tid = self._id()
        if not tid:
            self._send(400, {"success": False, "error": "bad table id"})
            return
        p = path_for(tid, event=self._event())
        if not p.exists():
            self._send(404, {"success": False, "error": "no table"})
            return
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            self._send(500, {"success": False, "error": "corrupt table"})
            return
        if self._event():
            self._send(200, {"success": True, "match": data})
        else:
            self._send(200, {"success": True, "chess": data})

    def do_POST(self):
        tid = self._id()
        if not tid:
            self._send(400, {"success": False, "error": "bad table id"})
            return
        n = int(self.headers.get("Content-Length") or "0")
        if n < 2 or n > 200_000:
            self._send(400, {"success": False, "error": "bad body"})
            return
        try:
            incoming = json.loads(self.rfile.read(n).decode("utf-8"))
        except Exception:
            self._send(400, {"success": False, "error": "invalid json"})
            return
        if not isinstance(incoming, dict):
            self._send(400, {"success": False, "error": "object required"})
            return
        event = self._event()
        if event:
            incoming["potId"] = tid
            incoming["kind"] = "kaspa-chess-event"
        else:
            incoming["hostTx"] = tid
        p = path_for(tid, event=event)
        old = None
        if p.exists():
            try:
                old = json.loads(p.read_text(encoding="utf-8"))
            except Exception:
                old = None
        merged = merge_event(old, incoming) if event else merge(old, incoming)
        atomic_write(p, merged)
        if event:
            self._send(200, {"success": True, "match": merged})
        else:
            self._send(200, {"success": True, "chess": merged})


def main():
    DIR.mkdir(parents=True, exist_ok=True)
    EVENT_DIR.mkdir(parents=True, exist_ok=True)
    httpd = ThreadingHTTPServer(("127.0.0.1", 3017), Handler)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
