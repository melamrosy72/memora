import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { MemoriesController } from './memories.controller.js';
import { MemoriesService } from './memories.service.js';
import { ProcessingController } from './processing.controller.js';
import { ProcessingService } from './processing.service.js';
import { RetrievalService } from './retrieval.service.js';
import { PROCESSING_QUEUE, ProcessingEvents, ProcessingScheduler, ProcessingWorker } from './processing.worker.js';

@Module({
  imports: [ConversationsModule, BullModule.registerQueue({ name: PROCESSING_QUEUE })],
  controllers: [ProcessingController, MemoriesController],
  providers: [ProcessingService, MemoriesService, RetrievalService, ProcessingWorker, ProcessingEvents, ProcessingScheduler],
  exports: [RetrievalService],
})
export class MemoryModule {}
