# Upstream attribution

Blackfrost-AI, OMH MCP Bridge, Apache-2.0.
Source: https://github.com/tjcrims0nx/omh-mcp-bridge/tree/92925a476328295470eb34c751102a696778e098
Original contribution: https://github.com/Blackfrost-AI/omh-mcp-bridge/pull/1

- audit-journal.mjs: upstream source, unchanged.
- schema.mjs: upstream source with own-property validation for strict arguments.
- ../omjb-authorized.mjs: derived host adapter for existing supervised transport.
- LICENSE: upstream Apache-2.0 license.

Only the five installer-managed evidence tools are exposed on the local
dashboard, behind same-origin/CSRF and per-call administrator checks.
The audit file is local to the operator's configuration profile; no raw
argument values, credentials, prompts or results are recorded. Hash chains
are not externally anchored and cannot establish authenticity against an
attacker with write access to the journal. The parent profile directory must
be trusted and operator-owned. External direct stdio users remain outside
this dashboard authorization boundary. The SDK/HTTPS transport and mobile
clients are not integrated by this patch.
