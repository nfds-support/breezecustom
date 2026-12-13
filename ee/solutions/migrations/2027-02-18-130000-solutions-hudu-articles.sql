-- Hudu article copies, company maps, and solution links.
-- Org-axis. RLS in this migration. One Hudu company maps to one organization
-- of the partner. New articles stay hidden (portal_visible defaults false).
-- Idempotent. The extension migrator owns the transaction.

CREATE TABLE IF NOT EXISTS solutions_hudu_company_maps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  partner_id uuid NOT NULL REFERENCES partners(id),
  hudu_company_id text NOT NULL,
  hudu_company_name text NOT NULL,
  mapped_by uuid REFERENCES users(id) ON DELETE SET NULL,
  mapped_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_hudu_company_maps_org_uq UNIQUE (org_id),
  CONSTRAINT solutions_hudu_company_maps_partner_company_uq UNIQUE (partner_id, hudu_company_id),
  CONSTRAINT solutions_hudu_company_maps_org_partner_fk
    FOREIGN KEY (org_id, partner_id) REFERENCES organizations(id, partner_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT solutions_hudu_company_maps_id_org_uq UNIQUE (id, org_id)
);
CREATE INDEX IF NOT EXISTS solutions_hudu_company_maps_org_idx ON solutions_hudu_company_maps(org_id);

CREATE TABLE IF NOT EXISTS solutions_hudu_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  company_map_id uuid NOT NULL,
  hudu_article_id text NOT NULL,
  title text NOT NULL,
  slug text,
  body text NOT NULL DEFAULT '',
  hudu_url text,
  hudu_updated_at timestamptz,
  content_fingerprint text NOT NULL,
  portal_visible boolean NOT NULL DEFAULT false,
  staff_only boolean NOT NULL DEFAULT false,
  draft boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_hudu_articles_org_article_uq UNIQUE (org_id, hudu_article_id),
  CONSTRAINT solutions_hudu_articles_id_org_uq UNIQUE (id, org_id),
  CONSTRAINT solutions_hudu_articles_map_org_fk
    FOREIGN KEY (company_map_id, org_id) REFERENCES solutions_hudu_company_maps(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS solutions_hudu_articles_org_idx ON solutions_hudu_articles(org_id);
CREATE INDEX IF NOT EXISTS solutions_hudu_articles_map_idx ON solutions_hudu_articles(company_map_id);

CREATE TABLE IF NOT EXISTS solutions_hudu_article_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  article_id uuid NOT NULL,
  solution_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_hudu_article_links_article_solution_uq UNIQUE (article_id, solution_id),
  CONSTRAINT solutions_hudu_article_links_article_org_fk
    FOREIGN KEY (article_id, org_id) REFERENCES solutions_hudu_articles(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT solutions_hudu_article_links_solution_org_fk
    FOREIGN KEY (solution_id, org_id) REFERENCES solutions_solutions(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS solutions_hudu_article_links_org_idx ON solutions_hudu_article_links(org_id);
CREATE INDEX IF NOT EXISTS solutions_hudu_article_links_solution_idx ON solutions_hudu_article_links(solution_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'solutions_hudu_company_maps',
    'solutions_hudu_articles',
    'solutions_hudu_article_links'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS breeze_org_isolation_select ON %I', t);
    EXECUTE format('DROP POLICY IF EXISTS breeze_org_isolation_insert ON %I', t);
    EXECUTE format('DROP POLICY IF EXISTS breeze_org_isolation_update ON %I', t);
    EXECUTE format('DROP POLICY IF EXISTS breeze_org_isolation_delete ON %I', t);
    EXECUTE format('CREATE POLICY breeze_org_isolation_select ON %I FOR SELECT USING (public.breeze_has_org_access(org_id))', t);
    EXECUTE format('CREATE POLICY breeze_org_isolation_insert ON %I FOR INSERT WITH CHECK (public.breeze_has_org_access(org_id))', t);
    EXECUTE format('CREATE POLICY breeze_org_isolation_update ON %I FOR UPDATE USING (public.breeze_has_org_access(org_id)) WITH CHECK (public.breeze_has_org_access(org_id))', t);
    EXECUTE format('CREATE POLICY breeze_org_isolation_delete ON %I FOR DELETE USING (public.breeze_has_org_access(org_id))', t);
  END LOOP;
END $$;
