# Public OpenMind Harness workspace foundation

This directory is not a public deployable app. It is an isolated PostgreSQL
record layer for the planned multi-user web workspace. The existing Render
demo and all desktop entrypoints remain unchanged.

## Security and upcoming integration

- Use a dedicated database and a migration role distinct from the web role.
  Run `001-workspace.sql` as the migration role. Give the runtime role only
  `USAGE` on `omh_hosted` and `SELECT, INSERT, UPDATE, DELETE` on
  `omh_hosted.records`. Do not give it membership in the migration role,
  ownership, superuser, or BYPASSRLS privileges.
- Use a pool adapter with one connection per transaction. Establish an
  account UUID server-side from a validated anonymous guest session. Never accept account
  identity or raw SQL from the request. The account context is transaction-local,
  and missing context denies access. Row security is defense in depth, not
  protection against arbitrary SQL execution under the web role.
- This store is for workspace records, not API keys or session tokens.
  Do not use it for credentials. Visitors bring their own supported provider
  credentials, with no fallback to the operator's Render or Gemini secrets.
  Start with per-session use; persistent credentials require a separate
  encrypted store, lifecycle and deletion flow.
- Before a public deployment: verify anonymous guest workspace separation, request limits, and opt-in persistence; wire the actual OpenUI pages and per-guest worker;
  verify two accounts on a separate staging service. Hosted MCP should use
  approved read-only tools with per-call authorization. Never point the public
  site at the owner's local dashboard, private state, evidence database, or
  arbitrary shell. Use a durable worker and storage for real off-hours
  schedules; an idle-sleeping web process isn't an always-on scheduler.

`npm ci && npm test` tests real PostgreSQL row policies with PGlite (embedded
PostgreSQL). Production PostgreSQL and anonymous guest sessions must also pass
end-to-end verification before the site is opened to public users.

## BYOK chat implementation on this branch

Run the isolated OpenUI build with `npm --prefix frontend-next ci --include=dev`
and `npm --prefix frontend-next run build -- --mode render-byok`. For local
verification, run:

```sh
OMH_PUBLIC_BYOK=1 OMH_DEMO_ORIGIN=http://127.0.0.1:10000 node scripts/omh-render-demo.mjs
```

Only the built-in HTTPS providers are offered. Each visitor enters their own
key; it is used only for the selected provider's request. The server never
falls back to its environment credentials. Reloading clears keys and
conversations. OpenRouter is optional, not a gateway. The current branch
implements guest BYOK chat and tests the PostgreSQL storage boundary, but
does not connect a database or expose Tasks, Workflows, Schedules, Skills,
Memory, Logs, and MCP to public users yet. No signup, shared access token,
or desktop-only keys are required for this build.

Shared Gemini can be explicitly enabled with `OMH_PUBLIC_GEMINI=1` and a
server-side `GEMINI_API_KEY`. This is a distinct provider choice. The server
never falls back to that key for BYOK requests. Shared mode allows one
simultaneous stream and defaults to 10 chat requests per UTC day per process.
Set `OMH_PUBLIC_GEMINI_DAILY_LIMIT` to 1–50. This in-memory cap resets on a
restart and upstream transient errors can cause retries. Set provider-side
quotas and use a dedicated project/key before exposing the shared endpoint.
Do not place provider keys in Vite variables, proxy capture logs, or UI code.
