-- Solution portal phase 1: fail-closed customer visibility flag.
-- Existing portal_branding RLS covers the new column. DDL only, no row writes.
-- autoMigrate owns the transaction; do not add BEGIN or COMMIT.

ALTER TABLE portal_branding
  ADD COLUMN IF NOT EXISTS enable_solutions
    boolean NOT NULL DEFAULT false;
