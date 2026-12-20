import { Controller, HttpCode, Post } from '@nestjs/common';
import { ProcessingEvents, ProcessingScheduler } from './processing.worker.js';

@Controller('processing')
export class ProcessingController {
  constructor(
    private readonly scheduler: ProcessingScheduler,
    private readonly events: ProcessingEvents,
  ) {}

  // Manual trigger (dev): queues a run and answers when it is done.
  @Post('run')
  @HttpCode(200)
  async run() {
    return { conversations: await this.scheduler.runNow(this.events) };
  }
}
