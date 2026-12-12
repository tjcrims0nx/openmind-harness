<h1 align="center">OpenMind Harness</h1>
<p align="center"><strong>One desktop workspace for AI chat, local workflows, and MCP tools.</strong></p>
<p align="center"><a href="#-downloads">Download for Windows or Linux</a> · <a href="#-quick-start">Get started</a> · <a href="#-docs--links">Read the docs</a></p>

<p align="center">
  <img src="docs/images/omh-openui-desktop.png" alt="Installed OpenMind Harness desktop streaming a reply, with a purple assistant orb and black chrome composer" width="100%">
</p>

> [!WARNING]
> **Desktop beta:** Expect bugs, occasional crashes, and changes between builds. Features can behave differently on Windows and Linux or with different AI providers. The installers are unsigned. Back up your workspace and app profile before upgrading, and don’t rely on the beta as your only copy of important work. If you hit a bug, [report it on GitHub](https://github.com/tjcrims0nx/openmind-harness/issues) with your OS, beta version, and steps to reproduce. Don’t include API keys or private files.

## ⚡ Overview

Start in Chat, pick a provider, and stream a reply. The same OpenUI workspace holds your tasks, workflows, schedules, memory, skills, and logs. The desktop app runs its own local runtime; OpenCode is not required.

- **Chat on your terms.** Choose a hosted provider or connect to Ollama. Stop a response mid-stream without sending it again automatically.
- **Keep chat history only if you choose.** Saving starts off. Opt in to store chats and drafts locally with OS-backed encryption. In Settings, you can turn saving off or delete saved chats and drafts without deleting provider credentials.
- **Use scoped tools.** The optional evidence MCP exposes five read-only tools for inspecting a local evidence database. It does not grant shell access, write evidence, or run Lab tests.

## 📥 Downloads

**Desktop Beta 3.2** adds chat file attachments and consent-gated local Python analysis on Windows and Linux. On Linux, local Python analysis requires Python, Bubblewrap, and OS-backed secure storage.

| Platform | Installer | Portable | SHA-256 |
| --- | --- | --- | --- |
| Windows x64 | [Windows installer](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.2/OMH-Desktop-0.1.0-win-x64.exe) | [Portable EXE](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.2/OMH-Desktop-0.1.0-win-x64-portable.exe) | [Windows manifest](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.2/SHA256SUMS-win.txt) |
| Linux amd64 | [Debian / Ubuntu package](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.2/OMH-Desktop-0.1.0-linux-amd64.deb) | [AppImage](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.2/OMH-Desktop-0.1.0-linux-x86_64.AppImage) | [Linux manifest](https://github.com/tjcrims0nx/openmind-harness/releases/download/desktop-v0.1.0-beta.3.2/SHA256SUMS-linux.txt) |

✅ GitHub build provenance verified · Installers unsigned.

[Beta 3.2 release notes](https://github.com/tjcrims0nx/openmind-harness/releases/tag/desktop-v0.1.0-beta.3.2) · [Beta 3.1 rollback](https://github.com/tjcrims0nx/openmind-harness/releases/tag/desktop-v0.1.0-beta.3.1) · [Earlier desktop releases](https://github.com/tjcrims0nx/openmind-harness/releases)

### Verify your download

Compare the SHA-256 of your file with the matching line in the **Beta 3.2** manifest above. Use `Get-FileHash -Algorithm SHA256` in PowerShell or `sha256sum` on Linux, followed by the filename. Stop if the hashes differ.

With GitHub CLI, run the following with the installer filename in place of `YOUR_FILE`. Repeat with your platform's manifest filename:

```sh
gh attestation verify YOUR_FILE --repo tjcrims0nx/openmind-harness --signer-workflow tjcrims0nx/openmind-harness/.github/workflows/release-verification.yml --source-digest 70fff9950fabb6b22643771bb5a40d8f478a6e55
```

An attestation links the file to the GitHub build. It does not provide a Windows or Linux publisher signature.

## 🚀 Quick start

1. **Verify and install.** Run the Windows installer, or on Debian/Ubuntu run `sudo apt install ./OMH-Desktop-0.1.0-linux-amd64.deb`. The portable Windows EXE runs without installation; on Linux, make the AppImage executable before launching it.
2. **Configure a provider before launching.** Set its API key in the desktop process environment. For local chat, start Ollama and set `OMH_OLLAMA_MODEL` to a model you've installed. The desktop package does not bundle a model or Ollama.
3. **Open Chat and pick your provider.** No ChatGPT sign-in is required. Optionally enable encrypted chat saving in Settings.

When upgrading, quit OMH first and keep your existing profile and workspace.

### Chat files

Open **+** beside the composer and choose **Camera**, **Photos**, or **Files**. You can also drop files onto the composer or paste an image. Review the attachments, remove any you do not want to share, and press **Send**. The chosen provider receives the contents. Keep asking about the attachments in the same session.

Attach up to eight files totaling 8 MiB per message. Photos support JPEG, PNG, WebP, and GIF with a vision-capable model. Native Gemini, OpenAI, and Anthropic accept PDFs. OMH extracts text from DOCX, PPTX, XLSX, UTF-8 text, CSV and source files locally, up to 256 KiB of text per file. For ZIPs, inspect the file list and choose entries or attach the listing. ZIP inspection supports up to 512 entries and 32 MiB compressed and expanded. Password-protected entries need to be unlocked first. Attachments stay in session memory. Saved transcripts keep filenames and conversation text, and files can be reattached after restart.

Use **Download reply** for a Markdown copy, or download an individual code block from the reply.

## 🌐 Providers

| Hosted providers | Local provider |
| --- | --- |
| OpenAI, Anthropic, Gemini, DeepSeek, Groq, Together, GLM / Z.AI, Moonshot / Kimi, Qwen | Ollama |

**OpenRouter (optional):** Choose OpenRouter only if you want to use it, for example to access a free model. It isn't required and does not route requests sent to other providers. If you only want free usage, choose a free model explicitly.

Provider keys stay out of the renderer. The selected provider still receives messages you send and applies its own retention policy. See [provider configuration](desktop/README.md#chat-model-setup). The release's live-provider acceptance test used **Gemini** on both platforms; that is not a claim that every provider was tested live.

## 🔌 MCP & plugins

**Credit to Blackfrost-AI** for the audit journal and schema validator used by the evidence bridge. [See the full attribution](#mcp-bridge-attribution).

Set up the optional [OpenMind Jailbreak Lab evidence plugin](plugins/omjb-mcp/README.md) in **Plugins**, using an existing local evidence database. The bridge is disabled until authorized. It returns bounded, redacted evidence summaries and records audited calls. OMH does not hand the model unrestricted filesystem or command access. See [runtime and MCP documentation](docs/omh-runtime.md).

## 🖥️ Desktop application

The desktop app uses a single OpenUI workspace inside Electron. The local dashboard binds to loopback, chat saving requires opt-in, and the retired `/classic` route is not served.

[Beta 3 release verification, native MCP and installed live chat](https://github.com/tjcrims0nx/openmind-harness/actions/runs/48983331879)

## Mobile previews

These are separate builds, not part of Desktop Beta 3.

- **iOS / iPadOS:** [Unsigned IPA](https://github.com/tjcrims0nx/openmind-harness/releases/tag/v0.1.0-beta.1#assets). Requires your own signing to sideload.
- **Android 8+:** [OMH-Droid alpha APK and emulator screenshots](https://github.com/tjcrims0nx/OMH-Droid/releases/tag/v0.1.0-alpha.1). This is a debug-signed preview.

<p align="center">
  <img src="docs/images/omh-openui-mobile.webp" alt="OpenUI chat at a narrow viewport" width="220">
</p>
<p align="center"><sub>OpenUI in a narrow browser layout, not the native mobile app.</sub></p>

## 📚 Docs & links

- [Build from source](INSTALL.md#native-source-installation) · [Desktop setup](desktop/README.md#run-from-source) · [Feature overview](docs/features.md)
- [Runtime and MCP](docs/omh-runtime.md) · [Legacy migration and audit](docs/desktop-legacy-audit.md) · [Report a bug](https://github.com/tjcrims0nx/openmind-harness/issues)
- [GPL-3.0 license](LICENSE) · [Third-party notices](LICENSE.md)

## Contributors

- [Blackfrost-AI](https://github.com/Blackfrost-AI) — contributed the upstream MCP Bridge work behind Harness’s five read-only evidence tools, including the audit journal and schema validation. [Original contribution](https://github.com/Blackfrost-AI/omh-mcp-bridge/pull/1).

### MCP bridge attribution

The local, administrator-authorized OMJB evidence-call candidate incorporates Blackfrost-AI's Apache-2.0 audit journal and schema validator from [OMH MCP Bridge](https://github.com/tjcrims0nx/omh-mcp-bridge/tree/92925a476328295470eb34c751102a696778e098). The host adapter preserves Harness's supervised stdio transport. The desktop candidate also integrates the standalone bridge SDK client adapted from [revision `39b0f9a`](https://github.com/tjcrims0nx/omh-mcp-bridge/tree/39b0f9a8d9872077524c5c99e5721aba1deff367). The upstream HTTPS listener and mobile clients remain outside this integration. See `modules/bridge-audit/UPSTREAM.md` for provenance and limitations.
