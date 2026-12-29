#!/bin/sh
# Builds the app and runs every test. Needs Docker. Leaves nothing behind unless KEEP=1.
# Fails unless every check passed.
cd "$(dirname "$0")" || exit 1
LOG=$(mktemp)
docker compose down -v -t 1 >/dev/null 2>&1
docker compose build -q && docker compose up -d app host >/dev/null 2>&1 || exit 1
failed=0
docker run --rm -v "$PWD/..:/a:ro" node:22-alpine node --test /a/test/schedule.test.js > "$LOG" 2>&1 || failed=1
grep -E "^. (pass|fail)" "$LOG"
docker compose run --rm -q tests > "$LOG" 2>&1 || failed=1
grep -E "OK|FAIL|PASS|rror|at " "$LOG"
grep -q "^ALL PASSED" "$LOG" || failed=1
docker compose logs --no-log-prefix app | tail -20
rm -f "$LOG"
[ "$KEEP" = 1 ] || docker compose down -v -t 1 >/dev/null 2>&1
exit $failed
