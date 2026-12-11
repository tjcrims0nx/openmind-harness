> [!WARNING]
> **BETA — ACTIVE TESTING REQUIRED**
>
> OpenMind Harness is currently in beta and requires further testing and validation. Features, integrations, and platform support may be incomplete, unstable, or change without notice. Expect bugs; verify behavior in a non-production environment before relying on it for important work. Please report reproducible issues through [GitHub Issues](https://github.com/tjcrims0nx/openmind-harness/issues).

<p align="center">
  <img src="docs/images/omh-hero-mcp.webp" alt="OpenMind Harness · local AI runtime, agents, providers and MCP" width="100%">
</p>

<h1 align="center">OpenMind Harness</h1>
<p align="center"><strong>One workspace. Your models. Your agents. Your tools.</strong></p>
<p align="center"><sub>Local-first AI orchestration • Multi-provider • MCP • Workflows • Windows/Linux desktop</sub></p>

<p align="center">
  <a href="https://github.com/tjcrims0nx/openmind-harness/actions/workflows/omh-modules.yml"><img src="https://github.com/tjcrims0nx/openmind-harness/actions/workflows/omh-modules.yml/badge.svg" alt="Module tests"></a>
  <a href="https://github.com/tjcrims0nx/openmind-harness/actions/workflows/portable-packages.yml"><img src="https://github.com/tjcrims0nx/openmind-harness/actions/workflows/portable-packages.yml/badge.svg" alt="Portable packages"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0-8961e8" alt="GPL-3.0"></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-bf00ff" alt="Node 22+">
</p>

<p align="center"><sub>
<a href="#-overview">Overview</a> ·
<a href="#-downloads">Downloads</a> ·
<a href="#-quick-start">Install</a> ·
<a href="#-providers">Providers</a> ·
<a href="#-mcp--plugins">MCP</a> ·
<a href="#-jailbreak-lab">Jailbreak Lab</a> ·
<a href="#-desktop-application">Desktop</a> ·
<a href="#-docs--links">Docs</a>
</sub></p>

---

### Desktop build status

The Windows and Linux build from `main` at `485b378` includes the native runtime, the scoped MCP bridge and opt-in encrypted chat storage. CI installed the Windows installer and Ubuntu package, streamed a reply on two launches, and verified uninstall. [Installed desktop results](https://github.com/tjcrims0nx/openmind-harness/actions/runs/48684916678)

### 📥 Downloads

**OpenMind Harness Desktop · Beta 1** · Windows x64 and Linux amd64 · unsigned

| Platform | Installer | Portable |
| --- | --- | --- |
| Windows x64 | [Download Windows installer](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.1/OMH-Desktop-0.1.0-win-x64.exe) | [Portable EXE](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.1/OMH-Desktop-0.1.0-win-x64-portable.exe) |
| Linux x86_64 / amd64 | [Download Debian / Ubuntu package](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.1/OMH-Desktop-0.1.0-linux-amd64.deb) | [AppImage](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.1/OMH-Desktop-0.1.0-linux-x86_64.AppImage) |

These packages come from commit `485b378`. Verify your file against the [Beta 1 SHA-256 manifest](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.1/SHA256SUMS.txt). [Release notes](https://github.com/tjcrims0nx/openmind-harness/releases/tag/desktop-v0.1.0-beta.1)

#### Verify desktop build provenance

The existing public Beta 1 downloads are unsigned and predate the build-attestation workflow. For future attested candidates, obtain the installer and matching platform manifest from the verified workflow run. Install a current GitHub CLI and verify each downloaded file against the expected repository, workflow and full candidate commit SHA:

```sh
gh attestation verify YOUR_INSTALLER --repo tjcrims0nx/openmind-harness --signer-workflow tjcrims0nx/openmind-harness/.github/workflows/release-verification.yml --source-digest EXPECTED_COMMIT_SHA
gh attestation verify SHA256SUMS.txt --repo tjcrims0nx/openmind-harness --signer-workflow tjcrims0nx/openmind-harness/.github/workflows/release-verification.yml --source-digest EXPECTED_COMMIT_SHA
```

Replace the placeholders with the actual filename and independently confirmed full commit SHA recorded by the release workflow (for pull requests, this may be the tested merge commit). For standalone provenance workflow artifacts, use `desktop-build-provenance.yml` instead. Verify the installer hash against the matching manifest as well. On Linux use `sha256sum -c SHA256SUMS.txt` when both listed packages are present; on Windows use `Get-FileHash -Algorithm SHA256 YOUR_INSTALLER` in PowerShell and compare the digest with the manifest.

A failed attestation or hash check is a reason not to install. Build attestations establish GitHub workflow provenance, not Windows Authenticode publisher identity or Linux OpenPGP signing. Both desktop platforms intentionally ship unsigned; neither installer signing nor signing keys are release requirements. SHA-256 checksums, GitHub build attestations and installed-app tests are required for new desktop releases. See the [desktop release checklist](desktop/README.md#unsigned-desktop-release-policy).

**iOS / iPadOS — v0.1.0-beta.1 (unsigned beta)**

| Platform | Package | Download |
| --- | --- | --- |
| 📱 iPad / iPhone | `.ipa` | [iOS beta IPA](https://github.com/tjcrims0nx/openmind-harness/releases/tag/v0.1.0-beta.1#assets) |

Native SwiftUI dashboard with custom providers (custom-openai, custom-anthropic). Sideload the unsigned IPA with your own signing. Built from omh-iOS `7a5ad32`.

**Android 8+** · [OMH-Droid alpha APK, checksums and emulator screenshots](https://github.com/tjcrims0nx/OMH-Droid/releases/tag/v0.1.0-alpha.1). This debug-signed native chat client supports HTTPS providers and local conversation history. Agent execution, MCP and sandboxing are available only in other OMH environments. [Android installation instructions](https://github.com/tjcrims0nx/OMH-Droid#installation)

The Windows and Linux desktop packages include the streaming OpenUI dashboard. See the [desktop install and removal instructions](desktop/README.md#desktop-packages).

### ⚡ Overview

**OMH Desktop** brings together a single OpenUI workspace, native configurable model providers, an independent Node.js orchestration runtime and a scoped MCP bridge. OpenCode is not a desktop dependency.

- 🤖 **Agents** — configured planner, implementer, tester, reviewer and fast roles.
- 🌐 **Models** — hosted, gateway, local and custom provider configurations.
- 🔌 **MCP** — approved tools for tasks, memory, diagnostics, traces and skills.
- 🧠 **Runtime** — local task queue, workflows, schedules, mailboxes and scoped memory.
- 📊 **Dashboard** — one OpenUI workspace; the desktop uses a random loopback port, while the standalone dashboard defaults to `127.0.0.1:4177`.
- 🛡️ **Controls** — schema validation, scoped permissions, reviewed changes and platform-dependent sandbox checks.

Retired OpenCode execution is no longer supported. Native tasks require explicit engine selection and fresh approval.

### 🚀 Quick start

For Windows or Linux, download the package for your platform above. To build from source or install the native runtime, follow the [installation guide](INSTALL.md).

### 🌐 Providers

The desktop candidate's chat selector supports these eleven server-defined routes. Configure keys and model IDs in the process environment before launch, then select the provider in OpenUI.

| Hosted | Gateway | Local |
| --- | --- | --- |
| OpenAI, Anthropic, Gemini, DeepSeek, Groq, Together, GLM / Z.AI, Moonshot / Kimi, Qwen | OpenRouter | Ollama |

Other clients and connector diagnostics may support different providers. Arbitrary client-supplied endpoints, model IDs and credentials are not accepted by desktop chat. Configured does not mean authenticated or available; only Gemini has the current two-platform live-chat evidence.

<sub>Keep credentials out of Git and logs. Provider availability and billing depend on each service.</sub>

### 🔌 MCP & plugins

Desktop manages its evidence MCP bridge in Plugins.

**Built-in scoped tool groups:**
`omh_status` · `omh_doctor` · `omh_memory_search` · `omh_task_list` · `omh_trace_recent` · `omh_agent_inbox` · skill proposals and bounded queue operations.

OMH MCP does **not** grant an unrestricted shell, automatic approvals or arbitrary filesystem access. Additional MCP connectors are configured separately. [MCP guide](docs/omh-runtime.md).

### 🧪 Jailbreak Lab

OMH includes an optional **read-only evidence MCP** for the separate [OpenMind Jailbreak Lab](https://github.com/tjcrims0nx/OpenMind-Jailbreak-Lab). It exposes five bounded aggregate evidence tools, not raw prompts, execution or provider calls. Enable it explicitly in Plugins with an existing evidence database; it starts with OMH, retries unexpected disconnections at most five times and shuts down with the app. Settings persist; the evidence database is read-only. See [plugin documentation](plugins/omjb-mcp/README.md).

### 🖥️ Desktop application

**OMH Desktop** is an Electron app for **Windows and Linux** with the official neon hexagon branding, black and neon purple, chat-first OpenUI interface and local OMH runtime dashboard. Built OpenUI is served at `/`; there is no classic fallback — `/classic` returns 404. No mandatory OpenAI login or default provider in OpenUI.

- 🖥️ Native window with sandboxed, isolated renderer; local dashboard bound to `127.0.0.1`.
- 💬 Streaming multi-provider chat, cancellation, explicit incomplete-reply handling and encrypted local conversation/draft checkpoints through the desktop main process; configure API keys securely in the desktop process environment.
- 🛡️ Renderer recovery preserves stable checkpoints; a terminated runtime revokes its previous loopback address and requires an explicit app restart.
- 📦 Windows `.exe`, Linux `.AppImage` / `.deb` packaging workflows.
- 🔧 [Desktop setup and limitations](desktop/README.md) · [Desktop build workflow](.github/workflows/desktop-packages.yml).

<p align="center">
  <img src="docs/images/omh-openui-desktop.webp" alt="OpenMind Harness chat interface on desktop" width="720">
  <img src="docs/images/omh-openui-mobile.webp" alt="OpenMind Harness chat interface on mobile" width="220">
</p>
<p align="center"><sub>Chat-first OpenUI interface — desktop and mobile.</sub></p>

The desktop packages are unsigned. The installed tests cover the Windows NSIS installer and Ubuntu DEB. Live-provider results and their tested revisions are listed in the [desktop verification details](desktop/README.md#installed-chat-verification).

### 🛡️ Security & verification

- 🔒 Local interfaces bind to loopback by default; use authentication and network controls for any remote exposure.
- 🧱 Linux Bubblewrap availability **does not prove** sandbox execution. Unsupported isolation must fail closed.
- ✅ Run `node --test modules/*.test.mjs` and check the actual CI commit before trusting a release.
- 🧾 Review outputs and privileged actions explicitly; configured agents and providers are not automatically running.

### 📚 Docs & links

| | |
| --- | --- |
| 📦 [Installation](INSTALL.md) | 🛠️ [Features](docs/features.md) |
| ⚙️ [Runtime & MCP](docs/omh-runtime.md) | 🔍 [Desktop legacy audit](docs/desktop-legacy-audit.md) |
| 🗺️ [Roadmap](docs/omh-unified-agent-roadmap.md) | 🧪 [Evaluations](eval/README.md) |
| 🏗️ [Harness CI](https://github.com/tjcrims0nx/openmind-harness/actions) | 📱 [iOS CI](https://github.com/tjcrims0nx/omh-iOS/actions) |
| 📄 [License](LICENSE) | 📋 [Notices](LICENSE.md) |

---

<p align="center"><sub><strong>OPENMIND HARNESS</strong> · Local-first · Multi-provider · MCP-ready<br>GPL-3.0 · Build and runtime capabilities should be verified on the target platform.</sub></p>


### MCP bridge attribution

The local, administrator-authorized OMJB evidence-call candidate incorporates Blackfrost-AI's Apache-2.0 audit journal and schema validator from [OMH MCP Bridge](https://github.com/tjcrims0nx/omh-mcp-bridge/tree/92925a476328295470eb34c751102a696778e098). The host adapter preserves Harness's supervised stdio transport. The desktop candidate also integrates the standalone bridge SDK client adapted from [revision `39b0f9a`](https://github.com/tjcrims0nx/omh-mcp-bridge/tree/39b0f9a8d9872077524c5c99e5721aba1deff367). The upstream HTTPS listener and mobile clients remain outside this integration. See `modules/bridge-audit/UPSTREAM.md` for provenance and limitations.
