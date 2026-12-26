import { AiError, type AiEmbeddingUsageEvent, type AiUsageEvent } from '@nestjs/ai';
import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { LlmCallKind } from '../generated/prisma/enums.js';
import { errorName } from '../llm/errors.js';
import { currentTrace } from '../llm/trace-context.js';
import { PrismaService } from '../prisma/prisma.service.js';

// LLM call traces (Phase 8 step 2, option B): one LlmCall row per model or embedding call, linked to
// the run / conversation / message in the trace context. Metadata only, never content.
//
// A trace never fails the work it describes: writes are not awaited by the call, and a failed write
// is a WARN (error class only). Losing a trace is acceptable; losing a reply is not.
@Injectable()
export class TracesService {
  private readonly logger = new Logger(TracesService.name);

  constructor(private readonly prisma: PrismaService) {}

  // Module-level onUsage (ai-options.ts): every model call that answered, retries and repairs included.
  usage(e: AiUsageEvent): Promise<void> {
    return this.write({
      kind: 'GENERATE',
      label: e.label ?? 'unlabeled',
      outcome: 'OK',
      model: e.model.modelId,
      attempt: e.attempt,
      stream: e.stream,
      inputTokens: e.usage.inputTokens ?? null,
      // Prompt-cache hits (cost review, Phase 8 step 3): none on the free host today; visible if that changes.
      cachedInputTokens: e.usage.cachedInputTokens ?? null,
      outputTokens: e.usage.outputTokens ?? null,
      reasoningTokens: e.usage.reasoningTokens ?? null,
      finishReason: e.finishReason,
      durationMs: Math.round(e.durationMs),
    });
  }

  // Module-level onEmbeddingUsage: one row per embed / embedMany operation (not per value).
  embeddingUsage(e: AiEmbeddingUsageEvent): Promise<void> {
    return this.write({
      kind: 'EMBED',
      label: e.label ?? 'unlabeled',
      outcome: 'OK',
      model: e.model.modelId,
      attempt: e.attempts,
      inputTokens: e.usage.tokens ?? null,
      durationMs: Math.round(e.durationMs),
    });
  }

  // @nestjs/ai reports only calls that answered, so a call that failed after its retries is recorded
  // here, by the code that catches it. Only errors of the AI layer: an abort or a DB error is not a
  // failed model call. Does not throw.
  failed(label: string, kind: LlmCallKind, error: unknown): Promise<void> {
    if (!(error instanceof AiError)) return Promise.resolve();
    return this.write({ kind, label, outcome: 'FAILED', errorClass: errorName(error) });
  }

  // Runs one model step; if it throws, records the failure (same label as the call's own) and rethrows.
  async failing<T>(label: string, kind: LlmCallKind, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      void this.failed(label, kind, error);
      throw error;
    }
  }

  private async write(data: Omit<Prisma.LlmCallUncheckedCreateInput, 'runId' | 'conversationId' | 'messageId'>) {
    const { runId, conversationId, messageId } = currentTrace(); // read now, before any await
    try {
      await this.prisma.llmCall.create({ data: { ...data, runId, conversationId, messageId } });
    } catch (error) {
      this.logger.warn(`trace not stored: call=${data.label} ${errorName(error)}`);
    }
  }
}
