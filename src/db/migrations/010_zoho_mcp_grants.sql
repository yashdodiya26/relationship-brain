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
REVOKE ALL ON rb_private.zoho_mcp_grants FROM PUBLIC,rb_app_tenant;
