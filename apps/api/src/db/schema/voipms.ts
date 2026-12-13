import {
  boolean,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { organizations, partners } from './orgs';
import { users } from './users';

export const voipmsIntegrations = pgTable('voipms_integrations', {
  id: uuid('id').primaryKey().defaultRandom(),
  partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
  apiUsernameEncrypted: text('api_username_encrypted').notNull(),
  apiPasswordEncrypted: text('api_password_encrypted').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastSyncStatus: varchar('last_sync_status', { length: 20 }),
  lastSyncError: text('last_sync_error'),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  partnerUq: uniqueIndex('voipms_integrations_partner_uq').on(table.partnerId),
  idPartnerUq: uniqueIndex('voipms_integrations_id_partner_uq').on(table.id, table.partnerId),
}));

export const voipmsSubaccounts = pgTable('voipms_subaccounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  integrationId: uuid('integration_id').notNull(),
  partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
  account: varchar('account', { length: 80 }).notNull(),
  voipmsId: varchar('voipms_id', { length: 40 }),
  username: varchar('username', { length: 80 }),
  description: text('description'),
  orgId: uuid('org_id'),
  ignored: boolean('ignored').notNull().default(false),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  accountUq: uniqueIndex('voipms_subaccounts_account_uq').on(table.integrationId, table.account),
  idPartnerUq: uniqueIndex('voipms_subaccounts_id_partner_uq').on(table.id, table.partnerId),
  partnerIdx: index('voipms_subaccounts_partner_idx').on(table.partnerId),
  orgIdx: index('voipms_subaccounts_org_idx').on(table.orgId),
  integrationFk: foreignKey({
    columns: [table.integrationId, table.partnerId],
    foreignColumns: [voipmsIntegrations.id, voipmsIntegrations.partnerId],
    name: 'voipms_subaccounts_integration_partner_fk',
  }).onDelete('cascade'),
  orgFk: foreignKey({
    columns: [table.orgId, table.partnerId],
    foreignColumns: [organizations.id, organizations.partnerId],
    name: 'voipms_subaccounts_org_partner_fk',
  }),
}));

export const voipmsDidSnapshots = pgTable('voipms_did_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  integrationId: uuid('integration_id').notNull(),
  partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
  orgId: uuid('org_id'),
  subaccountId: uuid('subaccount_id').notNull(),
  did: varchar('did', { length: 32 }).notNull(),
  description: text('description'),
  billingType: varchar('billing_type', { length: 20 }),
  nextBilling: date('next_billing'),
  monthlyFee: numeric('monthly_fee', { precision: 12, scale: 4 }),
  minuteRate: numeric('minute_rate', { precision: 12, scale: 6 }),
  setupFee: numeric('setup_fee', { precision: 12, scale: 4 }),
  smsAvailable: boolean('sms_available'),
  smsEnabled: boolean('sms_enabled'),
  cnam: boolean('cnam'),
  e911Enabled: boolean('e911_enabled'),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  didUq: uniqueIndex('voipms_did_snapshots_did_uq').on(table.integrationId, table.did),
  partnerIdx: index('voipms_did_snapshots_partner_idx').on(table.partnerId),
  orgIdx: index('voipms_did_snapshots_org_idx').on(table.orgId),
  subaccountIdx: index('voipms_did_snapshots_subaccount_idx').on(table.subaccountId),
  integrationFk: foreignKey({
    columns: [table.integrationId, table.partnerId],
    foreignColumns: [voipmsIntegrations.id, voipmsIntegrations.partnerId],
    name: 'voipms_did_snapshots_integration_partner_fk',
  }).onDelete('cascade'),
  subaccountFk: foreignKey({
    columns: [table.subaccountId, table.partnerId],
    foreignColumns: [voipmsSubaccounts.id, voipmsSubaccounts.partnerId],
    name: 'voipms_did_snapshots_subaccount_fk',
  }).onDelete('cascade'),
  orgFk: foreignKey({
    columns: [table.orgId, table.partnerId],
    foreignColumns: [organizations.id, organizations.partnerId],
    name: 'voipms_did_snapshots_org_partner_fk',
  }),
}));

export const voipmsPeriodCharges = pgTable('voipms_period_charges', {
  id: uuid('id').primaryKey().defaultRandom(),
  integrationId: uuid('integration_id').notNull(),
  partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
  orgId: uuid('org_id').notNull(),
  subaccountId: uuid('subaccount_id').notNull(),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  answeredBilledSeconds: integer('answered_billed_seconds').notNull().default(0),
  amount: numeric('amount', { precision: 14, scale: 6 }),
  amountField: text('amount_field').notNull(),
  callCount: integer('call_count').notNull().default(0),
  billingStatus: text('billing_status').notNull().default('not_billed'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  periodUq: uniqueIndex('voipms_period_charges_period_uq').on(table.subaccountId, table.periodStart),
  partnerIdx: index('voipms_period_charges_partner_idx').on(table.partnerId),
  orgIdx: index('voipms_period_charges_org_idx').on(table.orgId),
  integrationFk: foreignKey({
    columns: [table.integrationId, table.partnerId],
    foreignColumns: [voipmsIntegrations.id, voipmsIntegrations.partnerId],
    name: 'voipms_period_charges_integration_partner_fk',
  }).onDelete('cascade'),
  subaccountFk: foreignKey({
    columns: [table.subaccountId, table.partnerId],
    foreignColumns: [voipmsSubaccounts.id, voipmsSubaccounts.partnerId],
    name: 'voipms_period_charges_subaccount_fk',
  }).onDelete('cascade'),
  orgFk: foreignKey({
    columns: [table.orgId, table.partnerId],
    foreignColumns: [organizations.id, organizations.partnerId],
    name: 'voipms_period_charges_org_partner_fk',
  }),
}));
