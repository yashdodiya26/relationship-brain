-- Run once:  psql "$DATABASE_URL" -f src/db/migrations/005_email_accounts.sql
-- Connected mailboxes (one row per mailbox a customer connects with one click).
CREATE TABLE IF NOT EXISTS email_accounts (
    id                 SERIAL PRIMARY KEY,
    provider           TEXT NOT NULL DEFAULT 'gmail',
    email              TEXT NOT NULL,
    refresh_token_enc  TEXT NOT NULL,            -- AES-256-GCM encrypted, never plain text
    status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs_reconnect')),
    last_sync_at       TIMESTAMPTZ,
    created_at         TIMESTAMPTZ DEFAULT now(),
    UNIQUE (provider, email)
);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS email_account_id INTEGER REFERENCES email_accounts(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_email TEXT;   -- dashboard + WhatsApp code already use this column
CREATE INDEX IF NOT EXISTS idx_messages_account ON messages(email_account_id, message_ts);
