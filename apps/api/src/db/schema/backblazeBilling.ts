import { bigint, char, date, index, integer, numeric, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations, partners } from './orgs';
import { supportedCurrencies } from './currency';

export const BACKBLAZE_STORAGE_CHARGE_STATUSES = ['not_billed', 'billed', 'no_charge', 'unpriced'] as const;
export type BackblazeStorageChargeStatus = (typeof BACKBLAZE_STORAGE_CHARGE_STATUSES)[number];

export const backblazeBillingSettings = pgTable('backblaze_billing_settings', {
  partnerId: uuid('partner_id').primaryKey().references(() => partners.id, { onDelete: 'cascade' }),
  pricePerGb: numeric('price_per_gb', { precision: 12, scale: 4 }).notNull(),
  currencyCode: char('currency_code', { length: 3 }).notNull().references(() => supportedCurrencies.code),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const backblazeStorageChargeRuns = pgTable('backblaze_storage_charge_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  partnerId: uuid('partner_id').notNull().references(() => partners.id),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  storedBytes: bigint('stored_bytes', { mode: 'number' }).notNull().default(0),
  chargeCount: integer('charge_count').notNull().default(0),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('backblaze_storage_charge_runs_org_period_uq').on(t.orgId, t.periodStart)]);

export const backblazeStorageCharges = pgTable('backblaze_storage_charges', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  partnerId: uuid('partner_id').notNull().references(() => partners.id),
  runId: uuid('run_id').notNull(),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  currencyCode: char('currency_code', { length: 3 }).notNull().references(() => supportedCurrencies.code),
  storedBytes: bigint('stored_bytes', { mode: 'number' }).notNull(),
  storedGb: numeric('stored_gb', { precision: 20, scale: 6 }).notNull(),
  pricePerGb: numeric('price_per_gb', { precision: 12, scale: 4 }),
  amountExact: numeric('amount_exact', { precision: 20, scale: 6 }),
  amount: numeric('amount', { precision: 12, scale: 2 }),
  billingStatus: text('billing_status').$type<BackblazeStorageChargeStatus>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('backblaze_storage_charges_org_period_uq').on(t.orgId, t.periodStart),
  uniqueIndex('backblaze_storage_charges_id_org_uq').on(t.id, t.orgId),
  index('backblaze_storage_charges_org_status_period_idx').on(t.orgId, t.billingStatus, t.periodStart),
]);
