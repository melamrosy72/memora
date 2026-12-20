import { Module } from '@nestjs/common';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { ProcessingController } from './processing.controller.js';
import { ProcessingService } from './processing.service.js';

@Module({
  imports: [ConversationsModule],
  controllers: [ProcessingController],
  providers: [ProcessingService],
})
export class MemoryModule {}
