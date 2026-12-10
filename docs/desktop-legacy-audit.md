# Desktop legacy dependency audit

Baseline: [d812120](https://github.com/tjcrims0nx/openmind-harness/commit/d81212022ad3ab9a73d7271564b04fac1d1d4503).
Inventory: 193 tracked files; a repository-wide legacy-reference scan covered
186 text files. This audit covers the Harness repository, not the separate
mobile builds or installed user data.

| Surface | Decision |
| --- | --- |
| OpenCode execution and setup | Source configuration, session/runner and legacy installer are absent. Keep the native queue's rejection of retired inputs rather than silently rerouting existing tasks. |
| Desktop server and packaging | Keep `scripts/omh-dashboard.mjs`. Electron launches it as the loopback OpenUI, chat, state and evidence server. The native installer, portable launchers, live gateway and package-verification tests also depend on it. |
| Removed routes | Keep checks for `/classic` and `/dashboard.js` returning 404. They do not serve another workspace. |
| MCP and migration | Keep the pinned desktop bridge, the portable transport used by the CLI, the five read-only evidence tools, the offline journal migration and Blackfrost-AI's attribution. Old profile names remain in migration guards and test fixtures to preserve existing data. |
| Setup scripts | Windows and Linux are native installers. The macOS script is a non-installing compatibility notice for old links, not a supported setup path. |
| CI | Candidate verification checks freshly built installers. The published-beta smokes check released binaries; the older Installed desktop streaming workflow checks the PR base on pull requests. Neither verifies the PR candidate. Installed chat fixture and live provider results must remain distinct; neither is a substitute for the other. |
| Old architecture documents | Keep archive labels on historical compatibility evidence. The current guides must describe the actual desktop build and clearly separate historical Apple guest notices. |

No runtime file was identified as safe to delete merely because its name or
tests mention the former workspace. Do not remove the server, migration, or
test coverage as part of a documentation cleanup.
