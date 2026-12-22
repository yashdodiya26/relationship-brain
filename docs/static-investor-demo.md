# Static investor demo (no server setup)

The four files in src/dashboard/public/investor-demo/ are a self-contained static preview. Keep them together. Open index.html in a browser from the copied folder or serve through an authorized preview deployment's /investor-demo/index.html path. No terminal commands, local inference, API configuration, database, network requests or credentials are needed for the preview itself. In the integrated application the demo is accessible from the authenticated dashboard navigation. Preview deployment and browser validation are separate checks.

Every screen displays a persistent SYNTHETIC INVESTOR DEMO banner. It contains five fictitious customer records, 14 sample communications, four tasks and two meetings. All example addresses use reserved .example domains. The command center metrics and signals are derived from the fixture rows at runtime.

## Walkthrough
- Command Center: current fixture counts, review signals and click-through customer explorer.
- Unified Inbox: channel filter, keyword filter and source dialogs.
- Customer 360: customer picker, cross-channel timeline, task and meeting source references.
- Ask Your Business: keyword evidence retrieval, optional UTC date range and source citations. No generated answers or AI inference.
- Commitments: rule-based candidate promises and unanswered Gmail-thread review.
- Reset restores the sample workspace.

The static adapter deliberately does not invoke the production API or authentication. It is a separate fictional experience with independent client-side logic, not proof that production integrations, tenant isolation or AI are deployed. Do not represent it as live customer data.

## Validation
10/10 equivalent pure fixture logic assertions were executed in the available JavaScript tool runtime (metrics, customer profile, channel filter, rank, date filter, no-match, commitments, follow-ups, and citation provenance). A repeatable Node test file is included as test/staticInvestorDemo.test.js; it also passed in the integrated automated verification. No user terminal setup is required. Actual browser rendering and interaction testing remain pending. No production changes were made.
