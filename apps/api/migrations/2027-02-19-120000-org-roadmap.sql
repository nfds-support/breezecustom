-- Organization roadmap and quarterly reviews. RLS shape 1. DDL only.
-- Composite FKs are DEFERRABLE INITIALLY IMMEDIATE for org merge.
-- solution_id and report_run_id are validated in the service: solutions are
-- extension-owned, and report_runs has no unique (id, org_id).
-- Registration: same change adds these tables to CORE_ORG_CASCADE_DELETE_ORDER,
-- CORE_TENANT_EXPORT_POLICY and the org-merge registry.

ALTER TABLE portal_branding
  ADD COLUMN IF NOT EXISTS enable_roadmap boolean NOT NULL DEFAULT false;

DO $$ BEGIN
  CREATE TYPE roadmap_card_column AS ENUM ('recommended', 'q1', 'q2', 'q3', 'q4', 'implemented');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE roadmap_review_status AS ENUM ('draft', 'published');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS roadmap_cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  title VARCHAR(200) NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  column_key roadmap_card_column NOT NULL DEFAULT 'recommended',
  sort_order INTEGER NOT NULL DEFAULT 0,
  amount NUMERIC(12, 2),
  currency_code CHAR(3),
  portal_visible BOOLEAN NOT NULL DEFAULT false,
  quote_id UUID,
  ticket_id UUID,
  solution_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT roadmap_cards_id_org_uq UNIQUE (id, org_id),
  CONSTRAINT roadmap_cards_amount_currency_chk CHECK (
    (amount IS NULL AND currency_code IS NULL)
    OR (amount IS NOT NULL AND currency_code IS NOT NULL AND currency_code ~ '^[A-Z]{3}$')
  ),
  CONSTRAINT roadmap_cards_amount_nonneg_chk CHECK (amount IS NULL OR amount >= 0)
);

DO $$ BEGIN
  ALTER TABLE roadmap_cards ADD CONSTRAINT roadmap_cards_quote_org_fk
    FOREIGN KEY (quote_id, org_id) REFERENCES quotes(id, org_id)
    ON DELETE SET NULL (quote_id) DEFERRABLE INITIALLY IMMEDIATE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE roadmap_cards ADD CONSTRAINT roadmap_cards_ticket_org_fk
    FOREIGN KEY (ticket_id, org_id) REFERENCES tickets(id, org_id)
    ON DELETE SET NULL (ticket_id) DEFERRABLE INITIALLY IMMEDIATE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS roadmap_cards_org_column_idx
  ON roadmap_cards (org_id, column_key, sort_order);

CREATE TABLE IF NOT EXISTS roadmap_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  calendar_year INTEGER NOT NULL,
  quarter SMALLINT NOT NULL,
  narrative TEXT NOT NULL DEFAULT '',
  status roadmap_review_status NOT NULL DEFAULT 'draft',
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT roadmap_reviews_id_org_uq UNIQUE (id, org_id),
  CONSTRAINT roadmap_reviews_org_period_uq UNIQUE (org_id, calendar_year, quarter),
  CONSTRAINT roadmap_reviews_quarter_chk CHECK (quarter BETWEEN 1 AND 4),
  CONSTRAINT roadmap_reviews_year_chk CHECK (calendar_year BETWEEN 2000 AND 2100),
  CONSTRAINT roadmap_reviews_published_chk CHECK (
    (status = 'draft' AND published_at IS NULL)
    OR (status = 'published' AND published_at IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS roadmap_review_cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  review_id UUID NOT NULL,
  card_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT roadmap_review_cards_review_card_uq UNIQUE (review_id, card_id)
);

DO $$ BEGIN
  ALTER TABLE roadmap_review_cards ADD CONSTRAINT roadmap_review_cards_review_org_fk
    FOREIGN KEY (review_id, org_id) REFERENCES roadmap_reviews(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE roadmap_review_cards ADD CONSTRAINT roadmap_review_cards_card_org_fk
    FOREIGN KEY (card_id, org_id) REFERENCES roadmap_cards(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS roadmap_review_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  review_id UUID NOT NULL,
  report_run_id UUID NOT NULL REFERENCES report_runs(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT roadmap_review_runs_review_run_uq UNIQUE (review_id, report_run_id)
);

DO $$ BEGIN
  ALTER TABLE roadmap_review_runs ADD CONSTRAINT roadmap_review_runs_review_org_fk
    FOREIGN KEY (review_id, org_id) REFERENCES roadmap_reviews(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS roadmap_review_cards_org_idx ON roadmap_review_cards (org_id);
CREATE INDEX IF NOT EXISTS roadmap_review_runs_org_idx ON roadmap_review_runs (org_id);

ALTER TABLE roadmap_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE roadmap_cards FORCE ROW LEVEL SECURITY;
ALTER TABLE roadmap_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE roadmap_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE roadmap_review_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE roadmap_review_cards FORCE ROW LEVEL SECURITY;
ALTER TABLE roadmap_review_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE roadmap_review_runs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS breeze_org_isolation_select ON roadmap_cards;
DROP POLICY IF EXISTS breeze_org_isolation_insert ON roadmap_cards;
DROP POLICY IF EXISTS breeze_org_isolation_update ON roadmap_cards;
DROP POLICY IF EXISTS breeze_org_isolation_delete ON roadmap_cards;
CREATE POLICY breeze_org_isolation_select ON roadmap_cards FOR SELECT USING (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_insert ON roadmap_cards FOR INSERT WITH CHECK (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_update ON roadmap_cards FOR UPDATE USING (public.breeze_has_org_access(org_id)) WITH CHECK (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_delete ON roadmap_cards FOR DELETE USING (public.breeze_has_org_access(org_id));

DROP POLICY IF EXISTS breeze_org_isolation_select ON roadmap_reviews;
DROP POLICY IF EXISTS breeze_org_isolation_insert ON roadmap_reviews;
DROP POLICY IF EXISTS breeze_org_isolation_update ON roadmap_reviews;
DROP POLICY IF EXISTS breeze_org_isolation_delete ON roadmap_reviews;
CREATE POLICY breeze_org_isolation_select ON roadmap_reviews FOR SELECT USING (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_insert ON roadmap_reviews FOR INSERT WITH CHECK (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_update ON roadmap_reviews FOR UPDATE USING (public.breeze_has_org_access(org_id)) WITH CHECK (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_delete ON roadmap_reviews FOR DELETE USING (public.breeze_has_org_access(org_id));

DROP POLICY IF EXISTS breeze_org_isolation_select ON roadmap_review_cards;
DROP POLICY IF EXISTS breeze_org_isolation_insert ON roadmap_review_cards;
DROP POLICY IF EXISTS breeze_org_isolation_update ON roadmap_review_cards;
DROP POLICY IF EXISTS breeze_org_isolation_delete ON roadmap_review_cards;
CREATE POLICY breeze_org_isolation_select ON roadmap_review_cards FOR SELECT USING (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_insert ON roadmap_review_cards FOR INSERT WITH CHECK (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_update ON roadmap_review_cards FOR UPDATE USING (public.breeze_has_org_access(org_id)) WITH CHECK (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_delete ON roadmap_review_cards FOR DELETE USING (public.breeze_has_org_access(org_id));

DROP POLICY IF EXISTS breeze_org_isolation_select ON roadmap_review_runs;
DROP POLICY IF EXISTS breeze_org_isolation_insert ON roadmap_review_runs;
DROP POLICY IF EXISTS breeze_org_isolation_update ON roadmap_review_runs;
DROP POLICY IF EXISTS breeze_org_isolation_delete ON roadmap_review_runs;
CREATE POLICY breeze_org_isolation_select ON roadmap_review_runs FOR SELECT USING (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_insert ON roadmap_review_runs FOR INSERT WITH CHECK (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_update ON roadmap_review_runs FOR UPDATE USING (public.breeze_has_org_access(org_id)) WITH CHECK (public.breeze_has_org_access(org_id));
CREATE POLICY breeze_org_isolation_delete ON roadmap_review_runs FOR DELETE USING (public.breeze_has_org_access(org_id));
