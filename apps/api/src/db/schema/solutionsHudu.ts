import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations, partners } from './orgs';

/** Partner-wide Hudu Cloud connection. The API key is sealed with column AAD. */
export const solutionsHuduConnections = pgTable('solutions_hudu_connections', {
  id: uuid('id').primaryKey().defaultRandom(),
  partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
  baseUrl: text('base_url').notNull(),
  apiKeyEncrypted: text('api_key_encrypted'),
  status: text('status').notNull().default('disconnected'),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastError: text('last_error'),
  syncRequestedAt: timestamp('sync_requested_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  partnerUq: uniqueIndex('solutions_hudu_connections_partner_uq').on(table.partnerId),
  partnerIdx: index('solutions_hudu_connections_partner_idx').on(table.partnerId),
}));

/** Companies the last successful Hudu list returned for a partner. */
export const solutionsHuduCompanies = pgTable('solutions_hudu_companies', {
  id: uuid('id').primaryKey().defaultRandom(),
  partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
  huduCompanyId: text('hudu_company_id').notNull(),
  name: text('name').notNull(),
  seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  partnerCompanyUq: uniqueIndex('solutions_hudu_companies_partner_company_uq').on(table.partnerId, table.huduCompanyId),
  partnerIdx: index('solutions_hudu_companies_partner_idx').on(table.partnerId),
}));

/** One sync attempt. Counts and error text only; no article body. */
export const solutionsHuduSyncRuns = pgTable('solutions_hudu_sync_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  partnerId: uuid('partner_id').notNull().references(() => partners.id, { onDelete: 'cascade' }),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  companiesSeen: integer('companies_seen').notNull().default(0),
  articlesUpserted: integer('articles_upserted').notNull().default(0),
  articlesArchived: integer('articles_archived').notNull().default(0),
  errorText: text('error_text'),
}, (table) => ({
  partnerIdx: index('solutions_hudu_sync_runs_partner_idx').on(table.partnerId, table.startedAt),
}));

/** Drift-check models for the extension article tables. Migrations live in ee/solutions. */
export const solutionsHuduCompanyMaps = pgTable('solutions_hudu_company_maps', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  partnerId: uuid('partner_id').notNull().references(() => partners.id),
  huduCompanyId: text('hudu_company_id').notNull(),
  huduCompanyName: text('hudu_company_name').notNull(),
  mappedBy: uuid('mapped_by'),
  mappedAt: timestamp('mapped_at', { withTimezone: true }).notNull().defaultNow(),
});

export const solutionsHuduArticles = pgTable('solutions_hudu_articles', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  companyMapId: uuid('company_map_id').notNull(),
  huduArticleId: text('hudu_article_id').notNull(),
  title: text('title').notNull(),
  slug: text('slug'),
  body: text('body').notNull().default(''),
  huduUrl: text('hudu_url'),
  huduUpdatedAt: timestamp('hudu_updated_at', { withTimezone: true }),
  contentFingerprint: text('content_fingerprint').notNull(),
  portalVisible: boolean('portal_visible').notNull().default(false),
  staffOnly: boolean('staff_only').notNull().default(false),
  draft: boolean('draft').notNull().default(false),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const solutionsHuduArticleLinks = pgTable('solutions_hudu_article_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  articleId: uuid('article_id').notNull(),
  solutionId: uuid('solution_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
