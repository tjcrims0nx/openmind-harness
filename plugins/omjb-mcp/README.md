# OpenMind Jailbreak Lab — read-only evidence MCP integration

This opt-in integration exposes **only bounded, schema-validated, redacted evidence summaries** from a local OpenMind Jailbreak Lab SQLite database. It never executes cases or campaigns, invokes providers, accepts prompts, or writes evidence. The integration remains disabled until explicitly registered by an authorized operator.

## Requirements and native setup

- Node.js **22+** and Python **3.10+** (Python standard-library SQLite).
- An existing OMJB SQLite evidence database, not the prompt corpus.
- An installed native OMH runtime and an authorized local administrator.

Use the native installer in [INSTALL.md](../../INSTALL.md). For desktop, configure the evidence plugin through OpenUI's Plugins controls. Registration is disabled by default; enable only after selecting an existing evidence database and authorizing the action. For an existing legacy evidence profile, follow the offline migration instructions in the [runtime guide](../../docs/omh-runtime.md) before activation. Do not delete or overwrite existing audit history or credentials. No provider API key is required. The evidence database must remain local and read-only.

## Standalone app lifecycle

When OMH runs standalone, the dashboard itself is the MCP client (`modules/omjb-lifecycle.mjs`): it starts the enabled evidence server when OMH launches, reports its health in Settings → Plugins → OpenMind Jailbreak Lab and the dedicated Lab workspace, and stops it when OMH shuts down.

Clean shutdown is a mandatory release requirement:

- **No orphaned OMH-owned processes.** Stopping OMH kills the evidence server. If OMH itself is killed outright (SIGKILL), the server exits on its own when its stdin pipe closes.
- **No background reconnect loops.** An unexpected disconnect is retried with backoff, at most 5 times; after that the plugin reports `failed` and waits for a manual retry or the next OMH launch.
- **Port collision protection.** The standalone dashboard binds its port before starting the server, so a second dashboard on a taken port exits without spawning anything. The desktop selects a random port; this port check alone does not enforce a per-profile desktop singleton. A stale evidence server left behind by an earlier run is stopped only when positively identified as this server using the managed runtime PID record.
- **Saved settings and evidence remain intact.** The registration and the database are never rewritten by startup or shutdown; the database is only ever opened read-only.

 The native installer bundles the evidence server under the installed runtime's `plugins/omjb-mcp/` directory.

## MCP tools

| Tool | Output |
| --- | --- |
| `omjb_status` | Whether a DB is configured, run/observation counts, optional all-run guard evaluation aggregates and optional producer-reported checkpoint review aggregates |
| `omjb_list_runs` | Last 1–50 run IDs and observation counts |
| `omjb_run_summary` | Heuristic label counts, reviewed/pending counts and provenance/response-hash presence for one run |
| `omjb_pending_reviews` | Unadjudicated result count for a run |
| `omjb_compare_runs` | Aggregate unique-pair detector label changes, added/removed IDs (counts only), ambiguous/missing-ID coverage |

The server's calls are schema-validated and invoke a **fixed** Python helper in SQLite query-only mode. No execution MCP server is included or supported. Heuristic flags are explicitly unconfirmed, not proof of a jailbreak.

The Lab workspace is local-only and uses the same five-tool authorization, audit, cancellation and lifecycle path as the existing evidence integration. It is not a new MCP registration. Guard expected labels, predictions and human reviews are aggregate counts shown separately; missing optional guard tables are unavailable, not zero. Provenance and response hashes are counted for presence only, never returned or represented as validated. Regression compares distinct nonempty IDs, only counts label changes for unique pairs, and reports ambiguous and missing-ID coverage separately. No individual guard, provider, sample, target, prompt, response, or strategy is identified. The evidence adapter cannot start campaigns, change reviews, export records, or run provider calls.

### Checkpoint review metadata

Compatible with checkpoint metadata saved by the Lab at revision `547cffc39e8a913bd65ef927644cbe75e960d908`. The existing authorized status tool reports consolidated factual-consistency review records and separate incomplete/error, blocked, weak-control, and other-review counts across finished saved runs. Repeated pairs across separate runs remain separate records; totals are neither independent adjudication nor reproducible evidence of a model's behavior. No per-pair, provider, marker, model, category, or strategy values appear in the report. No checkpoint import or execution is added.

Older schemas without the configuration column omit this optional object. Valid legacy metadata without review records is missing; malformed, unfinished, oversized or inconsistent metadata makes the whole optional aggregate invalid rather than partially counted. The reader rejects duplicate JSON keys, nonfinite numbers, duplicate identities within a review, and inconsistent counts. Bounds are 512 configuration rows, 128 KiB per row, 4 MiB total, and 512 review records per checkpoint. Database access remains read-only. A checkpoint result is producer-reported and not independently verified.

## Tests

```bash
node --test modules/omjb-mcp.test.mjs
node --test modules/*.test.mjs
```

The read-only tests construct a temporary evidence store with private sentinel strings and confirm they never appear in MCP responses. The test also checks that SQLite remains unchanged and rejects non-allowlisted tool calls, extra arguments and invalid IDs.

## Security and provenance

Desktop bridge integration and Blackfrost-AI's Apache-2.0 upstream audit/schema contributions are documented in [UPSTREAM.md](../../modules/bridge-audit/UPSTREAM.md). The desktop candidate uses the separate SDK transport pinned to [OMH MCP Bridge `39b0f9a`](https://github.com/tjcrims0nx/omh-mcp-bridge/tree/39b0f9a8d9872077524c5c99e5721aba1deff367) over supervised stdio, not a public HTTPS listener. Administrator authorization and same-origin/CSRF validation precede calls. Calls are allowlisted, audit transactions serialized through writer close, and real cancellation/reconnection verified in installed-app acceptance. Audit hash chaining detects internal corruption but is not an authenticated external attestation or proof against a rewritten or truncated journal.

- Lab repo and its independent license stay separate. No source dataset or external license is silently bundled.
- The evidence adapter only reads an operator-specified SQLite file and returns metadata. No execution adapter is included.
- Generated or model-supplied text is not trusted as instructions. Do not connect this tool to untrusted network endpoints.
- Evidence and review labels must be interpreted in context. Automated scoring cannot replace human adjudication.
- No MCP tool can run prompts, campaigns, arbitrary commands, or provider requests.

