#!/usr/bin/env bash
# Selftest for check-console-port-not-proxied.sh: every refusal path seen red before the green
# run is trusted (AGENTS.md rule 6).
#
#   red 1 (exit 1): proxy_pass to the console port planted in an nginx configuration copy
#   red 2 (exit 1): an upstream block naming the console port
#   red 3 (exit 2): DEFAULT_CONSOLE_BIND removed from console.rs         -> CANNOT VERIFY
#   red 4 (exit 2): no *.conf under deploy/                               -> CANNOT VERIFY
#   red 5 (exit 2): the backend port proxied nowhere (a scan of nothing)  -> CANNOT VERIFY
#   red 6 (exit 1): console port set equal to the backend port
#   ignored by design: the console port inside a '#' comment stays green
#   green:          the real tree passes
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-console-port-not-proxied.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }

# A tree copy holds only what the gate reads: the two source files and the configurations.
copy_tree() { # <dir>
  mkdir -p "$1/backend/src" "$1/deploy/server"
  cp "$HERE/backend/src/console.rs" "$1/backend/src/console.rs"
  cp "$HERE/backend/src/main.rs" "$1/backend/src/main.rs"
  cp "$HERE"/deploy/*.conf "$1/deploy/"
  for f in "$HERE"/deploy/server/*.conf; do [ -f "$f" ] && cp "$f" "$1/deploy/server/"; done
  return 0
}
CONSOLE_PORT="$(tr -d '\r' < "$HERE/backend/src/console.rs" | sed -n 's/^pub const DEFAULT_CONSOLE_BIND: &str = "[^"]*:\([0-9]*\)";.*$/\1/p' | head -1)"
[ -n "$CONSOLE_PORT" ] || fail "the real console.rs names no console port"
BACKEND_PORT="$(tr -d '\r' < "$HERE/backend/src/main.rs" | sed -n 's/^pub const DEFAULT_BIND_ADDR: &str = "[^"]*:\([0-9]*\)";.*$/\1/p' | head -1)"
[ -n "$BACKEND_PORT" ] || fail "the real main.rs names no backend port"
FIRST_CONF="$(ls "$HERE"/deploy/*.conf | head -1)"
[ -n "$FIRST_CONF" ] || fail "no nginx configuration to mutate"
CONF_NAME="$(basename "$FIRST_CONF")"

expect() { # <label> <expected-exit> <must-grep> <root>
  local out rc
  out=$(bash "$GATE" --root "$4" 2>&1); rc=$?
  [ "$rc" -eq "$2" ] || fail "$1: expected exit $2, got $rc ($out)"
  echo "$out" | grep -q -- "$3" || fail "$1: output must contain '$3' ($out)"
}

# red 1: proxy_pass planted
copy_tree "$TMP/r1"
printf '\nlocation /console/ { proxy_pass http://127.0.0.1:%s/; }\n' "$CONSOLE_PORT" >> "$TMP/r1/deploy/$CONF_NAME"
expect "proxy_pass planted" 1 "CONSOLE PORT GATE RED" "$TMP/r1"
echo "ok   [proxy_pass to the console port planted]: red, exit 1"

# red 2: upstream planted
copy_tree "$TMP/r2"
printf '\nupstream console { server 127.0.0.1:%s; }\n' "$CONSOLE_PORT" >> "$TMP/r2/deploy/$CONF_NAME"
expect "upstream planted" 1 "CONSOLE PORT GATE RED" "$TMP/r2"
echo "ok   [upstream naming the console port planted]: red, exit 1"

# red 3: the constant removed
copy_tree "$TMP/r3"
grep -v '^pub const DEFAULT_CONSOLE_BIND' "$HERE/backend/src/console.rs" > "$TMP/r3/backend/src/console.rs"
expect "constant removed" 2 "CANNOT VERIFY" "$TMP/r3"
echo "ok   [DEFAULT_CONSOLE_BIND removed]: red, exit 2, cannot verify"

# red 4: no configuration files
copy_tree "$TMP/r4"; rm -f "$TMP/r4"/deploy/*.conf "$TMP/r4"/deploy/server/*.conf
expect "no confs" 2 "CANNOT VERIFY" "$TMP/r4"
echo "ok   [no *.conf under deploy/]: red, exit 2, cannot verify"

# red 5: the backend port proxied nowhere
copy_tree "$TMP/r5"
for f in "$TMP/r5"/deploy/*.conf "$TMP/r5"/deploy/server/*.conf; do
  [ -f "$f" ] || continue
  sed "s/:${BACKEND_PORT}\b/:1/g" "$f" > "$f.tmp" && mv "$f.tmp" "$f"
done
expect "backend port absent" 2 "CANNOT VERIFY" "$TMP/r5"
echo "ok   [backend port proxied nowhere]: red, exit 2, the scan admits it graded nothing"

# red 6: console port equal to the backend port
copy_tree "$TMP/r6"
sed "s/^pub const DEFAULT_CONSOLE_BIND: &str = \"[^\"]*\";/pub const DEFAULT_CONSOLE_BIND: \&str = \"127.0.0.1:${BACKEND_PORT}\";/" "$HERE/backend/src/console.rs" > "$TMP/r6/backend/src/console.rs"
grep -q "127.0.0.1:${BACKEND_PORT}\";" "$TMP/r6/backend/src/console.rs" || fail "the equal-port mutation did not apply"
expect "ports equal" 1 "CONSOLE PORT GATE RED" "$TMP/r6"
echo "ok   [console port equal to the backend port]: red, exit 1"

# ignored by design: a comment
copy_tree "$TMP/ok1"
printf '\n# the console on 127.0.0.1:%s is never proxied here, by design\n' "$CONSOLE_PORT" >> "$TMP/ok1/deploy/$CONF_NAME"
expect "comment mention" 0 "OK:" "$TMP/ok1"
echo "ok   [console port inside a comment]: green, ignored by design"

# green
expect "real tree" 0 "OK:" "$HERE"
echo "ok   [real tree]: green"
echo "SELFTEST PASS: six refusal paths seen red (three exit 1, three exit 2), a comment mention ignored, the real tree green."
