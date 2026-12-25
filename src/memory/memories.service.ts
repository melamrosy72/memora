import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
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

  // Traceability (03-architecture §2.2): the memory, its supersede links, and the messages it came from.
  async get(id: string) {
    const row = await this.prisma.memory.findFirst({
      where: { id, userId: this.user.id },
      omit: { userId: true },
      include: {
        supersedes: { select: { id: true } },
        sources: {
          select: {
            message: { select: { id: true, conversationId: true, seq: true, role: true, content: true, createdAt: true } },
          },
          orderBy: { message: { createdAt: 'asc' } },
        },
      },
    });
    if (!row) throw new NotFoundException('Memory not found');
    const { supersedes, sources, ...memory } = row;
    return { ...memory, supersedesIds: supersedes.map((m) => m.id), sources: sources.map((s) => s.message) };
  }

  // Hard delete (04-memory-system §2.2): "forget" means gone. Sources cascade; a memory it superseded keeps
  // SUPERSEDED with its pointer set to null (FK onDelete: SetNull), and is not reactivated.
  async remove(id: string) {
    const { count } = await this.prisma.memory.deleteMany({ where: { id, userId: this.user.id } });
    if (count === 0) throw new NotFoundException('Memory not found');
  }

  // Undo a wrong UPDATE (ADR-003, 03-architecture §2.2 rule 2): X becomes ACTIVE and the memory that now
  // holds its place is superseded by X, in one transaction, so one fact never has two active versions.
  // Order: retire the current one first, then activate X. Both the one-active-preference-per-key index and
  // the "ACTIVE has no successor" CHECK hold at every statement.
  async restore(id: string) {
    const userId = this.user.id;
    await this.prisma.$transaction(async (tx) => {
      const x = await tx.memory.findFirst({ where: { id, userId }, select: { status: true, type: true, prefKey: true, supersededById: true } });
      if (!x) throw new NotFoundException('Memory not found');
      if (x.status !== 'SUPERSEDED') throw new ConflictException('Only a superseded memory can be restored');

      // The memory holding X's place: for a preference, the active row of its key (the unique index needs
      // exactly that one); otherwise the end of X's chain (X → S → T …), which is null if a row was deleted.
      let current: string | null = null;
      if (x.type === 'PROCEDURAL') {
        current = (await tx.memory.findFirst({ where: { userId, type: 'PROCEDURAL', status: 'ACTIVE', prefKey: x.prefKey }, select: { id: true } }))?.id ?? null;
      } else {
        const seen = new Set([id]);
        for (let next = x.supersededById; next && !seen.has(next); ) {
          seen.add(next);
          const row = await tx.memory.findFirst({ where: { id: next, userId }, select: { id: true, status: true, supersededById: true } });
          if (!row) break;
          if (row.status === 'ACTIVE') {
            current = row.id;
            break;
          }
          next = row.supersededById;
        }
      }

      if (current) await tx.memory.update({ where: { id: current }, data: { status: 'SUPERSEDED', supersededById: id } });
      await tx.memory.update({ where: { id }, data: { status: 'ACTIVE', supersededById: null } });
    });
    return this.get(id);
  }
}
