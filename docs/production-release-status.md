# Production release gates

This branch develops the existing authenticated application, not a synthetic demo. The separate fictional demo and terminal demo runner are excluded from the release tree. Real provider and database changes must be deployed only after release validation.

- Owner/admin read scopes verified; employee/manager remain fail-closed until assignment isolation is complete.
- Business Memory supports channel and customer filters. Private inference remains disabled and untested. Evidence search does not require an AI service.
- Gmail remains connected through existing routes. Zoho mailbox integration is the next priority; no live Zoho connection is claimed. Existing schema supports Zoho provider/channel.
- Manual invitations require the secure flag and a pre-existing verified admin recipient. Old unsafe raw-code links are retired; reissue if needed.
- No migration or live write has been performed. Browser/preview validation and safe release/rollback are separate from automated checks.
