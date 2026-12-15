#!/usr/bin/env bash
# check-backend-generic.sh (grokbot3 CC-55, owner t219u and t220u). The backend gains no new per
# kind code: every route path or module that names an event kind must be in the legacy quarantine,
# the generic creator platform modules name no kind at all, and with --live the event and game
# registries hold no kind outside the quarantine. The quarantine may only shrink.
# Usage: check-backend-generic.sh <backend dir with src/> [--live <api base>]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dir="${1:?pass the backend dir}"; shift || true
live=""; if [ "${1:-}" = "--live" ]; then live="${2:?pass the api base}"; fi
python3 - "$here/legacy-quarantine.json" "$dir/src" "$live" <<'PY'
import json, os, re, sys, urllib.request
qf, src, live = sys.argv[1], sys.argv[2], sys.argv[3]
q = json.load(open(qf))["backend"]
BASE_ROUTES = 63  # frozen size when the gate was added; the list may only shrink
BASE_MODULES = {"chess_mirror.rs","chess_moves.rs","chess_table.rs","chess_tables.rs","covex_games.rs","event_lifecycle.rs","event_listings.rs","event_templates.rs","pool10k.rs","raffle.rs","zk_chess_event.rs","zk_market_escrow.rs","zkmarket.rs"}
BASE_KINDS = {"chess","tic_match","price_event","pool_event","guess_cent","guess_pips","connect4","checkers","dead_switch","raffle"}
ROUTE = re.compile(r"tic|connect4|checkers|chess|raffle|price_event|pool|guess|switch|deadman|predict|lottery|games|event|market|kasparov", re.I)
TERMS = re.compile(r"tic.?tac.?toe|tic_match|connect.?4|checkers|chess|raffle|price_event|pool_event|guess_cent|guess_pips|dead.?switch|deadman|lottery|kasparov", re.I)
problems, notes = [], []
if len(q["routes"]) > BASE_ROUTES: problems.append(f"quarantine may only shrink: {len(q['routes'])} routes > {BASE_ROUTES}")
for m in q["modules"]:
    if m not in BASE_MODULES: problems.append(f"quarantine may only shrink, new module listed: {m}")
for k in q["kinds"]:
    if k not in BASE_KINDS: problems.append(f"quarantine may only shrink, new kind listed: {k}")
routes = set()
for name in os.listdir(src):
    if not name.endswith(".rs"): continue
    text = open(os.path.join(src, name), encoding="utf-8", errors="replace").read()
    routes.update(re.findall(r'\.route\(\s*"([^"]+)"', text))
    if ROUTE.search(name) and name not in q["modules"]: problems.append(f"module names an event kind outside the quarantine: src/{name}")
    if name in q["generic_modules"]:
        n = len(TERMS.findall(text))
        if n: problems.append(f"generic module src/{name} mentions an event kind {n} times")
        if re.search(r"koracle", text, re.I): problems.append(f"generic module src/{name} names an outside data service (owner t221u)")
for r in sorted(routes):
    if ROUTE.search(r) and r not in q["routes"]: problems.append(f"route names an event kind outside the quarantine: {r}")
for r in q["routes"]:
    if r not in routes: notes.append(f"route {r} is gone; drop it from the quarantine")
for m in q["modules"]:
    if not os.path.exists(os.path.join(src, m)): notes.append(f"module {m} is gone; drop it from the quarantine")
if live:
    for path, key in (("/events/templates", "templates"), ("/games/kinds", "kinds")):
        try:
            d = json.load(urllib.request.urlopen(urllib.request.Request(live.rstrip("/") + path, headers={"User-Agent": "covex-gate/1", "Accept": "application/json"}), timeout=15))
        except Exception as e:
            problems.append(f"could not read {path}: {e}"); continue
        for t in d.get(key, []) if isinstance(d, dict) else d:
            k = t.get("kind") or t.get("id")
            if k and k not in q["kinds"]: problems.append(f"registry {path} holds a kind outside the quarantine: {k}")
for n in notes: print(f"check-backend-generic: note: {n}")
if problems:
    print(f"check-backend-generic: {len(problems)} problem(s)\n  " + "\n  ".join(problems), file=sys.stderr); sys.exit(1)
print(f"check-backend-generic: ok ({len(q['routes'])} legacy routes, {len(q['modules'])} legacy modules, {len(q['kinds'])} legacy kinds{', registries checked' if live else ''})")
PY
