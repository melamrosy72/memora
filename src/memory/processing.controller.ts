import { Controller, HttpCode, Post } from '@nestjs/common';
import { ProcessingService } from './processing.service.js';

@Controller('processing')
export class ProcessingController {
  constructor(private readonly processing: ProcessingService) {}

  // Manual trigger (dev): runs the batch now and answers when it is done.
  @Post('run')
  @HttpCode(200)
  async run() {
    return { conversations: await this.processing.run() };
  }
}
