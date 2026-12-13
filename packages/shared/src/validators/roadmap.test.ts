import { describe, expect, it } from 'vitest';
import { createRoadmapCardSchema, createRoadmapReviewSchema, updateRoadmapReviewSchema } from './roadmap';

describe('roadmap validators', () => {
  it('requires amount and currency together', () => {
    expect(createRoadmapCardSchema.safeParse({ title: 'Firewall', amount: '1200.00' }).success).toBe(false);
    expect(createRoadmapCardSchema.safeParse({ title: 'Firewall', amount: '1200.00', currencyCode: 'USD' }).success).toBe(true);
  });

  it('accepts calendar quarters 1 through 4 only', () => {
    expect(createRoadmapReviewSchema.safeParse({ calendarYear: 2026, quarter: 2 }).success).toBe(true);
    expect(createRoadmapReviewSchema.safeParse({ calendarYear: 2026, quarter: 5 }).success).toBe(false);
  });

  it('does not accept a publish flag on the draft update', () => {
    expect(updateRoadmapReviewSchema.safeParse({ status: 'published' }).success).toBe(false);
  });
});
