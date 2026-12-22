-- Stage 2A: safe single-workspace foundation. Keep the old dashboard login working.
-- Multi-company provisioning remains blocked until identity and tenant authorization are enforced.
CREATE TABLE public.organizations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug text NOT NULL UNIQUE,
    name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT organizations_single_workspace_guard CHECK (slug = 'default')
);
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.organizations FROM PUBLIC;

INSERT INTO public.organizations(slug,name) VALUES ('default','Relationship Brain Workspace');

DO $$
DECLARE
    workspace_id uuid;
    tbl text;
    role_name text;
BEGIN
    SELECT id INTO STRICT workspace_id FROM public.organizations WHERE slug='default';
    FOREACH tbl IN ARRAY ARRAY['clients','messages','tasks','meetings','email_accounts'] LOOP
        EXECUTE format('ALTER TABLE public.%I ADD COLUMN organization_id uuid',tbl);
        EXECUTE format('ALTER TABLE public.%I ALTER COLUMN organization_id SET DEFAULT %L::uuid',tbl,workspace_id);
        EXECUTE format('UPDATE public.%I SET organization_id=$1 WHERE organization_id IS NULL',tbl) USING workspace_id;
        EXECUTE format('ALTER TABLE public.%I ALTER COLUMN organization_id SET NOT NULL',tbl);
        EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (organization_id) REFERENCES public.organizations(id)',tbl,tbl||'_organization_id_fkey');
        EXECUTE format('CREATE INDEX %I ON public.%I(organization_id)', 'idx_'||tbl||'_organization',tbl);
    END LOOP;
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
        IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
            EXECUTE format('REVOKE ALL ON TABLE public.organizations FROM %I',role_name);
        END IF;
    END LOOP;
END $$;

CREATE SCHEMA IF NOT EXISTS rb_private;
REVOKE ALL ON SCHEMA rb_private FROM PUBLIC;

-- Reserved for verified identity subjects; not wired into legacy shared-password login.
CREATE TABLE rb_private.organization_members (
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    identity_issuer text NOT NULL,
    identity_subject text NOT NULL,
    role text NOT NULL CHECK (role IN ('owner','admin','manager','employee')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(organization_id,identity_issuer,identity_subject)
);

CREATE TABLE rb_private.login_attempts (
    bucket text PRIMARY KEY,
    attempts integer NOT NULL CHECK(attempts BETWEEN 1 AND 6),
    reset_at timestamptz NOT NULL
);
CREATE INDEX rb_login_attempts_expiry ON rb_private.login_attempts(reset_at);

CREATE TABLE rb_private.security_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_type text NOT NULL CHECK (event_type IN ('login_success','login_failure','login_throttled','logout','gmail_connected','gmail_disconnected')),
    occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rb_security_events_time ON rb_private.security_events(occurred_at DESC);

ALTER TABLE rb_private.organization_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE rb_private.login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE rb_private.security_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA rb_private FROM PUBLIC;
DO $$
DECLARE role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
        IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
            EXECUTE format('REVOKE ALL ON SCHEMA rb_private FROM %I',role_name);
            EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA rb_private FROM %I',role_name);
        END IF;
    END LOOP;
END $$;
