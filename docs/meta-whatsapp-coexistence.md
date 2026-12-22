# Meta WhatsApp Coexistence — implementation tracker

Stage 1 is implemented and locally unit-tested, but not mounted or deployed.

## Completed
- Verify Meta's SHA-256 HMAC over exact raw POST bytes.
- Verify subscription challenge with a separate server-side token.
- Normalize inbound text and outbound app echoes; preserve WABA/phone-number routing IDs and optional scoped contact IDs.
- Six dependency-free tests: `node --test test/metaWebhook.test.js`.

## Next stages
1. Register the Meta developer app and enable WhatsApp Embedded Signup with the appropriate permissions and coexistence configuration. Keep all secrets server-side.
2. Create persistent private connection records bound to organization ID, WABA ID and phone-number ID. Verify asset ownership with Meta before binding. Encrypt access tokens using existing credential storage. Reject conflicts across organizations.
3. Mount a dedicated callback before browser same-origin and dashboard authentication middleware; it must verify the raw-body signature for every POST and be independently feature-gated. Do not exempt other routes from existing security. Validate Vercel raw byte behavior.
4. Durably persist webhook events for known, active account bindings with transactional idempotency. Return success only after durable acceptance. Never trust a tenant ID in the webhook or browser response. Integration tests must prove cross-tenant isolation, duplicate handling and retry behavior.
5. Implement consented history imports, contacts, media, edit/delete events and status events. Unsupported events are not yet processed by the Stage 1 normalizer.
6. Integrate the authenticated owner/admin onboarding UI, code exchange, verified ownership, status and disconnect flow.
7. Test against an authorized test WhatsApp Business number on isolated infrastructure before production release.

## Configuration (proposed, not active)
- META_WHATSAPP_ENABLED=false
- META_APP_ID
- META_APP_SECRET
- META_EMBEDDED_SIGNUP_CONFIG_ID
- META_WEBHOOK_VERIFY_TOKEN
- META_GRAPH_API_VERSION

No production environment variables or database migrations changed in Stage 1. Existing Baileys integration is untouched. Real customer messaging must not be used in integration tests. Do not enable the feature before successful staging verification.

## Stage 2 receiver (implemented, disabled by default)
Dedicated GET/POST `/api/webhooks/whatsapp/meta` verifies the challenge and HMAC over raw bytes before browser CSRF/auth middleware, accepts only explicitly configured WABA and phone IDs, and inserts supported text messages within the fixed workspace scope before acknowledgement. It uses deterministic namespace deduplication. Unique normalized existing customer phone matches link automatically; no ambiguous merge or customer creation. Unknown/ambiguous contacts remain unlinked. This is a single administrator-provisioned account preview, not automatic asset registration. Before enabling in isolated staging, verify ownership of the configured Meta assets, actual raw bytes on Vercel, correct DB insertion and duplicate replay, signature rejection, and scope. Set the Meta env fields in .env.example server-side; never disclose real secrets. Do not subscribe unsupported history, media or status fields until implemented. Embedded Signup, account binding UI, existing message history sync and production validation remain pending.
