-- Stage 2B.2: additive constraints and private onboarding storage.
-- Keep global legacy keys until the new application version has been verified.
ALTER TABLE public.clients ADD CONSTRAINT clients_org_email_key UNIQUE (organization_id,email);
ALTER TABLE public.clients ADD CONSTRAINT clients_org_id_key UNIQUE (organization_id,id);
ALTER TABLE public.email_accounts ADD CONSTRAINT email_accounts_org_provider_email_key UNIQUE (organization_id,provider,email);
ALTER TABLE public.email_accounts ADD CONSTRAINT email_accounts_org_id_key UNIQUE (organization_id,id);
ALTER TABLE public.messages ADD COLUMN gmail_mailbox_key text NOT NULL DEFAULT '';
UPDATE public.messages SET gmail_mailbox_key=CASE WHEN email_account_id IS NULL THEN 'legacy' ELSE 'account:'||email_account_id::text END WHERE channel='gmail';
-- Compatibility during rolling deployment: older writers omit the mailbox key.
CREATE FUNCTION public.rb_gmail_mailbox_key() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $rb$
BEGIN
    IF NEW.channel='gmail' AND NEW.gmail_mailbox_key='' THEN
        NEW.gmail_mailbox_key := CASE WHEN NEW.email_account_id IS NULL THEN 'legacy' ELSE 'account:'||NEW.email_account_id::text END;
    END IF;
    RETURN NEW;
END $rb$;
REVOKE ALL ON FUNCTION public.rb_gmail_mailbox_key() FROM PUBLIC;
CREATE TRIGGER rb_gmail_mailbox_key_insert BEFORE INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION public.rb_gmail_mailbox_key();
ALTER TABLE public.messages ADD CONSTRAINT messages_org_mailbox_external_key UNIQUE (organization_id,channel,gmail_mailbox_key,external_id);
ALTER TABLE public.messages ADD CONSTRAINT messages_org_id_key UNIQUE (organization_id,id);
ALTER TABLE public.messages ADD CONSTRAINT messages_org_client_fk FOREIGN KEY (organization_id,client_id) REFERENCES public.clients(organization_id,id);
ALTER TABLE public.messages ADD CONSTRAINT messages_org_account_fk FOREIGN KEY (organization_id,email_account_id) REFERENCES public.email_accounts(organization_id,id) ON DELETE SET NULL (email_account_id);
ALTER TABLE public.tasks ADD CONSTRAINT tasks_org_client_fk FOREIGN KEY (organization_id,client_id) REFERENCES public.clients(organization_id,id);
ALTER TABLE public.tasks ADD CONSTRAINT tasks_org_message_fk FOREIGN KEY (organization_id,source_message_id) REFERENCES public.messages(organization_id,id);
ALTER TABLE public.meetings ADD CONSTRAINT meetings_org_client_fk FOREIGN KEY (organization_id,client_id) REFERENCES public.clients(organization_id,id);
ALTER TABLE public.meetings ADD CONSTRAINT meetings_org_message_fk FOREIGN KEY (organization_id,source_message_id) REFERENCES public.messages(organization_id,id);
ALTER TABLE public.organizations ADD COLUMN last_worker_at timestamptz;
ALTER TABLE public.organizations ADD COLUMN worker_lease_until timestamptz;
ALTER TABLE rb_private.organization_members ADD CONSTRAINT rb_member_one_workspace UNIQUE (identity_issuer,identity_subject);
CREATE TABLE rb_private.workspace_invitations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    email text NOT NULL,
    role text NOT NULL CHECK (role IN ('admin','manager','employee')),
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL DEFAULT (now()+interval '48 hours'),
    accepted_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE rb_private.workspace_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rb_private.workspace_invitations FROM PUBLIC,rb_app_tenant;
