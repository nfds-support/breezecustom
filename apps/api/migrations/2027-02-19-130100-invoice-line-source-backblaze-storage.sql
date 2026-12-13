-- Invoice lines whose source is a backblaze_storage_charges row.
-- Enum add only, own file: a label added by ALTER TYPE cannot be used until
-- the transaction that added it commits. Appended LAST — INVOICE_LINE_SOURCE_TYPES
-- mirrors this order. No DML.
ALTER TYPE invoice_line_source_type ADD VALUE IF NOT EXISTS 'backblaze_storage';
