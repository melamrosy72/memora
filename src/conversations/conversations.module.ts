import { Module } from '@nestjs/common';
import { ChatService } from './chat.service.js';
import { ConversationsController } from './conversations.controller.js';
import { ConversationsService } from './conversations.service.js';
import { MessagesService } from './messages.service.js';

@Module({
  controllers: [ConversationsController],
  providers: [ConversationsService, MessagesService, ChatService],
  exports: [MessagesService],
})
export class ConversationsModule {}
