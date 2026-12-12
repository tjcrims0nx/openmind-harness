# OMH runtime modules (experimental)

The independent OMH runtime is a local Node.js CLI and orchestration service. OpenUI is the single desktop workspace, with scoped MCP access to runtime functions.

Mobile clients are maintained in separate repositories and are outside this desktop guide.

## Start

Requires Node.js 22 or newer. From the harness repository root:

```sh
node scripts/omh-runtime.mjs status
node scripts/omh-runtime.mjs doctor
node --test modules/*.test.mjs
```

Set `OMH_WORKSPACE` to a dedicated absolute workspace if you don't want to use your current directory. Runtime state is stored under `$OMH_WORKSPACE/.omh` unless `OMH_STATE_DIR` is provided.

### Runtime dashboard

Run `node scripts/omh-dashboard.mjs` and open `http://127.0.0.1:4177` on the same machine. The installer also copies this entry point and its assets into the installed runtime. Set `OMH_DASHBOARD_PORT` to change the port. If the port is already in use (for example, another dashboard is running), the server reports a clear error naming the port and exits cleanly without changing any runtime state; stop the other process or set `OMH_DASHBOARD_PORT` to a free port. The live gateway (`scripts/omh-live.mjs`, `OMH_LIVE_PORT`, default 4188) behaves the same way. A second dashboard cannot share the same runtime state or evidence configuration, even on a different port. Close the other dashboard rather than manually deleting its ownership lock. Cold startup needs no prior state: the daemon, dashboard, CLI and live gateway all start cleanly from an empty state directory (no lock file, no heartbeat, no store files) and read empty state until work is added.

The chat composer sends `POST /api/chat` with media type `application/json`. The body accepts `provider` and `messages`. Each message accepts `role` and `content`. Extra fields, including a client-supplied model, return HTTP 400 before the server contacts a provider. The local dashboard requires its own origin and the current session's `X-OMH-CSRF` token. Hosted chat uses `Authorization: Bearer <token>`.

The dashboard exposes five ordinary, downward-only controls: cancel a queued task, retry a failed `workspace.read` task up to the configured limit, pause an enabled schedule, disable a plugin manifest, and reject a pending skill proposal. Three additional **opt-in administrator actions** are available only when the server starts with a strong `OMH_DASHBOARD_ADMIN_TOKEN`: resume a paused schedule, enable a declarative plugin manifest, or accept/publish a reviewed text skill proposal. Configure a **random token of at least 32 bytes** in the local process environment, then enter that token when the interface prompts during an admin action. The token is never served by `/api/session`, recorded in browser storage, or echoed in HTTP responses.

Example (local terminal, keep secrets outside shell history):

```sh
export OMH_DASHBOARD_ADMIN_TOKEN="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"
node scripts/omh-dashboard.mjs
```

Do not send the dashboard administrator token to providers, tools, stored memory or logs.

The optional administrator channel must only be used from the trusted local browser. **Do not publish the dashboard on a public interface or through an unauthenticated tunnel.** Browser-origin checks, CSRF protection, and tokens are not replacements for OS user isolation or a hardened remotely hosted authentication service. Each action requires a confirmation and calls a local same-origin JSON API guarded by a per-process anti-CSRF token, strict Origin and Host checks, and bounded request bodies. Without the administrator token it cannot enable plugins, publish skills, or resume schedules. Even with the token it cannot execute shell commands, restart native agents, or grant arbitrary filesystem permissions. Pausing a schedule does not cancel tasks already queued. Running tasks must still be managed through a trusted CLI and their existing cancellation policy. This browser-local token is not a defense against malware or other processes running as the same OS user.

The dashboard's health panel now displays the actual server OS, CPU architecture and observed worker heartbeat status. The daemon writes a 2-second heartbeat during long-running jobs; it is considered stale after 15 seconds and removed before a clean shutdown releases the worker lock. SIGINT and SIGTERM interrupt idle polling immediately and let any task already running finish. On Windows a console signal sent to a detached worker terminates it instead of invoking its handler, so run the daemon through `node scripts/omh-launcher.mjs`: the launcher receives the console signal and relays a graceful shutdown over an IPC channel (`{type:'omh-shutdown'}`) to the daemon. The launcher waits for the daemon to exit gracefully with no time limit and never force-kills by default; set `OMH_LAUNCHER_FORCE_KILL_MS` to a positive integer to force-kill after that many milliseconds. Repeated shutdown requests are ignored while waiting. The IPC channel is a private parent-child channel — only the process that spawned the daemon can send messages over it, so shutdown is restricted to the trusted parent; malformed, unrelated, or extra-property messages are ignored — the shutdown message must be exactly `{type:'omh-shutdown'}` with no other properties — and the handler performs no other operation. On a clean shutdown the heartbeat is removed and the lock released, so a replacement worker can start in the same state directory and publish its own heartbeat. A heartbeat establishes recent liveness, **not** that every provider or agent task is healthy. CLI `status` reports the same worker observation. `/api/state` also reports the Node.js version and whether the Linux Bubblewrap binary is installed; installation alone **does not** prove the sandbox can enforce isolation. Run `omh-runtime.mjs doctor` and inspect the Linux sandbox CI job for real enforcement tests.

The dashboard reads the same state as the CLI and daemon. Workspace search covers the displayed records for agent roles, dependent workflow steps, tasks, memory titles, skill proposals, plugin manifests, traces, sandbox jobs, schedules and workspaces. Task, workflow and sandbox views support status filtering. The console reports queue totals, and the other inspector tabs show workspaces, schedules and logs. Refresh reads a new snapshot. After a failed refresh the dashboard labels the previous snapshot as stale. Use the CLI to submit work, grant approvals or inspect private record contents.

The dashboard uses the original electric-cyan, bolt-accented **M inside a neon hexagon** at [`assets/brand/app-icon.webp`](../assets/brand/app-icon.webp). The orbital background was generated for OMH. The Orbitron font is legacy-only and is not used by OpenUI (which uses Inter); its SIL Open Font License is preserved as a record in `assets/brand/Orbitron-LICENSE.txt`. The OpenUI component library's MIT licence is bundled in the built frontend as `OpenUI-LICENSE.txt`.

To run the installed-dashboard smoke test, install Python Playwright and Chromium, then run `python scripts/smoke-dashboard.py`. Set `CHROME_BIN` to select a Chromium executable. For WebKit, install its Playwright browser and run the same script with `OMH_SMOKE_BROWSER=webkit`. CI exercises both engines. Set `OMH_SCREENSHOT_DIR` to capture desktop and phone-width screenshots with temporary test records. The test uses an isolated home and workspace.

### Persistent queue and workflow execution

```sh
node scripts/omh-runtime.mjs task:add '{"kind":"workspace.read","input":{"path":"README.md"}}'
node scripts/omh-runtime.mjs task:run
node scripts/omh-runtime.mjs task:list
node scripts/omh-runtime.mjs task:cancel '{"id":"<task-id>"}'
node scripts/omh-runtime.mjs task:retry '{"id":"<failed-task-id>","maxAttempts":3}'
node scripts/omh-runtime.mjs workflow:run '{"name":"inspect","steps":[{"kind":"workspace.read","input":{"path":"README.md"}}]}'
node scripts/omh-runtime.mjs workflow:submit '{"name":"inspect-later","steps":[{"kind":"workspace.read","input":{"path":"README.md"}}]}'
```

`workflow:submit` stores all steps together and returns their task IDs. A worker starts each step only after its predecessor completes. A failed predecessor blocks later steps until a retry succeeds. A cancelled predecessor leaves later steps queued and blocked, so cancel those tasks separately when abandoning the workflow. Use `task:list` to inspect each step and its `dependsOn` field.

Built-in task kinds are **workspace.read**, **workspace.write**, **sandbox.exec**, and **agent.run**. Native agent execution requires explicit engine selection. Sandbox commands require the separate operator grant described below. Workspace writes and native agent submissions require an explicit `approved:true` field; this is a cooperative application-level gate, **not** a trusted human identity or privilege boundary. Approval is per-execution, granted by a human at execution time: it is never stored in a schedule or workflow (the flag is stripped from stored inputs), and a queue file written before approval stripping is stripped of baked-in approvals on load. The approval is consumed when a task is claimed, so it reaches that attempt only and a retry requires fresh approval. If the worker crashes before the attempt's outcome is recorded, recovery records the interrupted outcome and requires fresh approval before another execution — the operation may already have taken effect, so it is never re-run under the spent approval. An approval-gated operation therefore cannot execute on a baked-in approval. Never expose the CLI's input surface to untrusted users or untrusted model-generated requests without an external approval system. Sequential workflows keep downstream steps **queued but blocked** when a prerequisite fails, so explicitly retrying the failed step can resume the existing workflow. If a prerequisite is **cancelled**, its queued descendants are cancelled with a recorded dependency reason; cancelled workflows must be resubmitted. The daemon never executes a dependent step before its prerequisite completes successfully.

Memory records, agent mailboxes, declarative plugins, and skill proposals now reload and serialize writes under a **bounded, fail-closed local file lock**; deleted backing files clear stale in-memory caches so a later write cannot resurrect purged records. concurrent readers are not guaranteed a consistent cross-store snapshot. Stuck locks are not automatically broken: inspect the owning process before manual recovery. A corrupt state file (invalid JSON or wrong shape) is quarantined — renamed aside as `<file>.corrupt-<timestamp>-<random>` — and that store starts empty; nothing else is touched, and workspace data and credentials (which live only in the process environment, never in state files) are never deleted or overwritten. Only actual corruption is quarantined: filesystem and permission errors (for example a directory at the store path) are operational errors and the load rejects instead of quarantining. Quarantine runs under the store's transaction lock and re-validates the file before renaming it, so a file repaired by a concurrent state write is not moved. A corrupt audit line is skipped when reading the trace journal, but the skipped lines are preserved, counted, and reported: `TraceJournal.auditIntegrity()` returns `{degraded, skipped, total, skippedLines}`, the dashboard reports "Audit integrity degraded", and a warning is logged. The dashboard reports a recovery warning (quarantined stores, degraded audit) instead of a healthy Connected state with an empty queue; the warning persists until the quarantined files are cleared. Recovery diagnostics never contain absolute filesystem paths — only store basenames. Daemon startups publish a recovery directory containing a unique PID marker. Recovery removes only a dead owner's marker; unknown entries in an abandoned gate are never deleted — they are moved aside into a quarantine directory next to the gate (`<gate>.quarantine-<timestamp>-<random>`, mode 0700) with their bytes intact, and a diagnostic names only the quarantine directory basename, so an operator can inspect them. A gate that holds no valid owner marker is also recovered; a live owner's marker is never removed, and a gate with several valid markers is left alone as an inconsistent state. A stale daemon lock is removed only after re-reading it: if the lock changed during recovery, startup is rejected with a clear diagnostic (`OMH daemon lock changed during recovery; mixed-version concurrent startup is not supported`) and the replacement lock is preserved. Mixed-version concurrent startup is explicitly unsupported; a residual window remains between the re-read and the removal, so simultaneous old-version and new-version startups are not proven mutually exclusive. The daemon lock is published with a hard link that requires a vacant destination. A filesystem without hard-link support fails closed with a clear diagnostic — `OMH daemon lock requires hard links, which this filesystem does not support (<code>)` — naming no absolute paths. Live or unreadable legacy lock records still block startup. Stop older workers before upgrading a shared state directory. Regression tests cover abandoned-gate recovery with stray entries (preserved via quarantine), a gate with no valid owner marker, an unknown directory quarantined with its contents, a lock replaced during stale recovery (preserved, startup rejected), a live owner blocking despite stray entries, the hard-link failure diagnostic, and mixed-version blocking by old-version daemon locks and legacy recovery files. These are local-filesystem guarantees only; use a transactional database for distributed execution.

The queue uses short-lived filesystem locks to prevent simultaneous claims across local workers. A running task holds a liveness lease that its worker refreshes every minute while the task executes, so a live long-running task is never reclaimed or executed twice. Only a running task whose lease has been silent for 15 minutes becomes eligible for recovery, and only when its owning worker process is gone: a stale lease alone never reclaims a task whose worker is still alive, so a blocked event loop cannot cause a second worker to claim the task. A task without a worker record (written before the worker record existed) waits until its lease has been silent for 60 minutes before it can be reclaimed. A reused PID can delay recovery if it belongs to another live process. In that case, verify the original worker has exited before taking manual action. The queue records a failure after three interrupted attempts or when a cancellation was awaiting confirmation. Failed tasks can be retried explicitly up to a configured attempt limit (default 3). Exactly-once side effects across crashes and distributed/network filesystem support are **not** guaranteed.

`task:cancel` cancels queued work immediately. For a running Bubblewrap task, it records `cancelRequestedAt` and the worker confirms `cancelled` once the sandbox process closes. A cancellation requested while a task runs is preserved on the record as `cancelRequestedAt`, but the outcome is the handler's actual outcome: a handler that finishes normally completes with its result retained, a handler that errors fails with its error recorded, and only a handler that confirms the abort is recorded as `cancelled`. A recorded cancellation is not proof the operation actually stopped, and discarding a result does not reverse side effects. If the worker disappears before confirming, recovery reports the request as failed. Running filesystem handlers currently reject cancellation.

### Native agent teams

Native agent tasks require explicit engine selection and fresh approval. Retired execution engines are not supported. See the native runtime CLI for supported task inputs.

### Runtime diagnostics

`node scripts/omh-runtime.mjs doctor` checks Node.js 22+ and attempts a contained host-file probe on Windows x64 or a Bubblewrap namespace probe in the configured Linux cgroup pool. It does not verify live provider authentication.

### Model reliability and host isolation

Select a configured provider explicitly in OpenUI. Live provider verification is separate from deterministic fixture tests. The desktop runtime serves one OpenUI workspace on a random loopback port; the standalone dashboard defaults to 4177. Legacy `/classic` routes return 404. Desktop chat permits only server-defined provider routes and validated model settings. Gemini pre-stream HTTP 429/503 retries are bounded to two retries within the request deadline; a partial stream is never replayed automatically. The installed-app CI policy separately retries only confirmed upstream Gemini 503s in disposable profiles after verifying interruption recovery. See [desktop verification](../desktop/README.md#installed-chat-verification).

Desktop checkpoints are encrypted in the Electron user-data profile, independently of `.omh` runtime stores. Back up the profile only while the app is stopped, and retain its OS secure-storage context. After runtime exit the old workspace origin is revoked; explicitly restart the desktop app. Do not run multiple desktop processes against one writable profile or share writable state across versions. Bubblewrap depends on host kernel support; unsupported isolation must fail closed.

### Execution sandbox

Submit a command to the local queue, inspect its workspace, arguments, attempt and binding, then approve that exact attempt from the trusted local CLI. The daemon skips unapproved commands while processing other eligible work.

```sh
node scripts/omh-runtime.mjs task:add '{"kind":"sandbox.exec","input":{"command":"node","args":["--version"],"workspaceId":"analysis"}}'
node scripts/omh-runtime.mjs sandbox:review '{"id":"TASK_ID"}'
node scripts/omh-runtime.mjs sandbox:approve '{"id":"TASK_ID","binding":"BINDING_FROM_REVIEW"}'
node scripts/omh-runtime.mjs task:run
node scripts/omh-runtime.mjs execution:verify
```

The example command runs on Linux. For Windows use `{"command":"cmd","args":["/c","echo ready"],"workspaceId":"analysis"}`. A task, model, schedule, or workflow cannot grant execution by including `approved` in its input. The queue spends a grant when it claims the task. Retries require a new review. The binding includes the workspace, task identity, input and attempt. Recovery records an interrupted approved attempt as outcome unknown.

| Control | Windows x64 | Linux |
| --- | --- | --- |
| Isolation | Capability-free Less Privileged AppContainer with a private profile per workspace | Bubblewrap namespaces with a dedicated writable workspace and temporary directory |
| Commands | System32 `cmd` with `/c`, `sort`, and `findstr`. Select external tools directly. Windows may deny children launched through `cmd`. | `node`, `python3`, `git`, `sh` |
| Per execution | 128 MiB committed memory, 4 processes, 10 seconds user CPU across the job | 128 MiB memory, zero swap, 16 tasks, half a CPU |
| Shared pool | Nested Job Object per Windows user and logon session. 512 MiB committed memory, 16 processes, 50% host CPU hard cap | Delegated cgroup v2 subtree shared by workers. 512 MiB memory, zero swap, 64 tasks, one CPU and four simultaneous execution slots |
| Deadline and output | Default 30 seconds and 64 KiB combined stdout/stderr | Default 30 seconds and 64 KiB combined stdout/stderr |

Windows assigns the token and both jobs as part of process creation. Closing the per-execution job terminates its remaining processes. The launcher also watches the host process and wall deadline. Use the x64 installer or portable package. Source builds require Visual Studio C++ x64 build tools. The AppContainer profile holds persistent output separately from the project. The guest can read operating-system resources granted to its security identity. Disk capacity is managed by the host.

Linux requires Bubblewrap, cgroup v2 with CPU, memory and PID controllers, and a delegated service unit. For example, in a service running as the OMH account, configure `Delegate=yes` and start `scripts/run-delegated-sandbox.sh /absolute/path/to/node /absolute/path/to/scripts/omh-launcher.mjs`. Use an absolute path to the wrapper in the unit. The wrapper creates the host and execution subtrees and exports `OMH_CGROUP_ROOT`. The launcher refuses a missing or over-permissive pool. If the host crashes and leaves a slot behind, stop the unit and verify its cgroup is empty before restarting. Successful execution requires the kernel controls to be active.

**Execution audit.** The operator grant, start and terminal outcome are hash-chained in the profile's `execution.jsonl`. A host crash may leave a start without an outcome. Every append verifies the existing chain against its durable local head. A missing or inconsistent journal/head pair blocks further audited execution. Preserve both files for investigation. A process with write access to both files can roll back the pair. Keep the receipt returned by `execution:verify` in independent trusted storage and supply it on later verification:

```sh
node scripts/omh-runtime.mjs execution:verify '{"receipt":{"seq":3,"hash":"RETAINED_HASH"}}'
```

**OpenUI data analysis.** Open Workspace → Data analysis, select a UTF-8 CSV file or paste its contents and choose Analyze CSV. The local runtime returns column types, counts, missing values, minima, means and maxima. OpenUI plots completeness and renders the statistics table. The endpoint accepts at most 64 KiB, 24 columns and 2,000 rows with at most four simultaneous requests. The audit stores only dataset dimensions. Values remain in the local request and results. No provider key is needed.


### Memory, skills, snapshots, agent teams

```sh
node scripts/omh-runtime.mjs memory:add '{"title":"Conventions","content":"Use ES modules","scope":"project","approved":true}'
node scripts/omh-runtime.mjs memory:search '{"query":"ES modules","scope":"project"}'
node scripts/omh-runtime.mjs memory:list
node scripts/omh-runtime.mjs skill:publish '{"name":"project-review","description":"Project review practice","instructions":"Review tests and log findings.","approved":true}'
node scripts/omh-runtime.mjs workspace:create '{"id":"implementer"}'
node scripts/omh-runtime.mjs workspace:snapshot '{"id":"implementer","snapshotId":"baseline"}'
node scripts/omh-runtime.mjs workspace:restore '{"id":"implementer","snapshotId":"baseline","approved":true}'
node scripts/omh-runtime.mjs agent:send '{"from":"planner","to":"implementer","content":"Review the task breakdown"}'
node scripts/omh-runtime.mjs agent:inbox '{"agent":"implementer"}'
```

Memory is explicit opt-in and scoped. Skills are manually provided text. The store and mailboxes are on disk.


### Reviewed skill improvements and plugin studio

Proposals are saved for review and are **not installed automatically**. Publication is a separate explicit action:

```sh
node scripts/omh-runtime.mjs skill:propose '{"name":"review-style","description":"Project review checklist","instructions":"Check regression tests before publishing.","evidence":"A reviewed maintenance finding"}'
node scripts/omh-runtime.mjs skill:proposals
node scripts/omh-runtime.mjs skill:review '{"id":"<proposal-id>","decision":"accept","approved":true}'
```

The plugin registry stores validated declarative manifests and explicit enabled/disabled states:

```sh
node scripts/omh-runtime.mjs plugin:register '{"name":"local.review","version":"1.0.0","capabilities":["files.read"],"approved":true}'
node scripts/omh-runtime.mjs plugin:enable '{"name":"local.review","approved":true}'
node scripts/omh-runtime.mjs plugin:capabilities
```

Plugin registration does not execute code, install packages or automatically inject MCP tools.

### Scheduling, permission policy and trace

```sh
node scripts/omh-runtime.mjs schedule:add '{"kind":"workspace.read","input":{"path":"README.md"},"everyMs":60000}'
node scripts/omh-runtime.mjs schedule:tick
node scripts/omh-runtime.mjs schedule:list
node scripts/omh-runtime.mjs tool:check '{"name":"sandbox.exec"}'
OMH_TRACE=1 node scripts/omh-runtime.mjs task:run
node scripts/omh-runtime.mjs trace:list
node scripts/omh-runtime.mjs trace:verify
```

Scheduling is tick-based for interactive use. To process tasks and schedules continuously, launch `node scripts/omh-launcher.mjs` as a **single worker** under systemd/launchd/supervisor; the launcher forks the daemon with an IPC channel and relays graceful shutdown to it. By default it waits with no time limit and never force-kills; set `OMH_LAUNCHER_FORCE_KILL_MS` to a positive integer to opt into a force-kill timeout. Running the daemon directly (`node scripts/omh-daemon.mjs`) also works but has no graceful-shutdown path on Windows when spawned without IPC. The daemon holds a lock file under `.omh/daemon.lock`; if a process crashes, the next start recovers automatically when the lock's owner is provably dead (its pid no longer exists) — the stale lock is removed and the daemon starts. A live owner, or a lock whose owner cannot be determined, still blocks startup; remove it manually only after verifying no worker remains. An OS service is **not** installed automatically. For manual runs, use `schedule:tick`. Trace journaling is opt-in, and secrets in known fields/token patterns are redacted; keep its data directory private. Each recorded entry is hash-chained: it carries a contiguous sequence number, a link to the previous entry's hash, and a SHA-256 hash over its own contents, so `trace:verify` (or `TraceJournal.verify()`, or `auditIntegrity().chain` after a read) detects altered, duplicated, reordered, or deleted entries within the recorded sequence and reports pre-chain legacy entries as unverifiable instead of trusting them. A missing journal reports as missing (`missing: true`) rather than as a verified empty chain. Appending refuses to extend a journal whose last line is corrupt or incomplete, so a broken chain head is never silently buried — the daemon logs the refusal and keeps running, and the CLI fails closed with the task still queued. The chain is tamper-evident, not authenticated: anyone with write access to the journal file can recompute it, so it detects accidental corruption and silent edits, not a knowledgeable rewrite of the whole file. Deleting entries from the tail is not detectable: the remaining records still form a valid prefix, so verification passes. Detecting a deleted tail would require an independently trusted checkpoint holding the expected sequence number and hash. Concurrent writers are serialized under one cross-process lock, so each record appears exactly once in a single chain with consecutive sequence numbers. A missing journal is distinguished from a present, empty one by a single file read, so a journal that disappears mid-check cannot be misread as verified-empty. If the final record lacks its terminating newline, the next append terminates it first, so both records stay on separate lines. The generic tool policy does not grant model-originated execution. The desktop evidence MCP has its own administrator-authorized invocation boundary and audited five-tool allowlist; this is not universal permission enforcement for arbitrary MCP servers.

If the scheduler stops after writing a task but before saving the next due time, the next tick reuses the task for that occurrence.


Agent workspace snapshots exclude symbolic links, `.env` variants, key files and known private directories. Snapshots are a convenience/recovery mechanism, **not** an operating-system security isolation boundary.

### Native MCP integration

Use the native installer described in [INSTALL.md](../INSTALL.md). Desktop evidence MCP is managed in OpenUI Plugins; it exposes five read-only tools with administrator authorization, strict argument validation and audited calls. The desktop candidate uses the pinned standalone bridge SDK over supervised stdio. See [upstream attribution](../modules/bridge-audit/UPSTREAM.md) and [plugin documentation](../plugins/omjb-mcp/README.md).

## Verified and unverified platforms

GitHub Actions exercises the Windows AppContainer backend, Linux Bubblewrap and cgroups, portable runtime, and Chromium/WebKit dashboard controls. iOS has not been changed, and iOS launch or sandbox behavior must not be inferred from desktop results.

## Local production deployment checklist

1. Install Node.js 22+ and the native runtime using [INSTALL.md](../INSTALL.md). Validate with `node scripts/omh-runtime.mjs doctor`. Configure provider credentials outside source control.
2. Run the dashboard on **127.0.0.1 only**. Keep `.omh` owner-restricted, use a private state directory and do not mount it into sandboxes. For high-risk governance changes, set a separate random `OMH_DASHBOARD_ADMIN_TOKEN` of at least 32 bytes. Browser controls never grant arbitrary shell/agent execution.
3. Run the Linux smoke in a delegated unit using the wrapper above, or `node scripts/smoke-windows-execution.mjs` against a built Windows checkout.
4. Supervise `node scripts/omh-launcher.mjs` with a local process manager. Check `worker.online` in dashboard state; if a lock remains after a crash, verify the process has exited before removing it. Never run multiple daemons against the same writable workspace.
5. Use a dedicated backup procedure for `.omh` during downtime. Restore a consistent copy of the state files rather than copying while the daemon performs writes. The current JSON stores use local file locks, not a distributed database or multi-store atomic transaction.
6. For a release candidate, dispatch `release-verification.yml` on its branch with `verify_live_installers=true`. The live checks use the Windows and Linux installers from that run after checksum and provenance verification. Monitor GitHub Actions jobs for module tests, Linux sandbox, Chromium, WebKit and Windows. Test actual provider credentials independently through the guarded Gemini workflow. Do not equate a fixture run with every remote provider being reachable.
7. Keep access to the model-facing MCP bridge separate from the trusted CLI, and require operator review before any privileged automation. Retain state backups and redact logs before sharing.

## Remaining hardening

- A fully authenticated remote multi-user dashboard and hosted deployment are **not** implemented. Current dashboard authorization is opt-in and appropriate only for a trusted local user.
- Native agent execution requires explicit engine selection and fresh approval; MCP cannot approve execution.
- The local task/agent stores use bounded exclusive locks for individual changes, but **cross-store atomic transactions, distributed workers, and distributed locks** are not supported.
- Windows x64 and Linux require the execution controls listed above. iOS has no OMH execution backend.
- Remote provider endpoints require actual credentials. Gemini's fixture/live checks have been exercised, but not every configured provider or infrastructure environment has been verified end-to-end.
- A managed OS service installer, authenticated deployment, disaster recovery drills and completed iOS simulator compatibility are still required before a broad production launch.
### Local runtime discovery v1

A native client on the same device can query the dashboard over its existing loopback port. Set a separate random `OMH_DISCOVERY_TOKEN` of at least 32 bytes before starting the dashboard. Supply it through the HTTP `Authorization: Bearer <token>` header. Keep it in the host process or OS credential store. Discovery is unavailable by default.

| GET route | JSON response |
| --- | --- |
| `/api/v1/ready` | `{"version":1,"service":"dashboard","ready":true}` once the dashboard HTTP service can answer. Worker and provider health are separate. |
| `/api/v1/capabilities` | `{"version":1,"operations":["ready","capabilities"]}` |

The Bearer scheme is case-insensitive. The token is case-sensitive. A discovery 401 includes `WWW-Authenticate: Bearer realm="omh-discovery"`. A 405 includes `Allow: GET`.

Discovery grants read-only access to these two responses. The existing dashboard controls retain their own authorization. Native requests receive an `error.code` of `unauthorized` (401), `unknown_operation` (404) or `method_not_allowed` (405). Browser requests rejected by the outer local-origin check receive 403 before dispatch. A mobile device's loopback address refers to that device. For a mobile client behind the existing HTTPS reverse proxy, configure the discovery credential on the live gateway. Its readiness response identifies the service as `gateway`. The discovery token cannot access the gateway state, actions or MCP. Keep the full-access gateway token separate.
