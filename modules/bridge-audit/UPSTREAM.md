# Upstream attribution

Blackfrost-AI, OMH MCP Bridge, Apache-2.0.
Source: https://github.com/tjcrims0nx/omh-mcp-bridge/tree/92925a476328295470eb34c751102a696778e098
Original contribution: https://github.com/Blackfrost-AI/omh-mcp-bridge/pull/1

- audit-journal.mjs: unchanged from [verified combined Bridge audit source](https://github.com/tjcrims0nx/omh-mcp-bridge/blob/870d5f5319bd93a076dbcea670582a1b33b9a79e/src/audit-journal.mjs).
- Journal SHA-256: `8fa164de0e2e55a36868b2b8f04886cd0639a35e3a31e96e1be568e991fce4b5`.
- schema.mjs: upstream source with own-property validation for strict arguments.
- ../omjb-authorized.mjs: derived host adapter for existing supervised transport.
- LICENSE: upstream Apache-2.0 license.

Only the five installer-managed evidence tools are exposed on the local
dashboard, behind same-origin/CSRF and per-call administrator checks.
The audit file is local to the operator's configuration profile; no raw
argument values, credentials, prompts or results are recorded. With no opt-in checkpoint receipt, the hash chain is not externally anchored. The parent profile directory must
be trusted and operator-owned. External direct stdio users remain outside
this dashboard authorization boundary. The isolated desktop candidate uses the standalone bridge SDK client adapted
from revision 39b0f9a8d9872077524c5c99e5721aba1deff367. HTTPS transport and
mobile clients are not included. Existing audit records and transport are unchanged.

Desktop operators can opt in at launch via `OMH_EVIDENCE_AUDIT_CHECKPOINT_STORE`,
a JSON object with the absolute receipt `path`, `journalId`, and independently
provisioned Ed25519 PEM `publicKey`. The journal writer must have only read access
to the independent receipt store outside the evidence profile. Keep the private
key offline and provision the newest signed receipt separately. Missing or invalid
receipts block evidence queries; MCP connectivity is a separate status. Only the
signed prefix is anchored; freshness of the independent store is the operator’s
responsibility. Never configure signing keys in Harness.
