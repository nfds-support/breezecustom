/** Previous UTC calendar month. The close is a no-op once that period exists. */
export function previousUtcMonth(now = new Date()): { periodStart: string; periodEnd: string } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0));
  return { periodStart: isoDate(start), periodEnd: isoDate(end) };
}

function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export const VOIPMS_AMOUNT_FIELD = 'getCDR.total';

/** Exact name match only. The caller must not write a map from this result. */
export function suggestOrgId(
  row: { description: string | null; username: string | null },
  orgs: readonly { id: string; name: string }[],
): string | null {
  const needles = [row.description, row.username]
    .map((value) => value?.trim().toLowerCase())
    .filter((value): value is string => Boolean(value));
  if (needles.length === 0) return null;
  const hits = orgs.filter((org) => needles.includes(org.name.trim().toLowerCase()));
  return hits.length === 1 ? hits[0]!.id : null;
}

export function summarizeAnsweredBilled(calls: readonly { disposition: string | null; seconds: number; total: string | null }[]): {
  answeredBilledSeconds: number;
  callCount: number;
  amount: string | null;
  amountField: string;
  billingStatus: 'not_billed' | 'unpriced';
} {
  let seconds = 0;
  let callCount = 0;
  let amount = 0;
  let missingTotal = false;
  for (const call of calls) {
    if ((call.disposition ?? '').toUpperCase() !== 'ANSWERED') continue;
    callCount += 1;
    seconds += Number.isFinite(call.seconds) ? call.seconds : 0;
    if (call.total == null || call.total === '') {
      missingTotal = true;
      continue;
    }
    const parsed = Number(call.total);
    if (!Number.isFinite(parsed)) {
      missingTotal = true;
      continue;
    }
    amount += parsed;
  }
  return {
    answeredBilledSeconds: seconds,
    callCount,
    amount: missingTotal ? null : amount.toFixed(6),
    amountField: VOIPMS_AMOUNT_FIELD,
    billingStatus: missingTotal ? 'unpriced' : 'not_billed',
  };
}
