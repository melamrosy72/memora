import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CurrentUserService } from '../src/user/current-user.service.js';

// GET /memories/:id, DELETE /memories/:id, POST /memories/:id/restore (03-architecture §2.2, ADR-003).
// Own user, rows seeded directly: no model is called here.
let app: INestApplication<App>;
let prisma: PrismaService;
const userId = crypto.randomUUID();
let otherUserId: string;
let conversationId: string;
let messageId: string;

const http = () => request(app.getHttpServer());
const memory = (content: string, data: Partial<Prisma.MemoryUncheckedCreateInput> = {}) =>
  prisma.memory.create({ data: { userId, type: 'SEMANTIC', content, importance: 3, ...data } });
const row = (id: string) => prisma.memory.findUnique({ where: { id } });
const state = async (id: string) => {
  const m = await row(id);
  return m && [m.status, m.supersededById];
};
// Old → New: the old one is SUPERSEDED and points at its successor (successor created first: CHECK).
const supersede = (old: string, by: string, data: Partial<Prisma.MemoryUncheckedCreateInput> = {}) =>
  memory(old, { status: 'SUPERSEDED', supersededById: by, ...data });

beforeAll(async () => {
  const builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CurrentUserService)
    .useValue({ id: userId });
  app = (await builder.compile()).createNestApplication();
  await app.init();
  prisma = app.get(PrismaService);
  await prisma.user.create({ data: { id: userId } });
  otherUserId = (await prisma.user.create({ data: {} })).id;
  const conversation = await prisma.conversation.create({
    data: { userId, lastSeq: 1, messages: { create: { seq: 1, role: 'USER', status: 'COMPLETED', content: 'I just joined Globex.' } } },
    include: { messages: true },
  });
  conversationId = conversation.id;
  messageId = conversation.messages[0]!.id;
});

afterEach(async () => {
  await prisma.memory.deleteMany({ where: { userId: { in: [userId, otherUserId] } } });
});

afterAll(async () => {
  await prisma.conversation.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
  await app.close();
});

describe('GET /memories/:id', () => {
  it('returns the memory, its supersede links and its source messages', async () => {
    const globex = await memory('The user works at Globex.', { sources: { create: { messageId } } });
    const acme = await supersede('The user works at Acme.', globex.id);

    const { body } = await http().get(`/memories/${globex.id}`).expect(200);
    expect(body).toMatchObject({ id: globex.id, content: 'The user works at Globex.', status: 'ACTIVE', supersededById: null });
    expect(body.supersedesIds).toEqual([acme.id]);
    expect(body.sources).toEqual([
      { id: messageId, conversationId, seq: 1, role: 'USER', content: 'I just joined Globex.', createdAt: expect.any(String) },
    ]);
    expect(body).not.toHaveProperty('userId');
    expect(body).not.toHaveProperty('embedding');
  });

  it("404 for an unknown id or another user's memory; 400 for a malformed id", async () => {
    const foreign = await memory("Another user's fact.", { userId: otherUserId });
    await http().get(`/memories/${crypto.randomUUID()}`).expect(404);
    await http().get(`/memories/${foreign.id}`).expect(404);
    await http().get('/memories/not-a-uuid').expect(400);
  });
});

describe('DELETE /memories/:id (hard delete)', () => {
  it('deletes the row and its source links, keeps the message; what it superseded stays superseded, pointer null', async () => {
    const globex = await memory('The user works at Globex.', { sources: { create: { messageId } } });
    const acme = await supersede('The user works at Acme.', globex.id);

    await http().delete(`/memories/${globex.id}`).expect(204);

    expect(await row(globex.id)).toBeNull();
    expect(await prisma.memorySource.count({ where: { memoryId: globex.id } })).toBe(0);
    expect(await prisma.message.count({ where: { id: messageId } })).toBe(1);
    expect(await state(acme.id)).toEqual(['SUPERSEDED', null]); // not reactivated
    await http().delete(`/memories/${globex.id}`).expect(404);
  });

  it("never deletes another user's memory", async () => {
    const foreign = await memory("Another user's fact.", { userId: otherUserId });
    await http().delete(`/memories/${foreign.id}`).expect(404);
    expect(await row(foreign.id)).not.toBeNull();
  });
});

describe('POST /memories/:id/restore (swap)', () => {
  it('undoes a wrong UPDATE: the old fact is active again, the one that replaced it is superseded by it', async () => {
    const globex = await memory('The user works at Globex.');
    const acme = await supersede('The user works at Acme.', globex.id);

    const { body } = await http().post(`/memories/${acme.id}/restore`).expect(200);

    expect(body).toMatchObject({ id: acme.id, status: 'ACTIVE', supersededById: null, supersedesIds: [globex.id] });
    expect(await state(globex.id)).toEqual(['SUPERSEDED', acme.id]);
  });

  it('follows a chain to the memory that is active now (Acme → Globex → Initech)', async () => {
    const initech = await memory('The user works at Initech.');
    const globex = await supersede('The user works at Globex.', initech.id);
    const acme = await supersede('The user works at Acme.', globex.id);

    await http().post(`/memories/${acme.id}/restore`).expect(200);

    expect(await state(acme.id)).toEqual(['ACTIVE', null]);
    expect(await state(initech.id)).toEqual(['SUPERSEDED', acme.id]);
    expect(await state(globex.id)).toEqual(['SUPERSEDED', initech.id]); // untouched
    expect(await prisma.memory.count({ where: { userId, status: 'ACTIVE' } })).toBe(1);
  });

  it('reactivates alone when the memory that replaced it was deleted', async () => {
    const acme = await memory('The user works at Acme.', { status: 'SUPERSEDED' }); // pointer already null

    await http().post(`/memories/${acme.id}/restore`).expect(200);
    expect(await state(acme.id)).toEqual(['ACTIVE', null]);
  });

  it('a preference swaps with the active value of its key (one active per key)', async () => {
    const pref = (value: 'en' | 'ar', extra: Partial<Prisma.MemoryUncheckedCreateInput> = {}) =>
      memory(`The user wants answers in ${value}.`, { type: 'PROCEDURAL', prefKey: 'language', prefValue: value, ...extra });
    const ar = await pref('ar');
    const en = await pref('en', { status: 'SUPERSEDED', supersededById: ar.id });

    await http().post(`/memories/${en.id}/restore`).expect(200);

    expect(await state(en.id)).toEqual(['ACTIVE', null]);
    expect(await state(ar.id)).toEqual(['SUPERSEDED', en.id]);
  });

  it('409 for a memory that is already active; 404 for an unknown one', async () => {
    const active = await memory('The user works at Globex.');
    await http().post(`/memories/${active.id}/restore`).expect(409);
    await http().post(`/memories/${crypto.randomUUID()}/restore`).expect(404);
    expect(await state(active.id)).toEqual(['ACTIVE', null]);
  });
});
