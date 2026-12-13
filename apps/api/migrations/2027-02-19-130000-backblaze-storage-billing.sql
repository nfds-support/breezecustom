-- Backblaze B2 stored-gigabyte billing.
--
--   backblaze_billing_settings   partner price per stored GB. Shape 3.
--   backblaze_storage_charge_runs one close per org and UTC month.
--   backblaze_storage_charges    the charge the monthly close writes.
--
-- Ordinary S3 storage is not billed here. Stored bytes use the same stored-byte
-- figure as Storage Used (backupStoredBytes), filtered to provider backblaze,
-- measured when the month closes. 1 GB is 1,000,000,000 bytes.
--
-- TENANCY: settings are partner-axis. Runs and charges are shape 1.
-- Composite (org_id, partner_id) FKs are DEFERRABLE INITIALLY IMMEDIATE.
-- DDL only.

CREATE TABLE IF NOT EXISTS public.backblaze_billing_settings (
  partner_id uuid PRIMARY KEY REFERENCES public.partners(id) ON DELETE CASCADE,
  price_per_gb numeric(12, 4) NOT NULL,
  currency_code char(3) NOT NULL REFERENCES public.supported_currencies(code),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT backblaze_billing_settings_price_chk CHECK (price_per_gb >= 0)
);

CREATE TABLE IF NOT EXISTS public.backblaze_storage_charge_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id),
  partner_id uuid NOT NULL REFERENCES public.partners(id),
  period_start date NOT NULL,
  period_end date NOT NULL,
  stored_bytes bigint NOT NULL DEFAULT 0,
  charge_count integer NOT NULL DEFAULT 0,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT backblaze_storage_charge_runs_month_chk CHECK (
    period_start = date_trunc('month', period_start)::date
    AND period_end = (period_start + interval '1 month')::date),
  CONSTRAINT backblaze_storage_charge_runs_counts_chk CHECK (stored_bytes >= 0 AND charge_count >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS backblaze_storage_charge_runs_org_period_uq
  ON public.backblaze_storage_charge_runs (org_id, period_start);

CREATE TABLE IF NOT EXISTS public.backblaze_storage_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id),
  partner_id uuid NOT NULL REFERENCES public.partners(id),
  run_id uuid NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  currency_code char(3) NOT NULL REFERENCES public.supported_currencies(code),
  stored_bytes bigint NOT NULL,
  stored_gb numeric(20, 6) NOT NULL,
  price_per_gb numeric(12, 4),
  amount_exact numeric(20, 6),
  amount numeric(12, 2),
  billing_status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT backblaze_storage_charges_status_chk
    CHECK (billing_status IN ('not_billed', 'billed', 'no_charge', 'unpriced')),
  CONSTRAINT backblaze_storage_charges_period_chk CHECK (
    period_start = date_trunc('month', period_start)::date
    AND period_end = (period_start + interval '1 month')::date),
  CONSTRAINT backblaze_storage_charges_bytes_chk CHECK (stored_bytes >= 0 AND stored_gb >= 0),
  CONSTRAINT backblaze_storage_charges_priced_chk CHECK (
    (billing_status = 'unpriced') = (price_per_gb IS NULL)
    AND (amount IS NULL) = (billing_status = 'unpriced')
    AND (amount IS NULL OR amount >= 0))
);
CREATE UNIQUE INDEX IF NOT EXISTS backblaze_storage_charges_org_period_uq
  ON public.backblaze_storage_charges (org_id, period_start);
CREATE UNIQUE INDEX IF NOT EXISTS backblaze_storage_charges_id_org_uq
  ON public.backblaze_storage_charges (id, org_id);
CREATE INDEX IF NOT EXISTS backblaze_storage_charges_org_status_period_idx
  ON public.backblaze_storage_charges (org_id, billing_status, period_start);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'backblaze_storage_charge_runs_org_partner_fk') THEN
    ALTER TABLE public.backblaze_storage_charge_runs ADD CONSTRAINT backblaze_storage_charge_runs_org_partner_fk
      FOREIGN KEY (org_id, partner_id) REFERENCES public.organizations (id, partner_id) DEFERRABLE INITIALLY IMMEDIATE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'backblaze_storage_charges_org_partner_fk') THEN
    ALTER TABLE public.backblaze_storage_charges ADD CONSTRAINT backblaze_storage_charges_org_partner_fk
      FOREIGN KEY (org_id, partner_id) REFERENCES public.organizations (id, partner_id) DEFERRABLE INITIALLY IMMEDIATE;
  END IF;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['backblaze_storage_charge_runs', 'backblaze_storage_charges'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS breeze_org_isolation_select ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS breeze_org_isolation_insert ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS breeze_org_isolation_update ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS breeze_org_isolation_delete ON public.%I', t);
    EXECUTE format('CREATE POLICY breeze_org_isolation_select ON public.%I FOR SELECT USING (public.breeze_has_org_access(org_id))', t);
    EXECUTE format('CREATE POLICY breeze_org_isolation_insert ON public.%I FOR INSERT WITH CHECK (public.breeze_has_org_access(org_id))', t);
    EXECUTE format('CREATE POLICY breeze_org_isolation_update ON public.%I FOR UPDATE USING (public.breeze_has_org_access(org_id)) WITH CHECK (public.breeze_has_org_access(org_id))', t);
    EXECUTE format('CREATE POLICY breeze_org_isolation_delete ON public.%I FOR DELETE USING (public.breeze_has_org_access(org_id))', t);
  END LOOP;
END $$;

ALTER TABLE public.backblaze_billing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backblaze_billing_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS breeze_partner_isolation_select ON public.backblaze_billing_settings;
DROP POLICY IF EXISTS breeze_partner_isolation_insert ON public.backblaze_billing_settings;
DROP POLICY IF EXISTS breeze_partner_isolation_update ON public.backblaze_billing_settings;
DROP POLICY IF EXISTS breeze_partner_isolation_delete ON public.backblaze_billing_settings;
CREATE POLICY breeze_partner_isolation_select ON public.backblaze_billing_settings
  FOR SELECT USING (public.breeze_has_partner_access(partner_id));
CREATE POLICY breeze_partner_isolation_insert ON public.backblaze_billing_settings
  FOR INSERT WITH CHECK (public.breeze_has_partner_access(partner_id));
CREATE POLICY breeze_partner_isolation_update ON public.backblaze_billing_settings
  FOR UPDATE USING (public.breeze_has_partner_access(partner_id)) WITH CHECK (public.breeze_has_partner_access(partner_id));
CREATE POLICY breeze_partner_isolation_delete ON public.backblaze_billing_settings
  FOR DELETE USING (public.breeze_has_partner_access(partner_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.backblaze_billing_settings TO breeze_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.backblaze_storage_charge_runs TO breeze_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.backblaze_storage_charges TO breeze_app;
