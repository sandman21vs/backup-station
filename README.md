# Backup Station

Encrypted, versioned backups of your servers, with a simple web page. Made to run on an Umbrel, works anywhere Docker does.

- **Nothing to install on your servers.** The app connects over SSH and only sends what is new or changed.
- **Every backup can be opened on its own.** Browse it by date and download a file or a folder.
- **Encrypted by default** with [restic](https://restic.net). You can turn it off for each backup.
- **Ready-made choices** for Immich, Nextcloud and the files on the device itself, or any folder.
- **It tells you when something is wrong**: late backups, unreadable files, empty folders, a missing disk.

## How it works

For each backup the app opens an SSH connection to the server, copies its own restic program to `~/.cache/backup-station`
and runs it there. The data returns through that same connection to a receiver that only exists during the backup, and that
can add data but not delete it. After each backup the app checks the repository and rereads 1/52 of it.

## Security

- The app holds an SSH key that can sign in to the servers you add. Use a user that can only read what you want to back up,
  not an administrator and not a member of the `docker` group.
- The backup passwords are kept in `/data/state.json`, because scheduled backups need them. Keep your own copy elsewhere.
- The identity of each server is confirmed when you add it, and a different one is refused later.

## Run with Docker

```yaml
services:
  backup-station:
    build: .
    init: true
    ports: ["3000:3000"]
    volumes:
      - ./data:/data                # settings, SSH key and backup passwords
      - ./repos:/repos              # the backups
      - ./files:/umbrel-files:ro    # optional: files of this device to back up to a server
```

Both `data` and `repos` have to belong to user 1000. The first visit asks for a password, or set it with `PASSWORD`.

## Tests

`sh test/run.sh` builds the app and uses it against a pretend server, including failures. It needs only Docker.

## Limits

Servers have to be 64-bit Linux. Backups run one at a time. The page is in English.

## License

[GPL 3.0 or later](LICENSE). You may use, change and sell it. If you pass on a changed version, its source has to stay open under
the same license.
