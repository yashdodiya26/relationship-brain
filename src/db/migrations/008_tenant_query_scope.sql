-- Stage 2B.1: enforce organization scope for the application database role.
-- Keep the single-workspace guard until identity onboarding and multi-tenant ingestion are complete.
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rb_app_tenant') THEN
        CREATE ROLE rb_app_tenant NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
    EXECUTE format('GRANT rb_app_tenant TO %I',current_user);
END $$;
GRANT USAGE ON SCHEMA public TO rb_app_tenant;
GRANT SELECT ON public.organizations TO rb_app_tenant;
CREATE POLICY rb_workspace_read ON public.organizations FOR SELECT TO rb_app_tenant
USING (id = NULLIF(current_setting('rb.organization_id',true),'')::uuid);
DO $$
DECLARE tbl text; seq text; workspace_id uuid;
BEGIN
    SELECT id INTO STRICT workspace_id FROM public.organizations WHERE slug='default';
    FOREACH tbl IN ARRAY ARRAY['clients','messages','tasks','meetings','email_accounts'] LOOP
        EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON public.%I TO rb_app_tenant',tbl);
        EXECUTE format('CREATE POLICY rb_tenant_scope ON public.%I FOR ALL TO rb_app_tenant USING (organization_id=NULLIF(current_setting(''rb.organization_id'',true),'''')::uuid) WITH CHECK (organization_id=NULLIF(current_setting(''rb.organization_id'',true),'''')::uuid)',tbl);
        -- Scope ordinary application inserts while retaining the current local legacy writer.
        EXECUTE format('ALTER TABLE public.%I ALTER COLUMN organization_id SET DEFAULT COALESCE(NULLIF(current_setting(''rb.organization_id'',true),'''')::uuid,%L::uuid)',tbl,workspace_id);
        seq := pg_get_serial_sequence('public.'||tbl,'id');
        IF seq IS NOT NULL THEN EXECUTE format('GRANT USAGE,SELECT ON SEQUENCE %s TO rb_app_tenant',seq); END IF;
    END LOOP;
END $$;
REVOKE ALL ON SCHEMA rb_private FROM rb_app_tenant;
