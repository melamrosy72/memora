import { InjectQueue, Processor, QueueEventsHost, QueueEventsListener, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job, Queue } from 'bullmq';
import type { Env } from '../config/env.js';
import { ProcessingService, type RunReport } from './processing.service.js';

export const PROCESSING_QUEUE = 'processing';
const DAILY_SCHEDULER = 'daily-processing';

// No BullMQ retries (attempts: 1): a failed conversation is retried by the next run, and a job retry
// would spend the daily request cap again. A crash mid-run leaves a stalled job that BullMQ runs once
// more; the watermark (ADR-004) skips what was already committed.
const jobOpts = { attempts: 1, removeOnComplete: { count: 50 }, removeOnFail: { count: 50 } };

// One worker, concurrency 1 (BullMQ default): scheduled and manual runs queue up, never overlap.
@Processor(PROCESSING_QUEUE)
export class ProcessingWorker extends WorkerHost {
  constructor(private readonly processing: ProcessingService) {
    super();
  }

  // A job created by the daily scheduler carries its repeatJobKey; a manual one (runNow) does not.
  process(job: Job): Promise<RunReport> {
    return this.processing.run(job.repeatJobKey ? 'SCHEDULED' : 'MANUAL');
  }
}

// Lets the manual endpoint wait for its job's result.
@QueueEventsListener(PROCESSING_QUEUE)
export class ProcessingEvents extends QueueEventsHost {}

@Injectable()
export class ProcessingScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProcessingScheduler.name);

  constructor(
    @InjectQueue(PROCESSING_QUEUE) private readonly queue: Queue,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // Upsert is idempotent, so every boot re-applies the current cron. If the app was down at the
  // scheduled time, the pending job is still in Redis and runs once when the worker starts.
  // Not awaited: boot must not hang while Redis is down; the call completes once Redis is reachable.
  onApplicationBootstrap() {
    const cron = this.config.get('PROCESSING_CRON');
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const done =
      cron === 'off'
        ? this.queue.removeJobScheduler(DAILY_SCHEDULER)
        : this.queue.upsertJobScheduler(DAILY_SCHEDULER, { pattern: cron, tz }, { name: 'run', opts: jobOpts });
    done.then(
      () => this.logger.log(cron === 'off' ? 'daily processing off' : `daily processing: "${cron}" ${tz}`),
      (error: unknown) => this.logger.error(`daily schedule not set: ${error instanceof Error ? error.message : error}`),
    );
  }

  // Manual trigger: same queue, so it waits behind a running scheduled job instead of overlapping it.
  async runNow(events: QueueEventsHost): Promise<RunReport> {
    const job = await this.queue.add('run', {}, jobOpts);
    return job.waitUntilFinished(events.queueEvents);
  }
}
