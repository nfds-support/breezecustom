import { type JobsOptions, Queue, Worker } from 'bullmq';
import { eq } from 'drizzle-orm';
import { db, runOutsideDbContext, withSystemDbAccessContext } from '../db';
import { yeastarIntegrations } from '../db/schema';
import { getBullMQConnection } from '../services/redis';
import { isReusableState } from '../services/bullmqUtils';
import { captureException } from '../services/sentry';
import { syncYeastarIntegration } from '../services/yeastarSyncService';
import { jobSchedule } from './scheduleRegistry';
import { attachWorkerObservability } from './workerObservability';

const QUEUE = 'yeastar-sync';
const CRON = jobSchedule('yeastar-sync');

type JobData = { type: 'sync-integration'; integrationId: string } | { type: 'sync-all' };

let queue: Queue<JobData> | null = null;
let worker: Worker<JobData> | null = null;

export function getYeastarSyncQueue(): Queue<JobData> {
  if (!queue) queue = new Queue<JobData>(QUEUE, { connection: getBullMQConnection() });
  return queue;
}

async function addUnique(jobId: string, data: JobData, opts: Omit<JobsOptions, 'jobId'>): Promise<string> {
  const q = getYeastarSyncQueue();
  const existing = await q.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (isReusableState(state)) return String(existing.id);
    await existing.remove().catch((err) => {
      console.warn(`[YeastarSyncWorker] Failed to remove stale job ${jobId}:`, err);
    });
  }
  const created = await q.add('sync-integration', data, { jobId, ...opts });
  return String(created.id);
}

export async function enqueueYeastarSync(integrationId: string): Promise<string> {
  return addUnique(`yeastar-sync-${integrationId}`, { type: 'sync-integration', integrationId }, {
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 500 },
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
  });
}

async function syncAll(): Promise<{ queued: number; failed: number }> {
  const rows = await runOutsideDbContext(() => withSystemDbAccessContext(() => (
    db.select({ id: yeastarIntegrations.id }).from(yeastarIntegrations).where(eq(yeastarIntegrations.isActive, true))
  ), 'yeastarSync.all'));
  let queued = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      await enqueueYeastarSync(row.id);
      queued += 1;
    } catch (err) {
      failed += 1;
      captureException(err instanceof Error ? err : new Error(String(err)));
    }
  }
  return { queued, failed };
}

export async function initializeYeastarSyncWorkers(): Promise<void> {
  worker = new Worker<JobData>(QUEUE, async (job) => {
    if (job.data.type === 'sync-integration') return syncYeastarIntegration(job.data.integrationId);
    if (job.data.type === 'sync-all') return syncAll();
    throw new Error('Unknown Yeastar sync job');
  }, { connection: getBullMQConnection(), concurrency: 1 });
  attachWorkerObservability(worker, 'yeastarSyncWorker');
  worker.on('failed', (_job, error) => {
    captureException(error);
  });
  const q = getYeastarSyncQueue();
  for (const job of await q.getRepeatableJobs()) await q.removeRepeatableByKey(job.key);
  await q.add('sync-all', { type: 'sync-all' }, {
    repeat: { pattern: CRON },
    removeOnComplete: { count: 10 },
    removeOnFail: { count: 50 },
  });
}

export async function shutdownYeastarSyncWorkers(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = null;
  }
  if (queue) {
    await queue.close();
    queue = null;
  }
}
