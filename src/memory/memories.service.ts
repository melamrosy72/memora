import { Injectable } from '@nestjs/common';
import type { MemoryStatus, MemoryType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CurrentUserService } from '../user/current-user.service.js';

export type MemoryFilter = { type?: MemoryType; status?: MemoryStatus };

@Injectable()
export class MemoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly user: CurrentUserService,
  ) {}

  // Inspection list: every status unless filtered (retrieval's active-only filter is separate, ADR-003).
  // ponytail: unpaginated; add keyset pagination like GET /conversations once a user has thousands.
  async list(filter: MemoryFilter) {
    const rows = await this.prisma.memory.findMany({
      where: { userId: this.user.id, ...filter },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      omit: { userId: true },
      include: { sources: { select: { messageId: true } } },
    });
    return rows.map(({ sources, ...m }) => ({ ...m, sourceMessageIds: sources.map((s) => s.messageId) }));
  }
}
