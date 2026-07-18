# relationship-brain

Phase 1: Gmail ingestion → Gemini classification → task tracking → daily reminders,
plus auto-creation of Google Calendar events (with reminders) when a client message
mentions a meeting.

WhatsApp ingestion (via Baileys) is Phase 3 — not included yet in this scaffold.

## Setup

### 1. Google Cloud project
1. Go to console.cloud.google.com, create/select a project.
2. Enable **Gmail API** and **Google Calendar API**.
3. Create OAuth 2.0 credentials (Desktop app or Web app type).
   - If Web app type, add `http://localhost:3000/oauth2callback` (or your own) as an authorized redirect URI.
4. Copy Client ID / Client Secret into `.env`.

### 2. Gemini API key
Get a free key at https://aistudio.google.com/apikey and put it in `.env` as `GEMINI_API_KEY`.

### 3. Postgres
Provision a Postgres instance (RDS or local/on the same EC2 box for personal use).
Set `DATABASE_URL` in `.env`, then run:

```bash
psql "$DATABASE_URL" -f src/db/schema.sql
```

### 4. Install & authorize

```bash
npm install
cp .env.example .env   # fill in the values above
npm run auth:gmail     # one-time: opens a URL, paste back the ?code=... value
```

This creates `token.json` (already gitignored) with your refresh token — don't commit it.

### 5. Run

```bash
npm run sync    # one-off Gmail sync + classification, useful for testing
npm start        # runs continuous sync (every 15 min) + daily reminder check (9am)
```

## What happens

1. `src/services/ingest.js` pulls new Gmail messages since the last sync.
2. Each message is sent to Gemini (`src/classifier/gemini.js`) to classify as:
   - `task_request` (e.g. "please send the COA") → row added to `tasks`
   - `meeting_proposal` (e.g. "let's talk Tuesday at 3pm") → Google Calendar event created with popup reminders
   - `general` → stored for history/context only
3. `src/cron/reminderCron.js` checks daily (configurable via `REMINDER_CRON`) for
   pending tasks that are due or overdue, and logs them. Swap the `TODO` in that
   file for an actual notification (email to yourself, Telegram bot, etc.) when ready.

## Dashboard (Phase 4)

A small web dashboard to see pending tasks, upcoming meetings, and clients at a glance
instead of reading console logs.

```bash
npm run dashboard
```

Then open `http://your-server-ip:4000` in your browser (make sure port 4000 is open in
your EC2 security group's inbound rules). Set `DASHBOARD_PORT` in `.env` if 4000 is
already taken on your server.

The dashboard is read from the same Postgres tables the sync/ingest process writes to,
so run `npm run sync` (or have `npm start` running) at least once first, or the lists
will be empty.

## Next phases (not built yet)
- Phase 2: richer calendar sync options (attendees, video links)
- Phase 3: WhatsApp ingestion via Baileys, feeding the same classifier/pipeline
- Phase 5: chat interface ("what's the status of AWJ") using stored messages/tasks as context
