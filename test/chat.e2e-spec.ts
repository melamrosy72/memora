import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FakeModel, overrideModels, providerError } from '@nestjs/ai/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CurrentUserService } from '../src/user/current-user.service.js';

// Real app + dev DB, fake model: no network, no free-tier requests spent.
let app: INestApplication<App>;
let prisma: PrismaService;
let model: FakeModel;
const created: string[] = [];

const newConversation = async () => {
  const { id } = await prisma.conversation.create({ data: { userId: app.get(CurrentUserService).id } });
  created.push(id);
  return id;
};
const rows = (conversationId: string) =>
  prisma.message.findMany({ where: { conversationId }, orderBy: { seq: 'asc' } });
const send = (id: string, content: string) =>
  request(app.getHttpServer()).post(`/conversations/${id}/messages`).send({ content });
// The response ends a few ms before the row is finalized (finalize runs after the pipe resolves;
// @nestjs/ai's pipe has no hook that runs before the stream closes). Wait for it, don't assume it.
const settled = (conversationId: string) =>
  vi.waitFor(async () => expect((await rows(conversationId)).some((m) => m.status === 'STREAMING')).toBe(false));

beforeAll(async () => {
  model = new FakeModel();
  const builder = overrideModels(Test.createTestingModule({ imports: [AppModule] }), { default: model });
  app = (await builder.compile()).createNestApplication();
  await app.init();
  prisma = app.get(PrismaService);
});

afterAll(async () => {
  await prisma.conversation.deleteMany({ where: { id: { in: created } } });
  await app.close();
});

describe('POST /conversations/:id/messages', () => {
  it('streams the reply as SSE and stores it COMPLETED', async () => {
    const id = await newConversation();
    model.reply('Hello from Memora.');

    const res = await send(id, 'Hi').expect(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.text).toContain('"type":"text-delta"');
    expect(model.lastCall?.lastUserMessage).toBe('Hi');
    await settled(id);

    expect((await rows(id)).map((m) => [m.seq, m.role, m.status, m.content])).toEqual([
      [1, 'USER', 'COMPLETED', 'Hi'],
      [2, 'ASSISTANT', 'COMPLETED', 'Hello from Memora.'],
    ]);
  });

  it('answers 502 and stores FAILED when the model fails before the first chunk', async () => {
    const id = await newConversation();
    model.reply(providerError(401)); // not retryable: one call

    const res = await send(id, 'Hi').expect(502);
    expect(JSON.stringify(res.body)).not.toContain('401'); // no provider detail leaks

    expect((await rows(id)).map((m) => [m.role, m.status, m.content])).toEqual([
      ['USER', 'COMPLETED', 'Hi'], // still memory evidence (lifecycle rule 1)
      ['ASSISTANT', 'FAILED', ''],
    ]);
  });

  it('keeps the partial text as FAILED when the stream breaks mid-answer', async () => {
    const id = await newConversation();
    model.reply({ text: 'Partial answer', streamError: new Error('connection reset') });

    const res = await send(id, 'Hi').expect(200); // headers were already sent
    expect(res.text).toContain('"type":"error"');
    await settled(id);

    const [, assistant] = await rows(id);
    expect([assistant!.status, assistant!.content]).toEqual(['FAILED', 'Partial answer']);
  });

  it('aborts the model call and stores INTERRUPTED with partial text when the client disconnects', async () => {
    const id = await newConversation();
    const words = Array.from({ length: 50 }, (_, i) => `word${i}`).join(' ');
    model.reply({ text: words, chunkDelay: 50 });

    // Real socket: read until the first text arrives, then hang up.
    await app.listen(0);
    const client = new AbortController();
    const res = await fetch(`${await app.getUrl()}/conversations/${id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'Hi' }),
      signal: client.signal,
    });
    const reader = res.body!.getReader();
    let seen = '';
    while (!seen.includes('text-delta')) seen += new TextDecoder().decode((await reader.read()).value);
    client.abort();

    await vi.waitFor(async () => expect((await rows(id))[1]!.status).not.toBe('STREAMING'), { timeout: 3000 });
    const [, assistant] = await rows(id);
    expect(assistant!.status).toBe('INTERRUPTED');
    expect(assistant!.content.length).toBeGreaterThan(0);
    expect(assistant!.content.length).toBeLessThan(words.length);
    expect(model.lastCall?.options.abortSignal?.aborted).toBe(true);
  });

  it('returns 404 for an unknown conversation without calling the model', async () => {
    const calls = model.calls.length;
    await send(crypto.randomUUID(), 'Hi').expect(404);
    expect(model.calls.length).toBe(calls);
  });

  it.each([{ content: '' }, { content: '   ' }, {}])('rejects %o with 400', async (body) => {
    const id = await newConversation();
    await request(app.getHttpServer()).post(`/conversations/${id}/messages`).send(body).expect(400);
    expect(await rows(id)).toEqual([]);
  });
});

describe('startup recovery', () => {
  it('marks STREAMING rows left by a crash as INTERRUPTED on boot, and leaves the rest alone', async () => {
    const id = await newConversation();
    // State after a crash mid-answer: the placeholder was never finalized.
    await prisma.conversation.update({ where: { id }, data: { lastSeq: 4 } });
    await prisma.message.createMany({
      data: [
        { conversationId: id, seq: 1, role: 'USER', status: 'COMPLETED', content: 'Hi' },
        { conversationId: id, seq: 2, role: 'ASSISTANT', status: 'COMPLETED', content: 'Hello.' },
        { conversationId: id, seq: 3, role: 'USER', status: 'COMPLETED', content: 'And now?' },
        { conversationId: id, seq: 4, role: 'ASSISTANT', status: 'STREAMING', content: '' },
      ],
    });

    // A second boot = the restart. Proves the hook is wired, not only that the query works.
    const restarted = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    await restarted.init();
    await restarted.close();

    expect((await rows(id)).map((m) => [m.seq, m.status])).toEqual([
      [1, 'COMPLETED'],
      [2, 'COMPLETED'],
      [3, 'COMPLETED'],
      [4, 'INTERRUPTED'],
    ]);
  });
});

describe('conversation history in the prompt', () => {
  // What the model received: [role, text] per message.
  const sent = () =>
    model.lastCall!.options.prompt.map((m) => [
      m.role,
      typeof m.content === 'string' ? m.content : m.content.map((p) => ('text' in p ? p.text : '')).join(''),
    ]);

  it('re-sends earlier turns, so the second call sees the first exchange', async () => {
    const id = await newConversation();
    model.reply('Nice to meet you, Omar.');
    await send(id, 'My name is Omar.').expect(200);
    await settled(id); // else the first reply may still be STREAMING, and history leaves it out
    model.reply('Your name is Omar.');
    await send(id, 'What is my name?').expect(200);

    expect(sent()).toEqual([
      ['user', 'My name is Omar.'],
      ['assistant', 'Nice to meet you, Omar.'],
      ['user', 'What is my name?'],
    ]);
  });

  it('sends every user message but only COMPLETED, non-empty assistant replies', async () => {
    const id = await newConversation();
    await prisma.conversation.update({ where: { id }, data: { lastSeq: 7 } });
    await prisma.message.createMany({
      data: [
        { conversationId: id, seq: 1, role: 'USER', content: 'u1' },
        { conversationId: id, seq: 2, role: 'ASSISTANT', status: 'COMPLETED', content: 'a1' },
        { conversationId: id, seq: 3, role: 'USER', content: 'u2' },
        { conversationId: id, seq: 4, role: 'ASSISTANT', status: 'FAILED', content: 'half an ans' },
        { conversationId: id, seq: 5, role: 'USER', content: 'u3' },
        { conversationId: id, seq: 6, role: 'ASSISTANT', status: 'INTERRUPTED', content: 'cut off' },
        { conversationId: id, seq: 7, role: 'ASSISTANT', status: 'COMPLETED', content: '' },
      ],
    });
    model.reply('ok');
    await send(id, 'u4').expect(200);

    expect(sent()).toEqual([
      ['user', 'u1'],
      ['assistant', 'a1'],
      ['user', 'u2'],
      ['user', 'u3'],
      ['user', 'u4'],
    ]);
  });
});
