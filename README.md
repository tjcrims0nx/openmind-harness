<h1 align="center">OpenMind Harness</h1>

<p align="center"><strong>AI chat, files, and local tools in one desktop workspace.</strong></p>

<p align="center">
  <a href="#downloads"><strong>Download Beta 3.3</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#docs-and-links">Docs</a> ·
  <a href="https://github.com/tjcrims0nx/openmind-harness/issues">Report a bug</a>
</p>

<p align="center">
  <img src="docs/images/omh-readme-hero.webp" width="100%" alt="OpenMind Harness wordmark with neon blue and purple lighting, a planet, and an MCP chip">
</p>

<p align="center"><sub>Desktop Beta 3.3 · Windows x64 · Linux x86_64 · macOS Apple Silicon (ARM64)</sub></p>

> [!WARNING]
> **Desktop beta.** Bugs, occasional crashes, and changes between builds are possible. Platform and model support can vary. Windows and Linux installers are unsigned; the macOS app is ad-hoc signed and not Apple-notarized. Back up your workspace and app profile before upgrading, and don’t keep your only copy of important work in the beta. When [reporting a bug](https://github.com/tjcrims0nx/openmind-harness/issues), include your OS, beta version, and steps to reproduce. Leave out API keys and private files.

## Downloads

| Platform | Installer | Portable | SHA-256 |
| --- | --- | --- | --- |
| Windows x64 | [Windows installer](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.3/OMH-Desktop-0.1.0-win-x64.exe) | [Portable EXE](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.3/OMH-Desktop-0.1.0-win-x64-portable.exe) | [Windows manifest](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.3/SHA256SUMS-win.txt) |
| Linux amd64 | [Debian / Ubuntu package](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.3/OMH-Desktop-0.1.0-linux-amd64.deb) | [AppImage](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.3/OMH-Desktop-0.1.0-linux-x86_64.AppImage) | [Linux manifest](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.3/SHA256SUMS-linux.txt) |
| macOS Apple Silicon (ARM64) | [DMG installer](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.3/OMH-Desktop-0.1.0-mac-arm64.dmg) | — | [macOS manifest](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.3/SHA256SUMS-macos.txt) |

✅ GitHub build provenance verified · Windows/Linux installers unsigned · macOS ad-hoc signed, not notarized.

Intel Macs are not supported by this release.

[Beta 3.3 release notes](https://github.com/tjcrims0nx/openmind-harness/releases/tag/desktop-v0.1.0-beta.3.3) · [Beta 3.2 rollback](https://github.com/tjcrims0nx/openmind-harness/releases/tag/desktop-v0.1.0-beta.3.2) · [Beta 3.1 rollback](https://github.com/tjcrims0nx/openmind-harness/releases/tag/desktop-v0.1.0-beta.3.1) · [Earlier desktop releases](https://github.com/tjcrims0nx/openmind-harness/releases)

<details>
<summary><strong>Verify your download</strong></summary>

Compare your file’s SHA-256 with its entry in the matching manifest above. Use `Get-FileHash -Algorithm SHA256 YOUR_FILE` in PowerShell `sha256sum YOUR_FILE` on Linux, or `shasum -a 256 YOUR_FILE` on macOS. Don’t run the installer if the hashes differ.

With GitHub CLI, verify the installer and its platform’s manifest against the source commit for your platform (Windows/Linux below):

```sh
gh attestation verify YOUR_FILE \
  --repo tjcrims0nx/openmind-harness \
  --signer-workflow tjcrims0nx/openmind-harness/.github/workflows/release-verification.yml \
  --source-digest 258d3788482105fa4c48e6a7522bf31bd3f3a312
```

For macOS, use the separately verified Apple Silicon source commit and workflow:

```sh
gh attestation verify YOUR_FILE \
  --repo tjcrims0nx/openmind-harness \
  --signer-workflow tjcrims0nx/openmind-harness/.github/workflows/desktop-beta33-macos.yml \
  --source-digest ae34d228bff1ff53be0b9d4d04150cefe47b09fc
```

Build provenance ties these files to CI; it is not a publisher signature or Apple notarization. See the [Windows/Linux verification run](https://github.com/tjcrims0nx/openmind-harness/actions/runs/49387264194), [macOS installed-app verification](https://github.com/tjcrims0nx/openmind-harness/actions/runs/49437282983), and [macOS publication verification](https://github.com/tjcrims0nx/openmind-harness/actions/runs/49459931816).

</details>

## What you can do

| Feature | Where to start |
| :--- | :--- |
| **Chat with your preferred model** | Pick a hosted provider or use Ollama locally. Stream replies, stop them mid-response, and download replies or code blocks. |
| **Work with files** | Use **+** in the composer to pick a file, photo, or individual ZIP entry. You can also drop files onto the composer or paste an image. |
| **Run Python locally** | Open **Settings → Local Python analysis**. Review a script, approve one run, and see the output locally. |
| **Manage your workspace** | Open tasks, workflows, schedules, memory, skills, and logs from the same workspace. Add the optional MCP bridge for five read-only evidence tools. |

<details>
<summary><strong>See the desktop app: Chat and Settings</strong></summary>

<p align="center">
  <a href="docs/images/omh-beta32-chat.webp"><img src="docs/images/omh-beta32-chat.webp" width="100%" alt="OpenMind Harness desktop chat with a dark purple workspace, provider selector, and attachment button in the composer"></a>
</p>

<p align="center">
  <a href="docs/images/omh-beta32-settings.webp"><img src="docs/images/omh-beta32-settings.webp" width="100%" alt="OpenMind Harness Settings showing chat privacy controls, provider status, and the Local Python analysis section"></a>
</p>

</details>

## Quick start

1. **Verify and install.** Run the Windows installer, or install the DEB on Debian/Ubuntu with `sudo apt install ./OMH-Desktop-0.1.0-linux-amd64.deb`. The Windows portable EXE needs no installation. Make the Linux AppImage executable before opening it. On Apple Silicon Macs, open the verified DMG and copy OpenMind Harness to Applications; macOS may warn that the app is not notarized.
2. **Set up a provider.** Set the provider key in the desktop process environment, or start Ollama and set `OMH_OLLAMA_MODEL` to an installed model. The app does not bundle a model or Ollama. [Provider setup](desktop/README.md#chat-model-setup)
3. **Open Chat and choose your model.** No ChatGPT sign-in is required. Chat and draft saving is off by default. You can enable encrypted saving in Settings.

When upgrading, quit Harness first and keep your existing profile and workspace. Beta 3.3 was verified on Windows and Linux, including an in-place upgrade from Beta 3.2. The Apple Silicon DMG passed installed-app launch and restart acceptance; macOS in-place upgrades have not been verified here.

## Files and local Python

**Chat files.** Pick **Camera**, **Photos**, or **Files**, then review the attachments before sending. The provider you choose receives the contents you send. You can ask follow-up questions about attachments within the same session.

<details>
<summary><strong>Formats, size limits, and what’s saved</strong></summary>

- **Images:** JPEG, PNG, WebP, and GIF with a vision-capable model.
- **PDF:** Supported through the native Gemini, OpenAI, and Anthropic integrations.
- **Local text extraction:** DOCX, PPTX, XLSX, UTF-8 text, CSV, and source files, up to 256 KiB of extracted text per file.
- **ZIP:** Inspect the file list, select individual entries, or attach the listing. ZIPs are limited to 512 entries and 32 MiB compressed and expanded. Unlock password-protected entries first.
- **Per message:** Up to eight attachments totaling 8 MiB. Files stay in session memory. Saved transcripts can retain filenames and conversation text; reattach files after restarting.

</details>

**Local Python.** Each run requires native approval and runs with resource limits. Scripts and results stay on the desktop; the audit records run events, not your code or output. The workbench does not import chat attachments. On Linux, it requires Python, Bubblewrap, and OS-backed secure storage.

## Providers and privacy

| Hosted providers | Local provider |
| :--- | :--- |
| OpenAI, Anthropic, Gemini, DeepSeek, Groq, Together, GLM / Z.AI, Moonshot / Kimi, Qwen | Ollama |

- **OpenRouter is optional.** It isn’t the default gateway and does not route requests sent directly to other providers. If you use it and want free inference, explicitly choose a free model.
- **You decide what gets saved.** Encrypted chat saving is opt-in. Turn it off or delete saved chats and drafts separately from your provider credentials.
- **You decide what gets sent.** The app keeps provider keys out of the renderer. A hosted provider still receives the messages and files you send and applies its own retention policy.

Beta 3.2’s live attachment checks used Gemini on Windows and Linux. Other providers were not all tested live.

## Try the web preview

[Open the live Render preview](https://openmind-harness-web-preview.onrender.com) to try chat attachments, ZIP entry selection, and reply downloads. No sign-up is required. Attachments are limited to 1 MiB per request, and reloading clears the chat.

[![Live OpenMind Harness web preview showing a text attachment, a Gemini reply, and the Download reply button](docs/images/omh-render-preview.webp)](https://openmind-harness-web-preview.onrender.com)

## MCP and the desktop runtime

The Electron desktop app runs a single OpenUI workspace on a loopback-only runtime. OpenCode is not required, and the retired `/classic` route is not served.

The optional [OpenMind Jailbreak Lab evidence plugin](plugins/omjb-mcp/README.md) works with an existing local evidence database. It stays disabled until authorized and exposes five read-only tools that return bounded, redacted summaries and record audited calls. It does not grant shell access, write evidence, or run Lab tests. Optional independent production audit storage is disabled by default; it is not required for the read-only tools. [Runtime and MCP docs](docs/omh-runtime.md)

<details>
<summary><strong>Mobile previews</strong></summary>

These previews are separate from the Windows, Linux and macOS desktop release.

- **iOS / iPadOS:** [Unsigned IPA](https://github.com/tjcrims0nx/openmind-harness/releases/tag/v0.1.0-beta.1#assets). Requires your own signing to sideload.
- **Android 8+:** [OMH-Droid alpha APK and emulator screenshots](https://github.com/tjcrims0nx/OMH-Droid/releases/tag/v0.1.0-alpha.1). This is a debug-signed preview.

</details>

## Docs and links

- [Build from source](INSTALL.md#native-source-installation) · [Desktop setup](desktop/README.md#run-from-source) · [Feature overview](docs/features.md)
- [Runtime and MCP](docs/omh-runtime.md) · [Legacy migration and audit](docs/desktop-legacy-audit.md) · [Report a bug](https://github.com/tjcrims0nx/openmind-harness/issues)
- [GPL-3.0 license](LICENSE) · [Third-party notices](LICENSE.md)

## Contributors

- [Blackfrost-AI](https://github.com/Blackfrost-AI) — contributed the upstream MCP Bridge work behind Harness’s five read-only evidence tools, including the audit journal and schema validation. [Original contribution](https://github.com/Blackfrost-AI/omh-mcp-bridge/pull/1).

### MCP bridge attribution

The local, administrator-authorized OMJB evidence-call candidate incorporates Blackfrost-AI's Apache-2.0 audit journal and schema validator from [OMH MCP Bridge](https://github.com/tjcrims0nx/omh-mcp-bridge/tree/92925a476328295470eb34c751102a696778e098). The host adapter preserves Harness's supervised stdio transport. The desktop candidate also integrates the standalone bridge SDK client adapted from [revision `39b0f9a`](https://github.com/tjcrims0nx/omh-mcp-bridge/tree/39b0f9a8d9872077524c5c99e5721aba1deff367). The upstream HTTPS listener and mobile clients remain outside this integration. See `modules/bridge-audit/UPSTREAM.md` for provenance and limitations.

---

**Thank you to [Blackfrost-AI](https://github.com/Blackfrost-AI) for contributing to the MCP Bridge and helping bring audited, read-only evidence tools to OpenMind Harness.**
