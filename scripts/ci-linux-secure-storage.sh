#!/usr/bin/env bash
# Test-only: provide a real, isolated GNOME keyring to headless Linux Electron.
set -euo pipefail
[[ $# -gt 0 ]] || { echo 'A command is required' >&2; exit 2; }
keyring_home=$(mktemp -d)
trap 'rm -rf -- "$keyring_home"' EXIT
# Use one session for all app launches in the supplied command. Do not pass a
# keyring password to Electron, add an insecure backend, or use the host keyring.
export XDG_DATA_HOME="$keyring_home"
dbus-run-session -- bash -euo pipefail -c '
  printf "%s" "$(openssl rand -hex 32)" | gnome-keyring-daemon --unlock
  dbus-send --session --print-reply --reply-timeout=5000 \
    --dest=org.freedesktop.secrets /org/freedesktop/secrets org.freedesktop.DBus.Peer.Ping >/dev/null
  exec "$@"
' omh-ci-keyring "$@"
