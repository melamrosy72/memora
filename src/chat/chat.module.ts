import { Module } from '@nestjs/common';
import { ConversationsModule } from '../conversations/conversations.module.js';
import { MemoryModule } from '../memory/memory.module.js';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';

// The orchestrator (03-architecture §1.4): Chat → Memory → Conversations, never the other way.
@Module({
  imports: [ConversationsModule, MemoryModule],
  controllers: [ChatController],
  providers: [ChatService],
})
export class ChatModule {}
