# Public registration release checklist

This change prepares signup and email confirmation; it does not authorize real public registration on the existing production database. The login and invitation flows retain their existing configuration.

## Required before release

1. Verify a sending domain in Resend (DNS records) and create a domain-limited sending credential. Set up custom SMTP in Supabase Auth with that verified sender. Do not paste a credential into chat or source control.
2. Enable Confirm email in Supabase Auth. Keep provider-wide signup disabled until release, if no other enrolled-user workflow depends on it. Set Auth Site URL to the canonical HTTPS dashboard and add exact redirect URLs `https://relationship-brain-seven.vercel.app/onboard/confirm` and `https://relationship-brain-seven.vercel.app/employee/set-password`. The signup confirmation email should use Supabase's `{{ .ConfirmationURL }}`.
3. Test a real confirmation delivery to an independently controlled, non-team mailbox in an isolated staging project; verify the email link redirects correctly. A successful API response alone is not delivery proof.
4. Complete and verify the multi-company tenant migration in staging. Current production has the `organizations_single_workspace_guard`, global legacy keys and legacy organization defaults. Do not simply drop the guard: all service/worker ingestion must explicitly scope data, RLS must isolate every tenant, cross-organization references must be denied, and global unique keys must be migrated safely. Test two separate companies with overlapping contact/mail identifiers. Audit service-role queries and legacy fallback paths. This branch does not perform that migration.
5. Only after the above are verified, explicitly set `EMPLOYEE_AUTH_ENABLED`, `WORKSPACE_ONBOARDING_ENABLED`, `NEW_COMPANY_SIGNUP_ENABLED`, `REGISTRATION_SMTP_VERIFIED` and `MULTI_TENANT_RELEASE_VERIFIED` to true. The last two are operator attestations, not automatic SMTP delivery or end-to-end tenant certification. A read-only schema preflight and Supabase Auth settings preflight must also pass. Missing settings or uncertainty blocks signup.
6. Release from staging after tests of expired verification, unconfirmed email, tampered registration intent, duplicate confirmation, invite compatibility, owner sign-in, and cross-company isolation. Confirm registration creates a single owner membership after verified identity. Sign in separately; verification itself issues no app session.

### Rollback
Set NEW_COMPANY_SIGNUP_ENABLED=false and, if appropriate, disable public signups in Supabase provider configuration. Preserve existing users and their organizations. Never revert the database by deleting tenant records.

Refs: https://supabase.com/docs/guides/auth/auth-smtp ; https://supabase.com/docs/guides/auth/auth-email-templates ; https://supabase.com/docs/guides/security/production-checklist
