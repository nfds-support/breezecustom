-- VoIP.ms first slice: partner connection, sub-account map, DID snapshot, monthly usage close.
-- Partner-axis RLS. org_id on maps, snapshots, and charges is the customer the
-- sub-account is billed to, not the tenancy axis. Idempotent. autoMigrate owns
-- the transaction.

CREATE TABLE IF NOT EXISTS voipms_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  api_username_encrypted text NOT NULL,
  api_password_encrypted text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  last_sync_at timestamptz,
  last_sync_status varchar(20),
  last_sync_error text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT voipms_integrations_partner_uq UNIQUE (partner_id),
  CONSTRAINT voipms_integrations_id_partner_uq UNIQUE (id, partner_id)
);
CREATE INDEX IF NOT EXISTS voipms_integrations_partner_idx ON voipms_integrations(partner_id);

-- Children of voipms_subaccounts are named so they sort before the parent in
-- the org-cascade delete order.
CREATE TABLE IF NOT EXISTS voipms_did_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL,
  partner_id uuid NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  org_id uuid,
  subaccount_id uuid NOT NULL,
  did varchar(32) NOT NULL,
  description text,
  billing_type varchar(20),
  next_billing date,
  monthly_fee numeric(12, 4),
  minute_rate numeric(12, 6),
  setup_fee numeric(12, 4),
  sms_available boolean,
  sms_enabled boolean,
  cnam boolean,
  e911_enabled boolean,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT voipms_did_snapshots_integration_partner_fk
    FOREIGN KEY (integration_id, partner_id)
    REFERENCES voipms_integrations(id, partner_id)
    ON DELETE CASCADE,
  CONSTRAINT voipms_did_snapshots_org_partner_fk
    FOREIGN KEY (org_id, partner_id)
    REFERENCES organizations(id, partner_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT voipms_did_snapshots_did_uq UNIQUE (integration_id, did)
);
CREATE INDEX IF NOT EXISTS voipms_did_snapshots_partner_idx ON voipms_did_snapshots(partner_id);
CREATE INDEX IF NOT EXISTS voipms_did_snapshots_org_idx ON voipms_did_snapshots(org_id);
CREATE INDEX IF NOT EXISTS voipms_did_snapshots_subaccount_idx ON voipms_did_snapshots(subaccount_id);

CREATE TABLE IF NOT EXISTS voipms_period_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL,
  partner_id uuid NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  org_id uuid NOT NULL,
  subaccount_id uuid NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  answered_billed_seconds integer NOT NULL DEFAULT 0,
  amount numeric(14, 6),
  amount_field text NOT NULL,
  call_count integer NOT NULL DEFAULT 0,
  billing_status text NOT NULL DEFAULT 'not_billed',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT voipms_period_charges_status_chk CHECK (billing_status IN ('not_billed', 'unpriced')),
  CONSTRAINT voipms_period_charges_integration_partner_fk
    FOREIGN KEY (integration_id, partner_id)
    REFERENCES voipms_integrations(id, partner_id)
    ON DELETE CASCADE,
  CONSTRAINT voipms_period_charges_org_partner_fk
    FOREIGN KEY (org_id, partner_id)
    REFERENCES organizations(id, partner_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT voipms_period_charges_period_uq UNIQUE (subaccount_id, period_start)
);
CREATE INDEX IF NOT EXISTS voipms_period_charges_partner_idx ON voipms_period_charges(partner_id);
CREATE INDEX IF NOT EXISTS voipms_period_charges_org_idx ON voipms_period_charges(org_id);

CREATE TABLE IF NOT EXISTS voipms_subaccounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL,
  partner_id uuid NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  account varchar(80) NOT NULL,
  voipms_id varchar(40),
  username varchar(80),
  description text,
  org_id uuid,
  ignored boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT voipms_subaccounts_integration_partner_fk
    FOREIGN KEY (integration_id, partner_id)
    REFERENCES voipms_integrations(id, partner_id)
    ON DELETE CASCADE,
  CONSTRAINT voipms_subaccounts_org_partner_fk
    FOREIGN KEY (org_id, partner_id)
    REFERENCES organizations(id, partner_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  CONSTRAINT voipms_subaccounts_account_uq UNIQUE (integration_id, account),
  CONSTRAINT voipms_subaccounts_id_partner_uq UNIQUE (id, partner_id)
);
CREATE INDEX IF NOT EXISTS voipms_subaccounts_partner_idx ON voipms_subaccounts(partner_id);
CREATE INDEX IF NOT EXISTS voipms_subaccounts_org_idx ON voipms_subaccounts(org_id);

ALTER TABLE voipms_did_snapshots
  DROP CONSTRAINT IF EXISTS voipms_did_snapshots_subaccount_fk;
ALTER TABLE voipms_did_snapshots
  ADD CONSTRAINT voipms_did_snapshots_subaccount_fk
  FOREIGN KEY (subaccount_id, partner_id)
  REFERENCES voipms_subaccounts(id, partner_id)
  ON DELETE CASCADE
  DEFERRABLE INITIALLY IMMEDIATE;

ALTER TABLE voipms_period_charges
  DROP CONSTRAINT IF EXISTS voipms_period_charges_subaccount_fk;
ALTER TABLE voipms_period_charges
  ADD CONSTRAINT voipms_period_charges_subaccount_fk
  FOREIGN KEY (subaccount_id, partner_id)
  REFERENCES voipms_subaccounts(id, partner_id)
  ON DELETE CASCADE
  DEFERRABLE INITIALLY IMMEDIATE;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'voipms_integrations',
    'voipms_subaccounts',
    'voipms_did_snapshots',
    'voipms_period_charges'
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
