-- Opt-in persistent MCP OAuth grant storage. No data migration or backfill.
-- Do not apply until release gate review, including broader provider consent.
CREATE TABLE rb_private.zoho_mcp_grants (
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    region text NOT NULL CHECK (region IN ('IN','US')),
    refresh_token_enc text CHECK (length(refresh_token_enc) BETWEEN 1 AND 16384),
    refresh_verified_at timestamptz,
    consent_nonce_hash text CHECK (consent_nonce_hash ~ '^[0-9a-f]{64}$'),
    consent_expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((refresh_token_enc IS NULL) = (refresh_verified_at IS NULL)),
    CHECK ((consent_nonce_hash IS NULL) = (consent_expires_at IS NULL)),
    PRIMARY KEY (organization_id, region)
);
ALTER TABLE rb_private.zoho_mcp_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rb_private.zoho_mcp_grants FROM PUBLIC,rb_app_tenant,rb_app_staff,anon,authenticated,authenticator,service_role;

-- Abort if the private table is visible to any application/public-facing role.
DO $rb_verify$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='rb_private.zoho_mcp_grants'::regclass AND relrowsecurity) THEN
        RAISE EXCEPTION 'Zoho grant RLS not enabled';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('rb_app_tenant','rb_app_staff','anon','authenticated','authenticator','service_role') AND (has_table_privilege(rolname,'rb_private.zoho_mcp_grants','SELECT') OR has_table_privilege(rolname,'rb_private.zoho_mcp_grants','INSERT') OR has_table_privilege(rolname,'rb_private.zoho_mcp_grants','UPDATE') OR has_table_privilege(rolname,'rb_private.zoho_mcp_grants','DELETE'))) THEN
        RAISE EXCEPTION 'Zoho grant table accessible to application-facing role';
    END IF;
END $rb_verify$;
