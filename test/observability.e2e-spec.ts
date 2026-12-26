import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  FakeEmbeddingModel,
  FakeModel,
  overrideEmbeddingModels,
  overrideModels,
  providerError,
  type FakeAnswer,
  type FakeModelCall,
} from '@nestjs/ai/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { EXTRACTION_INSTRUCTIONS } from '../src/memory/extraction.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CurrentUserService } from '../src/user/current-user.service.js';

// Phase 8 step 2: every model / embedding call leaves an LlmCall row linked (through the trace context)
// to its chat message, or to its batch run and conversation; each batch run leaves a ProcessingRun row.
// Real app + dev DB, fake models, own user.
let app: INestApplication<App>;
let prisma: PrismaService;
const userId = crypto.randomUUID();
let answer: (call: FakeModelCall) => FakeAnswer = () => 'Fine, thanks.';
const model = new FakeModel((call) => answer(call));
const embedder = new FakeEmbeddingModel((call) => ({
  embeddings: call.values.map(() => Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0))),
}));
const runIds: string[] = [];

const isExtraction = (call: FakeModelCall) => call.instructions === EXTRACTION_INSTRUCTIONS;
const newConversation = async () => (await prisma.conversation.create({ data: { userId } })).id;
// Rows are written after the call answers, not awaited by it: wait for them.
const callsWhere = (where: object, count: number) =>
  vi.waitFor(async () => {
    const rows = await prisma.llmCall.findMany({ where, orderBy: { createdAt: 'asc' } });
    expect(rows.length).toBeGreaterThanOrEqual(count);
    return rows;
  });
const assistantRow = (conversationId: string) =>
  vi.waitFor(async () => {
    const row = await prisma.message.findFirst({ where: { conversationId, role: 'ASSISTANT', status: { not: 'STREAMING' } } });
    expect(row).not.toBeNull();
    return row!;
  });
const runBatch = async () => {
  const body = (await request(app.getHttpServer()).post('/processing/run').expect(200)).body;
  runIds.push(body.runId);
  return body;
};

beforeAll(async () => {
  const builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CurrentUserService)
    .useValue({ id: userId });
  overrideModels(builder, { default: model });
  app = (await overrideEmbeddingModels(builder, { default: embedder }).compile()).createNestApplication();
  await app.init();
  prisma = app.get(PrismaService);
  await prisma.user.create({ data: { id: userId } });
});

afterEach(() => {
  answer = () => 'Fine, thanks.';
});

afterAll(async () => {
  const conversations = await prisma.conversation.findMany({ where: { userId }, select: { id: true } });
  await prisma.llmCall.deleteMany({
    where: { OR: [{ conversationId: { in: conversations.map((c) => c.id) } }, { runId: { in: runIds } }] },
  });
  await prisma.processingRun.deleteMany({ where: { id: { in: runIds } } });
  await prisma.memory.deleteMany({ where: { userId } });
  await prisma.conversation.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await app.close();
});

describe('chat traces', () => {
  it('links the streamed reply and the retrieval embedding to the assistant message', async () => {
    const id = await newConversation();
    await request(app.getHttpServer()).post(`/conversations/${id}/messages`).send({ content: 'How are you?' }).expect(200);
    const reply = await assistantRow(id);

    const calls = await callsWhere({ messageId: reply.id }, 2);
    expect(calls.map((c) => [c.label, c.kind, c.outcome, c.conversationId, c.runId])).toEqual(
      expect.arrayContaining([
        ['query-embedding', 'EMBED', 'OK', id, null],
        ['chat', 'GENERATE', 'OK', id, null],
      ]),
    );
    const chat = calls.find((c) => c.label === 'chat')!;
    expect([chat.stream, chat.attempt, chat.finishReason]).toEqual([true, 1, 'stop']);
  });

  it('stores the tokens the provider reports, including prompt-cache hits', async () => {
    const id = await newConversation();
    answer = () => ({ text: 'Cached.', usage: { inputTokens: 1200, cachedInputTokens: 1024, outputTokens: 30, reasoningTokens: 20 } });
    await request(app.getHttpServer()).post(`/conversations/${id}/messages`).send({ content: 'Again?' }).expect(200);
    const reply = await assistantRow(id);

    const [chat] = await callsWhere({ messageId: reply.id, label: 'chat' }, 1);
    expect([chat!.inputTokens, chat!.cachedInputTokens, chat!.outputTokens, chat!.reasoningTokens]).toEqual([1200, 1024, 30, 20]);
  });

  it('records a model call that failed after its retries, with the error class only', async () => {
    const id = await newConversation();
    answer = () => providerError(401); // not retried
    await request(app.getHttpServer()).post(`/conversations/${id}/messages`).send({ content: 'Hi' }).expect(502);
    const reply = await assistantRow(id);

    const [failed] = await callsWhere({ messageId: reply.id, outcome: 'FAILED' }, 1);
    expect([failed!.label, failed!.errorClass, failed!.model, failed!.durationMs]).toEqual(['chat', 'AiModelError(401)', null, null]);
  });
});

describe('batch traces', () => {
  // A run processes every pending conversation of the user: settle the chat tests' ones first.
  beforeEach(async () => {
    await prisma.$executeRaw`UPDATE "Conversation" SET "processedUpTo" = "lastSeq" WHERE "userId" = ${userId}`;
  });

  it('stores the run with its report and links each call to the run and its conversation', async () => {
    const id = await prisma.conversation.create({
      data: { userId, lastSeq: 1, messages: { create: { seq: 1, role: 'USER', content: 'I work at Globex.' } } },
    });
    answer = (call) =>
      isExtraction(call)
        ? { object: { memories: [{ sources: ['m1'], content: 'The user works at Globex.', type: 'semantic', importance: 4 }], preferences: [] } }
        : 'You talked about your job.';

    const report = await runBatch();

    const run = await prisma.processingRun.findUniqueOrThrow({ where: { id: report.runId } });
    expect([run.trigger, run.status, run.finishedAt !== null, run.errorClass]).toEqual(['MANUAL', 'DONE', true, null]);
    expect(run.report).toEqual(report);
    const calls = await callsWhere({ runId: report.runId }, 3);
    expect(calls.map((c) => [c.label, c.conversationId])).toEqual(
      expect.arrayContaining([
        ['extraction', id.id],
        ['summary', id.id],
        ['embedding', id.id], // the conflict check embeds the candidate inside the conversation
      ]),
    );
  });

  it('records which step failed, and the failed conversation carries the error class in the report', async () => {
    const { id } = await prisma.conversation.create({
      data: { userId, lastSeq: 1, messages: { create: { seq: 1, role: 'USER', content: 'I like tea.' } } },
    });
    answer = (call) => (isExtraction(call) ? providerError(400) : 'unused');

    const report = await runBatch();

    expect(report.conversations).toEqual([{ conversationId: id, status: 'failed', errorClass: 'AiModelError(400)' }]);
    const [failed] = await callsWhere({ runId: report.runId, outcome: 'FAILED' }, 1);
    expect([failed!.label, failed!.conversationId, failed!.errorClass]).toEqual(['extraction', id, 'AiModelError(400)']);
  });
});

describe('ProcessingRun startup recovery', () => {
  it('marks runs left RUNNING by a crash as FAILED on boot, but not a run started after the boot', async () => {
    const crashed = await prisma.processingRun.create({ data: { trigger: 'SCHEDULED', startedAt: new Date(Date.now() - 60_000) } });
    // Stands in for BullMQ re-running the stalled job while the app boots: started after the boot instant.
    const live = await prisma.processingRun.create({ data: { trigger: 'SCHEDULED', startedAt: new Date(Date.now() + 60_000) } });
    runIds.push(crashed.id, live.id);

    const restarted = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    await restarted.init();
    await restarted.close();

    const after = await prisma.processingRun.findMany({ where: { id: { in: [crashed.id, live.id] } }, orderBy: { startedAt: 'asc' } });
    expect(after.map((r) => [r.status, r.errorClass, r.finishedAt !== null])).toEqual([
      ['FAILED', 'Interrupted', true],
      ['RUNNING', null, false],
    ]);
  });
});
