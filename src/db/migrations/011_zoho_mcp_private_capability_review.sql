-- Safe metadata only, never provider credentials, raw mailbox content or arbitrary schemas.
ALTER TABLE rb_private.zoho_mcp_grants ADD COLUMN review_report text CHECK (review_report IS NULL OR length(review_report) BETWEEN 1 AND 3500), ADD COLUMN reviewed_at timestamptz, ADD CONSTRAINT zoho_mcp_review_report_pair CHECK ((review_report IS NULL) = (reviewed_at IS NULL));
