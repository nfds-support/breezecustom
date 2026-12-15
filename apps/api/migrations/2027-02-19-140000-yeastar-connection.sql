-- Yeastar first slice: partner Partner Portal connection, hosted Cloud PBX map,
-- and read-only inventory counts. Partner-axis RLS. org_id on the PBX row is
-- the mapped customer, not the tenancy axis. Idempotent. autoMigrate owns the
-- transaction. No invoice lines.

CREATE TABLE IF NOT EXISTS yeastar_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  client_id_encrypted text NOT NULL,
  client_secret_encrypted text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  last_sync_at timestamptz,
  last_sync_status varchar(20),
  last_sync_error text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT yeastar_integrations_partner_uq UNIQUE (partner_id),
  CONSTRAINT yeastar_integrations_id_partner_uq UNIQUE (id, partner_id)
);
CREATE INDEX IF NOT EXISTS yeastar_integrations_partner_idx ON yeastar_integrations(partner_id);

CREATE TABLE IF NOT EXISTS yeastar_pbxs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL,
  partner_id uuid NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  fqdn varchar(253) NOT NULL,
  product_no varchar(80),
  name text,
  customer_label text,
  plan_name varchar(80),
  plan_status varchar(40),
  org_id uuid,
  ignored boolean NOT NULL DEFAULT false,
  device_name text,
  serial varchar(80),
  firmware_version varchar(40),
  extension_count integer,
  trunk_count integer,
  inbound_route_count integer,
  openapi_client_id_encrypted text,
  openapi_client_secret_encrypted text,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT yeastar_pbxs_integration_partner_fk
    FOREIGN KEY (integration_id, partner_id)
    REFERENCES yeastar_integrations(id, partner_id)
    ON DELETE CASCADE,
  CONSTRAINT yeastar_pbxs_org_partner_fk
    FOREIGN KEY (org_id, partner_id)
    REFERENCES organizations(id, partner_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT yeastar_pbxs_fqdn_uq UNIQUE (integration_id, fqdn),
  CONSTRAINT yeastar_pbxs_id_partner_uq UNIQUE (id, partner_id)
);
CREATE INDEX IF NOT EXISTS yeastar_pbxs_partner_idx ON yeastar_pbxs(partner_id);
CREATE INDEX IF NOT EXISTS yeastar_pbxs_org_idx ON yeastar_pbxs(org_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'yeastar_integrations',
    'yeastar_pbxs'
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
