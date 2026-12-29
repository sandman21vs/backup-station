#!/bin/sh
# Builds the app and runs every test. Needs Docker. Fails unless every check passed.
# Each suite has its own copy of the app, so both run at the same time.
cd "$(dirname "$0")" || exit 1
docker compose -p bst-build build -q app || exit 1
suite() {
	export SUITE="$1" WATCH_EVERY="$2" PASSWORD="$3"
	run="docker compose -p bst-$1"
	log=$(mktemp)
	$run down -v -t 1 >/dev/null 2>&1
	$run up -d app host telegram >/dev/null 2>&1
	$run run --rm -q tests > "$log" 2>&1
	grep -q "^ALL PASSED" "$log"; result=$?
	echo "== $1"; grep -E "^OK|FAIL|PASS|rror|^ +at " "$log"
	[ $result = 0 ] || $run logs --no-log-prefix app | tail -20
	$run down -v -t 1 >/dev/null 2>&1
	rm -f "$log"
	return $result
}
# Without a password in the settings, the first visit chooses one
suite e2e 600000 app-password-1 & one=$!
suite access 2000 '' & two=$!
docker run --rm -v "$PWD/..:/a:ro" node:22-alpine node --test /a/test/schedule.test.js | grep -E "^. (pass|fail)"
failed=0
docker run --rm -v "$PWD/..:/a:ro" node:22-alpine node --test /a/test/schedule.test.js >/dev/null || failed=1
wait $one || failed=1
wait $two || failed=1
exit $failed
