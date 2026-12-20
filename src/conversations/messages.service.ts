import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { MessageRole, MessageStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CurrentUserService } from '../user/current-user.service.js';

export type NewMessage = { role: MessageRole; content: string; status?: MessageStatus };

const messageFields = { id: true, seq: true, role: true, status: true, content: true, createdAt: true } as const;

@Injectable()
export class MessagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly user: CurrentUserService,
  ) {}

  // Appends messages with consecutive seqs (05-data-model §3). Takes a batch because a
  // send inserts the user message + the STREAMING placeholder in one transaction.
  append(conversationId: string, messages: NewMessage[]) {
    return this.prisma.$transaction(async (tx) => {
      // UPDATE ... RETURNING row-locks the conversation until COMMIT: a concurrent append
      // to the same conversation waits here, so commit order = seq order (ADR-004 watermark).
      // Prisma (not raw SQL) so @updatedAt bumps and the conversation list reflects activity.
      const { lastSeq } = await tx.conversation
        .update({
          where: { id: conversationId, userId: this.user.id },
          data: { lastSeq: { increment: messages.length } },
          select: { lastSeq: true },
        })
        .catch(notFoundOnP2025);

      const firstSeq = lastSeq - messages.length + 1;
      return tx.message.createManyAndReturn({
        data: messages.map((m, i) => ({ ...m, conversationId, seq: firstSeq + i })),
        select: messageFields,
      });
    });
  }

  // Prompt history before `beforeSeq`, oldest first (03-architecture §2.1 rule 2). Also what the memory
  // batch reads (extraction context and batch, summary), so chat and memory see the same messages: every user message,
  // but only COMPLETED, non-empty assistant replies (a FAILED / INTERRUPTED / empty reply is not part of
  // the conversation the model should continue). Newest `limit` rows only: the token budget trims further.
  async history(conversationId: string, beforeSeq: number, limit: number) {
    const rows = await this.prisma.message.findMany({
      where: {
        conversationId,
        conversation: { userId: this.user.id },
        seq: { lt: beforeSeq },
        OR: [{ role: 'USER' }, { role: 'ASSISTANT', status: 'COMPLETED', content: { not: '' } }],
      },
      orderBy: { seq: 'desc' },
      take: limit,
      select: { id: true, seq: true, role: true, content: true, createdAt: true },
    });
    return rows.reverse();
  }

  // ponytail: whole history, unpaginated; add a cursor on seq when conversations get long.
  async list(conversationId: string) {
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, userId: this.user.id },
      select: { messages: { orderBy: { seq: 'asc' }, select: messageFields } },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    return conversation.messages;
  }
}

// P2025 = the update matched no row: unknown id or another user's conversation.
function notFoundOnP2025(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
    throw new NotFoundException('Conversation not found');
  }
  throw error;
}
