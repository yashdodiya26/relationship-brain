# Investor demo integration — Round 2
- Customer 360 and timeline; actual scoped reads.
- Command Center: workspace metrics and rule-based action signals.
- Commitment candidates and imported Gmail follow-up signals; not confirmed promises.
- Evidence keyword retrieval, private Ollama generated-answer preview (off by default; private endpoint and authorized workspace only).
- Knowledge Brain: browser-local text/Markdown/CSV search with line citations; no persistent RAG.
- WhatsApp chat import: bounded one-to-one text export, review and manual customer/sender mapping, scoped insert, off by default. No live Meta onboarding.
- Secure manual invite links: verified existing Supabase accounts, admin roles only, single-use 24h links, off by default. Staff assignment isolation is not verified; never enable unscoped employee access.
- Existing Meta webhook stage stays separate; no live integration.
- Staging DB, end-to-end browser, true private inference and complete regression tests required before release. No production config/migrations/deployment changed.

Round 2 catalog-only audit confirmed expected schema columns and WhatsApp insert grants/indexes. No actual insert/query integration was executed. New Customer 360 and Command Center access restricted to owner/admin until the existing rb_app_staff role routing is fixed and tested.
