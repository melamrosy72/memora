import { Body, Controller, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { uuidParam } from '../common/schemas.js';
import { sendMessageBody, type SendMessageBody } from './chat.schemas.js';
import { ChatService } from './chat.service.js';

// Same URL as before the move to ChatModule (03-architecture §1.4); ConversationsController keeps the reads.
@Controller('conversations')
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  // The reply streams over this POST response as SSE (EventSource cannot POST; clients use fetch).
  @Post(':id/messages')
  send(
    @Param('id', { schema: uuidParam }) conversationId: string,
    @Body({ schema: sendMessageBody }) body: SendMessageBody,
    @Res() res: Response,
  ) {
    return this.chat.send(conversationId, body.content, res);
  }
}
