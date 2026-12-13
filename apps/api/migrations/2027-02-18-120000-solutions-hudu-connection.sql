-- Partner-wide Hudu Cloud connection, company catalog, and sync runs.
-- These tables have no org_id. Catalog RLS coverage runs on a core-migrated
-- database and requires every partner-axis table to exist there, so they are
-- core migrations rather than extension tables. Article copies stay in
-- ee/solutions. Idempotent. autoMigrate owns the transaction.

CREATE TABLE IF NOT EXISTS solutions_hudu_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  base_url text NOT NULL,
  api_key_encrypted text,
  status text NOT NULL DEFAULT 'disconnected',
  last_sync_at timestamptz,
  last_error text,
  sync_requested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_hudu_connections_partner_uq UNIQUE (partner_id),
  CONSTRAINT solutions_hudu_connections_status_chk CHECK (status IN ('disconnected', 'connected', 'error')),
  CONSTRAINT solutions_hudu_connections_url_chk CHECK (base_url ~ '^https://')
);
CREATE INDEX IF NOT EXISTS solutions_hudu_connections_partner_idx ON solutions_hudu_connections(partner_id);

CREATE TABLE IF NOT EXISTS solutions_hudu_companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  hudu_company_id text NOT NULL,
  name text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_hudu_companies_partner_company_uq UNIQUE (partner_id, hudu_company_id)
);
CREATE INDEX IF NOT EXISTS solutions_hudu_companies_partner_idx ON solutions_hudu_companies(partner_id);

CREATE TABLE IF NOT EXISTS solutions_hudu_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  companies_seen integer NOT NULL DEFAULT 0,
  articles_upserted integer NOT NULL DEFAULT 0,
  articles_archived integer NOT NULL DEFAULT 0,
  error_text text
);
CREATE INDEX IF NOT EXISTS solutions_hudu_sync_runs_partner_idx ON solutions_hudu_sync_runs(partner_id, started_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'solutions_hudu_connections',
    'solutions_hudu_companies',
    'solutions_hudu_sync_runs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_partner_access', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (public.breeze_current_scope() = ''system'' OR public.breeze_has_partner_access(partner_id)) WITH CHECK (public.breeze_current_scope() = ''system'' OR public.breeze_has_partner_access(partner_id))',
      t || '_partner_access',
      t
    );
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO breeze_app', t);
  END LOOP;
END $$;
