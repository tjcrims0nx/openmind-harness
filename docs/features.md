# OMH desktop features

OMH Desktop uses a single OpenUI workspace and an independent native Node.js runtime.

- Eleven server-defined desktop chat routes: nine hosted providers, OpenRouter and Ollama; explicit provider selection and server-side credentials/model settings.
- Streaming chat, cancellation, incomplete-reply preservation and encrypted conversation/draft checkpoints with OS-backed secure storage.
- Recovery-only screen after renderer failure; runtime exit revokes the stale workspace URL and requires app restart. No classic workspace fallback.
- Bounded Gemini retry before streaming; separate CI-only retries for verified 503 interruptions, without replaying real user conversations.
- Local task queues, workflows, schedules, scoped memory and reviewed skills.
- Administrator-authorized read-only evidence MCP with strict argument validation and audited calls.
- Operator-approved sandbox tasks on Windows x64 and Linux, with process-tree quotas and a checkpointed execution journal.
- Local OpenUI CSV analysis with column statistics and a completeness chart.

Candidate scope: [PR #91](https://github.com/tjcrims0nx/openmind-harness/pull/91), with historical verification at `907ce8c` and subsequent privacy integration at `9fc5316`. Windows NSIS and Linux DEB installed live Gemini tests passed; other providers and mobile/macOS are not proven by these results. The latest candidate is not a published release.

See [provider overview](../README.md#-providers), [installation](../INSTALL.md), [desktop documentation](../desktop/README.md) and [runtime guide](omh-runtime.md) for supported configuration and limitations. Preserve existing profiles, credentials and data during upgrades. Historical execution engines are retired.
