import { roundToCurrency } from '@breeze/shared';

/** Decimal gigabyte, matching the storage figure named on the invoice. */
export const BACKBLAZE_BYTES_PER_GB = 1_000_000_000;

export function storedGigabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) throw new Error('stored bytes must be a non-negative number');
  return (bytes / BACKBLAZE_BYTES_PER_GB).toFixed(6);
}

/**
 * Price one month of stored Backblaze bytes. The price is the partner rate
 * frozen at close. A missing price is unpriced and is never billed at zero.
 * A priced amount that rounds to zero is a no-charge, the same rule as AI usage.
 */
export function priceStoredGigabytes(input: {
  storedBytes: number;
  pricePerGb: string | null;
  currencyCode: string;
}): { storedGb: string; amountExact: string | null; amount: string | null; billingStatus: 'not_billed' | 'no_charge' | 'unpriced' } {
  const storedGb = storedGigabytes(input.storedBytes);
  if (input.pricePerGb == null || input.pricePerGb === '') {
    return { storedGb, amountExact: null, amount: null, billingStatus: 'unpriced' };
  }
  const price = Number(input.pricePerGb);
  if (!Number.isFinite(price) || price < 0) throw new Error('price per GB must be a non-negative number');
  const exact = (Number(storedGb) * price).toFixed(6);
  const amount = roundToCurrency(exact, input.currencyCode);
  if (Number(amount) === 0) return { storedGb, amountExact: exact, amount, billingStatus: 'no_charge' };
  return { storedGb, amountExact: exact, amount, billingStatus: 'not_billed' };
}
