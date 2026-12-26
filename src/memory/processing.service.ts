import { AiService } from '@nestjs/ai';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { estimateTokens } from '../conversations/history.js';
import { errorName, isRateLimited } from '../llm/errors.js';
import { MessagesService } from '../conversations/messages.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { ProcessingTrigger } from '../generated/prisma/enums.js';
import { withTrace } from '../llm/trace-context.js';
import { TracesService } from '../observability/traces.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CurrentUserService } from '../user/current-user.service.js';
import { CONFLICT_GATE, CONFLICT_NEIGHBORS, resolveConflicts, type ConflictItem, type Decision } from './conflict.js';
import { embedPassages, toSql } from './embedding.js';
import { extractMemories } from './extraction.js';
import { RetrievalService } from './retrieval.service.js';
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
  errorClass?: string; // failed only: errorName(), never the message
  range?: { from: number; to: number }; // (W, M]
  memories?: number; // stored: added + updated (a NOOP stores nothing)
  rejected?: Record<RejectReason, number>;
  // Present when the conflict LLM call ran (B + gate): candidates sent, outcomes, decisions that fell back to add.
  conflicts?: { checked: number; superseded: number; unchanged: number; invalid: number };
}

// A validated candidate with its conflict decision, and its vector when the check embedded it.
interface Planned {
  candidate: MemoryCandidate;
  decision: Decision;
  vector?: number[];
}

export interface RunReport {
  runId?: string; // the ProcessingRun row (Phase 8 step 2); its LlmCall rows carry the same id
  conversations: ConversationReport[];
  embedded: number; // memories that got their vector in this run: at commit (conflict check) + the pass
}

// The memory batch (ADR-004): per conversation, LLM work outside any transaction, then memories,
// summary and watermark in one transaction guarded by `processedUpTo = W`.
@Injectable()
export class ProcessingService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProcessingService.name);
  private readonly bootedAt = new Date();

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly messages: MessagesService,
    private readonly user: CurrentUserService,
    private readonly retrieval: RetrievalService,
    private readonly traces: TracesService,
  ) {}

  // A crash mid-run leaves its ProcessingRun RUNNING forever. Only rows started before this boot: BullMQ
  // may already be re-running the stalled job, and that run's row is live. Single instance assumed,
  // like the chat's startup recovery.
  async onApplicationBootstrap() {
    const { count } = await this.prisma.processingRun.updateMany({
      where: { status: 'RUNNING', startedAt: { lt: this.bootedAt } },
      data: { status: 'FAILED', finishedAt: new Date(), errorClass: 'Interrupted' },
    });
    if (count > 0) this.logger.warn(`Marked ${count} interrupted processing run(s) as FAILED`);
  }

  // One ProcessingRun row per run (Phase 8 step 2): RUNNING → DONE with the report, or FAILED with the
  // error class. Every model call of the run is traced to it. Finishing the row is best effort: the
  // run's work is already committed, so a failed bookkeeping write must not fail the job.
  async run(trigger: ProcessingTrigger = 'MANUAL'): Promise<RunReport> {
    const { id: runId } = await this.prisma.processingRun.create({ data: { trigger }, select: { id: true } });
    let report: RunReport;
    try {
      report = { runId, ...(await withTrace({ runId }, () => this.runConversations())) };
    } catch (error) {
      await this.finishRun(runId, { status: 'FAILED', errorClass: errorName(error) });
      throw error;
    }
    await this.finishRun(runId, { status: 'DONE', report: report as unknown as Prisma.InputJsonObject });
    return report;
  }

  private async finishRun(id: string, data: Prisma.ProcessingRunUpdateInput) {
    try {
      await this.prisma.processingRun.update({ where: { id }, data: { ...data, finishedAt: new Date() } });
    } catch (error) {
      this.logger.warn(`run=${id} not finished in the DB: ${errorName(error)}`);
    }
  }

  // Each conversation is its own unit: a failure is logged and the run moves on, except a rate
  // limit, which every later call would hit too (decision C, 2026-12-18).
  private async runConversations(): Promise<RunReport> {
    const pending = await this.prisma.conversation.findMany({
      where: { userId: this.user.id, lastSeq: { gt: this.prisma.conversation.fields.processedUpTo } },
      orderBy: { updatedAt: 'asc' },
      select: { id: true, processedUpTo: true },
    });

    const reports: ConversationReport[] = [];
    let embedded = 0;
    for (const [i, c] of pending.entries()) {
      try {
        const [report, vectors] = await withTrace({ conversationId: c.id }, () => this.process(c.id, c.processedUpTo));
        reports.push(report);
        embedded += vectors;
      } catch (error) {
        const stop = isRateLimited(error);
        // Error class only: messages can carry model output (logging rule, 03-architecture §3).
        this.logger.error(`conversation=${c.id} failed: ${errorName(error)}${stop ? ', rate limited: stopping the run' : ''}`);
        reports.push({ conversationId: c.id, status: 'failed', errorClass: errorName(error) });
        if (stop) {
          reports.push(...pending.slice(i + 1).map((p) => ({ conversationId: p.id, status: 'notRun' as const })));
          return { conversations: reports, embedded }; // skip the pass: its call would hit the same limit
        }
      }
    }
    return { conversations: reports, embedded: embedded + (await this.embedPending()) };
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
      const vectors = await this.traces.failing('embedding', 'EMBED', () => embedPassages(this.ai, rows.map((r) => r.content)));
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

  // Returns the report and how many vectors the commit stored.
  private async process(conversationId: string, w: number): Promise<[ConversationReport, number]> {
    // Raw range after W, to place M: never past a STREAMING reply (not final yet), never over the budget.
    const range = await this.prisma.message.findMany({
      where: { conversationId, seq: { gt: w } },
      orderBy: { seq: 'asc' },
      take: MAX_BATCH_MESSAGES,
      select: { seq: true, status: true, content: true },
    });
    const streaming = range.findIndex((m) => m.status === 'STREAMING');
    const ready = streaming === -1 ? range : range.slice(0, streaming);
    if (ready.length === 0) return [{ conversationId, status: 'waiting' }, 0];

    let end = 0;
    for (let tokens = 0; end < ready.length; end++) {
      tokens += estimateTokens(ready[end]!.content);
      if (end > 0 && tokens > EXTRACTION_INPUT_BUDGET) break;
    }
    const m = ready[end - 1]!.seq;

    // The prompt-visible messages of (W, M]: same filter as chat history.
    const batch = (await this.messages.history(conversationId, m + 1, end)).filter((x) => x.seq > w);
    let planned: Planned[] = [];
    let rejected: ConversationReport['rejected'];
    let conflicts: ConversationReport['conflicts'];
    let summary: string | undefined;
    // No user message = no possible evidence (only FAILED / assistant rows): advance without LLM calls.
    if (batch.some((x) => x.role === 'USER')) {
      const context = await this.messages.history(conversationId, w + 1, CONTEXT_MESSAGES);
      const { output, refs } = await this.traces.failing('extraction', 'GENERATE', () => extractMemories(this.ai, context, batch));
      const validated = validateExtraction(output, refs);
      rejected = validated.rejected;
      ({ planned, conflicts } = await this.checkConflicts(validated.memories));
      const history = await this.messages.history(conversationId, m + 1, SUMMARY_MESSAGES);
      summary = await this.traces.failing('summary', 'GENERATE', () => summarizeConversation(this.ai, history));
    }

    const committed = await this.commit(conversationId, w, m, planned, summary);
    const counts = rejected ? Object.entries(rejected).map(([k, v]) => `${k}:${v}`).join(',') : '-';
    const stored = planned.filter((p) => p.decision.action !== 'noop');
    const conflictLog = conflicts ? ` conflicts=checked:${conflicts.checked},superseded:${conflicts.superseded},unchanged:${conflicts.unchanged},invalid:${conflicts.invalid}` : '';
    this.logger.log(
      `conversation=${conversationId} range=(${w},${m}] ${committed ? 'committed' : 'concurrent'} memories=${stored.length} rejected=${counts}${conflictLog}`,
    );
    if (!committed) return [{ conversationId, status: 'concurrent', range: { from: w, to: m } }, 0];
    const report: ConversationReport = { conversationId, status: 'processed', range: { from: w, to: m }, memories: stored.length, rejected };
    if (conflicts) report.conflicts = conflicts;
    return [report, stored.filter((p) => p.vector).length];
  }

  // Conflict check (04-memory-system §2.1, B + gate): outside any transaction (ADR-004). Procedural
  // candidates keep their own rule (same key → supersede, in insert). An embedding outage skips the check:
  // everything is added and the pass fills the vectors later. Duplicates are recoverable; lost facts are not.
  private async checkConflicts(memories: MemoryCandidate[]) {
    const planned: Planned[] = memories.map((candidate) => ({ candidate, decision: { action: 'add' } }));
    const open = planned.filter((p) => p.candidate.type !== 'PROCEDURAL');
    if (open.length === 0) return { planned };
    try {
      const vectors = await this.traces.failing('embedding', 'EMBED', () => embedPassages(this.ai, open.map((p) => p.candidate.content)));
      open.forEach((p, i) => (p.vector = vectors[i]));
    } catch (error) {
      this.logger.warn(`conflict check skipped, embedding failed: ${errorName(error)}`);
      return { planned };
    }

    const gated: (ConflictItem & { planned: Planned })[] = [];
    for (const p of open) {
      const neighbors = (await this.retrieval.nearest(p.vector!, CONFLICT_NEIGHBORS)).filter((n) => n.similarity >= CONFLICT_GATE);
      if (neighbors.length > 0) gated.push({ candidate: p.candidate, neighbors, planned: p });
    }
    if (gated.length === 0) return { planned }; // nothing similar stored: no LLM call

    const { decisions, invalid } = await this.traces.failing('conflict', 'GENERATE', () => resolveConflicts(this.ai, gated));
    gated.forEach((g, i) => (g.planned.decision = decisions[i]!));
    const count = (action: Decision['action']) => decisions.filter((d) => d.action === action).length;
    return { planned, conflicts: { checked: gated.length, superseded: count('update'), unchanged: count('noop'), invalid } };
  }

  private commit(conversationId: string, w: number, m: number, planned: Planned[], summary?: string) {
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

      for (const p of planned) await this.insert(tx, p);
      return true;
    });
  }

  private async insert(tx: Prisma.TransactionClient, { candidate: c, decision, vector }: Planned) {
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
    if (c.type !== 'PROCEDURAL') {
      if (decision.action === 'noop') return; // already stored in other words
      const { id } = await tx.memory.create({ data, select: { id: true } });
      if (vector) await tx.$executeRaw`UPDATE "Memory" SET embedding = ${toSql(vector)}::vector WHERE id = ${id}`;
      // Supersede (ADR-003): guarded, so a target that is no longer ACTIVE (or is episodic) leaves a plain add.
      if (decision.action === 'update')
        await tx.memory.updateMany({
          where: { id: decision.targetId, userId, status: 'ACTIVE', type: { not: 'EPISODIC' } },
          data: { status: 'SUPERSEDED', supersededById: id },
        });
      return;
    }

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
