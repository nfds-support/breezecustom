-- Solution portal phase 1 foundation.
-- Org-axis tables with RLS in this migration. Device links cascade with the
-- device and are deleted when the device moves organization, because the
-- solution stays with the source organization. Ticket links restamp org_id
-- when the ticket moves. No Hudu tables.
-- Idempotent. autoMigrate owns the transaction.

CREATE TABLE IF NOT EXISTS solutions_solutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  partner_id uuid NOT NULL REFERENCES partners(id),
  name text NOT NULL,
  slug text NOT NULL,
  summary text,
  status text NOT NULL DEFAULT 'active',
  hosting_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_solutions_status_chk CHECK (status IN ('active', 'retired')),
  CONSTRAINT solutions_solutions_id_org_uq UNIQUE (id, org_id),
  CONSTRAINT solutions_solutions_org_slug_uq UNIQUE (org_id, slug)
);
CREATE INDEX IF NOT EXISTS solutions_solutions_org_idx ON solutions_solutions(org_id);

CREATE TABLE IF NOT EXISTS solutions_portal_managers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  contact_id uuid NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_portal_managers_org_contact_uq UNIQUE (org_id, contact_id),
  CONSTRAINT solutions_portal_managers_contact_org_fk
    FOREIGN KEY (contact_id, org_id) REFERENCES contacts(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS solutions_portal_managers_org_idx ON solutions_portal_managers(org_id);

CREATE TABLE IF NOT EXISTS solutions_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  solution_id uuid NOT NULL,
  device_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_devices_solution_device_uq UNIQUE (solution_id, device_id),
  CONSTRAINT solutions_devices_solution_org_fk
    FOREIGN KEY (solution_id, org_id) REFERENCES solutions_solutions(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT solutions_devices_device_org_fk
    FOREIGN KEY (device_id, org_id) REFERENCES devices(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS solutions_devices_org_idx ON solutions_devices(org_id);
CREATE INDEX IF NOT EXISTS solutions_devices_device_idx ON solutions_devices(device_id);

CREATE TABLE IF NOT EXISTS solutions_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  solution_id uuid NOT NULL,
  ticket_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_tickets_solution_ticket_uq UNIQUE (solution_id, ticket_id),
  CONSTRAINT solutions_tickets_solution_org_fk
    FOREIGN KEY (solution_id, org_id) REFERENCES solutions_solutions(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT solutions_tickets_ticket_org_fk
    FOREIGN KEY (ticket_id, org_id) REFERENCES tickets(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX IF NOT EXISTS solutions_tickets_org_idx ON solutions_tickets(org_id);
CREATE INDEX IF NOT EXISTS solutions_tickets_ticket_idx ON solutions_tickets(ticket_id);

CREATE TABLE IF NOT EXISTS solutions_ticket_watchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  ticket_id uuid NOT NULL,
  contact_id uuid,
  email text,
  added_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_ticket_watchers_identity_chk CHECK (contact_id IS NOT NULL OR (email IS NOT NULL AND length(trim(email)) > 0)),
  CONSTRAINT solutions_ticket_watchers_ticket_org_fk
    FOREIGN KEY (ticket_id, org_id) REFERENCES tickets(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT solutions_ticket_watchers_contact_org_fk
    FOREIGN KEY (contact_id, org_id) REFERENCES contacts(id, org_id)
    ON DELETE SET NULL DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS solutions_ticket_watchers_org_idx ON solutions_ticket_watchers(org_id);
CREATE INDEX IF NOT EXISTS solutions_ticket_watchers_ticket_idx ON solutions_ticket_watchers(ticket_id);

CREATE TABLE IF NOT EXISTS solutions_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  solution_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_contracts_solution_contract_uq UNIQUE (solution_id, contract_id),
  CONSTRAINT solutions_contracts_solution_org_fk
    FOREIGN KEY (solution_id, org_id) REFERENCES solutions_solutions(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT solutions_contracts_contract_org_fk
    FOREIGN KEY (contract_id, org_id) REFERENCES contracts(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS solutions_contracts_org_idx ON solutions_contracts(org_id);

CREATE TABLE IF NOT EXISTS solutions_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  solution_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_invoices_solution_invoice_uq UNIQUE (solution_id, invoice_id),
  CONSTRAINT solutions_invoices_solution_org_fk
    FOREIGN KEY (solution_id, org_id) REFERENCES solutions_solutions(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT solutions_invoices_invoice_org_fk
    FOREIGN KEY (invoice_id, org_id) REFERENCES invoices(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS solutions_invoices_org_idx ON solutions_invoices(org_id);

CREATE TABLE IF NOT EXISTS solutions_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  solution_id uuid NOT NULL,
  version text NOT NULL,
  title text NOT NULL,
  release_notes text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft',
  published_at timestamptz,
  notice_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_releases_status_chk CHECK (status IN ('draft', 'published')),
  CONSTRAINT solutions_releases_solution_org_fk
    FOREIGN KEY (solution_id, org_id) REFERENCES solutions_solutions(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS solutions_releases_org_idx ON solutions_releases(org_id);

CREATE TABLE IF NOT EXISTS solutions_maintenance_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  solution_id uuid NOT NULL,
  name text NOT NULL,
  cadence text NOT NULL,
  next_window_start timestamptz,
  next_window_end timestamptz,
  lead_days integer NOT NULL DEFAULT 7,
  contract_id uuid,
  device_id uuid,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_maintenance_plans_cadence_chk CHECK (cadence IN ('monthly', 'quarterly', 'semiannual', 'annual')),
  CONSTRAINT solutions_maintenance_plans_status_chk CHECK (status IN ('active', 'paused', 'retired')),
  CONSTRAINT solutions_maintenance_plans_solution_org_fk
    FOREIGN KEY (solution_id, org_id) REFERENCES solutions_solutions(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS solutions_maintenance_plans_org_idx ON solutions_maintenance_plans(org_id);
CREATE INDEX IF NOT EXISTS solutions_maintenance_plans_device_idx ON solutions_maintenance_plans(device_id);

CREATE TABLE IF NOT EXISTS solutions_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  solution_id uuid NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft',
  window_start timestamptz,
  window_end timestamptz,
  published_at timestamptz,
  release_id uuid,
  maintenance_plan_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_notices_kind_chk CHECK (kind IN ('maintenance', 'upgrade', 'downtime')),
  CONSTRAINT solutions_notices_status_chk CHECK (status IN ('draft', 'scheduled', 'published', 'cancelled')),
  CONSTRAINT solutions_notices_solution_org_fk
    FOREIGN KEY (solution_id, org_id) REFERENCES solutions_solutions(id, org_id)
    ON DELETE CASCADE DEFERRABLE INITIALLY IMMEDIATE
);
CREATE INDEX IF NOT EXISTS solutions_notices_org_idx ON solutions_notices(org_id);

CREATE TABLE IF NOT EXISTS solutions_notice_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  notice_id uuid NOT NULL REFERENCES solutions_notices(id) ON DELETE CASCADE,
  portal_user_id uuid,
  channel text NOT NULL,
  status text NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT solutions_notice_deliveries_channel_chk CHECK (channel IN ('portal', 'email'))
);
CREATE INDEX IF NOT EXISTS solutions_notice_deliveries_org_idx ON solutions_notice_deliveries(org_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'solutions_solutions',
    'solutions_portal_managers',
    'solutions_devices',
    'solutions_tickets',
    'solutions_ticket_watchers',
    'solutions_contracts',
    'solutions_invoices',
    'solutions_releases',
    'solutions_maintenance_plans',
    'solutions_notices',
    'solutions_notice_deliveries'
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
