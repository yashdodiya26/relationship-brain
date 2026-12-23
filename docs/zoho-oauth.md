# Zoho Mail OAuth connection (read-only)

Configuration is disabled unless `ZOHO_MAIL_ENABLED=true`, `ZOHO_DC=IN` (India) or `US` (United States), `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` and canonical HTTPS `PUBLIC_BASE_URL` are present. Use existing dashboard session and token encryption configuration. India and US can both be configured using server-only regional variables (ZOHO_CLIENT_ID_IN, ZOHO_CLIENT_SECRET_IN, ZOHO_CLIENT_ID_US, ZOHO_CLIENT_SECRET_US). Legacy ZOHO_DC and unqualified credential variables remain supported for their one matching region. Other regions and changes to an existing mailbox’s stored region are not supported.

In the selected Zoho API Console, register a server-based OAuth application and the exact authorized redirect URI `<PUBLIC_BASE_URL>/oauth2callback/zoho`. The workspace owner/admin starts connection through the existing Integration Settings (same-origin POST). The callback requires the original valid authenticated session, a signed expiring browser state cookie and the same workspace and DC. It refuses a region mismatch. Grant read access only to account, folder and message information; the integration cannot send or modify Zoho mail. Only one unambiguous native, active, verified primary mailbox is connected per consent. Additional mailboxes require separate authorization and no shared/external mailbox is automatically connected.

The callback encrypts the refresh token with the existing AES-256-GCM token helper. It does not store authorization codes, raw access tokens or plaintext refresh tokens. The existing `email_accounts` columns `dc` and `provider_account_id` store the chosen region and opaque account ID. Cross-workspace conflicts fail closed; reconnect or disconnect during active sync is refused. Disconnect deletes only the scoped Zoho account row and attempts remote refresh-token revocation; owners can additionally revoke Connected Apps access in Zoho.

Verified documentation:
- [Server app authorization code](https://www.zoho.com/developer/oauth/web-server-apps/get-authorization-code.html)
- [Access token](https://www.zoho.com/developer/oauth/web-server-apps/get-access-token.html) and [refresh token](https://www.zoho.com/developer/oauth/web-server-apps/refresh-access-token.html)
- [Mail API regions](https://www.zoho.com/mail/help/api/getting-started-with-api.html)
- [Account metadata](https://www.zoho.com/mail/help/api/get-all-users-accounts.html), [read folders](https://www.zoho.com/mail/help/api/get-all-folder-details.html), [read messages](https://www.zoho.com/mail/help/api/get-emails-list.html)
- [Token revocation](https://www.zoho.com/developer/oauth/revoke-oauth-token.html)

Provider, route and state tests use mocks; do not enable the flag until a controlled verified mailbox completes actual OAuth, mailbox selection, sync, reconnect, disconnect, and tenant-scope tests. No live credentials, account access or production writes were used during implementation.

## Sync behavior

From the authenticated dashboard, select Connect Zoho Mail or open Integration Settings. The customer signs into Zoho and consents; no customer API key or developer registration is required. The verified callback triggers the first import. Subsequent Sync now actions prioritize the newest Inbox and Sent pages, then optionally alternate a historical page from one folder. Each invocation has a bounded deadline and examines at most 30 message candidates, persists per-folder offsets, deduplicates by scoped provider mailbox and message ID, and stores plain message text. Offset paging can shift when mail arrives or folders change; bounded offset imports do not guarantee complete history or instant provider change tracking. Attachments, other folders, Zoho CRM and automated sending are not integrated. Test actual OAuth and authorized mailbox sync before release.

## Initial import after consent

After the authenticated callback verifies and saves a native mailbox, it issues a signed two-minute HttpOnly/Secure/SameSite=Lax browser cookie containing only a local account ID, nonce and expiry. Its signature binds the mailbox ID to the initiating server-authenticated workspace, session and configured DC. The authenticated Integration Settings GET consumes and clears this cookie, without performing any database write. The browser can then initiate the existing same-origin Zoho sync POST for that specific account. Query-string success messages alone never authorize import. The POST still requires tenant authorization, a valid connected account, the sync lease and message deduplication. Browser cookie consumption is best-effort one-time; lease and deduplication mitigate overlapping/replayed requests. If automatic import cannot start or finish, manual Sync remains available.

## One-time application-owner setup

Only the application operator registers the server-based OAuth client. Use the canonical production origin as Homepage and the exact `<PUBLIC_BASE_URL>/oauth2callback/zoho` as redirect URI. Save the Client ID and secret as encrypted hosting environment variables, not in source code or chat. For India and US support, enable both regions in the Zoho API Console Multi DC settings and configure the matching regional credentials. The client ID is common when using Zoho Multi DC; configure the corresponding secrets exactly as issued by Zoho. The application connects each mailbox in its authorized region. When both configurations use the same Multi DC client ID, a single Connect button starts consent at the US authorization host and accepts only a signed callback with an allowlisted India or US location. Independent client IDs instead show two explicit region buttons. Existing accounts refresh and sync only against their saved region. No other region is supported. Leave `ZOHO_MAIL_ENABLED=false` until a controlled real connection and first import can be validated. Customers then see only normal Zoho sign-in/consent and mailbox connection status.

## Automatic background synchronization

Background sync is disabled by default. Apply the additive migration `src/db/migrations/010_zoho_background_sync.sql` to a testing database before enabling `ZOHO_BACKGROUND_SYNC_ENABLED=true` together with the existing OAuth configuration. A real mailbox connection must already exist.

A scheduler invocation atomically selects one active Zoho mailbox by oldest previous attempt (including unsuccessful attempts), excludes active manual-import leases, and uses an expiring cooldown so concurrent scheduler calls cannot select the same mailbox. The actual import runs through the existing tenant-scoped, read-only, deduplicated sync flow and its account lease. The scheduler returns only counts, not mail content, addresses or credentials. Revoked authorization requires customer reconnection.

- Vercel: the authenticated `GET /api/cron/zoho` route is configured for 03:30 UTC daily, as a conservative baseline alongside the existing Gmail schedule. It requires the existing strong `CRON_SECRET` as `Authorization: Bearer <CRON_SECRET>`; missing, invalid or short secrets fail closed.
- Long-running worker: `npm start` uses `ZOHO_SYNC_CRON` (default every 15 minutes) when enabled.
- For more frequent production Vercel sync, choose a plan or secure external scheduler that permits the desired cadence and call the same endpoint with the secret. Keep the secret server-side. Each tick handles one mailbox, so its effective per-mailbox frequency depends on account volume; a daily tick is not continuous near-real-time delivery.

Before production, stage the migration, set the feature flag only on staging, verify scheduler authentication, account rotation, provider token refresh and ingestion of new real emails into Unified Inbox and Customer 360, including a second workspace and concurrent manual sync. No production scheduler, migration, or live mailbox change is performed by this feature branch.

- [Official Multi DC setup](https://www.zoho.com/developer/oauth/multi-dc-support.html): enable India and United States in Zoho API Console. Keep secrets on the server. Test live consent, refresh and import separately for each region.
