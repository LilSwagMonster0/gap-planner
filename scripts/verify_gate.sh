#!/bin/bash
# verify_gate.sh — prove the gap_planner PIN perimeter end to end.
#
# Boots `next start` on a SPARE port against a COPY of dev.db and asserts every
# branch of middleware.ts + app/pin/route.ts. Re-runnable; exits non-zero on any
# FAIL.
#
#   bash apps/gap_planner/scripts/verify_gate.sh [PORT]
#
# It refuses to run against 7700 on purpose: that is the live app, the 429
# brute-force check would lock the caller out for five minutes, and
# instrumentation.ts runs updateMany on boot against whatever DB it is handed.
#
# Requires: a production build (.next/BUILD_ID) in this app dir.

set -u

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${1:-7799}"
# p1-apps: the server reads its PIN from the environment only; this run gets a throwaway fixture PIN.
GATE_PIN="${GATE_PIN:-$(od -An -N4 -tu4 /dev/urandom | tr -d ' ')}"

if [ "$PORT" = "7700" ]; then
  echo "REFUSING: 7700 is the live gap_planner. Pick a spare port." >&2
  exit 2
fi

TMP="$(mktemp -d "${TMPDIR:-/tmp}/gpgate.XXXXXX")"
DB_SRC="${GATE_DB_SRC:-$APP_DIR/prisma/dev.db}"
if [ ! -f "$DB_SRC" ]; then
  echo "REFUSING: no dev.db found at $DB_SRC (set GATE_DB_SRC to a copy you may read)" >&2
  exit 2
fi
cp "$DB_SRC" "$TMP/gate.db"

if [ ! -f "$APP_DIR/.next/BUILD_ID" ]; then
  echo "REFUSING: no production build — run 'npm run build' in $APP_DIR first" >&2
  exit 2
fi

if /usr/sbin/lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "REFUSING: something is already listening on $PORT — it would answer these" >&2
  echo "checks instead of the build under test. Free the port and re-run:" >&2
  /usr/sbin/lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >&2
  exit 2
fi

SRV_PID=""
cleanup() {
  [ -n "$SRV_PID" ] && kill "$SRV_PID" 2>/dev/null
  wait "$SRV_PID" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

cd "$APP_DIR" || exit 2
DATABASE_URL="file:$TMP/gate.db" NODE_ENV=production GAP_PIN="$GATE_PIN" SOL_APP_STATE="$TMP/app-state" \
  ./node_modules/.bin/next start -p "$PORT" > "$TMP/server.log" 2>&1 &
SRV_PID=$!

for _ in $(seq 1 40); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/api/whoami" && break
  sleep 1
done
if ! curl -s -o /dev/null "http://127.0.0.1:$PORT/api/whoami"; then
  echo "FAIL  server never came up on $PORT"
  tail -20 "$TMP/server.log"
  exit 1
fi

B="http://127.0.0.1:$PORT"
FAILED=0
check() { # check <label> <actual> <expected>
  if [ "$2" = "$3" ]; then
    echo "PASS  $1 ($2)"
  else
    echo "FAIL  $1 — got '$2', want '$3'"
    FAILED=1
  fi
}
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

# 1. loopback stays open — Sol's own calls and scripts/smoke_apps.py, which
#    asserts 127.0.0.1:7700/ -> 200
check "loopback / open" "$(code $B/)" "200"
check "loopback /api/picks open" "$(code $B/api/picks)" "200"

# 2. THE fix: a Cloudflare-stamped request is locked out
check "CF /api/picks locked" "$(code -H 'CF-Ray: test' $B/api/picks)" "401"

# 3. a browser navigation gets the card, not a bare 401
got=$(curl -s -H 'CF-Ray: test' -H 'sec-fetch-dest: document' "$B/" | grep -ci 'enter your pin')
check "CF navigation shows PIN card" "$got" "1"

# 4. static chunks are locked too — no app shell for a locked-out client
CHUNK=$(ls "$APP_DIR"/.next/static/chunks/*.js 2>/dev/null | head -1)
CHUNK="/_next/static/chunks/$(basename "${CHUNK:-main.js}")"
check "CF _next chunk locked" "$(code -H 'CF-Ray: test' "$B$CHUNK")" "401"

# 5. correct PIN mints gp_sid
PIN="$GATE_PIN"
got=$(curl -si -H 'CF-Ray: test' -H 'Content-Type: application/json' -X POST \
  -d "{\"pin\":\"$PIN\"}" "$B/pin" | grep -ci 'set-cookie: gp_sid')
check "correct PIN sets gp_sid" "$got" "1"

# 6. that cookie unlocks the API
SID=$(curl -s -H 'CF-Ray: test' -H 'Content-Type: application/json' -X POST \
  -d "{\"pin\":\"$PIN\"}" -c "$TMP/jar" -o /dev/null "$B/pin"; \
  grep gp_sid "$TMP/jar" | awk '{print $7}')
check "gp_sid unlocks /api/picks" "$(code -H 'CF-Ray: test' -b "gp_sid=$SID" $B/api/picks)" "200"

# 7. brute-force damper: 6 wrong tries then 429
seq_out=""
for i in 1 2 3 4 5 6 7; do
  seq_out="$seq_out$(code -H 'CF-Ray: test' -H 'CF-Connecting-IP: 203.0.113.9' \
    -H 'Content-Type: application/json' -X POST -d '{"pin":"000000"}' $B/pin) "
done
check "damper 401x6 then 429" "$(echo $seq_out)" "401 401 401 401 401 401 429"

# 8. an invited member arriving with ONLY gp_member is silently upgraded: the
#    middleware rewrites the navigation through /join/<token>, which mints
#    gp_sid alongside gp_member. This is what keeps the owner's family out of the
#    lockout.
TOK=$(sqlite3 "$TMP/gate.db" "select token from TripMember where revoked=0 limit 1;" 2>/dev/null)
if [ -n "$TOK" ]; then
  hdr=$(curl -si -H 'CF-Ray: test' -H 'sec-fetch-dest: document' -b "gp_member=$TOK" "$B/")
  check "gp_member upgraded -> /map" \
    "$(echo "$hdr" | grep -i '^location:' | tr -d '\r' | awk '{print $2}')" "/map"
  check "upgrade sets gp_sid" "$(echo "$hdr" | grep -ci 'set-cookie: gp_sid')" "1"

  # 9. the invite link itself still works and mints BOTH cookies
  hdr=$(curl -si -H 'CF-Ray: test' "$B/join/$TOK")
  check "join -> /map" "$(echo "$hdr" | grep -i '^location:' | tr -d '\r' | awk '{print $2}')" "/map"
  check "join sets gp_member" "$(echo "$hdr" | grep -ci 'set-cookie: gp_member')" "1"
  check "join sets gp_sid" "$(echo "$hdr" | grep -ci 'set-cookie: gp_sid')" "1"
else
  echo "SKIP  member checks — no non-revoked TripMember row in the DB copy"
fi

# 10. a dead token clears gp_member instead of leaving a cookie that would
#     bounce back here forever — the anti-loop invariant
hdr=$(curl -si -H 'CF-Ray: test' -b 'gp_member=garbagetoken' "$B/join/garbagetoken")
check "bad join -> /pin?invite=invalid" \
  "$(echo "$hdr" | grep -i '^location:' | tr -d '\r' | awk '{print $2}')" "/pin?invite=invalid"
check "bad join clears gp_member" \
  "$(echo "$hdr" | grep -i 'set-cookie: gp_member' | grep -ci 'Max-Age=0')" "1"

# 10b. same through the middleware upgrade path — a stale token must not loop
hdr=$(curl -si -H 'CF-Ray: test' -H 'sec-fetch-dest: document' -b 'gp_member=garbagetoken' "$B/")
check "stale gp_member upgrade -> /pin?invite=invalid" \
  "$(echo "$hdr" | grep -i '^location:' | tr -d '\r' | awk '{print $2}')" "/pin?invite=invalid"
check "stale gp_member cleared" \
  "$(echo "$hdr" | grep -i 'set-cookie: gp_member' | grep -ci 'Max-Age=0')" "1"

# 10c. a member sub-resource with only gp_member is still locked (401), so the
#      upgrade can only happen on a real navigation
check "gp_member-only /api still locked" \
  "$(code -H 'CF-Ray: test' -b 'gp_member=garbagetoken' $B/api/picks)" "401"

# 11. /pin itself is always reachable
check "/pin reachable while locked" "$(code -H 'CF-Ray: test' $B/pin)" "200"

echo
if [ "$FAILED" -eq 0 ]; then echo "ALL PASS"; else echo "FAILURES ABOVE"; fi
exit "$FAILED"
