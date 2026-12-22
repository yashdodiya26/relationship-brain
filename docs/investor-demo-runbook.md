# Investor demo release gates
1. Run `node scripts/verify-investor-demo.js` on Node 20+.
2. Use fictitious customer/company test data. Do not connect production mailboxes or display real customer content without explicit authorization.
3. On a separately isolated preview/staging DB and test identity, verify login, customer timeline, scoped access, memory citations and commitment signals. Test owner/admin vs staff and two distinct organizations.
4. Enable preview-only flags only after isolation and role checks. For Ollama follow docs/private-ollama-answer.md; do not enable a public model endpoint. For WhatsApp imports confirm correct customer and sender, repeat same authorized test export, verify no duplicate records and no cross-tenant writes.
5. Verify manual admin invitations using an already verified test identity. Test invalid, expired, reused and cancelled tokens; never bypass identity verification. Manager and employee links remain disabled pending assigned-client policy validation.
6. Verify desktop/mobile UI and all dashboard links. Confirm no fake metrics, no credentials, no raw tokens in logs, and errors render clearly.
7. Keep Meta webhook unmounted until receiver persistence, account ownership, Embedded Signup, history handling and staging verification are complete.
8. Only authorized verified builds should be promoted to production.
