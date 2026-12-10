# Install OpenMind Harness

## Release versus candidate

Published beta packages are unchanged. The upcoming desktop integration is tracked in [PR #91](https://github.com/tjcrims0nx/openmind-harness/pull/91); its CI artifacts are unsigned test builds, not a new release. Review the exact revision and checksum before using a candidate. Quit existing OMH processes before changing installations; retain the Electron profile, workspace, evidence database and audit history.

## Windows and Linux desktop

Use the native packages from [Releases](https://github.com/tjcrims0nx/openmind-harness/releases). Verify published SHA-256 checksums before installing unsigned beta packages. See [desktop installation and removal](desktop/README.md). Set provider credentials in the desktop process environment before launch and select a provider in OpenUI. Follow the [native evidence plugin setup](desktop/README.md#set-up-the-read-only-evidence-plugin) for optional MCP.

## Native source installation

Requires Node.js 22+ and npm. Clone a trusted checkout.

Linux:
```sh
bash linux-setup.sh --no-launch
```

Windows PowerShell:
```powershell
.\windows-setup.ps1 -NoLaunch
```

Omit the no-launch option to start the local dashboard. Setup builds OpenUI if necessary and installs the native runtime into a dedicated per-user directory.

```sh
node scripts/install-native-runtime.mjs --dry-run
node scripts/install-native-runtime.mjs --check
```

Dry-run prints the destination without installing. Check validates an existing installation. The installer refuses to overwrite an existing destination; choose a new absolute OMH_NATIVE_INSTALL_DIR for a source upgrade. Preserve existing state, credentials and evidence databases. Do not delete old profiles or automatically import legacy approvals.

## Migration

OpenCode execution and its setup scripts have been retired. Existing legacy installations are not automatically removed or modified. Evidence audit history must be migrated offline using the native migration utility before activating a native evidence profile. See [runtime documentation](docs/omh-runtime.md).

Mobile and macOS are outside this desktop installation guide.
