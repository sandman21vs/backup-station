# Backup Station

Encrypted, versioned backups of your servers, with a web page that anyone in the house can use. Made for
[Umbrel](https://umbrel.com), and works anywhere Docker does.

- **Nothing to install on your servers.** The app connects over SSH and sends only what is new or changed.
- **Get one photo back, or everything.** Choose a day, open the folders, download a file or a zip.
- **Encrypted by default**, and you choose where the password lives: on the device, only in memory, or on another server.
- **Telegram messages** when a backup is ready, fails, or a server goes away. Optional, and set up in a minute.
- **Finds Immich and Nextcloud by itself** on your server, and also copies any other folder or the files on the device.
- **An API and an MCP server**, so your own programs and AI assistants can follow your backups.
- **No lock-in.** The backups are standard [restic](https://restic.net) repositories. You can open them without this app.

![The Backups page, with the last backups as boxes on a shelf](docs/backups.jpg)

## Documentation

| | |
|---|---|
| [User guide](docs/guide.md) | Set up, everyday use, alerts, and what each message means |
| [Getting everything back](docs/recovery.md) | When a server or this device is lost, with or without this app |
| [Security](docs/security.md) | Where passwords are kept, what a thief could and could not do |
| [API and MCP](docs/api.md) | For programs and AI assistants |
| [Development](docs/development.md) | How the code is organised, tests and releases |

## Install

**On Umbrel:** open the App Store, choose **Community App Stores** in the ⋯ menu, add
`https://github.com/sandman21vs/umbrel-testnet5-app-store`, and install **Backup Station** from it. Open it
right away: the first visit chooses the password.

**With Docker:**

```yaml
services:
  backup-station:
    image: ghcr.io/sandman21vs/backup-station:0.2.2
    init: true
    restart: unless-stopped
    ports: ["3000:3000"]
    # The same value twice keeps passwords in memory from being written to a swap file
    mem_limit: 2g
    memswap_limit: 2g
    volumes:
      - ./data:/data                # settings and the SSH key
      - ./repos:/repos              # the backups
      - ./files:/umbrel-files:ro    # optional: files of this device to copy to a server
```

`data` and `repos` have to belong to user 1000: `mkdir data repos && sudo chown 1000:1000 data repos`. The first visit asks
you to choose a password.

| Setting | What it does |
|---|---|
| `PASSWORD` | Password of the page. Without it, the first visit chooses one, and it can be changed in the app |
| `APP_URL` | Address of the page, added to the Telegram messages |
| `PORT` | Port inside the container, 3000 if not set |

## Limits

- Servers have to be 64-bit Linux (x86 or ARM) that you can reach over SSH.
- Backups run one at a time.
- The page is in English.
- Backups at home do not protect against fire or theft of everything. For what you cannot lose, keep a copy elsewhere too.

## License

[GPL 3.0 or later](LICENSE). You may use, change and sell it. If you pass on a changed version, its source has to stay open under
the same license.
