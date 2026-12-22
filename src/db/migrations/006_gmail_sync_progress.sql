-- Additive Gmail sync upgrade. Existing data and OAuth tokens are unchanged.
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS html_body TEXT;
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS gmail_thread_id TEXT;
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS gmail_metadata JSONB;
ALTER TABLE public.email_accounts ADD COLUMN IF NOT EXISTS sync_state JSONB;
ALTER TABLE public.email_accounts ADD COLUMN IF NOT EXISTS sync_lease_id TEXT;
ALTER TABLE public.email_accounts ADD COLUMN IF NOT EXISTS sync_lease_until TIMESTAMPTZ;
ALTER TABLE public.email_accounts ADD COLUMN IF NOT EXISTS sync_error TEXT;
CREATE INDEX IF NOT EXISTS idx_messages_gmail_thread ON public.messages(email_account_id, gmail_thread_id, message_ts) WHERE channel = 'gmail';
