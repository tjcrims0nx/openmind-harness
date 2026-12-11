#!/usr/bin/env bash
# Used only in the protected signing job. No key or passphrase is logged.
set -euo pipefail
umask 077
manifest=${1:?manifest required}
out=${2:?output directory required}
primary=${OMH_LINUX_PRIMARY_FINGERPRINT:?primary fingerprint required}
subkey=${OMH_LINUX_SIGNING_FINGERPRINT:?signing fingerprint required}
[[ "$primary" =~ ^[A-F0-9]{40}$ && "$subkey" =~ ^[A-F0-9]{40}$ && "$primary" != "$subkey" ]]
[[ -n "${OMH_LINUX_SIGNING_SUBKEY:-}" && -n "${OMH_LINUX_SIGNING_PASSPHRASE:-}" ]] ||
  { echo 'Protected signing secrets are not configured' >&2; exit 1; }
work=$(mktemp -d)
export GNUPGHOME=$work/gnupg
mkdir -m 700 "$GNUPGHOME"
cleanup() {
  gpgconf --kill gpg-agent >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT
printf '%s' "$OMH_LINUX_SIGNING_SUBKEY" | base64 --decode | gpg --batch --quiet --import
unset OMH_LINUX_SIGNING_SUBKEY
# Require exactly one secret subkey and an unusable primary secret stub.
gpg --batch --with-colons --with-fingerprint --with-subkey-fingerprint --list-secret-keys |
  awk -F: -v primary="$primary" -v subkey="$subkey" '
    $1=="sec" { roots++; expected=primary; if ($15!="#") bad=1 }
    $1=="ssb" { subs++; expected=subkey; if ($15!="+" || $12 !~ /s/) bad=1 }
    $1=="fpr" && expected!="" { if ($10!=expected) bad=1; observed++; expected="" }
    END { exit !(roots==1 && subs==1 && observed==2 && !bad) }' ||
  { echo 'Expected only the pinned signing subkey, never the primary secret key' >&2; exit 1; }

mkdir -- "$out"
cp -- "$manifest" "$out/SHA256SUMS.txt"
printf '%s\n' "$OMH_LINUX_SIGNING_PASSPHRASE" |
  gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 --local-user "$subkey!" \
      --armor --detach-sign --output "$out/SHA256SUMS.txt.asc" "$out/SHA256SUMS.txt"
unset OMH_LINUX_SIGNING_PASSPHRASE
gpg --batch --export "$primary" > "$work/release.gpg"
gpg --batch --armor --export "$primary" > "$out/openmind-linux-release.asc"
status=$(gpgv --keyring "$work/release.gpg" --status-fd 1 -- "$out/SHA256SUMS.txt.asc" "$out/SHA256SUMS.txt" 2>/dev/null)
printf '%s\n' "$status" | awk -v subkey="$subkey" -v primary="$primary" '
  $1=="[GNUPG:]" && $2=="VALIDSIG" && $3==subkey && $NF==primary { checked++ }
  END { exit !(checked==1) }'
cp -- "$out/SHA256SUMS.txt" "$work/tampered.txt"
printf '\ntampered\n' >> "$work/tampered.txt"
if gpgv --keyring "$work/release.gpg" -- "$out/SHA256SUMS.txt.asc" "$work/tampered.txt" >/dev/null 2>&1; then
  echo 'Altered manifest unexpectedly verified' >&2; exit 1
fi
echo 'PASS: Pinned signing subkey verified the Linux manifest and rejected tampering.'
