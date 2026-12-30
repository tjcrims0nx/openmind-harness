# OpenMind Harness Desktop

A **native Electron window** for the existing OMH local-first runtime and black and neon purple OpenUI chat interface, designed for **Windows and Linux**. The bundled JavaScript dashboard runs in a separate, short-lived Node process bound only to `127.0.0.1` on a random local port. Electron uses a sandboxed, context-isolated renderer with no Node access and denies external windows, navigations and browser permissions.

## Desktop packages

Use the [Windows and Linux desktop downloads](../README.md#-downloads) for the native runtime and OpenUI workspace. Check the downloaded file against the [Desktop Beta 1 manifest](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.1/SHA256SUMS.txt).

| OS | Current source build outputs | Notes |
| --- | --- | --- |
| Windows | NSIS installer (`.exe`) and portable `.exe` | Installer may trigger SmartScreen until signed |
| Linux | `.AppImage` and `.deb` | Depends on desktop session/system Electron libraries |

Verify and install the package for your platform.

- **Windows x64 installer** · Verify `OMH-Desktop-0.1.0-win-x64.exe` with `Get-FileHash .\OMH-Desktop-0.1.0-win-x64.exe -Algorithm SHA256`. Run the installer. To uninstall, select OpenMind Harness in Windows Settings → Apps.
- **Windows x64 portable** · Verify `OMH-Desktop-0.1.0-win-x64-portable.exe` with the same PowerShell command using the portable filename. Run it directly. Quit the app and delete the EXE to remove it. User settings are stored separately.
- **Linux AppImage** · Verify `OMH-Desktop-0.1.0-linux-x86_64.AppImage` with `sha256sum`, then run `chmod +x OMH-Desktop-0.1.0-linux-x86_64.AppImage` and `./OMH-Desktop-0.1.0-linux-x86_64.AppImage`. Quit and delete the file to remove it.
- **Linux amd64** · Check the DEB with `sha256sum OMH-Desktop-0.1.0-linux-amd64.deb`. On Ubuntu, install with `sudo apt install ./OMH-Desktop-0.1.0-linux-amd64.deb`, launch `openmind-harness-desktop`, and remove with `sudo apt purge openmind-harness-desktop`.

Automated build: [Desktop packages](../.github/workflows/desktop-packages.yml). Artifacts appear under the completed GitHub Actions run, separately for each operating system, with a SHA256SUMS.txt manifest. The Windows portable executable has a separate filename from the NSIS installer so both survive packaging. CI builds OpenUI before packaging and checks that its chat composer renders in Electron before taking screenshots. The workflow captures **real running Electron app screenshots** (`omh-chat-desktop.png` and `omh-chat-mobile.png`) using a Linux display server and uploads them as `omh-electron-real-screenshots`. The packaging screenshots show the initial chat screen. **A green packaging job proves the artifact was created; opening it successfully requires a per-OS launch test.** These packages do not bundle an AI model, Ollama, or a background worker service.

For build `485b378`, the Windows and Linux installed tests exercised streaming, full application restart and uninstall. [Installed-app checks and screenshots](https://github.com/tjcrims0nx/openmind-harness/actions/runs/48684916678)

## Run from source

Requires Node.js 24+ and npm plus a supported desktop graphical session:

```sh
git clone https://github.com/tjcrims0nx/openmind-harness.git
cd openmind-harness/frontend-next
npm install
npm run build
cd ../desktop
npm install
npm --prefix bridge-sdk ci
npm --prefix bridge-sdk run build
npm start
```

For packaging, run `npm run dist:win` or `npm run dist:linux` on the corresponding operating system. Generated builds are ignored in `dist/desktop/`. No privileged installer action is performed by `npm start`.

## Chat model setup

For local chat, start Ollama, set `OMH_OLLAMA_MODEL` to an installed model before launching the app, and select **Ollama (local)**.

The desktop app's **Chat** tab communicates with the local dashboard's `/api/chat` endpoint. The server itself contacts approved hosted providers; secrets are read from the desktop process environment and are **never delivered to the renderer**. Set one or more provider environment variables **before launching Electron** (or configure the parent process through your credential manager):

- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`
- `GROQ_API_KEY`, `TOGETHER_API_KEY`, `OPENROUTER_API_KEY`
- `ZAI_API_KEY`, `MOONSHOT_API_KEY`, `DASHSCOPE_API_KEY`

The Chat selector shows only configured providers as available; it requires explicit provider selection and does not silently sign you in to a hosted AI service. Server-side model overrides are optional (for example `OMH_CHAT_OPENAI_MODEL`). Model names and provider billing/availability must be verified for your account. This chat endpoint uses native provider authentication; you do not need a ChatGPT login first.

**Local runtime:** The app starts the bundled local dashboard service and reads the OMH state from `OMH_STATE_DIR` or `<app data>/workspace/.omh`. To show your existing tasks and queues, set `OMH_STATE_DIR` before launch. The desktop app does not automatically start agent jobs . The optional read-only evidence MCP starts when enabled and stops with the dashboard; bounded retries stop on shutdown. See [plugin documentation](../plugins/omjb-mcp/README.md).


## Security and limits

The dashboard process claims a local ownership record named `dashboard-owner.lock` in both its canonical state directory and native evidence configuration directory. A competing desktop or standalone CLI dashboard using either directory is rejected before it can start MCP. The records intentionally remain after exit; a subsequent dashboard may replace them only after the recorded PID is proven dead. Unreadable or live owners fail closed. Use separate local state and configuration directories for independent profiles; do not remove an ownership record while its owner is live or use this protection as a network-filesystem lock. Older versions do not participate in this protocol, so close them before upgrading. The worker daemon retains its own independent lock.

- Local dashboard binds to `127.0.0.1`; chat POSTs require same-origin and a fresh CSRF token.
- Provider model IDs are fixed or read from validated **server-side** settings; the browser cannot choose arbitrary upstream URLs, submit tool-call roles or gain shell access.
- Conversation history and unsent drafts are checkpointed by Electron's main process in `chat-checkpoint.v1` under the Electron user-data directory. The file uses OS-backed `safeStorage` encryption and a temporary-file write, sync and rename. On Linux, only `gnome_libsecret`, `kwallet`, `kwallet5` or `kwallet6` are accepted; insecure fallback storage is rejected. If encryption or persistence is unavailable, recent changes remain in memory with a warning; existing corrupt or unreadable checkpoints are preserved, not silently replaced. The selected provider receives submitted chat messages; local encryption does not restrict its retention policy. If a saved profile cannot be read at startup, Settings offers **Retry loading saved chats**. After restoring access to the file or OS key store, confirm the retry to load your saved conversation and draft. A successful retry replaces the current in-memory conversation. A failed retry leaves it available.
- A renderer crash opens a recovery-only page. File → Retry OpenUI restores the stable transcript/draft without restarting the runtime. If the runtime itself exits, its former loopback URL loses IPC/navigation trust; quit and restart the application. A recovery document or foreign frame cannot access the checkpoint.
- An interrupted stream is not marked complete. Visible partial text and the original draft are preserved, with incomplete messages excluded from subsequent provider context. The user must explicitly resubmit; OMH does not automatically replay partial replies or switch providers.
- Electron cannot access the Node process from its renderer. The spawned runtime is terminated on application quit.
- App installers are **unsigned** until official platform signing certificates and release verification are configured.

The current desktop package is a standalone shell with local provider chat and runtime visibility—not all future Lab features. The iPad/iPhone client remains in `omh-iOS`.

### Signing and package identity

The public desktop beta is distributed without publisher verification. The SHA-256 digests identify the exact release files. A matching digest alone does not authenticate the publisher. Current CI sets `CSC_IDENTITY_AUTO_DISCOVERY=false` and uploads unsigned artifacts.

| Target | Published package identity | Verification for a signed release |
| --- | --- | --- |
| Windows x64 | NSIS installer and portable EXE for OpenMind Harness, version 0.1.0 | Inspect `Get-AuthenticodeSignature -LiteralPath <file>` for both installer and portable EXE. Require a valid signature from the intended publisher and a trusted timestamp. |
| Debian amd64 | Package `openmind-harness-desktop`, version `0.1.0`; executable `/usr/bin/openmind-harness-desktop` | Compare the DEB digest, inspect control fields with `dpkg-deb --info`, install through apt, and verify the installed paths with `dpkg-query -L openmind-harness-desktop`. |

Windows publisher signing requires a code-signing identity and authorized access to its protected signing key or service. Provide these only to the protected release job using the signing service or CI secret store. Pull-request builds use the unsigned path. The public beta has no signed APT repository.


### Set up the read-only evidence plugin

Quit the app first. With Node.js 22 or later, run the bundled
`resources/omh-runtime/scripts/provision-native-evidence.mjs` using the absolute path to
your existing evidence database:

```text
node "<app directory>/resources/omh-runtime/scripts/provision-native-evidence.mjs" "<absolute database path>"
```

Run it as the same user and with the same configuration home as the app. If provisioning
reports a legacy audit journal, close all Harness processes and run the bundled
`migrate-evidence-audit.mjs --offline` from the same scripts directory before retrying
provisioning. Do not delete the old journal. Provisioning does not enable the plugin.
Relaunch the app, open **Plugins**, and select **Enable** with your local administrator token.

### Isolated pinned MCP integration candidate

This branch builds a desktop-only SDK client from the transport design in
[`omh-mcp-bridge@39b0f9a`](https://github.com/tjcrims0nx/omh-mcp-bridge/tree/39b0f9a8d9872077524c5c99e5721aba1deff367).
The SDK version and transitive dependencies are locked in
`bridge-sdk/package-lock.json`. The SDK attaches to the existing supervised
stdio child; it does not launch a second server, expose tools to models, or
introduce a remote listener. The installer-managed profile, administrator and
Origin/CSRF requirements, five-tool read-only boundary, and Blackfrost-AI’s
[Apache-2.0 audit implementation and attribution](../modules/bridge-audit/UPSTREAM.md)
remain intact. The older stdio client is kept for portable and CLI compatibility but is
excluded from desktop packages. Mobile runtimes do not select this SDK client.

Closing a local authorized request sends an SDK cancellation notification
to the same child. CI tests it with an actual SQLite lock and confirms
authorization, journal integrity, reconnect, unchanged evidence, and pinned
revision/package hashes in both installed apps.

### Installed chat verification

Release candidate verification checks the actual Windows NSIS and Linux DEB
installations with a controlled loopback upstream through the normal Ollama
provider route. The test waits for a rendered first chunk before completing the
stream, observes a real upstream disconnect after Stop, checks credential
isolation, and verifies encrypted conversation and draft recovery after restart.
It requires no provider key and does not bypass the dashboard or renderer.

The separate installed live-chat workflow checks the configured live provider on both platforms; native Gemini connectivity also remains a separate check. At the application transport layer, Gemini HTTP 429/503 responses before streaming starts may be retried at most twice, within the existing request deadline and respecting Retry-After. Once streaming begins, OMH never replays a partially delivered response.

For CI only, a confirmed Gemini 503 may trigger up to two full acceptance retries, with 10- and 20-second backoff plus jitter. A midstream retry requires the UI to report interruption and preserve the partial reply and original draft in its checkpoint first. Each retry launches a fresh disposable test profile, repeats the full assertions and saves sanitized attempt evidence. Non-503 failures, failed recovery assertions or exhausted retries remain failures. No live provider substitution occurs. This is not an automatic retry of a real user's conversation.

Verified baseline [`907ce8c`](https://github.com/tjcrims0nx/openmind-harness/commit/907ce8c785ac3aca215b41dfcaaadbf3ae419cf8): [live acceptance](https://github.com/tjcrims0nx/openmind-harness/actions/runs/48619680394) passed on Windows and Linux. Windows experienced a real midstream 503, verified partial recovery and passed on attempt two; Linux passed on attempt one. [Release verification](https://github.com/tjcrims0nx/openmind-harness/actions/runs/48619680320) also passed. Controlled loopback tests are deterministic transport fixtures, not live inference or substitutes for real MCP acceptance. Optional older published-binary checks were skipped. That historical run predates the singleton and privacy changes in the current candidate.

### Chat privacy

Saving is off until you choose **Settings → Chat privacy → Enable encrypted
saving** and confirm. Without consent, chats and drafts stay in app memory and
can survive a renderer reload but not a full quit. When enabled, the encrypted
local checkpoint also keeps prior conversations when you start a new chat.
Open or delete a saved conversation from Settings.

**Turn off saving** removes the saved checkpoint and clears the active chat,
draft, and saved list. **Delete all chats and drafts** clears the same data
without turning off a previously enabled setting. Neither action changes
provider credentials. Older prerelease checkpoints without an explicit consent
record are not restored; choosing to enable saving replaces such a checkpoint
with the current conversation. Deletion is not a secure erase of backups.

### Local Python analysis (development candidate)

In **Settings → Local Python analysis**, type or paste a short Python script
and select **Review and run Python**. The native dialog approves one run
only. The result is local text and is not added to the chat or sent to a
provider. This first workbench does not import saved documents into Python.

Linux requires system Python, Bubblewrap with its required isolation options,
and OS-backed secure storage. If the isolation probe or secure audit fails,
there is no direct-interpreter fallback. Linux allows one sandbox process
with no subprocesses or threads, read-only system runtime, isolated network,
a 16 MiB temporary volume, and CPU, memory, time and output limits. The app
allows only one active run and at most four run starts in a rolling minute
per running desktop profile. Restarting the app resets that admission window.

The audit stores event type, platform, time and an opaque run ID, not code,
results, paths, credentials, or provider data. Its authentication key is
protected by OS-backed secure storage. An authenticated chain detects edits
and partial truncation; replacing the entire journal with an older authentic
snapshot requires an independent rollback anchor to detect.

Windows uses checksum-pinned CPython under a WASI host, not the system Python
or the experimental AppContainer backend. Only packaged Windows builds with
a sealed runtime inventory and a passing startup probe offer execution.
The sandbox sees only read-only standard-library files, bounded streams and
no host filesystem, network, registry or process capabilities. A Windows
Job contains the host process itself. Native installed-app verification is
required before any release.


### Analyze a chat attachment locally with Python

In a verified Windows/Linux desktop build with a Python sandbox, attach a text or CSV file in **Chat**. Choose **Analyze locally** next to its name to move to the workbench without sending the file to a model. Text extracted by the chat uploader from supported Office formats also works; direct access to Office binaries, PDFs and images is not supported. The workbench accepts one UTF-8 text input up to 20 KiB. Read it as the string `omh_input` (for CSV, use `csv.DictReader(io.StringIO(omh_input))`).

Review the script and the selected file in the one-run native prompt. The prompt fingerprints both exact inputs. The sandbox does not receive a path or access to other attachments. Closing the workbench clears the selected input and results; chat checkpoints still do not retain attachment contents.

**Download output text** saves the script’s plain text standard output. For an inline bar chart and a downloadable PNG, print a final line with the prefix `OMH_CHART_V1 ` followed by JSON containing `title`, `labels` and `values` (1–12 corresponding labels and finite numbers). No script-generated HTML, SVG, executable artifacts or filesystem mounts are accepted. The existing run, time and output limits still apply.

### Provider models
Select a provider, then its model in Chat, or use Settings → Providers. The configured model is preselected. To permit other models on the runtime's credentials, set the provider’s existing model variable with the suffix `_ALLOWLIST` to a comma-separated list of exact IDs, with no spaces (for example `OMH_CHAT_GEMINI_MODEL_ALLOWLIST`). At most 32 additional IDs are accepted. A bad explicit default disables the provider instead of silently selecting another model. Per-provider menu choices stay in this window, not in saved conversations.

Selecting another available managed provider checks its catalog at the fixed provider origin. **Discover models** refreshes it. It reports the intersection of the provider list and locally approved IDs; listing does not guarantee entitlement or availability at send time. Nothing switches automatically after a catalog error. Unsupported providers continue using runtime configuration. No API key or arbitrary destination can be supplied by the browser.


**Personal provider connection (native desktop).** In Settings → Providers choose a provider and enter your own key plus its canonical HTTPS chat URI or corresponding API base. Confirm the destination in the native dialog. Keys stay in this desktop session only and are forgotten on reload, quit or **Forget**. Select the personal connection explicitly in Chat. After confirmation the app checks the catalog automatically. Open **Choose model** to filter and select an ID, or type one directly. **Discover models** refreshes the list. Choosing a model sends no chat. Unsupported lists still permit manual entry. Listed IDs do not prove entitlement or current service availability.

Ten named provider routes restrict keys to their respective endpoints. **Custom endpoint** accepts an OpenAI-compatible HTTPS API base or chat completions URI. Verify the exact recipient before confirming. The app queries the sibling models path on that service only. Redirects and credential sharing between providers are disabled. No personal credential is sent to the local dashboard or a managed web server. Managed credentials remain server-side and retain their existing model policy; sending in personal mode never falls back to them.

Personal connections do not automatically retry billable chat requests or switch models. HTTP 503 usually means the provider is temporarily unavailable; retry the same model later. HTTP 429 can also reflect exhausted quota. Neither status alone proves the key was rejected.
