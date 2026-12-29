# User guide

The app opens with a step-by-step guide. This page follows the same steps and explains the choices.
You can open the guide again from the bottom of the **Backups** page.

## The password of the app

The first visit chooses it, so open the app right after installing it. To change it, use **Change it** at the bottom of the
**Backups** page. Other browsers are then signed out. It is not the password of your backups.

**Forgot it?** Create an empty file named `reset-password` in the data folder of the app and restart the app. The next visit
chooses a new one, and your backups stay. On Umbrel, in the terminal (Settings → Advanced settings):

```sh
touch ~/umbrel/app-data/testnet5-backup-station/data/config/reset-password
```

Then restart the app from its icon.

## 1. Connect a server

A server is the computer with the files you want to protect.

1. Copy the command the app shows and run it on the server, signed in as the user that can read those files. It lets this
   app sign in, and nothing else is installed.
2. Type the address of the server, the user name and the SSH port (22 unless you changed it).
3. The app shows the identity of the server. Compare it with what the command below it prints on the server. After this,
   the app refuses any other computer that answers at the same address.

**Which user?** Best is one that can only read the files. A user that is an administrator, or a member of the `docker` group,
works too, but gives this app the same power. See [Security](security.md).

## 2. Alerts on Telegram (optional)

1. Open [@BotFather](https://t.me/BotFather) in Telegram, press **Start** and send `/newbot`.
2. Type a name, then a user name that ends in `bot`.
3. BotFather answers with a token. Paste it in the app.
4. Press the button that opens your bot, and press **Start** in Telegram. The app finds your chat by itself: there is no
   chat number to look for. If you pressed Start without that button, the app shows who wrote to the bot and asks if it is you.
5. Press **Send a test message** to see one arrive.

You get a message when:

| Message | When |
|---|---|
| ✅ Backup finished, with the number of files and the size | After every good backup. You can turn this one off |
| ⚠️ Failed, trying again | At the first failure. The app tries again every hour, up to three times |
| ❌ Failed again | When those tries are over. The next try is at the scheduled time |
| ⚠️ Finished, but some files could not be read | The user on the server has no permission for them |
| 🔌 Server cannot be used | After about half an hour without an answer, then once a day |
| 🔒 A password is needed | After a restart, once a day, if a password is kept only in memory |

The two reminders come between 9:00 and 20:00. Other messages at night arrive without a sound. If this device is off or has
no internet, it cannot warn you.

## 3. Create a backup

**What to protect.** *Immich* and *Nextcloud* fill in good settings. *This device* copies files from here to a server;
on Umbrel, first share the folder with the app in its settings. *Other folders* takes anything.

The app looks for Immich and Nextcloud on the server and fills in their folders. It asks Docker first, if the user may use it,
and otherwise looks for folders with their shape in the usual places. Check what it found before you go on. It warns you about
folders the user cannot read.

- **Immich:** the folder set as `UPLOAD_LOCATION`. Thumbnails and converted videos are skipped, because Immich can
  make them again. The database is included through the copy that Immich makes every night.
- **Nextcloud:** the data and config folders. Check the database command. Copying the files of a running
  database can give a broken copy, so the command writes a proper one first.

**When.** Every day or every week. If this device was off at that time, the backup runs when it is back.

**Backups to keep.** *All of them*, or *7 daily, 8 weekly and 12 monthly*. A file that did not change takes no extra space,
so keeping all is fine for photos.

**Encryption.** On unless you turn it off. It cannot be changed later for the same backup.

> Save the backup password outside this device and outside the server, for example in a password manager and on paper.
> Without it nobody can open the backups, not even you.

**Where to keep the password.**

| Choice | If this device is stolen | After a restart |
|---|---|---|
| On this device | The thief can open the backups | Nothing to do |
| Only in memory | The backups stay closed | You type the password once. Backups wait until then |
| On another server | The backups stay closed, unless that server is taken too and its disk is not encrypted | Nothing to do, if that server is on |

You can change this later in **Settings**. A password that was on the disk before may still be recoverable from an SSD: to
be safe against theft, create a new backup with another password and delete the old one.

## Everyday use

Each box on the shelf is a backup, oldest on the left. A dashed red box is one that failed, and the last one shows the next
date.

- **Get files back:** choose the day, open the folders and download a file, or a folder as a zip.
- **Back up now:** does not change the schedule.
- **Settings:** folders, schedule, where the password is kept. *Delete backup* erases all its copies.

The first backup takes the longest: about 100 GB can take one to three hours. You can close the page.

## When something is wrong

| The app says | What to do |
|---|---|
| Could not reach the server | Check that it is on, on the same network, and that its address did not change |
| Did not accept the key of this app | Run the command from **Servers** on it again, as the right user |
| Answered with a different identity | Normal only if you reinstalled the server. Then remove it and add it again. Otherwise stop: another machine is answering |
| A folder to back up is missing, or empty | Often a disk that is not mounted on the server. The app stops so an empty folder never looks like a good backup |
| The folder with the previous backups is missing | The disk of this device is not connected. The app never starts over by itself |
| The database command failed | Run the command on the server to see the full message |
| The check found a problem in the backups | The disk may be failing. Do not delete anything, and see [Getting everything back](recovery.md) |

## Updating and removing

Updating the app or umbrelOS keeps your backups. **Uninstalling the app from Umbrel deletes the backups stored in it.**
