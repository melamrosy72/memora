import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { uuidParam } from '../common/schemas.js';
import {
  createConversationBody,
  listConversationsQuery,
  type CreateConversationBody,
  type ListConversationsQuery,
} from './conversations.schemas.js';
import { ConversationsService } from './conversations.service.js';
import { MessagesService } from './messages.service.js';

@Controller('conversations')
export class ConversationsController {
  constructor(
    private readonly conversations: ConversationsService,
    private readonly messages: MessagesService,
  ) {}

  @Post()
  create(@Body({ schema: createConversationBody }) body: CreateConversationBody) {
    return this.conversations.create(body.title);
  }

  @Get()
  list(@Query({ schema: listConversationsQuery }) query: ListConversationsQuery) {
    return this.conversations.list(query.limit, query.cursor);
  }

  @Get(':id')
  get(@Param('id', { schema: uuidParam }) conversationId: string) {
    return this.conversations.get(conversationId);
  }

  @Get(':id/messages')
  listMessages(@Param('id', { schema: uuidParam }) conversationId: string) {
    return this.messages.list(conversationId);
  }
}
