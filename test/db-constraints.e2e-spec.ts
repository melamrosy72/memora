import { existsSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../src/generated/prisma/client.js';

// Runs against the real dev database (docker compose up -d --wait).
// ponytail: shares the dev DB and cleans up its own user; move to a dedicated test DB if data clashes appear.
if (existsSync('.env')) process.loadEnvFile();

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env['DATABASE_URL'] }),
});

let userId: string;
const runIds: string[] = [];
const callIds: string[] = [];

beforeAll(async () => {
  userId = (await prisma.user.create({ data: {} })).id;
});

afterAll(async () => {
  await prisma.llmCall.deleteMany({ where: { id: { in: callIds } } });
  await prisma.processingRun.deleteMany({ where: { id: { in: runIds } } });
  await prisma.memory.deleteMany({ where: { userId } });
  await prisma.conversation.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await prisma.$disconnect();
});

const memory = (data: Partial<Prisma.MemoryUncheckedCreateInput>) =>
  prisma.memory.create({
    data: { userId, type: 'SEMANTIC', content: 'The user likes tests.', importance: 3, ...data },
  });

describe('Memory constraints', () => {
  it('accepts a procedural memory with key and value', async () => {
    await expect(
      memory({ type: 'PROCEDURAL', prefKey: 'tone', prefValue: 'casual' }),
    ).resolves.toBeDefined();
  });

  it('rejects a procedural memory without a preference key (ADR-005)', async () => {
    await expect(memory({ type: 'PROCEDURAL' })).rejects.toThrow(/Memory_pref_check/);
  });

  it('rejects a non-procedural memory with a preference key (ADR-005)', async () => {
    await expect(memory({ prefKey: 'tone', prefValue: 'formal' })).rejects.toThrow(/Memory_pref_check/);
  });

  it('rejects a superseded episodic memory (ADR-003)', async () => {
    await expect(memory({ type: 'EPISODIC', status: 'SUPERSEDED' })).rejects.toThrow(
      /Memory_episodic_not_superseded_check/,
    );
  });

  it('allows only one active preference per key, but keeps superseded history (ADR-005)', async () => {
    await memory({ type: 'PROCEDURAL', prefKey: 'language', prefValue: 'en' });
    await expect(
      memory({ type: 'PROCEDURAL', prefKey: 'language', prefValue: 'ar' }),
    ).rejects.toThrow(/Unique constraint|Memory_active_pref_key/);
    await expect(
      memory({ type: 'PROCEDURAL', prefKey: 'language', prefValue: 'ar', status: 'SUPERSEDED' }),
    ).resolves.toBeDefined();
  });

  it('rejects an active memory that points to a successor, allows a superseded one (ADR-003)', async () => {
    const { id: successorId } = await memory({ content: 'The user works at Globex.' });
    await expect(memory({ supersededById: successorId })).rejects.toThrow(
      /Memory_active_has_no_successor_check/,
    );
    await expect(memory({ status: 'SUPERSEDED', supersededById: successorId })).resolves.toBeDefined();
  });

  it('rejects importance outside 1–5', async () => {
    await expect(memory({ importance: 0 })).rejects.toThrow(/Memory_importance_check/);
    await expect(memory({ importance: 6 })).rejects.toThrow(/Memory_importance_check/);
  });

  it('rejects empty content and content over 500 characters, counted in characters not bytes', async () => {
    await expect(memory({ content: '' })).rejects.toThrow(/Memory_content_length_check/);
    await expect(memory({ content: 'a'.repeat(501) })).rejects.toThrow(/Memory_content_length_check/);
    await expect(memory({ content: 'ا'.repeat(500) })).resolves.toBeDefined(); // 1 000 bytes, 500 chars
  });
});

describe('Conversation and Message constraints', () => {
  it('rejects a watermark beyond the last allocated seq (ADR-004)', async () => {
    await expect(
      prisma.conversation.create({ data: { userId, lastSeq: 2, processedUpTo: 3 } }),
    ).rejects.toThrow(/Conversation_watermark_check/);
  });

  it('rejects a duplicate seq within one conversation', async () => {
    const { id: conversationId } = await prisma.conversation.create({ data: { userId } });
    await prisma.message.create({ data: { conversationId, seq: 1, role: 'USER', content: 'hi' } });
    await expect(
      prisma.message.create({ data: { conversationId, seq: 1, role: 'USER', content: 'again' } }),
    ).rejects.toThrow(/Unique constraint/);
  });
});

// Observability (Phase 8 step 2): traces carry metadata only; a row must say what happened.
const okCall = { kind: 'GENERATE', label: 'chat', outcome: 'OK', model: 'm', attempt: 1, durationMs: 120 } as const;
const llmCall = async (data: Partial<Prisma.LlmCallUncheckedCreateInput>) => {
  const { id } = await prisma.llmCall.create({ data: { ...okCall, ...data } });
  callIds.push(id);
};
const run = async (data: Partial<Prisma.ProcessingRunUncheckedCreateInput>) => {
  const { id } = await prisma.processingRun.create({ data: { trigger: 'MANUAL', ...data } });
  runIds.push(id);
};

describe('LlmCall constraints', () => {
  it('accepts a successful call and a failed one with its error class', async () => {
    await expect(llmCall({})).resolves.toBeUndefined();
    await expect(
      llmCall({ outcome: 'FAILED', errorClass: 'AiRateLimitError', model: null, attempt: null, durationMs: null }),
    ).resolves.toBeUndefined();
  });

  it('rejects a failed call without an error class, and a successful one with one', async () => {
    await expect(llmCall({ outcome: 'FAILED' })).rejects.toThrow(/LlmCall_failed_has_error_class/);
    await expect(llmCall({ errorClass: 'Oops' })).rejects.toThrow(/LlmCall_failed_has_error_class/);
  });

  it('rejects a successful call without its metrics', async () => {
    await expect(llmCall({ durationMs: null })).rejects.toThrow(/LlmCall_ok_has_metrics/);
    await expect(llmCall({ model: null })).rejects.toThrow(/LlmCall_ok_has_metrics/);
  });

  it('rejects cached input tokens that are negative or exceed the input', async () => {
    await expect(llmCall({ inputTokens: 500, cachedInputTokens: 400 })).resolves.toBeUndefined();
    await expect(llmCall({ inputTokens: 500, cachedInputTokens: 501 })).rejects.toThrow(/LlmCall_cached_tokens_valid/);
    await expect(llmCall({ inputTokens: 500, cachedInputTokens: -1 })).rejects.toThrow(/LlmCall_cached_tokens_valid/);
  });

  it('rejects attempt 0 and negative counts', async () => {
    await expect(llmCall({ attempt: 0 })).rejects.toThrow(/LlmCall_counts_valid/);
    await expect(llmCall({ outputTokens: -1 })).rejects.toThrow(/LlmCall_counts_valid/);
  });
});

describe('ProcessingRun constraints', () => {
  it('accepts a running run, a done one with its report, a failed one with its error class', async () => {
    await expect(run({})).resolves.toBeUndefined();
    await expect(run({ status: 'DONE', finishedAt: new Date(), report: { conversations: [] } })).resolves.toBeUndefined();
    await expect(run({ status: 'FAILED', finishedAt: new Date(), errorClass: 'Error' })).resolves.toBeUndefined();
  });

  it('rejects a finished time on a running run, and a finished run without one', async () => {
    await expect(run({ finishedAt: new Date() })).rejects.toThrow(/ProcessingRun_finished_iff_not_running/);
    await expect(run({ status: 'DONE', report: {} })).rejects.toThrow(/ProcessingRun_finished_iff_not_running/);
  });

  it('rejects a done run without its report, and a failed run without its error class', async () => {
    await expect(run({ status: 'DONE', finishedAt: new Date() })).rejects.toThrow(/ProcessingRun_done_has_report/);
    await expect(run({ status: 'FAILED', finishedAt: new Date() })).rejects.toThrow(/ProcessingRun_failed_has_error_class/);
  });
});
