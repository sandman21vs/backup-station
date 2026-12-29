#!/bin/sh
# A pretend server for the tests. Files in /ctl turn SSH off or change its identity.
apk add --no-cache -q openssh-server openssh-sftp-server; adduser -D -s /bin/sh me; passwd -u me >/dev/null 2>&1
mkdir -p /home/me/.ssh; ssh-keygen -q -A
while :; do
	[ -f /ctl/key.pub ] && { cp /ctl/key.pub /home/me/.ssh/authorized_keys; chown -R me:me /home/me/.ssh; chmod 700 /home/me/.ssh; chmod 600 /home/me/.ssh/authorized_keys; }
	[ -f /ctl/newkey ] && { rm -f /etc/ssh/ssh_host_* /ctl/newkey; ssh-keygen -q -A; pkill sshd; }
	if [ -f /ctl/off ]; then pkill sshd; else pgrep -x sshd >/dev/null || /usr/sbin/sshd -o AllowTcpForwarding=yes; fi
	ps -o args | grep -v grep > /ctl/ps.new; grep "[r]estic" /ctl/ps.new >> /ctl/ps
	sleep 0.3
done
