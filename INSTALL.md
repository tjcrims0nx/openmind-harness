# Install OpenMind Harness

## Windows and Linux desktop

Download your unsigned Windows or Linux package from the [desktop downloads table](README.md#-downloads). Check its SHA-256 against the matching filename in the [Desktop Beta 1 manifest](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.1/SHA256SUMS.txt). Older packages share the same filenames. For newer releases marked **GitHub build provenance verified**, also follow the [GitHub attestation checks](README.md#verify-desktop-build-provenance). The marker describes build origin; it does not mean the installers carry publisher signatures.

Quit running OMH processes before changing installations. Keep your Electron profile, workspace, evidence database and audit history. Follow the [platform-specific install and removal instructions](desktop/README.md#desktop-packages).

Set provider credentials in the desktop process environment before launch and select a provider in OpenUI. Follow the [native evidence plugin setup](desktop/README.md#set-up-the-read-only-evidence-plugin) for optional MCP.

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
