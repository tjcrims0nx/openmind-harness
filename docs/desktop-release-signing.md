# Desktop release signing
This workflow produces a detached OpenPGP signature for the Linux checksum manifest
and the corresponding public key. It does not publish a release or sign Windows EXEs.

## One-time Linux setup
On a trusted offline computer, create a passphrase-protected certification key
and a signing-only subkey. Record the two full fingerprints, keep the primary
private key and revocation certificate backed up offline, and independently
publish the **primary fingerprint** for users. Use a project identity, not a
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
After full **Release candidate verification** passes from the protected default
branch, dispatch **Sign verified Linux release manifest** on that branch with
the verification run ID. A release reviewer must approve the protected job.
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
Windows uses Authenticode with a verified publisher certificate and trusted timestamp.
A locally generated self-signed certificate is not a public publisher identity.
Use an approved public-trust provider, such as Microsoft Artifact Signing, and
verify the expected publisher and timestamp on the installed executable and both
distributed EXEs. Recompute checksums and provenance after signing, then rerun
installed-app acceptance using those exact signed bytes.
