-- Admit the dark Cisco Secure Endpoint EDR key on software_catalog.
-- The adapter supplies no installer. Admission matches every other EDR key.
-- This file writes no rows. Idempotent.

ALTER TABLE software_catalog
  DROP CONSTRAINT IF EXISTS software_catalog_integration_provider_chk;
ALTER TABLE software_catalog
  ADD CONSTRAINT software_catalog_integration_provider_chk
  CHECK (integration_provider IS NULL OR integration_provider IN (
    'huntress', 'sentinelone', 'bitdefender', 'emsisoft', 'cisco_secure_endpoint'
  ));
