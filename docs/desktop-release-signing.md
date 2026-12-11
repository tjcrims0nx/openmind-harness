# Desktop release signing
This workflow produces a detached OpenPGP signature for the Linux checksum manifest
and the corresponding public key. It does not publish a release or sign Windows EXEs.

## One-time Linux setup
On a trusted offline computer, create a passphrase-protected certification key
and a signing-only subkey. Record the two full fingerprints, keep the primary
private key and revocation certificate backed up offline, and independently
publish the **primary fingerprint** for users. Commit **only** the armored public
key to `keys/openmind-linux-release.asc`. Do not commit a placeholder key. Use a project identity, not a
personal email address unless you intend to disclose it.

Create a GitHub environment named `linux-release-signing`. Restrict deployment to
the protected default branch, require a release reviewer, disallow self-approval
where available, and restrict who can edit the workflow. Do not use repository-wide
secrets or run this workflow in PRs. A maintainer with permission to set secrets
can upload the encrypted **subkey only** straight from a trusted terminal:

```sh
gpg --export-secret-subkeys "${SIGNING_FINGERPRINT}!" | base64 | tr -d '\n' |
  gh secret set OMH_LINUX_SIGNING_SUBKEY --env linux-release-signing --repo tjcrims0nx/openmind-harness
```

Set the passphrase via the GitHub environment's private secret form as
`OMH_LINUX_SIGNING_PASSPHRASE`. Set the non-secret environment variables
`OMH_LINUX_PRIMARY_FINGERPRINT` and `OMH_LINUX_SIGNING_FINGERPRINT` to the uppercase
full fingerprints. Never use `--export-secret-keys` for CI or put secret values
in files committed to the repository, chat, workflow inputs, or command-line flags.

## Run and verify
After secure setup and repository review, set the repository variable
`OMH_LINUX_RELEASE_SIGNING_ENABLED=true`. Dispatch **Release candidate verification**
on the protected default branch. After full verification passes, the same run
automatically queues Linux signing; a release reviewer must approve the protected job.
PRs and non-default branches never receive the signing secrets.
It rechecks the manifest and the provenance of the two exact Linux packages and
the manifest from that run. Download its artifact: only the checksum manifest,
detached signature and public key are included. A separate release approval
is still required before anything is published. For independent verification,
confirm the primary key fingerprint against the trusted published value before
importing the public key, then run:

```sh
gpg --show-keys --fingerprint openmind-linux-release.asc
gpg --import openmind-linux-release.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
sha256sum --strict --check SHA256SUMS.txt
```

## Windows
Windows installers intentionally remain unsigned and do not require a signing
certificate. Verify their SHA-256 checksums and GitHub build attestations; neither
is a Windows publisher signature.
