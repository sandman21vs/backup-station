# API and MCP

Create a key in the app, under **API**. It is shown once. Every key can see the names, state and size of your backups. Two
permissions can be added:

| Permission | Allows |
|---|---|
| `run` | Start and stop backups |
| `files` | See and download the files inside the backups |

No key can see passwords, delete backups, or change servers or settings. Remove a key and it stops working at once.

## AI assistants (MCP)

The app is an MCP server at `http://<address>:8050/mcp` (streamable HTTP, without sessions). With Claude Code:

```sh
claude mcp add --transport http backup-station http://umbrel.local:8050/mcp --header "Authorization: Bearer <key>"
```

Other assistants that accept a remote server with a header use the same address and header.

| Tool | Permission | Does |
|---|---|---|
| `list_backups` | | State, last and next run, size and free space |
| `run_backup` | `run` | Starts a backup |
| `stop_backup` | `run` | Stops it |
| `list_snapshots` | `files` | The days you can go back to |
| `list_files` | `files` | One folder of one day |

An assistant only sees the tools its key allows. File names go to the company behind the assistant, so give `files` only if
you are fine with that. Files themselves are never sent over MCP.

## HTTP API

Base address `http://<address>:8050/api/v1`. The full description, for tools that read OpenAPI, is at
`/api/v1/openapi.json`.

```sh
KEY=bs_...
curl -H "Authorization: Bearer $KEY" http://umbrel.local:8050/api/v1/backups
curl -H "Authorization: Bearer $KEY" -X POST http://umbrel.local:8050/api/v1/backups/<id>/run
curl -H "Authorization: Bearer $KEY" http://umbrel.local:8050/api/v1/backups/<id>/snapshots
curl -H "Authorization: Bearer $KEY" -G http://umbrel.local:8050/api/v1/backups/<id>/files \
  --data-urlencode snapshot=<snapshot> --data-urlencode path=/srv/photos
curl -H "Authorization: Bearer $KEY" -G http://umbrel.local:8050/api/v1/backups/<id>/download \
  --data-urlencode snapshot=<snapshot> --data-urlencode path=/srv/photos/a.jpg -o a.jpg
```

To download a folder as a zip, add `folder=1`.

`GET /backups` answers:

```json
{
  "disk": {"freeBytes": 585000000000, "totalBytes": 1800000000000},
  "backups": [{
    "id": "a1b2c3d4e5f6", "name": "Immich photos", "state": "ok", "encrypted": true,
    "lastGoodAt": 1798945800000, "nextAt": 1799550000000, "usedBytes": 113000000000,
    "progress": null,
    "lastRun": {"startedAt": 1798945200000, "endedAt": 1798945800000, "result": "ok", "error": null,
      "newFiles": 42, "addedBytes": 310000000, "totalFiles": 52401, "totalBytes": 121000000000, "unreadFiles": 0}
  }]
}
```

Times are milliseconds since 1970, sizes are bytes. `state` is one of:

| State | Meaning |
|---|---|
| `ok` | The last backup is good and recent |
| `running`, `waiting` | In progress, see `progress`, or next in line |
| `never_run` | No backup yet |
| `partial` | Good, but some files could not be read |
| `late` | The last good backup is too old |
| `failed`, `stopped` | How the last one ended |
| `locked` | Somebody has to type the password in the app |

Failures answer with a status and `{"error": "a sentence"}`: 400 not valid, 401 no key or a wrong one, 403 the key does not
have the permission, 404 not found, 409 locked, 422 the backups could not be read.
