# Getting everything back

Do this once while nothing is wrong, with one photo. A backup you never tried is only a hope.

## A few files

**Backups → Get files back**, choose the day, download.

## A whole server, with this app

1. Set up the new server and add it in **Servers**.
2. In **Get files back**, download the folders as a zip and unpack them where the program expects them. For more than a few
   gigabytes, restoring with restic, below, is faster and keeps owners and dates.

**Immich:** put the folder back as `UPLOAD_LOCATION`, then restore the newest file of its `backups` folder as the
[Immich documentation](https://docs.immich.app/administration/backup-and-restore) explains. **Nextcloud:** put back data and config, load
`database.sql`, and run `occ maintenance:data-fingerprint`.

## Without this app

Every backup is a standard restic repository. You need the folder, [restic](https://restic.net) 0.17 or newer, and the backup password.

The folder is `repos/<id>` in the data of the app. On Umbrel:
`~/umbrel/app-data/testnet5-backup-station/data/repos/<id>`.

```sh
export RESTIC_REPOSITORY=/path/to/repos/<id>
restic snapshots                                   # asks for the password
restic restore latest --target /path/for/the/files # everything
restic restore latest --target /tmp/x --include /srv/immich/upload/2026
restic mount /mnt/backup                           # browse it as folders
```

Without encryption, add `--insecure-no-password` to each command.

## This device is lost, the server is fine

Install the app again and create a new backup. The backups on the lost device are gone, unless you keep a copy of the
`repos` folder somewhere else.

## The disk with the backups is failing

Copy the `repos` folder to another disk first. Then run `restic check --read-data` on the copy, and follow
[restic's guide](https://restic.readthedocs.io/en/stable/077_troubleshooting.html).
