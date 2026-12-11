#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
tmp=$(mktemp -d /tmp/omh-gpg-test.XXXXXX)
export GNUPGHOME="$tmp/g"
mkdir -m 700 "$GNUPGHOME"
trap 'gpgconf --kill gpg-agent >/dev/null 2>&1 || true; rm -rf -- "$tmp"' EXIT
export OMH_LINUX_SIGNING_PASSPHRASE
OMH_LINUX_SIGNING_PASSPHRASE=$(openssl rand -hex 24)
printf '%s\n' "$OMH_LINUX_SIGNING_PASSPHRASE" | gpg --quiet --batch --pinentry-mode loopback --passphrase-fd 0 --quick-generate-key 'Disposable CI signing test' ed25519 cert 1d
primary=$(gpg --with-colons --list-keys | awk -F: '$1=="fpr"{print $10;exit}')
printf '%s\n' "$OMH_LINUX_SIGNING_PASSPHRASE" | gpg --quiet --batch --pinentry-mode loopback --passphrase-fd 0 --quick-add-key "$primary" ed25519 sign 1d
subkey=$(gpg --with-colons --list-keys | awk -F: '$1=="fpr"{last=$10} END{print last}')
export OMH_LINUX_PRIMARY_FINGERPRINT="$primary" OMH_LINUX_SIGNING_FINGERPRINT="$subkey"
export OMH_LINUX_SIGNING_SUBKEY
OMH_LINUX_SIGNING_SUBKEY=$(printf '%s\n' "$OMH_LINUX_SIGNING_PASSPHRASE" | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 --export-secret-subkeys "$subkey!" | base64 -w0)
printf '%s\n' 'Public checksum fixture' > "$tmp/sha.txt"
gpg --batch --armor --export "$primary" > "$tmp/public.asc"
bash scripts/sign-linux-release-manifest.sh "$tmp/sha.txt" "$tmp/signed" "$tmp/public.asc"
test "$(find "$tmp/signed" -type f | wc -l)" -eq 3
full=$(printf '%s\n' "$OMH_LINUX_SIGNING_PASSPHRASE" | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 --export-secret-keys "$primary" | base64 -w0)
if OMH_LINUX_SIGNING_SUBKEY="$full" bash scripts/sign-linux-release-manifest.sh "$tmp/sha.txt" "$tmp/should-not-exist" "$tmp/public.asc"; then exit 1; fi
test ! -e "$tmp/should-not-exist"
if OMH_LINUX_SIGNING_SUBKEY='' bash scripts/sign-linux-release-manifest.sh "$tmp/sha.txt" "$tmp/no-secret" "$tmp/public.asc"; then exit 1; fi
if bash scripts/sign-linux-release-manifest.sh "$tmp/sha.txt" "$tmp/no-key" "$tmp/not-present.asc"; then exit 1; fi
test ! -e "$tmp/no-key"
echo 'PASS: Real disposable subkey, rejected primary secret, rejected missing secrets.'
