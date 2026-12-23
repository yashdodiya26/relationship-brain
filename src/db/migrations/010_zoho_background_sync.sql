-- Additive scheduling metadata. Apply before enabling Zoho background sync.
ALTER TABLE public.email_accounts ADD COLUMN IF NOT EXISTS zoho_last_worker_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_email_accounts_zoho_worker
ON public.email_accounts(zoho_last_worker_at ASC NULLS FIRST,id)
WHERE provider='zoho' AND status='active';
