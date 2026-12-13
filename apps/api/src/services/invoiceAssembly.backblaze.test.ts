import { describe, expect, it } from 'vitest';
import { backblazeStorageChargeToLineSpec } from './invoiceAssembly';

describe('backblazeStorageChargeToLineSpec', () => {
  it('makes one line whose total is the closed charge amount', () => {
    const line = backblazeStorageChargeToLineSpec({
      id: 'charge-1',
      periodStart: '2026-11-01',
      storedGb: '2.500000',
      amount: '10.00',
    }, 'USD');
    expect(line).toMatchObject({
      sourceType: 'backblaze_storage',
      sourceId: 'charge-1',
      quantity: '1.00',
      unitPrice: '10.00',
      lineTotal: '10.00',
      description: 'Backblaze B2 storage — 2026-11 · 2.500000 GB',
    });
  });

  it('refuses an unpriced charge', () => {
    expect(() => backblazeStorageChargeToLineSpec({
      id: 'charge-2', periodStart: '2026-11-01', storedGb: '1.000000', amount: null,
    }, 'USD')).toThrow(/unpriced/);
  });
});
