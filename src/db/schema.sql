-- Run this once against your Postgres database:
--   psql "$DATABASE_URL" -f src/db/schema.sql

CREATE TABLE IF NOT EXISTS clients (
    id            SERIAL PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT UNIQUE,
    phone         TEXT,
    tags          TEXT[],
    created_at    TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
    id              SERIAL PRIMARY KEY,
    client_id       INTEGER REFERENCES clients(id),
    channel         TEXT NOT NULL CHECK (channel IN ('gmail', 'whatsapp')),
    direction       TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
    external_id     TEXT,                -- gmail message id / whatsapp message id (for dedupe)
    raw_text        TEXT,
    subject         TEXT,
    classified      JSONB,               -- full Gemini classification response
    message_ts      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ DEFAULT now(),
    UNIQUE(channel, external_id)
);

CREATE TABLE IF NOT EXISTS tasks (
    id                SERIAL PRIMARY KEY,
    client_id         INTEGER REFERENCES clients(id),
    source_message_id INTEGER REFERENCES messages(id),
    task_type         TEXT NOT NULL,      -- e.g. 'send_coa', 'send_quote', 'follow_up'
    description       TEXT,
    due_date          DATE,
    status            TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'overdue')),
    created_at        TIMESTAMPTZ DEFAULT now(),
    completed_at      TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS meetings (
    id                SERIAL PRIMARY KEY,
    client_id         INTEGER REFERENCES clients(id),
    source_message_id INTEGER REFERENCES messages(id),
    meeting_datetime  TIMESTAMPTZ,
    calendar_event_id TEXT,
    reminder_set      BOOLEAN DEFAULT false,
    created_at        TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tasks_status_due ON tasks(status, due_date);
CREATE INDEX IF NOT EXISTS idx_messages_client ON messages(client_id);
