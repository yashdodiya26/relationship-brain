# Secure manual invitation links

- Feature is **disabled by default**. It is independent of public signup (`WORKSPACE_ONBOARDING_ENABLED` can remain false).
- For staging only after confirming Supabase email verification is enforced and tenant isolation is tested, configure `WORKSPACE_MANUAL_INVITES_ENABLED=true`, existing employee authentication, canonical HTTPS public origin, Supabase URL and publishable key.
- Only an authenticated non-legacy workspace owner can issue a link, currently for **Admin** only. This role has workspace-wide access. Manager/Employee remain drafts pending assignment-isolation implementation. Do not weaken these limits.
- Recipients must already have a Supabase identity with a verified matching email and correct password. This flow never creates or auto-confirms identities or sends emails. Account provisioning/verification remains a separate admin responsibility.
- Legacy raw invitation codes and their old API are retired; the separate public onboarding setting allows verified users to create their own company, not join through a legacy code. Cancel stale invitations and reissue secure links.
- Existing drafts cannot be promoted to links: cancel and reissue. An invitation link is displayed once and expires after 24 hours. Cancel unused records from Team.
- Token is a random 256-bit value in the URL fragment; the browser removes the fragment before submission. Avoid logging POST bodies at proxies or diagnostics. Stored hashes are domain-separated from legacy enrollment and draft digests. Do not share the link publicly.
- Redeeming uses the existing system transaction helper to lock the identity, check live unused matching invitation with row lock, mark it accepted and create membership atomically.
- History reports only accepted, unused or expired/cancelled, because the database does not have a separate draft/link discriminator. An unused record is not a guarantee that a link exists.

Unit/mock tests: `node --test test/manualInvites.test.js`. Real Supabase auth and concurrent PostgreSQL rollback/race cases still require isolated staging testing. Verify schema compatibility (token_hash, expires_at and membership constraints), secure same-origin POST, existing employee login, invite cancellation, role restrictions and tenant isolation before deploying. No production settings or database changes were made in this branch.
