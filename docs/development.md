# Development

Node 22 and restic, with no packages from npm and no build step.

| File | What it does |
|---|---|
| `src/server.js` | Web server, sign-in, schedule, job queue, alerts |
| `src/engine.js` | SSH and restic: backup, browse, restore, passwords |
| `src/finder.js` | Finds the folders of Immich and Nextcloud on a server |
| `src/api.js` | Keys, HTTP API, OpenAPI description and MCP, from one list of actions |
| `src/telegram.js` | Connecting the bot, sending and retrying |
| `src/schedule.js` | When a backup is due, in the time zone of the person |
| `src/validate.js` | Everything that arrives from the browser is checked here |
| `public/` | The page |

## How a backup runs

1. The app copies its restic program to `~/.cache/backup-station` on the server, if it is not there yet.
2. It starts a receiver (`rest-server`) on its own loopback address, append-only, with a new random password.
3. It opens an SSH connection with a tunnel back to that receiver, and sends a script through stdin, so nothing secret shows
   in the list of processes.
4. restic on the server reads the files and sends encrypted, deduplicated data through the tunnel.
5. The receiver stops. The app removes old snapshots if asked, checks the repository and rereads 1/52 of it.

Rules worth keeping: a missing or empty source folder is a failure; a missing repository that existed before is a failure and
never created again; a job is `ok` only after the check.

## Tests

```sh
sh test/run.sh
```

It needs only Docker. It builds the app and uses it as a person would, against a pretend server and a pretend Telegram, in two
suites that run side by side: `e2e.js` (backups, restores and failures) and `access.js` (passwords after a restart, alerts,
keys and MCP). GitHub runs it on x86 and ARM.

To look at the page with example data:

```sh
cd test && export PORT=18050 SUITE=demo
docker compose -p demo up -d --build app host telegram && docker compose -p demo run --rm -e FULL=1 tests
# http://localhost:18050, password app-password-1. Then: docker compose -p demo down -v
```

## Releasing

1. Change the version in `package.json` and the README, and describe it in `CHANGELOG.md`.
2. Push a tag such as `v0.2.0`. After the tests pass on both processors, the image is published for both.
3. In the app store, set the new version, the tag with its digest, and the release notes.
