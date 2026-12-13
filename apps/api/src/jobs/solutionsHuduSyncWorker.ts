import { Queue, Worker, type Job } from 'bullmq';
import { getBullMQConnection } from '../services/redis';
import { captureException } from '../services/sentry';
import { syncDueHuduConnections, syncHuduPartnerById } from '../services/solutionsHudu/sync';
import { jobSchedule } from './scheduleRegistry';
import { attachWorkerObservability } from './workerObservability';

const QUEUE = 'solutions-hudu-sync';
const HOURLY = jobSchedule('solutions-hudu-sync');
// Sub-hourly request sweep. Literal on purpose: scheduleRegistry leaves
// intervals under one hour unmanaged.
export const HUDU_REQUEST_SWEEP_MS = 60_000;

type HuduJob = { type: 'sync-all' } | { type: 'sync-requested' } | { type: 'sync-partner'; partnerId: string };

let queue: Queue<HuduJob> | null = null;
let worker: Worker<HuduJob> | null = null;

export function getSolutionsHuduSyncQueue(): Queue<HuduJob> {
  if (!queue) queue = new Queue<HuduJob>(QUEUE, { connection: getBullMQConnection() });
  return queue;
}

export async function enqueueSolutionsHuduSync(partnerId: string): Promise<void> {
  await getSolutionsHuduSyncQueue().add(
    'sync-partner',
    { type: 'sync-partner', partnerId },
    { removeOnComplete: { count: 20 }, removeOnFail: { count: 20 } },
  );
}

function createWorker(): Worker<HuduJob> {
  return new Worker<HuduJob>(
    QUEUE,
    async (job: Job<HuduJob>) => {
      if (job.data.type === 'sync-all') return syncDueHuduConnections('all');
      if (job.data.type === 'sync-requested') return syncDueHuduConnections('requested');
      if (job.data.type === 'sync-partner') return syncHuduPartnerById(job.data.partnerId);
      throw new Error('Unknown Hudu sync job');
    },
    { connection: getBullMQConnection(), concurrency: 1 },
  );
}

export async function initializeSolutionsHuduSyncWorker(): Promise<void> {
  worker = createWorker();
  attachWorkerObservability(worker, 'solutionsHuduSyncWorker');
  worker.on('error', (error) => {
    console.error('[SolutionsHuduSync] Worker error:', error);
    captureException(error);
  });
  worker.on('failed', (job, error) => {
    console.error(`[SolutionsHuduSync] Job ${job?.id} failed:`, error);
    captureException(error);
  });

  const jobs = getSolutionsHuduSyncQueue();
  const repeatables = await jobs.getRepeatableJobs();
  for (const repeatable of repeatables) {
    if (repeatable.name === 'sync-all' || repeatable.name === 'sync-requested') {
      await jobs.removeRepeatableByKey(repeatable.key);
    }
  }
  await jobs.add('sync-all', { type: 'sync-all' }, {
    repeat: { pattern: HOURLY },
    removeOnComplete: { count: 10 },
    removeOnFail: { count: 20 },
  });
  await jobs.add('sync-requested', { type: 'sync-requested' }, {
    repeat: { every: HUDU_REQUEST_SWEEP_MS },
    removeOnComplete: { count: 10 },
    removeOnFail: { count: 20 },
  });
  console.log('[SolutionsHuduSync] Hudu sync worker initialized');
}

export async function shutdownSolutionsHuduSyncWorker(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = null;
  }
  if (queue) {
    await queue.close();
    queue = null;
  }
}
