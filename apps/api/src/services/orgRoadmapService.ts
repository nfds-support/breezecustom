import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type {
  CreateRoadmapCardInput,
  CreateRoadmapReviewInput,
  RoadmapColumn,
  UpdateRoadmapCardInput,
  UpdateRoadmapReviewInput,
} from '@breeze/shared';
import { db, withDbTransactionIfHeld } from '../db';
import {
  quotes,
  reportRuns,
  reports,
  roadmapCards,
  roadmapReviewCards,
  roadmapReviewRuns,
  roadmapReviews,
  tickets,
} from '../db/schema';
import { isMspStaffReportType } from './reportRegistry';
import type { DeliverableActor } from './serviceDeliverableService';

export class RoadmapServiceError extends Error {
  constructor(
    message: string,
    public status: 400 | 404 | 409 = 400,
    public code = 'ROADMAP_ERROR',
  ) {
    super(message);
  }
}

export const ROADMAP_COLUMNS: readonly RoadmapColumn[] = ['recommended', 'q1', 'q2', 'q3', 'q4', 'implemented'];

export interface RoadmapQuoteLink {
  id: string;
  quoteNumber: string | null;
  title: string | null;
  status: string;
  /** Portal path of the existing proposal page. Null when the quote is still a draft. */
  proposalPath: string | null;
}

export interface RoadmapCardView {
  id: string;
  title: string;
  body: string;
  column: RoadmapColumn;
  sortOrder: number;
  amount: string | null;
  currencyCode: string | null;
  portalVisible: boolean;
  quoteId: string | null;
  ticketId: string | null;
  solutionId: string | null;
  quote: RoadmapQuoteLink | null;
  ticket: { id: string; subject: string; ticketNumber: string } | null;
  solution: { id: string; name: string } | null;
  offerImplemented: boolean;
}

export interface RoadmapReviewView {
  id: string;
  calendarYear: number;
  quarter: number;
  narrative: string;
  status: 'draft' | 'published';
  publishedAt: string | null;
  cardIds: string[];
  reportRuns: Array<{ id: string; name: string; type: string; completedAt: string | null }>;
}

export interface RoadmapBoardView {
  columns: readonly RoadmapColumn[];
  cards: RoadmapCardView[];
  reviews: RoadmapReviewView[];
}

function requireOrgAccess(actor: DeliverableActor, orgId: string): void {
  if (actor.accessibleOrgIds !== null && !actor.accessibleOrgIds.includes(orgId)) {
    throw new RoadmapServiceError('Not found', 404, 'NOT_FOUND');
  }
}

function quoteLink(quote: { id: string; quoteNumber: string | null; title: string | null; status: string } | undefined, portal: boolean): RoadmapQuoteLink | null {
  if (!quote) return null;
  if (portal && quote.status === 'draft') return null;
  return {
    id: quote.id,
    quoteNumber: quote.quoteNumber,
    title: quote.title,
    status: quote.status,
    proposalPath: quote.status === 'draft' ? null : `/quotes/${quote.id}`,
  };
}

async function assertQuote(orgId: string, quoteId: string | null | undefined): Promise<void> {
  if (!quoteId) return;
  const [row] = await db.select({ id: quotes.id }).from(quotes)
    .where(and(eq(quotes.id, quoteId), eq(quotes.orgId, orgId))).limit(1);
  if (!row) throw new RoadmapServiceError('Quote is not in this organization', 400, 'QUOTE_ORG');
}

async function assertTicket(orgId: string, ticketId: string | null | undefined): Promise<void> {
  if (!ticketId) return;
  const [row] = await db.select({ id: tickets.id }).from(tickets)
    .where(and(eq(tickets.id, ticketId), eq(tickets.orgId, orgId))).limit(1);
  if (!row) throw new RoadmapServiceError('Ticket is not in this organization', 400, 'TICKET_ORG');
}

async function solutionsTablePresent(): Promise<boolean> {
  const rows = await db.execute(sql`SELECT to_regclass('public.solutions_solutions') AS rel`);
  const list = Array.isArray(rows) ? rows : (rows as { rows?: unknown[] }).rows ?? [];
  const rel = (list[0] as { rel?: string | null } | undefined)?.rel;
  return Boolean(rel);
}

async function assertSolution(orgId: string, solutionId: string | null | undefined): Promise<void> {
  if (!solutionId) return;
  if (!(await solutionsTablePresent())) {
    throw new RoadmapServiceError('Solutions are not available', 400, 'SOLUTION_UNAVAILABLE');
  }
  const rows = await db.execute(sql`
    SELECT id FROM solutions_solutions
     WHERE id = ${solutionId}::uuid AND org_id = ${orgId}::uuid
     LIMIT 1
  `);
  const list = Array.isArray(rows) ? rows : (rows as { rows?: unknown[] }).rows ?? [];
  if (list.length === 0) throw new RoadmapServiceError('Solution is not in this organization', 400, 'SOLUTION_ORG');
}

async function loadSolutionNames(orgId: string, ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (ids.length === 0 || !(await solutionsTablePresent())) return names;
  const rows = await db.execute(sql`
    SELECT id, name FROM solutions_solutions
     WHERE org_id = ${orgId}::uuid AND id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
  `);
  const list = Array.isArray(rows) ? rows : (rows as { rows?: unknown[] }).rows ?? [];
  for (const row of list as Array<{ id: string; name: string }>) names.set(row.id, row.name);
  return names;
}

function normalizeMoney(amount: string | null | undefined, currencyCode: string | null | undefined): { amount: string | null; currencyCode: string | null } {
  const nextAmount = amount == null || amount === '' ? null : amount;
  const nextCurrency = currencyCode == null || currencyCode === '' ? null : currencyCode;
  if ((nextAmount == null) !== (nextCurrency == null)) {
    throw new RoadmapServiceError('Amount and currency must be set together', 400, 'AMOUNT_CURRENCY');
  }
  return { amount: nextAmount, currencyCode: nextCurrency };
}

async function cardViews(orgId: string, portal: boolean): Promise<RoadmapCardView[]> {
  const cards = await db.select().from(roadmapCards)
    .where(and(eq(roadmapCards.orgId, orgId), portal ? eq(roadmapCards.portalVisible, true) : undefined))
    .orderBy(asc(roadmapCards.sortOrder), asc(roadmapCards.createdAt));
  const quoteIds = [...new Set(cards.map((c) => c.quoteId).filter((id): id is string => Boolean(id)))];
  const ticketIds = [...new Set(cards.map((c) => c.ticketId).filter((id): id is string => Boolean(id)))];
  const solutionIds = [...new Set(cards.map((c) => c.solutionId).filter((id): id is string => Boolean(id)))];
  const quoteRows = quoteIds.length
    ? await db.select({ id: quotes.id, quoteNumber: quotes.quoteNumber, title: quotes.title, status: quotes.status })
      .from(quotes).where(and(eq(quotes.orgId, orgId), inArray(quotes.id, quoteIds)))
    : [];
  const ticketRows = ticketIds.length
    ? await db.select({ id: tickets.id, subject: tickets.subject, ticketNumber: tickets.ticketNumber })
      .from(tickets).where(and(eq(tickets.orgId, orgId), inArray(tickets.id, ticketIds)))
    : [];
  const solutions = await loadSolutionNames(orgId, solutionIds);
  const quoteById = new Map(quoteRows.map((q) => [q.id, q]));
  const ticketById = new Map(ticketRows.map((t) => [t.id, t]));
  return cards.map((card) => {
    const quote = card.quoteId ? quoteById.get(card.quoteId) : undefined;
    const link = quoteLink(quote, portal);
    const accepted = quote?.status === 'accepted' || quote?.status === 'converted';
    return {
      id: card.id,
      title: card.title,
      body: card.body,
      column: card.columnKey,
      sortOrder: card.sortOrder,
      amount: card.amount,
      currencyCode: card.currencyCode,
      portalVisible: card.portalVisible,
      quoteId: portal && quote?.status === 'draft' ? null : card.quoteId,
      ticketId: card.ticketId,
      solutionId: card.solutionId,
      quote: link,
      ticket: card.ticketId && ticketById.has(card.ticketId)
        ? { id: card.ticketId, subject: ticketById.get(card.ticketId)!.subject, ticketNumber: ticketById.get(card.ticketId)!.ticketNumber }
        : null,
      solution: card.solutionId && solutions.has(card.solutionId)
        ? { id: card.solutionId, name: solutions.get(card.solutionId)! }
        : null,
      offerImplemented: !portal && accepted && card.columnKey !== 'implemented',
    };
  });
}

async function reviewViews(orgId: string, portal: boolean): Promise<RoadmapReviewView[]> {
  const reviews = await db.select().from(roadmapReviews)
    .where(and(eq(roadmapReviews.orgId, orgId), portal ? eq(roadmapReviews.status, 'published') : undefined))
    .orderBy(desc(roadmapReviews.calendarYear), desc(roadmapReviews.quarter));
  if (reviews.length === 0) return [];
  const reviewIds = reviews.map((r) => r.id);
  const cardLinks = await db.select().from(roadmapReviewCards)
    .where(and(eq(roadmapReviewCards.orgId, orgId), inArray(roadmapReviewCards.reviewId, reviewIds)));
  const runLinks = await db.select().from(roadmapReviewRuns)
    .where(and(eq(roadmapReviewRuns.orgId, orgId), inArray(roadmapReviewRuns.reviewId, reviewIds)));
  const runIds = [...new Set(runLinks.map((r) => r.reportRunId))];
  const runs = runIds.length
    ? await db.select({
      id: reportRuns.id,
      completedAt: reportRuns.completedAt,
      name: reports.name,
      type: reports.type,
      orgId: reportRuns.orgId,
    }).from(reportRuns).innerJoin(reports, eq(reportRuns.reportId, reports.id))
      .where(and(eq(reportRuns.orgId, orgId), inArray(reportRuns.id, runIds)))
    : [];
  const runById = new Map(runs.map((r) => [r.id, r]));
  return reviews.map((review) => ({
    id: review.id,
    calendarYear: review.calendarYear,
    quarter: review.quarter,
    narrative: review.narrative,
    status: review.status,
    publishedAt: review.publishedAt ? review.publishedAt.toISOString() : null,
    cardIds: cardLinks.filter((l) => l.reviewId === review.id).map((l) => l.cardId),
    reportRuns: runLinks.filter((l) => l.reviewId === review.id).flatMap((l) => {
      const run = runById.get(l.reportRunId);
      if (!run || run.orgId !== orgId || isMspStaffReportType(run.type)) return [];
      return [{
        id: run.id,
        name: run.name,
        type: run.type,
        completedAt: run.completedAt ? run.completedAt.toISOString() : null,
      }];
    }),
  }));
}

export async function getRoadmapBoard(orgId: string, actor: DeliverableActor, portal = false): Promise<RoadmapBoardView> {
  requireOrgAccess(actor, orgId);
  return {
    columns: ROADMAP_COLUMNS,
    cards: await cardViews(orgId, portal),
    reviews: await reviewViews(orgId, portal),
  };
}

export async function getPortalRoadmap(orgId: string): Promise<RoadmapBoardView> {
  return {
    columns: ROADMAP_COLUMNS,
    cards: await cardViews(orgId, true),
    reviews: await reviewViews(orgId, true),
  };
}

export async function createRoadmapCard(orgId: string, input: CreateRoadmapCardInput, actor: DeliverableActor): Promise<RoadmapCardView> {
  requireOrgAccess(actor, orgId);
  const money = normalizeMoney(input.amount, input.currencyCode);
  await assertQuote(orgId, input.quoteId);
  await assertTicket(orgId, input.ticketId);
  await assertSolution(orgId, input.solutionId);
  const [row] = await db.insert(roadmapCards).values({
    orgId,
    title: input.title,
    body: input.body ?? '',
    columnKey: input.column ?? 'recommended',
    sortOrder: input.sortOrder ?? 0,
    portalVisible: input.portalVisible ?? false,
    quoteId: input.quoteId ?? null,
    ticketId: input.ticketId ?? null,
    solutionId: input.solutionId ?? null,
    amount: money.amount,
    currencyCode: money.currencyCode,
  }).returning();
  if (!row) throw new RoadmapServiceError('Card was not saved', 409, 'PERSIST_FAILED');
  const board = await cardViews(orgId, false);
  return board.find((c) => c.id === row.id)!;
}

export async function updateRoadmapCard(orgId: string, id: string, input: UpdateRoadmapCardInput, actor: DeliverableActor): Promise<RoadmapCardView> {
  requireOrgAccess(actor, orgId);
  const [existing] = await db.select().from(roadmapCards)
    .where(and(eq(roadmapCards.id, id), eq(roadmapCards.orgId, orgId))).limit(1);
  if (!existing) throw new RoadmapServiceError('Not found', 404, 'NOT_FOUND');
  if (input.quoteId !== undefined) await assertQuote(orgId, input.quoteId);
  if (input.ticketId !== undefined) await assertTicket(orgId, input.ticketId);
  if (input.solutionId !== undefined) await assertSolution(orgId, input.solutionId);
  const amount = input.amount !== undefined ? input.amount : existing.amount;
  const currencyCode = input.currencyCode !== undefined ? input.currencyCode : existing.currencyCode;
  const money = normalizeMoney(amount, currencyCode);
  await db.update(roadmapCards).set({
    title: input.title ?? existing.title,
    body: input.body ?? existing.body,
    columnKey: input.column ?? existing.columnKey,
    sortOrder: input.sortOrder ?? existing.sortOrder,
    portalVisible: input.portalVisible ?? existing.portalVisible,
    quoteId: input.quoteId !== undefined ? input.quoteId : existing.quoteId,
    ticketId: input.ticketId !== undefined ? input.ticketId : existing.ticketId,
    solutionId: input.solutionId !== undefined ? input.solutionId : existing.solutionId,
    amount: money.amount,
    currencyCode: money.currencyCode,
    updatedAt: new Date(),
  }).where(and(eq(roadmapCards.id, id), eq(roadmapCards.orgId, orgId)));
  const board = await cardViews(orgId, false);
  const card = board.find((c) => c.id === id);
  if (!card) throw new RoadmapServiceError('Not found', 404, 'NOT_FOUND');
  return card;
}

/** Staff action. Does not accept a quote. */
export async function implementRoadmapCard(orgId: string, id: string, actor: DeliverableActor): Promise<RoadmapCardView> {
  return updateRoadmapCard(orgId, id, { column: 'implemented' }, actor);
}

export async function deleteRoadmapCard(orgId: string, id: string, actor: DeliverableActor): Promise<void> {
  requireOrgAccess(actor, orgId);
  const cited = await db.select({ id: roadmapReviewCards.id })
    .from(roadmapReviewCards)
    .innerJoin(roadmapReviews, eq(roadmapReviewCards.reviewId, roadmapReviews.id))
    .where(and(
      eq(roadmapReviewCards.orgId, orgId),
      eq(roadmapReviewCards.cardId, id),
      eq(roadmapReviews.status, 'published'),
    )).limit(1);
  if (cited.length > 0) {
    throw new RoadmapServiceError('A published review cites this card', 409, 'CARD_CITED');
  }
  const deleted = await db.delete(roadmapCards)
    .where(and(eq(roadmapCards.id, id), eq(roadmapCards.orgId, orgId)))
    .returning({ id: roadmapCards.id });
  if (deleted.length === 0) throw new RoadmapServiceError('Not found', 404, 'NOT_FOUND');
}

async function assertCitations(orgId: string, cardIds: string[], reportRunIds: string[]): Promise<void> {
  if (cardIds.length) {
    const rows = await db.select({ id: roadmapCards.id }).from(roadmapCards)
      .where(and(eq(roadmapCards.orgId, orgId), inArray(roadmapCards.id, cardIds)));
    if (rows.length !== new Set(cardIds).size) {
      throw new RoadmapServiceError('A cited card is not in this organization', 400, 'CARD_ORG');
    }
  }
  if (!reportRunIds.length) return;
  const rows = await db.select({
    id: reportRuns.id,
    orgId: reportRuns.orgId,
    status: reportRuns.status,
    type: reports.type,
    }).from(reportRuns).innerJoin(reports, eq(reportRuns.reportId, reports.id))
    .where(and(eq(reportRuns.orgId, orgId), inArray(reportRuns.id, reportRunIds)));
  const ok = new Set(rows.filter((r) => r.orgId === orgId && r.status === 'completed' && !isMspStaffReportType(r.type)).map((r) => r.id));
  if (ok.size !== new Set(reportRunIds).size) {
    throw new RoadmapServiceError('A cited report run is not a completed client report for this organization', 400, 'REPORT_RUN');
  }
}

async function replaceCitations(orgId: string, reviewId: string, cardIds: string[], reportRunIds: string[]): Promise<void> {
  await db.delete(roadmapReviewCards).where(and(eq(roadmapReviewCards.reviewId, reviewId), eq(roadmapReviewCards.orgId, orgId)));
  await db.delete(roadmapReviewRuns).where(and(eq(roadmapReviewRuns.reviewId, reviewId), eq(roadmapReviewRuns.orgId, orgId)));
  if (cardIds.length) {
    await db.insert(roadmapReviewCards).values(cardIds.map((cardId) => ({ orgId, reviewId, cardId })));
  }
  if (reportRunIds.length) {
    await db.insert(roadmapReviewRuns).values(reportRunIds.map((reportRunId) => ({ orgId, reviewId, reportRunId })));
  }
}

export async function createRoadmapReview(orgId: string, input: CreateRoadmapReviewInput, actor: DeliverableActor): Promise<RoadmapReviewView> {
  requireOrgAccess(actor, orgId);
  await assertCitations(orgId, input.cardIds ?? [], input.reportRunIds ?? []);
  try {
    return await withDbTransactionIfHeld(async () => {
      const [row] = await db.insert(roadmapReviews).values({
        orgId,
        calendarYear: input.calendarYear,
        quarter: input.quarter,
        narrative: input.narrative ?? '',
        status: 'draft',
      }).returning();
      if (!row) throw new RoadmapServiceError('Review was not saved', 409, 'PERSIST_FAILED');
      await replaceCitations(orgId, row.id, input.cardIds ?? [], input.reportRunIds ?? []);
      const reviews = await reviewViews(orgId, false);
      return reviews.find((r) => r.id === row.id)!;
    });
  } catch (err) {
    if (err instanceof RoadmapServiceError) throw err;
    throw new RoadmapServiceError('A review for that quarter already exists', 409, 'REVIEW_EXISTS');
  }
}

export async function updateRoadmapReview(orgId: string, id: string, input: UpdateRoadmapReviewInput, actor: DeliverableActor): Promise<RoadmapReviewView> {
  requireOrgAccess(actor, orgId);
  const [existing] = await db.select().from(roadmapReviews)
    .where(and(eq(roadmapReviews.id, id), eq(roadmapReviews.orgId, orgId))).limit(1);
  if (!existing) throw new RoadmapServiceError('Not found', 404, 'NOT_FOUND');
  if (existing.status === 'published') {
    throw new RoadmapServiceError('A published review cannot be changed', 409, 'REVIEW_PUBLISHED');
  }
  const current = (await reviewViews(orgId, false)).find((r) => r.id === id);
  const cardIds = input.cardIds ?? current?.cardIds ?? [];
  const reportRunIds = input.reportRunIds ?? current?.reportRuns.map((r) => r.id) ?? [];
  await assertCitations(orgId, cardIds, reportRunIds);
  await db.update(roadmapReviews).set({
    narrative: input.narrative ?? existing.narrative,
    updatedAt: new Date(),
  }).where(and(eq(roadmapReviews.id, id), eq(roadmapReviews.orgId, orgId)));
  if (input.cardIds || input.reportRunIds) await replaceCitations(orgId, id, cardIds, reportRunIds);
  const reviews = await reviewViews(orgId, false);
  return reviews.find((r) => r.id === id)!;
}

export async function publishRoadmapReview(orgId: string, id: string, actor: DeliverableActor): Promise<RoadmapReviewView> {
  requireOrgAccess(actor, orgId);
  const [existing] = await db.select().from(roadmapReviews)
    .where(and(eq(roadmapReviews.id, id), eq(roadmapReviews.orgId, orgId))).limit(1);
  if (!existing) throw new RoadmapServiceError('Not found', 404, 'NOT_FOUND');
  if (existing.status === 'published') {
    throw new RoadmapServiceError('This review is already published', 409, 'REVIEW_PUBLISHED');
  }
  const current = (await reviewViews(orgId, false)).find((r) => r.id === id);
  await assertCitations(orgId, current?.cardIds ?? [], current?.reportRuns.map((r) => r.id) ?? []);
  await db.update(roadmapReviews).set({
    status: 'published',
    publishedAt: new Date(),
    updatedAt: new Date(),
  }).where(and(eq(roadmapReviews.id, id), eq(roadmapReviews.orgId, orgId), eq(roadmapReviews.status, 'draft')));
  const reviews = await reviewViews(orgId, false);
  const published = reviews.find((r) => r.id === id);
  if (!published || published.status !== 'published') {
    throw new RoadmapServiceError('Review was not published', 409, 'PUBLISH_FAILED');
  }
  return published;
}

export async function listRoadmapLinkOptions(orgId: string, actor: DeliverableActor) {
  requireOrgAccess(actor, orgId);
  const quoteRows = await db.select({
    id: quotes.id, quoteNumber: quotes.quoteNumber, title: quotes.title, status: quotes.status,
  }).from(quotes).where(eq(quotes.orgId, orgId)).orderBy(desc(quotes.createdAt)).limit(200);
  const ticketRows = await db.select({
    id: tickets.id, subject: tickets.subject, ticketNumber: tickets.ticketNumber,
  }).from(tickets).where(eq(tickets.orgId, orgId)).orderBy(desc(tickets.createdAt)).limit(200);
  let solutionRows: Array<{ id: string; name: string }> = [];
  if (await solutionsTablePresent()) {
    const rows = await db.execute(sql`
      SELECT id, name FROM solutions_solutions WHERE org_id = ${orgId}::uuid ORDER BY name LIMIT 200
    `);
    const list = Array.isArray(rows) ? rows : (rows as { rows?: unknown[] }).rows ?? [];
    solutionRows = list as Array<{ id: string; name: string }>;
  }
  const runRows = await db.select({
    id: reportRuns.id,
    name: reports.name,
    type: reports.type,
    completedAt: reportRuns.completedAt,
    orgId: reportRuns.orgId,
    status: reportRuns.status,
  }).from(reportRuns).innerJoin(reports, eq(reportRuns.reportId, reports.id))
    .where(and(eq(reportRuns.orgId, orgId), eq(reportRuns.status, 'completed')))
    .orderBy(desc(reportRuns.completedAt)).limit(100);
  return {
    quotes: quoteRows,
    tickets: ticketRows,
    solutions: solutionRows,
    reportRuns: runRows
      .filter((r) => r.orgId === orgId && !isMspStaffReportType(r.type))
      .map((r) => ({
        id: r.id,
        name: r.name,
        type: r.type,
        completedAt: r.completedAt ? r.completedAt.toISOString() : null,
      })),
  };
}
