import { describe, expect, it } from 'vitest';
import { previousUtcMonth, suggestOrgId, summarizeAnsweredBilled, VOIPMS_AMOUNT_FIELD } from './voipmsClose';

describe('voipms monthly close', () => {
  it('uses the previous UTC month', () => {
    expect(previousUtcMonth(new Date('2026-12-13T04:00:00Z'))).toEqual({
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
    });
  });

  it('sums answered billed seconds and getCDR.total, and does not invent a markup', () => {
    const summary = summarizeAnsweredBilled([
      { disposition: 'ANSWERED', seconds: 11, total: '0.015' },
      { disposition: 'ANSWERED', seconds: 55, total: '0.020000' },
      { disposition: 'BUSY', seconds: 4, total: '0.010' },
    ]);
    expect(summary).toEqual({
      answeredBilledSeconds: 66,
      callCount: 2,
      amount: '0.035000',
      amountField: VOIPMS_AMOUNT_FIELD,
      billingStatus: 'not_billed',
    });
  });

  it('marks the charge unpriced when an answered call has no total', () => {
    const summary = summarizeAnsweredBilled([
      { disposition: 'ANSWERED', seconds: 10, total: null },
    ]);
    expect(summary.amount).toBeNull();
    expect(summary.billingStatus).toBe('unpriced');
    expect(summary.amountField).toBe('getCDR.total');
  });
});

describe('voipms name suggestion', () => {
  it('suggests only a unique exact name match and never treats it as a map', () => {
    const orgs = [
      { id: '11111111-1111-4111-8111-111111111111', name: 'Acme Phones' },
      { id: '22222222-2222-4222-8222-222222222222', name: 'Other' },
    ];
    expect(suggestOrgId({ description: 'Acme Phones', username: 'desk' }, orgs)).toBe(orgs[0]!.id);
    expect(suggestOrgId({ description: 'acme', username: null }, orgs)).toBeNull();
  });
});
