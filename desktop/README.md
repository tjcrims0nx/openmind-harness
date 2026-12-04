# OpenMind Harness Desktop

A **native Electron window** for the existing OMH local-first runtime and black and neon purple OpenUI chat interface, designed for **Windows and Linux**. The bundled JavaScript dashboard runs in a separate, short-lived Node process bound only to `127.0.0.1` on a random local port. Electron uses a sandboxed, context-isolated renderer with no Node access and denies external windows, navigations and browser permissions.

## Desktop packages

[Download unsigned beta v0.1.0-beta.2](https://github.com/tjcrims0nx/openmind-harness/releases/tag/v0.1.0-beta.2). Compare each download with the matching filename in [SHA256SUMS.txt](https://github.com/tjcrims0nx/openmind-harness/releases/download/v0.1.0-beta.2/SHA256SUMS.txt). Windows targets x64 and Linux targets amd64/x86_64.

| OS | Current source build outputs | Notes |
| --- | --- | --- |
| Windows | NSIS installer (`.exe`) and portable `.exe` | Installer may trigger SmartScreen until signed |
| Linux | `.AppImage` and `.deb` | Depends on desktop session/system Electron libraries |

For the published beta:

- **Windows x64 installer** · Verify `OMH-Desktop-0.1.0-win-x64.exe` with `Get-FileHash .\OMH-Desktop-0.1.0-win-x64.exe -Algorithm SHA256`. Run the installer. To uninstall, select OpenMind Harness in Windows Settings → Apps.
- **Windows x64 portable** · Verify `OMH-Desktop-0.1.0-win-x64-portable.exe` with the same PowerShell command using the portable filename. Run it directly. Quit the app and delete the EXE to remove it. User settings are stored separately.
- **Linux AppImage** · Verify `OMH-Desktop-0.1.0-linux-x86_64.AppImage` with `sha256sum`, then run `chmod +x OMH-Desktop-0.1.0-linux-x86_64.AppImage` and `./OMH-Desktop-0.1.0-linux-x86_64.AppImage`. Quit and delete the file to remove it.
- **Linux amd64** · Check the DEB with `sha256sum OMH-Desktop-0.1.0-linux-amd64.deb`. On Ubuntu, install with `sudo apt install ./OMH-Desktop-0.1.0-linux-amd64.deb`, launch `openmind-harness-desktop`, and remove with `sudo apt purge openmind-harness-desktop`.

Automated build: [Desktop packages](../.github/workflows/desktop-packages.yml). Artifacts appear under the completed GitHub Actions run, separately for each operating system, with a SHA256SUMS.txt manifest. The Windows portable executable has a separate filename from the NSIS installer so both survive packaging. CI builds OpenUI before packaging and checks that its chat composer renders in Electron before taking screenshots. The workflow captures **real running Electron app screenshots** (`omh-chat-desktop.png` and `omh-chat-mobile.png`) using a Linux display server and uploads them as `omh-electron-real-screenshots`. The packaging screenshots show the initial chat screen. **A green packaging job proves the artifact was created; opening it successfully requires a per-OS launch test.** These packages do not bundle the OpenCode binary, an AI model, Ollama, or a background worker service.

Beta 2 includes the streaming OpenUI dashboard. Clean Windows and Linux runners installed the NSIS and DEB packages, displayed a reply in two chunks on first launch and after restart, then verified removal. [Installed-app checks and screenshots](https://github.com/tjcrims0nx/openmind-harness/actions/runs/47163321483)

## Run from source

Requires Node.js 24+ and npm plus a supported desktop graphical session:

```sh
git clone https://github.com/tjcrims0nx/openmind-harness.git
cd openmind-harness/frontend-next
npm install
npm run build
cd ../desktop
npm install
npm start
```

For packaging, run `npm run dist:win` or `npm run dist:linux` on the corresponding operating system. Generated builds are ignored in `dist/desktop/`. No privileged installer action is performed by `npm start`.

## Chat model setup

For local chat, start Ollama, set `OMH_OLLAMA_MODEL` to an installed model before launching the app, and select **Ollama (local)**.

The desktop app's **Chat** tab communicates with the local dashboard's `/api/chat` endpoint. The server itself contacts approved hosted providers; secrets are read from the desktop process environment and are **never delivered to the renderer**. Set one or more provider environment variables **before launching Electron** (or configure the parent process through your credential manager):

- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`
- `GROQ_API_KEY`, `TOGETHER_API_KEY`, `OPENROUTER_API_KEY`
- `ZAI_API_KEY`, `MOONSHOT_API_KEY`, `DASHSCOPE_API_KEY`

The Chat selector shows only configured providers as available; it requires explicit provider selection and does not silently sign you in to a hosted AI service. Server-side model overrides are optional (for example `OMH_CHAT_OPENAI_MODEL`). Model names and provider billing/availability must be verified for your account. This chat endpoint is independent from OpenCode's own provider auth; you do not need a ChatGPT login first.

**Local runtime:** The app starts the bundled local dashboard service and reads the OMH state from `OMH_STATE_DIR` or `<app data>/workspace/.omh`. To show your existing tasks and queues, set `OMH_STATE_DIR` before launch. The desktop app does not automatically start agent jobs or the OpenCode daemon. The optional read-only evidence MCP starts when enabled and stops with the dashboard; bounded retries stop on shutdown. See [plugin documentation](../plugins/omjb-mcp/README.md).


## Security and limits

- Local dashboard binds to `127.0.0.1`; chat POSTs require same-origin and a fresh CSRF token.
- Provider model IDs are fixed or read from validated **server-side** settings; the browser cannot choose arbitrary upstream URLs, submit tool-call roles or gain shell access.
- Messages exist in the browser's memory for the open conversation. They are sent to the selected provider; they are not stored by OMH in a chat database.
- Electron cannot access the Node process from its renderer. The spawned runtime is terminated on application quit.
- App installers are **unsigned** until official platform signing certificates and release verification are configured.

The current desktop package is a standalone shell with local provider chat and runtime visibility—not the complete OpenCode executable or all future Lab features. The iPad/iPhone client remains in `omh-iOS`.

### Signing and package identity

The public desktop beta is distributed without publisher verification. The SHA-256 digests identify the exact release files. A matching digest alone does not authenticate the publisher. Current CI sets `CSC_IDENTITY_AUTO_DISCOVERY=false` and uploads unsigned artifacts.

| Target | Published package identity | Verification for a signed release |
| --- | --- | --- |
| Windows x64 | NSIS installer and portable EXE for OpenMind Harness, version 0.1.0 | Inspect `Get-AuthenticodeSignature -LiteralPath <file>` for both installer and portable EXE. Require a valid signature from the intended publisher and a trusted timestamp. |
| Debian amd64 | Package `openmind-harness-desktop`, version `0.1.0`; executable `/usr/bin/openmind-harness-desktop` | Compare the DEB digest, inspect control fields with `dpkg-deb --info`, install through apt, and verify the installed paths with `dpkg-query -L openmind-harness-desktop`. |

Windows publisher signing requires a code-signing identity and authorized access to its protected signing key or service. Provide these only to the protected release job using the signing service or CI secret store. Pull-request builds use the unsigned path. The public beta has no signed APT repository.

### Local MCP API

Open **Settings → MCP access → List MCP tools** to inspect schemas and run a tool with JSON arguments. The endpoint shown there accepts MCP JSON-RPC over HTTP POST, including initialization, notifications, ping, tool discovery and tool calls. It shares the running dashboard's workspace. Connected evidence plugins contribute their verified read-only tools; registration and enablement use the existing plugin controls.

For another local client, open **Plugin client credentials → Create client token**. The token can be revoked here and expires when the runtime exits. For a persistent operator-managed credential, set `OMH_MCP_TOKEN` to a random secret of at least 32 bytes before starting OMH. Configure the client with the displayed loopback URL and an `Authorization: Bearer` header containing that secret. The dashboard itself uses its same-origin session. The endpoint is stateless and returns JSON responses.
