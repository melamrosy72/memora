import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CurrentUserService } from '../user/current-user.service.js';

// `nextCursor` of the previous page, parsed: `<updatedAt ISO>_<id>`.
export type ConversationCursor = { updatedAt: Date; id: string };

const summaryFields = { id: true, title: true, createdAt: true, updatedAt: true } as const;
const detailFields = { ...summaryFields, summary: true, summaryUpdatedAt: true } as const;

@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly user: CurrentUserService,
  ) {}

  create(title?: string) {
    return this.prisma.conversation.create({
      data: { userId: this.user.id, title: title ?? null },
      select: detailFields,
    });
  }

  // Newest activity first, keyset-paginated on the (updatedAt, id) *values* the previous page
  // ended with. Not Prisma's `cursor: { id }`: that re-reads the cursor row's current updatedAt,
  // so a conversation that gets a message between pages jumps to the top and the next page
  // repeats rows. With values, a row that moves up is simply not seen again.
  async list(limit: number, cursor?: ConversationCursor) {
    const rows = await this.prisma.conversation.findMany({
      where: {
        userId: this.user.id,
        ...(cursor && {
          OR: [{ updatedAt: { lt: cursor.updatedAt } }, { updatedAt: cursor.updatedAt, id: { lt: cursor.id } }],
        }),
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1, // one extra row tells us whether another page exists
      select: summaryFields,
    });
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor: rows.length > limit && last ? `${last.updatedAt.toISOString()}_${last.id}` : null,
    };
  }

  // Another user's conversation is a 404, not a 403: no existence leak.
  async get(id: string) {
    const conversation = await this.prisma.conversation.findFirst({
      where: { id, userId: this.user.id },
      select: detailFields,
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    return conversation;
  }
}
