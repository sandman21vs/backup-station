#!/bin/sh
# A pretend server for the tests. Files in /ctl turn SSH off or change its identity.
apk add --no-cache -q openssh-server openssh-sftp-server; adduser -D -s /bin/sh me; passwd -u me >/dev/null 2>&1
mkdir -p /home/me/.ssh; ssh-keygen -q -A
while :; do
	# Moved into place whole, so a sign-in never meets a half-written file
	if [ -f /ctl/key.pub ] && ! cmp -s /ctl/key.pub /home/me/.ssh/authorized_keys; then
		cp /ctl/key.pub /home/me/.ssh/new; chmod 700 /home/me/.ssh; chmod 600 /home/me/.ssh/new; chown -R me:me /home/me/.ssh
		mv /home/me/.ssh/new /home/me/.ssh/authorized_keys
	fi
	[ -f /ctl/newkey ] && { rm -f /etc/ssh/ssh_host_* /ctl/newkey; ssh-keygen -q -A; pkill sshd; }
	if [ -f /ctl/docker ]; then cp /ctl/docker /usr/bin/docker.new; chmod 755 /usr/bin/docker.new; mv /usr/bin/docker.new /usr/bin/docker; else rm -f /usr/bin/docker; fi
	if [ -f /ctl/off ]; then pkill sshd; else pgrep -x sshd >/dev/null || /usr/sbin/sshd -o AllowTcpForwarding=yes; fi
	ps -o args | grep -v grep > /ctl/ps.new; grep "[r]estic" /ctl/ps.new >> /ctl/ps
	sleep 0.3
done
