/**
 * Monthly close for Backblaze stored gigabytes. One org, one UTC month, once.
 * Stored bytes are the product's stored-byte figure for destinations whose
 * provider is backblaze, measured when the month closes. S3 and local
 * destinations are not included. The partner price is frozen on the charge.
 * A later price change does not reprice a closed month.
 */
import { eq, sql } from 'drizzle-orm';
import { db, getCurrentDbAccessContext } from '../../db';
import { backblazeBillingSettings, backblazeStorageChargeRuns, backblazeStorageCharges } from '../../db/schema';
import { backupSnapshots, organizations } from '../../db/schema';
import { sumStoredSnapshotBytesByProvider } from '../backupStoredBytes';
import { isPeriodClosed, monthPeriod, previousClosedPeriod } from '../aiChargeback/chargePeriods';
import { priceStoredGigabytes } from './chargeMath';

export type BackblazeCloseResult =
  | { kind: 'closed'; runId: string; chargeCount: number; storedBytes: number }
  | { kind: 'skipped'; reason: 'already_run' | 'period_open' | 'org_not_found' | 'no_backblaze_storage' };

export async function closeOrgBackblazePeriod(input: { orgId: string; periodStart: string; now?: Date }): Promise<BackblazeCloseResult> {
  if (getCurrentDbAccessContext()?.scope !== 'system') {
    throw new Error('closeOrgBackblazePeriod must run inside a system DB context');
  }
  const period = monthPeriod(input.periodStart);
  const now = input.now ?? new Date();
  if (!isPeriodClosed(period, now)) return { kind: 'skipped', reason: 'period_open' };

  const [org] = await db.select({ id: organizations.id, partnerId: organizations.partnerId, currencyCode: organizations.currencyCode })
    .from(organizations).where(eq(organizations.id, input.orgId)).limit(1);
  if (!org) return { kind: 'skipped', reason: 'org_not_found' };

  const usage = await sumStoredSnapshotBytesByProvider(eq(backupSnapshots.orgId, input.orgId));
  const storedBytes = usage.find((row) => row.provider === 'backblaze')?.bytes ?? 0;
  if (storedBytes <= 0) return { kind: 'skipped', reason: 'no_backblaze_storage' };

  const claimed = await db.insert(backblazeStorageChargeRuns).values({
    orgId: org.id,
    partnerId: org.partnerId,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    storedBytes,
    chargeCount: 0,
  }).onConflictDoNothing().returning({ id: backblazeStorageChargeRuns.id });
  const run = claimed[0];
  if (!run) return { kind: 'skipped', reason: 'already_run' };

  const [settings] = await db.select().from(backblazeBillingSettings)
    .where(eq(backblazeBillingSettings.partnerId, org.partnerId)).limit(1);
  const priceMatches = settings != null && settings.currencyCode === org.currencyCode;
  const priced = priceStoredGigabytes({
    storedBytes,
    pricePerGb: priceMatches ? settings.pricePerGb : null,
    currencyCode: org.currencyCode,
  });

  await db.insert(backblazeStorageCharges).values({
    orgId: org.id,
    partnerId: org.partnerId,
    runId: run.id,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    currencyCode: org.currencyCode,
    storedBytes,
    storedGb: priced.storedGb,
    pricePerGb: priceMatches ? settings!.pricePerGb : null,
    amountExact: priced.amountExact,
    amount: priced.amount,
    billingStatus: priced.billingStatus,
  });
  await db.update(backblazeStorageChargeRuns).set({
    chargeCount: 1,
    completedAt: now,
  }).where(eq(backblazeStorageChargeRuns.id, run.id));

  return { kind: 'closed', runId: run.id, chargeCount: 1, storedBytes };
}

export async function listBackblazeCloseCandidates(now: Date = new Date()): Promise<Array<{ orgId: string; periodStart: string }>> {
  const period = previousClosedPeriod(now);
  const result = await db.execute(sql`
    SELECT DISTINCT c.org_id
    FROM backup_configs c
    WHERE c.provider = 'backblaze'
      AND NOT EXISTS (
        SELECT 1 FROM backblaze_storage_charge_runs r
        WHERE r.org_id = c.org_id AND r.period_start = ${period.periodStart}::date
      )`);
  const rows = ((result as unknown as { rows?: Array<{ org_id: string }> }).rows
    ?? (result as unknown as Array<{ org_id: string }>));
  return rows.map((row) => ({ orgId: row.org_id, periodStart: period.periodStart }));
}
