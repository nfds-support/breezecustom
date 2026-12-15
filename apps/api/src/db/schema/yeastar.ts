import {
  boolean,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { organizations, partners } from './orgs';
import { users } from './users';

export const yeastarIntegrations = pgTable('yeastar_integrations', {
  id: uuid('id').primaryKey().defaultRandom(),
  partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
  clientIdEncrypted: text('client_id_encrypted').notNull(),
  clientSecretEncrypted: text('client_secret_encrypted').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastSyncStatus: varchar('last_sync_status', { length: 20 }),
  lastSyncError: text('last_sync_error'),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  partnerUq: uniqueIndex('yeastar_integrations_partner_uq').on(table.partnerId),
  idPartnerUq: uniqueIndex('yeastar_integrations_id_partner_uq').on(table.id, table.partnerId),
}));

export const yeastarPbxs = pgTable('yeastar_pbxs', {
  id: uuid('id').primaryKey().defaultRandom(),
  integrationId: uuid('integration_id').notNull(),
  partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
  fqdn: varchar('fqdn', { length: 253 }).notNull(),
  productNo: varchar('product_no', { length: 80 }),
  name: text('name'),
  customerLabel: text('customer_label'),
  planName: varchar('plan_name', { length: 80 }),
  planStatus: varchar('plan_status', { length: 40 }),
  orgId: uuid('org_id'),
  ignored: boolean('ignored').notNull().default(false),
  deviceName: text('device_name'),
  serial: varchar('serial', { length: 80 }),
  firmwareVersion: varchar('firmware_version', { length: 40 }),
  extensionCount: integer('extension_count'),
  trunkCount: integer('trunk_count'),
  inboundRouteCount: integer('inbound_route_count'),
  openapiClientIdEncrypted: text('openapi_client_id_encrypted'),
  openapiClientSecretEncrypted: text('openapi_client_secret_encrypted'),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  fqdnUq: uniqueIndex('yeastar_pbxs_fqdn_uq').on(table.integrationId, table.fqdn),
  idPartnerUq: uniqueIndex('yeastar_pbxs_id_partner_uq').on(table.id, table.partnerId),
  partnerIdx: index('yeastar_pbxs_partner_idx').on(table.partnerId),
  orgIdx: index('yeastar_pbxs_org_idx').on(table.orgId),
  integrationFk: foreignKey({
    columns: [table.integrationId, table.partnerId],
    foreignColumns: [yeastarIntegrations.id, yeastarIntegrations.partnerId],
    name: 'yeastar_pbxs_integration_partner_fk',
  }).onDelete('cascade'),
  orgFk: foreignKey({
    columns: [table.orgId, table.partnerId],
    foreignColumns: [organizations.id, organizations.partnerId],
    name: 'yeastar_pbxs_org_partner_fk',
  }),
}));
