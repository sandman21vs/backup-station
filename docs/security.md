# Security

## What the app holds

| What | Where | Why |
|---|---|---|
| SSH key | `/data/ssh`, readable only by the app | To sign in to your servers |
| Backup passwords | Where you chose: `/data/state.json`, memory, or a file on another server | To write and check the backups |
| Telegram token | `/data/state.json` | To send the messages |
| API keys | Only their hashes, in `/data/state.json` | To recognise them |

## If someone steals this device

- **Password on this device:** they can open the backups.
- **Password only in memory:** they cannot. The password is gone when the power is. What is on the disk is a slow hash
  (scrypt) used to check what you type, so use the generated password or another long one.
- **Password on another server:** they cannot, unless they plug the device into your network while that server is on, or
  take that server too and its disk is not encrypted.

Memory can be written to the disk when a device runs low, in a swap file. The Umbrel package and the Docker example forbid
that for this app. When it is not forbidden, the app says so next to the choice.

**In all cases** the thief has the SSH key. Delete the `backup-station` line from `~/.ssh/authorized_keys` on your servers.

None of this protects against someone who controls the device while it is running.

## If someone breaks into this device over the network

They can do on your servers whatever the user of the app can do there. So:

- Use a user made for this, that can only read the files. Not an administrator, and not in the `docker` group, which has the
  same power. The app then cannot ask Docker where a program keeps its files, and looks for the folders instead.
- The key can only be used to run commands and for the tunnel of the backup. It has no terminal and no agent forwarding.

## If someone breaks into a server

The server never gets access to the disk of this device. During a backup it reaches a receiver that exists only for that
time, with a new random password, and that can add data but not delete or change it. Earlier backups stay safe. The
password of that one backup is in the memory of the server while it runs, so use different passwords for different servers.

## On your network

Until somebody chooses the password, whoever opens the page first can. Open the app right after installing it. On Umbrel, only
people signed in to the Umbrel get that far.

The page uses plain HTTP, as other Umbrel apps do. Do not open it to the internet: use a VPN such as Tailscale. API keys
travel the same way.

## Found a problem?

Report it in private under **Security → Report a vulnerability** in the repository on GitHub, not in a public issue.
