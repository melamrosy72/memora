import { AiModelError, AiService } from '@nestjs/ai';
import { Injectable, Logger } from '@nestjs/common';
import { APICallError } from 'ai';
import { estimateTokens } from '../conversations/history.js';
import { MessagesService } from '../conversations/messages.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CurrentUserService } from '../user/current-user.service.js';
import { embedPassages, toSql } from './embedding.js';
import { extractMemories } from './extraction.js';
import { summarizeConversation } from './summary.js';
import { validateExtraction, type MemoryCandidate, type RejectReason } from './validate.js';

// New messages one run extracts from, per conversation: oldest first, up to the budget. The rest is
// left for the next run (the watermark stops at the last message taken).
export const EXTRACTION_INPUT_BUDGET = 16_000;
const MAX_BATCH_MESSAGES = 200;
const CONTEXT_MESSAGES = 10; // before W, context only (04-memory-system §3 rule 3)
const SUMMARY_MESSAGES = 1_000; // the summary's own budget trims further
// ponytail: one provider request per run; a bigger backlog (e.g. after a model switch) drains over runs.
const EMBED_BATCH = 256;

export interface ConversationReport {
  conversationId: string;
  // processed: committed (memories may be 0) · waiting: only a STREAMING reply is new ·
  // concurrent: another run committed this range first · failed: retried by the next run ·
  // notRun: the run stopped on a rate limit before reaching it
  status: 'processed' | 'waiting' | 'concurrent' | 'failed' | 'notRun';
  range?: { from: number; to: number }; // (W, M]
  memories?: number;
  rejected?: Record<RejectReason, number>;
}

export interface RunReport {
  conversations: ConversationReport[];
  embedded: number; // memories that got their vector in this run
}

// The memory batch (ADR-004): per conversation, LLM work outside any transaction, then memories,
// summary and watermark in one transaction guarded by `processedUpTo = W`.
@Injectable()
export class ProcessingService {
  private readonly logger = new Logger(ProcessingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly messages: MessagesService,
    private readonly user: CurrentUserService,
  ) {}

  // Each conversation is its own unit: a failure is logged and the run moves on, except a rate
  // limit, which every later call would hit too (decision C, 2026-12-18).
  async run(): Promise<RunReport> {
    const pending = await this.prisma.conversation.findMany({
      where: { userId: this.user.id, lastSeq: { gt: this.prisma.conversation.fields.processedUpTo } },
      orderBy: { updatedAt: 'asc' },
      select: { id: true, processedUpTo: true },
    });

    const reports: ConversationReport[] = [];
    for (const [i, c] of pending.entries()) {
      try {
        reports.push(await this.process(c.id, c.processedUpTo));
      } catch (error) {
        const stop = isRateLimited(error);
        // Error class only: messages can carry model output (logging rule, 03-architecture §3).
        this.logger.error(`conversation=${c.id} failed: ${errorName(error)}${stop ? ', rate limited: stopping the run' : ''}`);
        reports.push({ conversationId: c.id, status: 'failed' });
        if (stop) {
          reports.push(...pending.slice(i + 1).map((p) => ({ conversationId: p.id, status: 'notRun' as const })));
          return { conversations: reports, embedded: 0 }; // the embedding call would hit the same limit
        }
      }
    }
    return { conversations: reports, embedded: await this.embedPending() };
  }

  // Embedding is its own pass, after the commits (deviation from 04-memory-system §3, 2026-12-20): an
  // embedding outage then leaves memories stored with a NULL vector, filled by the next run, instead of
  // failing every conversation and wasting its extraction requests. Also backfills older memories.
  // Procedural memories get no vector: they are rendered by key, never retrieved by similarity (ADR-005).
  private async embedPending(): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ id: string; content: string }[]>`
      SELECT id, content FROM "Memory"
      WHERE "userId" = ${this.user.id} AND embedding IS NULL AND type <> 'PROCEDURAL'
      ORDER BY "createdAt", id LIMIT ${EMBED_BATCH}`;
    if (rows.length === 0) return 0;
    try {
      const vectors = await embedPassages(this.ai, rows.map((r) => r.content));
      // Content never changes (no edit endpoint), so a vector stays valid; `IS NULL` makes a rerun a no-op.
      await this.prisma.$transaction(
        rows.map(
          (r, i) => this.prisma.$executeRaw`UPDATE "Memory" SET embedding = ${toSql(vectors[i]!)}::vector
            WHERE id = ${r.id} AND embedding IS NULL`,
        ),
      );
      this.logger.log(`embedded=${rows.length}`);
      return rows.length;
    } catch (error) {
      this.logger.error(`embedding ${rows.length} memories failed: ${errorName(error)}; retried next run`);
      return 0;
    }
  }

  private async process(conversationId: string, w: number): Promise<ConversationReport> {
    // Raw range after W, to place M: never past a STREAMING reply (not final yet), never over the budget.
    const range = await this.prisma.message.findMany({
      where: { conversationId, seq: { gt: w } },
      orderBy: { seq: 'asc' },
      take: MAX_BATCH_MESSAGES,
      select: { seq: true, status: true, content: true },
    });
    const streaming = range.findIndex((m) => m.status === 'STREAMING');
    const ready = streaming === -1 ? range : range.slice(0, streaming);
    if (ready.length === 0) return { conversationId, status: 'waiting' };

    let end = 0;
    for (let tokens = 0; end < ready.length; end++) {
      tokens += estimateTokens(ready[end]!.content);
      if (end > 0 && tokens > EXTRACTION_INPUT_BUDGET) break;
    }
    const m = ready[end - 1]!.seq;

    // The prompt-visible messages of (W, M]: same filter as chat history.
    const batch = (await this.messages.history(conversationId, m + 1, end)).filter((x) => x.seq > w);
    let memories: MemoryCandidate[] = [];
    let rejected: ConversationReport['rejected'];
    let summary: string | undefined;
    // No user message = no possible evidence (only FAILED / assistant rows): advance without LLM calls.
    if (batch.some((x) => x.role === 'USER')) {
      const context = await this.messages.history(conversationId, w + 1, CONTEXT_MESSAGES);
      const { output, refs } = await extractMemories(this.ai, context, batch);
      ({ memories, rejected } = validateExtraction(output, refs));
      summary = await summarizeConversation(this.ai, await this.messages.history(conversationId, m + 1, SUMMARY_MESSAGES));
    }

    const committed = await this.commit(conversationId, w, m, memories, summary);
    const counts = rejected ? Object.entries(rejected).map(([k, v]) => `${k}:${v}`).join(',') : '-';
    this.logger.log(
      `conversation=${conversationId} range=(${w},${m}] ${committed ? 'committed' : 'concurrent'} memories=${memories.length} rejected=${counts}`,
    );
    if (!committed) return { conversationId, status: 'concurrent', range: { from: w, to: m } };
    return { conversationId, status: 'processed', range: { from: w, to: m }, memories: memories.length, rejected };
  }

  private commit(conversationId: string, w: number, m: number, memories: MemoryCandidate[], summary?: string) {
    return this.prisma.$transaction(async (tx) => {
      // Watermark first: it locks the row, so a concurrent run waits here, then matches 0 rows.
      // Raw SQL so `updatedAt` is untouched: processing must not move a conversation up the list.
      const advanced =
        summary === undefined
          ? await tx.$executeRaw`UPDATE "Conversation" SET "processedUpTo" = ${m}
              WHERE id = ${conversationId} AND "processedUpTo" = ${w}`
          : await tx.$executeRaw`UPDATE "Conversation" SET "processedUpTo" = ${m}, summary = ${summary}, "summaryUpdatedAt" = now()
              WHERE id = ${conversationId} AND "processedUpTo" = ${w}`;
      if (advanced === 0) return false; // nothing written yet: the empty transaction commits harmlessly

      for (const memory of memories) await this.insert(tx, memory);
      return true;
    });
  }

  private async insert(tx: Prisma.TransactionClient, c: MemoryCandidate) {
    const userId = this.user.id;
    const data = {
      userId,
      type: c.type,
      content: c.content,
      importance: c.importance,
      prefKey: c.prefKey,
      prefValue: c.prefValue,
      sources: { create: c.messageIds.map((messageId) => ({ messageId })) },
    };
    if (c.type !== 'PROCEDURAL') return tx.memory.create({ data });

    // One active preference per key (unique index): same key → supersede (ADR-003/005).
    const current = await tx.memory.findFirst({
      where: { userId, type: 'PROCEDURAL', status: 'ACTIVE', prefKey: c.prefKey },
      select: { id: true, prefValue: true },
    });
    if (current?.prefValue === c.prefValue) return; // restated, nothing changes
    // The index is not deferrable: retire the old row before inserting, then point it at its successor.
    if (current) await tx.memory.update({ where: { id: current.id }, data: { status: 'SUPERSEDED' } });
    const created = await tx.memory.create({ data, select: { id: true } });
    if (current) await tx.memory.update({ where: { id: current.id }, data: { supersededById: created.id } });
  }
}

// A 429 that outlived the retries: the per-minute limit is retried up to BACKGROUND_RETRY's maxDelay,
// so this is the daily cap (or a limit as long-lasting): every later call would fail the same way.
export function isRateLimited(error: unknown): boolean {
  return error instanceof AiModelError && APICallError.isInstance(error.cause) && error.cause.statusCode === 429;
}

function errorName(error: unknown): string {
  if (error instanceof AiModelError && APICallError.isInstance(error.cause)) return `${error.name}(${error.cause.statusCode})`;
  return error instanceof Error ? error.name : 'unknown';
}
