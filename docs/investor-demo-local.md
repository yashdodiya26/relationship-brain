# Run the standalone synthetic investor demo

From the repository root on a machine with Node.js 20+:

```sh
node scripts/investor-demo.js
```

Open http://127.0.0.1:4177/ in your browser. Optional alternate port: `node scripts/investor-demo.js 4178`. Stop with Ctrl+C. No package install, environment variables, Supabase, mail credentials, WhatsApp accounts or model are needed. The server binds only to 127.0.0.1, accepts that exact Host, rejects cross-origin POSTs and refuses to start on Vercel. Do not expose or deploy this script as a production server.

Every rendered product page carries a persistent SYNTHETIC INVESTOR DEMO banner. All five customer records, 14 conversations, four open tasks and two scheduled meetings are fictitious; all email domains are reserved .example. Dates are relative to startup for useful signals. This is not live customer data, authentication, integrations, or generated AI.

## Walkthrough (3–5 min)
1. Command Center: metrics are computed from fixture rows. Click a relationship node and open the real Customer 360 page.
2. Demo Alder Matrix Labs: filter Gmail and WhatsApp, inspect recorded communications and source-linked tasks.
3. Business Memory: search "delivery quotation", open a citation's original synthetic message. Use a restrictive date range or a nonsense keyword to demonstrate empty results. Private AI is deliberately disabled; do not claim AI inference from this mode.
4. Commitments: view rule-based possible promises and Gmail follow-up signals generated from the actual action-signal logic, not hard-coded result counts.

The existing command center, customer and evidence UI files are served with an injected synthetic-only banner/navigation. The production evidence, customer 360 and action-signal loaders run against a narrowly scoped in-memory adapter that recognizes only their required queries. This is a fixture-backed interactive product demo, not verification of SQL, RLS, provider connectivity or production deployment.

## Validation
Run `node --test test/investorDemo.test.js`. 7/7 HTTP integration tests passed locally, including fixture-derived metrics, real loader search/citation retrieval, pagination, rule-based commitments, synthetic banners and rejection of external origins and live endpoints. Browser-rendered verification was attempted, but the local Chromium wrapper lacks its executable; visually verify the four pages on the presentation laptop before use.

Integrated build also serves `/opportunities` from the actual rule-based opportunity loader over fictitious messages, and `/knowledge.html` for browser-local text/CSV search. Choose synthetic documents only. Private AI generation remains disabled in this local fixture runner.
