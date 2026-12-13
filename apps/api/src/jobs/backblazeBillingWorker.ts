/**
 * Daily close of the previous UTC month's Backblaze stored gigabytes.
 * Daily, like AI chargeback, so a missed run on the 1st catches up.
 * Each org closes in its own system transaction. One failure does not stop the rest.
 * The close does not create invoices. Unbilled charges are assembled later.
 */
import { Job, Queue, Worker } from 'bullmq';
import { runOutsideDbContext, withSystemDbAccessContext } from '../db';
import { getBullMQConnection } from '../services/redis';
import { captureException } from '../services/sentry';
import { closeOrgBackblazePeriod, listBackblazeCloseCandidates } from '../services/backblazeBilling/chargeRun';
import { attachWorkerObservability } from './workerObservability';
import { jobSchedule } from './scheduleRegistry';

const LOG = '[BackblazeBilling]';
const QUEUE_NAME = 'backblaze-billing';
const JOB_NAME = 'backblaze-billing-sweep';

export async function runBackblazeBillingSweep(now: Date = new Date()): Promise<{ closed: number; skipped: number; failed: number }> {
  const candidates = await runOutsideDbContext(() => withSystemDbAccessContext(
    () => listBackblazeCloseCandidates(now), 'backblazeBilling.candidates'));
  let closed = 0; let skipped = 0; let failed = 0;
  for (const candidate of candidates) {
    try {
      const out = await runOutsideDbContext(() => withSystemDbAccessContext(
        () => closeOrgBackblazePeriod({ orgId: candidate.orgId, periodStart: candidate.periodStart, now }),
        'backblazeBilling.close'));
      if (out.kind === 'closed') closed += 1;
      else skipped += 1;
    } catch (err) {
      failed += 1;
      console.error(`${LOG} close failed for org ${candidate.orgId} ${candidate.periodStart}`, err);
      captureException(err, undefined, { org_id: candidate.orgId, backblaze_period_start: candidate.periodStart });
    }
  }
  console.log(`${LOG} closed ${closed}, skipped ${skipped}, failed ${failed}`);
  return { closed, skipped, failed };
}

let queue: Queue | null = null;
let worker: Worker | null = null;

export async function initializeBackblazeBillingWorker(): Promise<void> {
  worker = new Worker(QUEUE_NAME, async (_job: Job) => runBackblazeBillingSweep(), { connection: getBullMQConnection(), concurrency: 1 });
  attachWorkerObservability(worker, 'backblazeBillingWorker');
  queue = new Queue(QUEUE_NAME, { connection: getBullMQConnection() });
  for (const job of await queue.getRepeatableJobs()) await queue.removeRepeatableByKey(job.key);
  await queue.add(JOB_NAME, {}, {
    jobId: JOB_NAME,
    repeat: { pattern: jobSchedule('backblaze-billing-sweep') },
    removeOnComplete: { count: 10 },
    removeOnFail: { count: 30 },
  });
  console.log(`${LOG} worker initialized`);
}

export async function shutdownBackblazeBillingWorker(): Promise<void> {
  if (worker) { await worker.close(); worker = null; }
  if (queue) { await queue.close(); queue = null; }
}
