import { describe, expect, it } from 'vitest';
import { priceStoredGigabytes, storedGigabytes } from './chargeMath';

describe('Backblaze stored-gigabyte pricing', () => {
  it('counts one decimal gigabyte as 1,000,000,000 bytes', () => {
    expect(storedGigabytes(1_000_000_000)).toBe('1.000000');
    expect(storedGigabytes(500_000_000)).toBe('0.500000');
  });

  it('prices stored gigabytes at the partner rate and rounds once', () => {
    expect(priceStoredGigabytes({ storedBytes: 2_500_000_000, pricePerGb: '4.0000', currencyCode: 'USD' })).toEqual({
      storedGb: '2.500000',
      amountExact: '10.000000',
      amount: '10.00',
      billingStatus: 'not_billed',
    });
  });

  it('records usage with no price as unpriced, never as zero', () => {
    expect(priceStoredGigabytes({ storedBytes: 1_000_000_000, pricePerGb: null, currencyCode: 'USD' }).billingStatus).toBe('unpriced');
  });

  it('marks a priced charge that rounds to zero as no charge', () => {
    expect(priceStoredGigabytes({ storedBytes: 1, pricePerGb: '0.0100', currencyCode: 'USD' }).billingStatus).toBe('no_charge');
  });
});
