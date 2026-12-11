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

## Release-candidate recheck

Rechecked PR #96's tested merge commit
[`2e140d7`](https://github.com/tjcrims0nx/openmind-harness/commit/2e140d707cbbce1849d3c4d00ff1e9c6e32f8b9b):
200 tracked files (193 text and seven binary assets), with source, CI, packaging
and documentation references reviewed. The retired OpenCode configuration,
session/runner, setup script and classic dashboard source are absent. Current
desktop installation and startup point to the native OpenUI workspace.

- Retain the `/classic` and old dashboard asset 404 regression checks, runtime
  rejections of retired inputs, and package exclusion lists. A test title that
  mentions legacy OpenCode calls the native `omh-runtime` endpoint directly;
  it does not load or execute OpenCode.
- Retain the offline audit migration and compatibility fixtures. They detect or
  preserve old profiles rather than activate the retired execution path. The
  portable CLI bridge is not shipped in the native desktop runtime.
- Keep the historical compatibility and comparison notes labeled as archive
  material. The current Windows/Linux guides define supported desktop behavior.
- [Windows NSIS evidence](https://github.com/tjcrims0nx/openmind-harness/actions/runs/48711418099/artifacts/16485573724)
  and [Linux DEB evidence](https://github.com/tjcrims0nx/openmind-harness/actions/runs/48711418099/artifacts/16486820193)
  match the attested installer hashes and tested commit. Each shows the real
  pinned bridge passed after installation and restart, including cancellation,
  reconnection, denied unauthorized calls and five audited read-only calls.

No additional legacy runtime removals are indicated for this candidate.
