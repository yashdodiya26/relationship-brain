# Business Memory — evidence-search preview

Set BUSINESS_MEMORY_ENABLED=true in an isolated staging deployment with authorized demo data. Open /memory while signed in as a workspace owner/admin. The feature is off by default. The existing AI audit endpoint remains unchanged.

## Behavior
- Searches authorized stored Gmail and WhatsApp text, subject, customer and sender names.
- Uses optional UTC inclusive date range and internal customer ID (API only). It has no fixed three-month restriction.
- Returns up to 12 lexical matches, excerpts, message IDs and source URLs.
- Clicking a source in the preview opens the authorized original text (capped at 20,000 characters).
- Each query uses the authenticated request workspace context, tenant database role and explicit organization predicates. Non-admins are denied pending a granular access model.
- No model, external AI provider, embeddings or network service is called. Results are evidence matches, not AI answers, and do not establish completeness.

## Testing
Run node --test test/businessMemory.test.js. Six focused unit tests passed locally with mocked database calls. Actual database integration, RLS/tenant isolation validation against a staging database, performance indexing, and browser end-to-end tests remain release gates. No production database or deployment has been modified.

## Next
Integrate local AI through an authenticated customer-controlled connector and treat all historical messages as untrusted evidence. Require valid source IDs on model output and distinguish conclusions from facts; filter retrieval by verified employee permissions. Add indexed full-text/semantic retrieval and performance limits before production.
