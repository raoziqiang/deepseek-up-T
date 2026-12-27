#!/usr/bin/env bash
set -euo pipefail

SSH_USER="${ORCA_SSH_USER:-orca}"
SSH_HOME="/home/${SSH_USER}"

mkdir -p /run/sshd "${SSH_HOME}/.ssh"
chmod 700 "${SSH_HOME}/.ssh"

if [ -n "${ORCA_SSH_PUBLIC_KEY:-}" ]; then
  printf '%s\n' "${ORCA_SSH_PUBLIC_KEY}" > "${SSH_HOME}/.ssh/authorized_keys"
  chmod 600 "${SSH_HOME}/.ssh/authorized_keys"
fi
chown -R "${SSH_USER}:${SSH_USER}" "${SSH_HOME}/.ssh"

# Generate unique SSH host keys once on first container start; retain across restarts.
if [ ! -f /etc/ssh/ssh_host_ed25519_key ]; then
  ssh-keygen -A >/dev/null 2>&1
fi

exec /usr/sbin/sshd -D -e
