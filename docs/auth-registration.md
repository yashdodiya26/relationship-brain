# Account registration and verification

The shared authentication templates are now mounted on /login, /employee/login, /register, /onboard and /onboard/confirm. Existing dashboard-password sign-in remains at /login?legacy=1. Invitation acceptance remains separate at /join.

## Operator setup (do not enable until tested)

1. Set PUBLIC_BASE_URL to the exact HTTPS application origin and configure the existing session/database secrets.
2. Configure SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY. Apply the workspace security migrations before enabling account access.
3. Set EMPLOYEE_AUTH_ENABLED=true when verified workspace login has been tested.
4. In Supabase Auth, require email confirmation, configure a verified sender/custom SMTP, and allow-list the exact redirects `https://<app-origin>/onboard/confirm` and `https://<app-origin>/employee/set-password`. Keep the email confirmation template using the configured verification URL. The signup callback expects Supabase's implicit redirect fragment.
5. In staging only, set WORKSPACE_ONBOARDING_ENABLED=true and WORKSPACE_REGISTRATION_ENABLED=true. Set WORKSPACE_REGISTRATION_MODE=test and WORKSPACE_REGISTRATION_TEST_EMAIL to the actual approved Resend account email when using onboarding@resend.dev. Only this address can register and complete company setup. In the future use WORKSPACE_REGISTRATION_MODE=public only after a verified sending domain is ready. Missing or invalid mode disables registration. The second flag is an explicit operator release gate acknowledging sender readiness. Verify that registration delivers a single real email, the link expires appropriately, an unconfirmed user cannot sign in or create any workspace, and the verified user can create exactly one owner workspace and sign in.
6. Enable public registration in production only after these checks pass. No sender credentials belong in Git.

Registration does not offer email resend. The existing password reset flow is separate from registration verification and uses Supabase recovery. Existing verified accounts can complete company setup via /onboard. Legacy invitation-code submission remains retired, and new invitations use the existing gated manual link flow.

The callback strips credentials from its URL immediately, verifies the access token at Supabase Auth, checks verified email and bounded company metadata, creates membership atomically and idempotently, and then requests a fresh sign-in. It never issues dashboard cookies.

## Verification status

The routes have unit and mocked-provider coverage. Actual mail delivery, domain configuration, production provider flags, and staging mailbox-to-dashboard testing still require the operator.

The application allowlist does not replace provider-side signup restrictions: configure and validate Supabase Auth and its callback allowlist independently before enabling registration. Keep test email configuration in hosting settings, not Git.
