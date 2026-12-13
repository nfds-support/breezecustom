import { z } from 'zod';

export const ROADMAP_COLUMNS = ['recommended', 'q1', 'q2', 'q3', 'q4', 'implemented'] as const;
export const roadmapColumnSchema = z.enum(ROADMAP_COLUMNS);
export type RoadmapColumn = z.infer<typeof roadmapColumnSchema>;

const currency = z.string().regex(/^[A-Z]{3}$/);
const amount = z.string().regex(/^\d{1,10}(\.\d{1,2})?$/);

const moneyPair = {
  amount: amount.nullable().optional(),
  currencyCode: currency.nullable().optional(),
};

function moneyTogether(value: { amount?: string | null; currencyCode?: string | null }, ctx: z.RefinementCtx) {
  const hasAmount = value.amount != null && value.amount !== '';
  const hasCurrency = value.currencyCode != null && value.currencyCode !== '';
  if (hasAmount !== hasCurrency) {
    ctx.addIssue({ code: 'custom', message: 'Amount and currency must be set together' });
  }
}

export const createRoadmapCardSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().max(8000).default(''),
  column: roadmapColumnSchema.default('recommended'),
  sortOrder: z.number().int().min(0).max(100000).default(0),
  portalVisible: z.boolean().default(false),
  quoteId: z.string().guid().nullable().optional(),
  ticketId: z.string().guid().nullable().optional(),
  solutionId: z.string().guid().nullable().optional(),
  ...moneyPair,
}).superRefine(moneyTogether);

export const updateRoadmapCardSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  body: z.string().max(8000).optional(),
  column: roadmapColumnSchema.optional(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
  portalVisible: z.boolean().optional(),
  quoteId: z.string().guid().nullable().optional(),
  ticketId: z.string().guid().nullable().optional(),
  solutionId: z.string().guid().nullable().optional(),
  amount: amount.nullable().optional(),
  currencyCode: currency.nullable().optional(),
}).strict();

export const createRoadmapReviewSchema = z.object({
  calendarYear: z.number().int().min(2000).max(2100),
  quarter: z.number().int().min(1).max(4),
  narrative: z.string().max(20000).default(''),
  cardIds: z.array(z.string().guid()).max(200).default([]),
  reportRunIds: z.array(z.string().guid()).max(50).default([]),
});

export const updateRoadmapReviewSchema = z.object({
  narrative: z.string().max(20000).optional(),
  cardIds: z.array(z.string().guid()).max(200).optional(),
  reportRunIds: z.array(z.string().guid()).max(50).optional(),
}).strict();

export type CreateRoadmapCardInput = z.infer<typeof createRoadmapCardSchema>;
export type UpdateRoadmapCardInput = z.infer<typeof updateRoadmapCardSchema>;
export type CreateRoadmapReviewInput = z.infer<typeof createRoadmapReviewSchema>;
export type UpdateRoadmapReviewInput = z.infer<typeof updateRoadmapReviewSchema>;
