# Investor demo integration
Branch: feature/investor-demo-integration (not production).
- Customer 360: tenant-scoped profile and cursor timeline, Gmail/WhatsApp, tasks, meetings.
- Business Memory: keyword evidence retrieval and source citations; default-disabled BUSINESS_MEMORY_ENABLED. No LLM or generated answers.
- Commitment review: rule-based source-backed candidates, not verified promises.
- Command Center: existing workspace API metrics, contact explorer and deterministic action signals.
- Separate Meta WhatsApp work remains a tested parser only, not deployed.
- No DB changes. Focused tests use mocks and synthetic fixtures. Staging database/schema, RLS, end-to-end browser and full regression suite remain required.
- Browser smoke attempted but Chromium executable is missing in local environment.
- Do not merge main until those checks complete. Preview test using approved synthetic data; never expose customer communications in an investor demo without authorization.
