import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  FakeEmbeddingModel,
  FakeModel,
  overrideEmbeddingModels,
  overrideModels,
  providerError,
  type FakeAnswer,
  type FakeEmbeddingAnswer,
  type FakeEmbeddingModelCall,
  type FakeModelCall,
} from '@nestjs/ai/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import type { MessageStatus } from '../src/generated/prisma/enums.js';
import { CONFLICT_INSTRUCTIONS, type ConflictOutput } from '../src/memory/conflict.js';
import { EXTRACTION_INSTRUCTIONS, type ExtractionOutput } from '../src/memory/extraction.js';
import { EXTRACTION_INPUT_BUDGET, ProcessingService, type ConversationReport } from '../src/memory/processing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CurrentUserService } from '../src/user/current-user.service.js';

// Real app + dev DB, fake model. Runs as its own user: a run processes every pending conversation of
// the current user, so dev chats or other test files must not be in scope.
let app: INestApplication<App>;
let prisma: PrismaService;
let userId: string;
let answer: (call: FakeModelCall) => FakeAnswer;
const model = new FakeModel((call) => answer(call));
// bge-m3's size (1024). Value i of each vector = i + 1.
const vectors = (call: FakeEmbeddingModelCall) => ({
  embeddings: call.values.map(() => Array.from({ length: 1024 }, (_, i) => i + 1)),
});
let embed: (call: FakeEmbeddingModelCall) => FakeEmbeddingAnswer = vectors;
const embedder = new FakeEmbeddingModel((call) => embed(call));

type Row = [role: 'USER' | 'ASSISTANT', content: string, status?: MessageStatus];
const rows = (rs: Row[], from: number) =>
  rs.map(([role, content, status = 'COMPLETED'], i) => ({ seq: from + i, role, content, status }));
const seed = async (...rs: Row[]) =>
  (await prisma.conversation.create({ data: { userId, lastSeq: rs.length, messages: { create: rows(rs, 1) } } })).id;
const addMessages = async (id: string, ...rs: Row[]) => {
  const { lastSeq } = await prisma.conversation.findUniqueOrThrow({ where: { id } });
  await prisma.conversation.update({
    where: { id },
    data: { lastSeq: lastSeq + rs.length, messages: { create: rows(rs, lastSeq + 1) } },
  });
};
const conversation = (id: string) => prisma.conversation.findUniqueOrThrow({ where: { id } });
const memories = () => prisma.memory.findMany({ where: { userId }, include: { sources: true } });
const run = async (): Promise<ConversationReport[]> =>
  (await request(app.getHttpServer()).post('/processing/run').expect(200)).body.conversations;

const extraction = (o: Partial<ExtractionOutput>) => ({ memories: [], preferences: [], ...o });
const isExtraction = (call: FakeModelCall) => call.instructions === EXTRACTION_INSTRUCTIONS;
const isConflict = (call: FakeModelCall) => call.instructions === CONFLICT_INSTRUCTIONS;
// Extraction answers `output`, the conflict check `conflict` (default: no decisions = add all), the summary text.
const answers =
  (output: object, summary = 'You talked about your job.', conflict: ConflictOutput = { decisions: [] }) =>
  (call: FakeModelCall) =>
    isExtraction(call) ? { object: output } : isConflict(call) ? { object: conflict } : summary;
const fact = (content: string, sources = ['m1']) => ({ sources, content, type: 'semantic' as const, importance: 4 });
const noRejects = { unknownRef: 0, assistantRef: 0, badContent: 0, duplicateKey: 0, suspect: 0 };

beforeAll(async () => {
  userId = crypto.randomUUID();
  const builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CurrentUserService)
    .useValue({ id: userId });
  overrideModels(builder, { default: model });
  app = (await overrideEmbeddingModels(builder, { default: embedder }).compile()).createNestApplication();
  await app.init();
  prisma = app.get(PrismaService);
  await prisma.user.create({ data: { id: userId } });
});

afterEach(async () => {
  embed = vectors;
  await prisma.memory.deleteMany({ where: { userId } });
  await prisma.conversation.deleteMany({ where: { userId } });
});

afterAll(async () => {
  await prisma.user.delete({ where: { id: userId } });
  await app.close();
});

describe('POST /processing/run', () => {
  it('stores validated memories with sources, the summary and the watermark in one go', async () => {
    const id = await seed(['USER', 'I just joined Globex. Reply in Arabic from now on.'], ['ASSISTANT', 'Congrats!']);
    const before = await conversation(id);
    answer = answers(
      extraction({
        memories: [fact('The user works at Globex.'), fact('The user is a genius.', ['m2'])],
        preferences: [{ sources: ['m1'], key: 'language', value: 'ar' }],
      }),
    );

    expect(await run()).toEqual([
      {
        conversationId: id,
        status: 'processed',
        range: { from: 0, to: 2 },
        memories: 2,
        rejected: { ...noRejects, assistantRef: 1 }, // the fact cited the assistant's message
      },
    ]);

    const after = await conversation(id);
    expect([after.processedUpTo, after.summary]).toEqual([2, 'You talked about your job.']);
    expect(after.summaryUpdatedAt).not.toBeNull();
    expect(after.updatedAt).toEqual(before.updatedAt); // processing does not reorder the list

    const userMessage = await prisma.message.findFirstOrThrow({ where: { conversationId: id, seq: 1 } });
    const stored = (await memories()).map((m) => [m.type, m.content, m.prefValue, m.sources.map((s) => s.messageId)]);
    expect(stored).toEqual(
      expect.arrayContaining([
        ['SEMANTIC', 'The user works at Globex.', null, [userMessage.id]],
        ['PROCEDURAL', 'The user wants answers in Arabic.', 'ar', [userMessage.id]],
      ]),
    );
    expect(stored).toHaveLength(2);
  });

  it('does nothing, and calls no model, when nothing is new', async () => {
    await seed(['USER', 'I live in Lisbon.']);
    answer = answers(extraction({ memories: [fact('The user lives in Lisbon.')] }));
    await run();
    const calls = model.calls.length;

    expect(await run()).toEqual([]);
    expect(model.calls.length).toBe(calls);
    expect(await memories()).toHaveLength(1);
  });

  it('crash before commit: stores nothing, and the retry stores the memories exactly once', async () => {
    const id = await seed(['USER', 'I live in Lisbon.']);
    const output = extraction({ memories: [fact('The user lives in Lisbon.')] });
    answer = (call) => (isExtraction(call) ? { object: output } : providerError(400)); // summary fails

    expect(await run()).toEqual([{ conversationId: id, status: 'failed', errorClass: 'AiModelError(400)' }]);
    expect(await memories()).toEqual([]);
    expect((await conversation(id)).processedUpTo).toBe(0);

    answer = answers(output);
    expect((await run())[0]!.status).toBe('processed');
    expect(await run()).toEqual([]);
    expect(await memories()).toHaveLength(1);
  });

  it('two concurrent runs commit a range once', async () => {
    await seed(['USER', 'I live in Lisbon.']);
    const respond = answers(extraction({ memories: [fact('The user lives in Lisbon.')] }));
    answer = (call) => {
      const a = respond(call);
      return typeof a === 'string' ? { text: a, delay: 30 } : { ...a, delay: 30 }; // both runs read W before either commits
    };
    const processing = app.get(ProcessingService);

    const reports = (await Promise.all([processing.run(), processing.run()])).flatMap((r) => r.conversations);

    expect(reports.map((r) => r.status).sort()).toEqual(['concurrent', 'processed']);
    expect(await memories()).toHaveLength(1);
  });

  it('a rate limit stops the run: later conversations are not called', async () => {
    const a = await seed(['USER', 'conversation A']);
    const b = await seed(['USER', 'conversation B']);
    answer = () => providerError(429, { retryAfter: 3600 }); // past maxDelay: the daily cap
    const calls = model.calls.length;

    expect(await run()).toEqual([
      { conversationId: a, status: 'failed', errorClass: 'AiModelError(429)' },
      { conversationId: b, status: 'notRun' },
    ]);
    expect(model.calls.length - calls).toBe(1);
  });

  it('any other failure stays local: the run moves on', async () => {
    const a = await seed(['USER', 'conversation A']);
    const b = await seed(['USER', 'conversation B']);
    const ok = answers(extraction({}));
    answer = (call) => (call.lastUserMessage?.includes('conversation A') ? providerError(400) : ok(call));

    expect((await run()).map((r) => [r.conversationId, r.status])).toEqual([
      [a, 'failed'],
      [b, 'processed'],
    ]);
  });

  it('stops before a STREAMING reply, waits on it, then advances past it without model calls', async () => {
    const id = await seed(['USER', 'I use Neovim.'], ['ASSISTANT', '', 'STREAMING']);
    answer = answers(extraction({ memories: [fact('The user uses Neovim.')] }));

    expect((await run())[0]!.range).toEqual({ from: 0, to: 1 });
    expect(await run()).toEqual([{ conversationId: id, status: 'waiting' }]);

    await prisma.message.updateMany({ where: { conversationId: id, seq: 2 }, data: { status: 'COMPLETED', content: 'Nice.' } });
    const calls = model.calls.length;
    expect(await run()).toEqual([{ conversationId: id, status: 'processed', range: { from: 1, to: 2 }, memories: 0 }]);
    expect(model.calls.length).toBe(calls); // an assistant reply alone cannot be evidence
  });

  it('a backlog over the budget is split: each run takes the oldest messages that fit', async () => {
    const big = 'x'.repeat(EXTRACTION_INPUT_BUDGET * 3 * 0.6); // estimate (bytes / 3) = 60% of the budget
    const id = await seed(['USER', big], ['USER', big]);
    answer = answers(extraction({}));

    expect((await run())[0]!.range).toEqual({ from: 0, to: 1 });
    expect((await run())[0]!.range).toEqual({ from: 1, to: 2 });
    expect((await conversation(id)).processedUpTo).toBe(2);
  });

  it('a new value for a preference supersedes the old one; the same value changes nothing', async () => {
    const id = await seed(['USER', 'Reply in English from now on.']);
    const pref = (value: string) => answers(extraction({ preferences: [{ sources: ['m1'], key: 'language', value }] }));
    const prefs = () => prisma.memory.findMany({ where: { userId, type: 'PROCEDURAL' } });

    answer = pref('en');
    await run();
    await addMessages(id, ['USER', 'Actually, reply in Arabic from now on.']);
    answer = pref('ar');
    await run();

    const byValue = Object.fromEntries((await prefs()).map((m) => [m.prefValue, m]));
    expect([byValue.en!.status, byValue.ar!.status]).toEqual(['SUPERSEDED', 'ACTIVE']);
    expect(byValue.en!.supersededById).toBe(byValue.ar!.id);

    await addMessages(id, ['USER', 'Arabic, as I said.']);
    await run();
    expect(await prefs()).toHaveLength(2);
  });
});

describe('processing queue', () => {
  it('runs overlapping triggers one after the other, so a conversation is processed once', async () => {
    const id = await seed(['USER', 'I just joined Globex.']);
    answer = answers(extraction({ memories: [fact('The user works at Globex.')] }));
    const extractions = model.calls.filter(isExtraction).length;

    const [a, b] = await Promise.all([run(), run()]);

    // The second job starts after the first committed, so nothing is pending any more.
    expect([...a, ...b].map((r) => [r.conversationId, r.status])).toEqual([[id, 'processed']]);
    expect(model.calls.filter(isExtraction).length - extractions).toBe(1);
    expect(await memories()).toHaveLength(1);
  });
});

describe('embedding pass', () => {
  const stored = () =>
    prisma.$queryRaw<{ type: string; dims: number | null; norm: number | null }[]>`
      SELECT type::text, vector_dims(embedding) AS dims, vector_norm(embedding) AS norm
      FROM "Memory" WHERE "userId" = ${userId} ORDER BY 1`; // type as text: alphabetical
  const runFull = async () => (await request(app.getHttpServer()).post('/processing/run').expect(200)).body;

  it('embeds new semantic and episodic memories after the commit; procedural gets no vector', async () => {
    await seed(['USER', 'I moved to Riyadh last week. Keep answers short.']);
    answer = answers(
      extraction({
        memories: [fact('The user lives in Riyadh.'), { ...fact('The user moved to Riyadh in December 2026.'), type: 'episodic' }],
        preferences: [{ sources: ['m1'], key: 'responseLength', value: 'concise' }],
      }),
    );
    const calls = embedder.calls.length;

    expect((await runFull()).embedded).toBe(2);
    expect(embedder.calls.length - calls).toBe(1); // one request for the batch
    expect(embedder.lastCall?.values.sort()).toEqual([
      'The user lives in Riyadh.',
      'The user moved to Riyadh in December 2026.',
    ]);
    const rows = await stored();
    expect(rows.map((r) => [r.type, r.dims])).toEqual([
      ['EPISODIC', 1024],
      ['PROCEDURAL', null],
      ['SEMANTIC', 1024],
    ]);
    expect(rows[0]!.norm).toBeCloseTo(1, 5);
  });

  it('an embedding outage keeps the memories; the next run embeds them without extracting again', async () => {
    await seed(['USER', 'I just joined Globex.']);
    answer = answers(extraction({ memories: [fact('The user works at Globex.')] }));
    embed = () => providerError(504);

    const first = await runFull();
    expect(first.conversations.map((r: ConversationReport) => r.status)).toEqual(['processed']);
    expect(first.embedded).toBe(0);
    expect((await stored()).map((r) => r.dims)).toEqual([null]);

    embed = vectors;
    const extractions = model.calls.filter(isExtraction).length;
    expect(await runFull()).toEqual({ runId: expect.any(String), conversations: [], embedded: 1 });
    expect(model.calls.filter(isExtraction).length).toBe(extractions);
    expect((await stored()).map((r) => r.dims)).toEqual([1024]);
  });
});

describe('conflict check (B + gate)', () => {
  const active = async () =>
    (await prisma.memory.findMany({ where: { userId, status: 'ACTIVE' }, orderBy: { createdAt: 'asc' } })).map((m) => m.content);
  const byContent = async (content: string) => prisma.memory.findFirstOrThrow({ where: { userId, content } });
  const conflictCalls = () => model.calls.filter(isConflict);
  // Conversation A stores "works at Acme"; then conversation B's extraction says `content`.
  const acmeThen = async (content: string, conflict: ConflictOutput) => {
    await seed(['USER', 'I work at Acme.']);
    answer = answers(extraction({ memories: [fact('The user works at Acme.')] }));
    await run();
    const b = await seed(['USER', 'Some news about my job.']);
    answer = answers(extraction({ memories: [fact(content)] }), 'News.', conflict);
    return { b, report: (await run())[0]! };
  };

  it('UPDATE: the new fact supersedes the old one, with a vector, in one commit', async () => {
    const calls = conflictCalls().length;
    const { report } = await acmeThen('The user works at Globex.', { decisions: [{ candidate: 'n1', action: 'update', target: 'e1' }] });

    expect(report.conflicts).toEqual({ checked: 1, superseded: 1, unchanged: 0, invalid: 0 });
    expect(await active()).toEqual(['The user works at Globex.']);
    const [acme, globex] = [await byContent('The user works at Acme.'), await byContent('The user works at Globex.')];
    expect([acme.status, acme.supersededById]).toEqual(['SUPERSEDED', globex.id]);
    const [{ dims }] = await prisma.$queryRaw<{ dims: number }[]>`SELECT vector_dims(embedding) AS dims FROM "Memory" WHERE id = ${globex.id}`;
    expect(dims).toBe(1024); // stored at commit, not left to the pass

    // What the model saw: refs and text, never ids.
    expect(conflictCalls().length - calls).toBe(1);
    const prompt = JSON.parse(conflictCalls().at(-1)!.lastUserMessage!);
    expect(prompt.candidates[0]).toMatchObject({ ref: 'n1', content: 'The user works at Globex.', existing: [{ ref: 'e1', content: 'The user works at Acme.' }] });
    expect(conflictCalls().at(-1)!.lastUserMessage).not.toContain(acme.id);
  });

  it('NOOP: a restatement stores nothing new', async () => {
    const { report } = await acmeThen('The user is employed by Acme.', { decisions: [{ candidate: 'n1', action: 'noop', target: 'e1' }] });

    expect(report).toMatchObject({ memories: 0, conflicts: { checked: 1, superseded: 0, unchanged: 1, invalid: 0 } });
    expect(await active()).toEqual(['The user works at Acme.']);
  });

  it('an invalid decision falls back to ADD (a duplicate is recoverable, a lost fact is not)', async () => {
    const { report } = await acmeThen('The user works at Globex.', { decisions: [{ candidate: 'n1', action: 'update', target: 'e9' }] });

    expect(report.conflicts).toEqual({ checked: 1, superseded: 0, unchanged: 0, invalid: 1 });
    expect((await active()).sort()).toEqual(['The user works at Acme.', 'The user works at Globex.']);
  });

  it('gate: nothing similar stored → no LLM call, plain add', async () => {
    // Job facts point along axis 0, everything else along axis 1: similarity 0.
    const dir = (i: number) => Array.from({ length: 1024 }, (_, j) => (j === i ? 1 : 0));
    embed = (call) => ({ embeddings: call.values.map((v) => dir(/Acme|Globex/.test(v) ? 0 : 1)) });
    const calls = conflictCalls().length;

    await seed(['USER', 'I work at Acme.']);
    answer = answers(extraction({ memories: [fact('The user works at Acme.')] }));
    await run();
    await seed(['USER', 'I adopted a dog.']);
    answer = answers(extraction({ memories: [fact('The user adopted a dog.')] }));
    const [report] = await run();

    expect(conflictCalls().length).toBe(calls);
    expect(report!.conflicts).toBeUndefined();
    expect(await active()).toEqual(['The user works at Acme.', 'The user adopted a dog.']);
  });

  it('a failed conflict call fails the conversation: nothing stored, retried next run', async () => {
    await seed(['USER', 'I work at Acme.']);
    answer = answers(extraction({ memories: [fact('The user works at Acme.')] }));
    await run();
    const b = await seed(['USER', 'I joined Globex.']);
    const ok = answers(extraction({ memories: [fact('The user works at Globex.')] }), 'News.', {
      decisions: [{ candidate: 'n1', action: 'update', target: 'e1' }],
    });
    answer = (call) => (isConflict(call) ? providerError(400) : ok(call));

    expect(await run()).toEqual([{ conversationId: b, status: 'failed', errorClass: 'AiModelError(400)' }]);
    expect(await active()).toEqual(['The user works at Acme.']);
    expect((await conversation(b)).processedUpTo).toBe(0);

    answer = ok;
    expect((await run())[0]!.conflicts?.superseded).toBe(1);
    expect(await active()).toEqual(['The user works at Globex.']);
  });

  it('more than 6 gated candidates are split over several calls; decisions map back in order', async () => {
    await seed(['USER', 'I work at Acme.']);
    answer = answers(extraction({ memories: [fact('The user works at Acme.')] }));
    await run();
    const calls = conflictCalls().length;
    await seed(['USER', 'Lots of news.']);
    const seven = Array.from({ length: 7 }, (_, i) => fact(`The user works at company ${i + 1}.`));
    const ok = answers(extraction({ memories: seven }), 'News.');
    // Each call: n1 is a noop; the rest are adds. So the 1st and the 7th candidate are noops.
    answer = (call) => (isConflict(call) ? { object: { decisions: [{ candidate: 'n1', action: 'noop', target: 'e1' }] } } : ok(call));

    const [report] = await run();
    expect(conflictCalls().length - calls).toBe(2);
    expect(conflictCalls().slice(-2).map((c) => JSON.parse(c.lastUserMessage!).candidates.length)).toEqual([6, 1]);
    expect(report!.conflicts).toEqual({ checked: 7, superseded: 0, unchanged: 2, invalid: 0 });
    const stored = (await active()).filter((c) => c.includes('company'));
    expect(stored.sort()).toEqual([2, 3, 4, 5, 6].map((i) => `The user works at company ${i}.`));
  });

  it('an embedding outage skips the check: the fact is added, no LLM call', async () => {
    await seed(['USER', 'I work at Acme.']);
    answer = answers(extraction({ memories: [fact('The user works at Acme.')] }));
    await run();
    embed = () => providerError(504);
    const calls = conflictCalls().length;
    await seed(['USER', 'I joined Globex.']);
    answer = answers(extraction({ memories: [fact('The user works at Globex.')] }));

    expect((await run())[0]).toMatchObject({ status: 'processed', memories: 1 });
    expect(conflictCalls().length).toBe(calls);
    expect(await active()).toHaveLength(2);
  });
});

describe('GET /memories', () => {
  const list = async (query: object = {}) =>
    (await request(app.getHttpServer()).get('/memories').query(query).expect(200)).body as {
      type: string;
      content: string;
      status: string;
      sourceMessageIds: string[];
    }[];

  it('lists what a run stored, with source messages, filtered by type and status', async () => {
    const id = await seed(['USER', 'I just joined Globex. Reply in Arabic from now on.'], ['ASSISTANT', 'Congrats!']);
    answer = answers(
      extraction({
        memories: [fact('The user works at Globex.')],
        preferences: [{ sources: ['m1'], key: 'language', value: 'ar' }],
      }),
    );
    await run();
    const [m1] = await prisma.message.findMany({ where: { conversationId: id, seq: 1 } });

    const all = await list();
    expect(all).toHaveLength(2);
    expect(all.every((m) => m.sourceMessageIds.length === 1 && m.sourceMessageIds[0] === m1.id)).toBe(true);
    expect(all[0]).not.toHaveProperty('userId');

    expect((await list({ type: 'SEMANTIC' })).map((m) => m.content)).toEqual(['The user works at Globex.']);
    expect(await list({ status: 'SUPERSEDED' })).toEqual([]);
  });

  it("hides another user's memories and rejects unknown filter values", async () => {
    const other = await prisma.user.create({ data: {} });
    await prisma.memory.create({ data: { userId: other.id, type: 'SEMANTIC', content: 'Not yours.', importance: 3 } });
    try {
      expect(await list()).toEqual([]);
      await request(app.getHttpServer()).get('/memories').query({ type: 'semantic' }).expect(400);
    } finally {
      await prisma.memory.deleteMany({ where: { userId: other.id } });
      await prisma.user.delete({ where: { id: other.id } });
    }
  });
});
