import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { ChatService } from './chat.service.js';
import { ConversationsService } from './conversations.service.js';
import { MessagesService } from './messages.service.js';

// Body is optional: `POST /conversations` with no body creates an untitled conversation.
const createBody = z.object({ title: z.string().trim().min(1).max(200).optional() }).default({});
const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  // `<updatedAt ISO>_<id>`, as the previous page's nextCursor gave it.
  cursor: z
    .string()
    .transform((s) => ({ updatedAt: s.slice(0, s.lastIndexOf('_')), id: s.slice(s.lastIndexOf('_') + 1) }))
    .pipe(z.object({ updatedAt: z.iso.datetime().pipe(z.coerce.date()), id: z.uuid() }))
    .optional(),
});
const id = z.uuid();
const sendBody = z.object({ content: z.string().trim().min(1).max(10_000) });

@Controller('conversations')
export class ConversationsController {
  constructor(
    private readonly conversations: ConversationsService,
    private readonly messages: MessagesService,
    private readonly chat: ChatService,
  ) {}

  @Post()
  create(@Body({ schema: createBody }) body: z.infer<typeof createBody>) {
    return this.conversations.create(body.title);
  }

  @Get()
  list(@Query({ schema: listQuery }) query: z.infer<typeof listQuery>) {
    return this.conversations.list(query.limit, query.cursor);
  }

  @Get(':id')
  get(@Param('id', { schema: id }) conversationId: string) {
    return this.conversations.get(conversationId);
  }

  @Get(':id/messages')
  listMessages(@Param('id', { schema: id }) conversationId: string) {
    return this.messages.list(conversationId);
  }

  // The reply streams over this POST response as SSE (EventSource cannot POST; clients use fetch).
  @Post(':id/messages')
  send(
    @Param('id', { schema: id }) conversationId: string,
    @Body({ schema: sendBody }) body: z.infer<typeof sendBody>,
    @Res() res: Response,
  ) {
    return this.chat.send(conversationId, body.content, res);
  }
}
