# Zoho Mail MCP: consent is not inbox synchronization

A successful Zoho consent preview only proves the OAuth code exchange and metadata discovery. It does not retain the preview credential, verify the mailbox identity, call any mailbox tool, or import any email. The current implementation cannot honestly label this as a connected mailbox.

## Administrator verification procedure (after release)

1. Sign in as a workspace owner or admin at the canonical production URL.
2. Open Mail connections, choose **Connect Zoho Mail · India** (or United States, as appropriate), review the authorization prompt and consent.
3. The resulting signed one-time diagnostic compares the provider's actual tool-discovery metadata against the documented read-tool contract. The report uses one of these statuses:
   - Missing read tools: one or more exact source-documented tool names were not found; a count alone cannot verify the contract.
   - Unverified schemas: required names were found, but the schemas were not valid for the contract inspection.
   - Review required: all expected tool names and structural schemas were discovered; engineering must review exact safe schema and response fixtures before enabling an importer. Fingerprints can be shared for this engineering review.
   - Contract matched: only a reviewed structural metadata contract matched, not yet a mailbox connection.
4. No email should appear as a result of the above. The diagnostic is metadata-only, needs fresh OAuth consent, never persists the preview credential, and contains no raw provider tool definitions, arbitrary names, email data, or tokens. It is bound to the current workspace/session, expires in two minutes, and is consumed by the connection page.
5. For persistent authorization, deploy the reviewed private-grant storage migration 010 and configure server encryption, then explicitly enable the persistence feature and authorize ongoing access. A fresh regional token exchange and successful refresh are required, and the grant is still not an import.
6. For actual synchronization, review the official named read-only tools' precise input/output contract and authorized redacted response fixtures, establish provider mailbox identity, implement a fixed allowlisted reader and tenant-scoped ingestion and sync scheduling. The checked-in contract registry currently has no approved region; do not enable imports on the basis of tool count or fingerprints alone.

Existing Gmail and manual invitation settings are not changed by this diagnostic. No provider mailbox calls, production data changes, or live authorization occurred in implementation/testing.
