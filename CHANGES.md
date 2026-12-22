# Security + One-click Gmail patch

## Apply (5 steps)
1. Copy this folder's files over your repo (same paths). Replaces: `.gitignore`, `.env.example`,
   `src/dashboard/server.js`, `src/gmail/fetchMessages.js`, `src/services/ingest.js`.
   New: `src/security/*`, `src/routes/connect.js`, `src/gmail/accounts.js`, `src/db/migrations/005_email_accounts.sql`.
2. Delete from the repo: `whatsapp.js.save`, `src/dashboard/public/index.html.save`, `whatsapp.mjs`
   (legacy, writes columns/values that do not match the schema).
3. Database: **already done on Supabase** (tables + RLS applied). Do NOT run 005 again (kept only for reference).
4. Fill the new `.env` values (see .env.example): DASHBOARD_PASSWORD, SESSION_SECRET, TOKEN_ENC_KEY,
   PUBLIC_BASE_URL, GROQ_API_KEY (NEW key, the old one is leaked).
5. Google Cloud Console -> your OAuth client (type "Web application") -> add redirect URI
   `<PUBLIC_BASE_URL>/oauth2callback`. Put nginx/caddy with HTTPS in front of port 4000.

Then open `<PUBLIC_BASE_URL>/connect` -> "Connect Gmail".

## Security changes
- Hardcoded Groq key removed (revoke the old one!). Key only from env; AI audit disabled if missing.
- Dashboard needs login (signed, expiring HttpOnly cookie, timing-safe compare, 5 tries / 15 min).
  Server refuses to start without DASHBOARD_PASSWORD + SESSION_SECRET.
- Binds to 127.0.0.1 by default; CORS closed unless CORS_ORIGINS is set; security headers added.
- Error responses no longer leak internal error text; request body capped at 50 KB.
- AI audit: query capped, message text capped, data fenced + system prompt says "untrusted data" (prompt-injection hardening).
- `/api/conversations` validates `channel`.
- Message content no longer written to logs.
- OAuth refresh tokens stored AES-256-GCM encrypted in DB (not a plain token.json file).
- Gmail scope reduced to `gmail.readonly` for connected accounts (no modify, no calendar).
- OAuth `state` is signed, expiring and tied to a cookie (CSRF-safe).

## One-click mail
- `/connect` page: Connect Gmail / see status / Disconnect (also revokes the token at Google).
- Multiple mailboxes supported; ingest loops over all active accounts.
- Revoked/expired token -> account shown as "Reconnect zaroori" instead of failing silently.
- First sync looks back GMAIL_BACKFILL_DAYS (default 30), paginated, capped per run.
- Old `token.json` flow still works as a fallback (Calendar sync still uses it).

## Not done / still on you
- Google verification for restricted Gmail scopes (needed before public launch; test users work meanwhile).
- Zoho / Microsoft / IMAP one-click (same pattern: new router + connector).
- WhatsApp code (`whatsappService.js`), classifier and clientMatcher were NOT reviewed.
- No multi-tenant (organization) separation yet; one shared password = single-company tool.
- Add a link to `/connect` in your dashboard HTML.

## Vercel + Supabase additions
- `src/db/pool.js`: SSL for Supabase, max 1 connection per serverless instance.
- `api/index.js` + `vercel.json` + `.vercelignore`: Express app exported for Vercel (listens only when run with `node`).
- `GET /api/cron/sync`: runs the Gmail sync; needs header `Authorization: Bearer <CRON_SECRET>` (no login cookie needed).
  `vercel.json` ships a DAILY cron (works on Hobby). For every 5 minutes: Vercel Pro (`*/5 * * * *`),
  or free: cron-job.org hitting `<PUBLIC_BASE_URL>/api/cron/sync` with the Authorization header.
- Set `GMAIL_MAX_MESSAGES_PER_SYNC=20` on Vercel (60s function limit; each message calls the AI).
- WhatsApp (Baileys) cannot run on Vercel: needs a small always-on server later.
- Login-attempt limiter is per instance on Vercel (weak). Use a long random DASHBOARD_PASSWORD.
