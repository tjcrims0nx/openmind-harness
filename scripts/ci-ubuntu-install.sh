#!/usr/bin/env bash
# CI only: use a fresh, signed Ubuntu archive index, independent of runner
# image source configuration. Never weaken APT signature verification.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
. /etc/os-release
test "$ID" = ubuntu
test "$VERSION_CODENAME" = noble
test "$(dpkg --print-architecture)" = amd64
test "$#" -gt 0
keyring=/usr/share/keyrings/ubuntu-archive-keyring.gpg
test -r "$keyring"
apt_dir=$(mktemp -d /tmp/omh-apt.XXXXXXXX)
trap 'sudo rm -rf -- "$apt_dir"' EXIT
chmod 755 "$apt_dir"
mkdir "$apt_dir/lists"
cat > "$apt_dir/ubuntu.sources" <<'EOF'
Types: deb
URIs: https://archive.ubuntu.com/ubuntu
Suites: noble noble-updates
Components: main restricted universe multiverse
Architectures: amd64
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg

Types: deb
URIs: https://security.ubuntu.com/ubuntu
Suites: noble-security
Components: main restricted universe multiverse
Architectures: amd64
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
EOF
options=(
  -o "Dir::Etc::sourcelist=$apt_dir/ubuntu.sources"
  -o Dir::Etc::sourceparts=-
  -o "Dir::State::lists=$apt_dir/lists"
  -o Acquire::Retries=3
  -o Acquire::Languages=none
  -o APT::Update::Error-Mode=any
)
sudo apt-get "${options[@]}" update
sudo apt-get "${options[@]}" -y install "$@"
