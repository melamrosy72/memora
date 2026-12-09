import { AiService } from '@nestjs/ai';
import { BadGatewayException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import type { Response } from 'express';
import type { MessageStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { fitToBudget } from './history.js';
import { MessagesService } from './messages.service.js';

// The default model reasons before answering, and reasoning tokens count against this limit:
// too low and the answer comes back empty with finishReason 'length' (Phase 2 lesson).
const MAX_OUTPUT_TOKENS = 2000;

// Estimated tokens of history sent per call (see history.ts). Above the largest single message
// (10 000 chars ≈ 6 700 estimated tokens if all Arabic) and far below the model's context window.
// Phase 6 splits the budget between memories and history.
const HISTORY_TOKEN_BUDGET = 8000;
// Rows read from the DB before the budget trims them: bounds the query on a long conversation.
const HISTORY_SCAN_LIMIT = 200;

@Injectable()
export class ChatService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly ai: AiService,
    private readonly messages: MessagesService,
    private readonly prisma: PrismaService,
  ) {}

  // Startup recovery (03-architecture §2.1): a STREAMING row left by a crash or restart has no
  // request left to finalize it. Runs before the app listens, so no live stream can be caught.
  // Assumes a single instance: a second one booting would interrupt this one's live streams.
  // System-wide on purpose (not per user): a crash interrupts everyone's streams.
  // Partial text is lost: content is only written at finalize, so these rows keep ''.
  async onApplicationBootstrap() {
    const { count } = await this.prisma.message.updateMany({
      where: { status: 'STREAMING' },
      data: { status: 'INTERRUPTED' },
    });
    if (count > 0) this.logger.warn(`Recovered ${count} stale STREAMING message(s) as INTERRUPTED`);
  }

  // Send-message lifecycle (03-architecture §2.1):
  //   1. TX: user message (COMPLETED) + assistant placeholder (STREAMING)
  //   2. stream the answer to the client as SSE (AI SDK UI message stream)
  //   3. finalize the placeholder: COMPLETED | FAILED | INTERRUPTED, partial text kept
  async send(conversationId: string, content: string, res: Response): Promise<void> {
    // Throws 404 before anything is sent for an unknown or foreign conversation.
    const [, placeholder] = await this.messages.append(conversationId, [
      { role: 'USER', content },
      { role: 'ASSISTANT', content: '', status: 'STREAMING' },
    ]);

    // Decision A: a client that goes away aborts the model call (no tokens spent on unread output).
    // 'close' also fires after a normal end; writableFinished tells the two apart.
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });

    // LLM APIs are stateless: the conversation so far is re-sent on every call. The new user
    // message (seq = placeholder - 1) is the newest entry, so it is always kept.
    const loaded = await this.messages.history(conversationId, placeholder.seq, HISTORY_SCAN_LIMIT);
    const { kept, tokens } = fitToBudget(loaded, HISTORY_TOKEN_BUDGET);
    this.logger.log(`message=${placeholder.id} history=${kept.length}/${loaded.length} estTokens=${tokens}`);

    const stream = this.ai.streamText({
      messages: kept.map((m) => ({ role: m.role === 'USER' ? 'user' : 'assistant', content: m.content })),
      label: 'chat',
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      abortSignal: abort.signal,
    });

    // A second reader of the same call, so the text streamed so far survives a failure or an abort.
    let text = '';
    const collected = (async () => {
      for await (const delta of stream.textStream) text += delta;
    })().catch(() => {}); // the call's error is handled below, through `stream.result`

    try {
      await stream.pipeUIMessageStreamToResponse(res);
      await stream.result; // rejects when the call failed after the first chunk
      await collected;
      await this.finalize(placeholder.id, 'COMPLETED', text);
    } catch (error) {
      await collected;
      await this.finalize(placeholder.id, abort.signal.aborted ? 'INTERRUPTED' : 'FAILED', text);
      // Failed before the first chunk: nothing was sent, so answer with a proper status.
      // Error detail stays server-side (it may echo provider responses).
      if (!res.headersSent) {
        this.logger.warn(`Model call failed before streaming: ${error instanceof Error ? error.name : 'unknown'}`);
        throw new BadGatewayException('The model call failed. Try again.');
      }
    }
  }

  // Only a STREAMING row moves: a second finalize, or one racing startup recovery, is a no-op.
  private async finalize(id: string, status: MessageStatus, content: string) {
    await this.prisma.message.updateMany({ where: { id, status: 'STREAMING' }, data: { status, content } });
    this.logger.log(`message=${id} status=${status} chars=${content.length}`); // metadata only, never content
  }
}
