import { pgTable, pgEnum, uuid, varchar, text, integer, smallint, boolean, timestamp, numeric, char, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { organizations } from './orgs';

export const roadmapCardColumnEnum = pgEnum('roadmap_card_column', [
  'recommended', 'q1', 'q2', 'q3', 'q4', 'implemented',
]);
export const roadmapReviewStatusEnum = pgEnum('roadmap_review_status', ['draft', 'published']);

/**
 * One roadmap board per organization. Quote and ticket composite FKs are
 * SQL-only. solution_id is an unconstrained uuid: solutions tables are
 * extension-owned, and the service checks the same org when the table exists.
 */
export const roadmapCards = pgTable('roadmap_cards', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  title: varchar('title', { length: 200 }).notNull(),
  body: text('body').notNull().default(''),
  columnKey: roadmapCardColumnEnum('column_key').notNull().default('recommended'),
  sortOrder: integer('sort_order').notNull().default(0),
  amount: numeric('amount', { precision: 12, scale: 2 }),
  currencyCode: char('currency_code', { length: 3 }),
  portalVisible: boolean('portal_visible').notNull().default(false),
  quoteId: uuid('quote_id'),
  ticketId: uuid('ticket_id'),
  solutionId: uuid('solution_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex('roadmap_cards_id_org_uq').on(t.id, t.orgId),
  index('roadmap_cards_org_column_idx').on(t.orgId, t.columnKey, t.sortOrder),
]);

export const roadmapReviews = pgTable('roadmap_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  calendarYear: integer('calendar_year').notNull(),
  quarter: smallint('quarter').notNull(),
  narrative: text('narrative').notNull().default(''),
  status: roadmapReviewStatusEnum('status').notNull().default('draft'),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex('roadmap_reviews_id_org_uq').on(t.id, t.orgId),
  uniqueIndex('roadmap_reviews_org_period_uq').on(t.orgId, t.calendarYear, t.quarter),
]);

export const roadmapReviewCards = pgTable('roadmap_review_cards', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  reviewId: uuid('review_id').notNull(),
  cardId: uuid('card_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex('roadmap_review_cards_review_card_uq').on(t.reviewId, t.cardId),
  index('roadmap_review_cards_org_idx').on(t.orgId),
]);

export const roadmapReviewRuns = pgTable('roadmap_review_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id').notNull().references(() => organizations.id),
  reviewId: uuid('review_id').notNull(),
  reportRunId: uuid('report_run_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex('roadmap_review_runs_review_run_uq').on(t.reviewId, t.reportRunId),
  index('roadmap_review_runs_org_idx').on(t.orgId),
]);

export type RoadmapCardRow = typeof roadmapCards.$inferSelect;
export type RoadmapReviewRow = typeof roadmapReviews.$inferSelect;
