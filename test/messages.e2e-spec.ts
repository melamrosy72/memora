import { INestApplication, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { MessagesService } from '../src/conversations/messages.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CurrentUserService } from '../src/user/current-user.service.js';

// Real app against the dev DB (docker compose up -d --wait).
let app: INestApplication<App>;
let prisma: PrismaService;
let messages: MessagesService;
let otherUserId: string;
const created: string[] = [];

const newConversation = async () => {
  const { id } = await prisma.conversation.create({ data: { userId: app.get(CurrentUserService).id } });
  created.push(id);
  return id;
};
const user = (content: string) => ({ role: 'USER' as const, content });

beforeAll(async () => {
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  await app.init();
  prisma = app.get(PrismaService);
  messages = app.get(MessagesService);
  otherUserId = (await prisma.user.create({ data: {} })).id;
});

afterAll(async () => {
  await prisma.conversation.deleteMany({ where: { id: { in: created } } });
  await prisma.conversation.deleteMany({ where: { userId: otherUserId } });
  await prisma.user.delete({ where: { id: otherUserId } });
  await app.close();
});

describe('MessagesService.append', () => {
  it('gives a batch consecutive seqs (user message + STREAMING placeholder)', async () => {
    const id = await newConversation();
    await messages.append(id, [user('hi')]);
    const batch = await messages.append(id, [
      user('how are you?'),
      { role: 'ASSISTANT', content: '', status: 'STREAMING' },
    ]);
    expect(batch.map((m) => [m.seq, m.role, m.status])).toEqual([
      [2, 'USER', 'COMPLETED'],
      [3, 'ASSISTANT', 'STREAMING'],
    ]);
  });

  // The 05-data-model §3 guarantee. A `SELECT max(seq)+1` allocator fails this:
  // racing transactions read the same max, and the losers hit the unique index.
  it('allocates seq 1..20 to 20 concurrent appends, none lost', async () => {
    const id = await newConversation();
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) => messages.append(id, [user(`msg ${i}`)])),
    );

    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    const rows = await prisma.message.findMany({ where: { conversationId: id }, orderBy: { seq: 'asc' } });
    expect(rows.map((m) => m.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(new Set(rows.map((m) => m.content)).size).toBe(20); // each send stored exactly once
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id } })).lastSeq).toBe(20);
  });

  it('bumps updatedAt so the conversation list reflects activity', async () => {
    const id = await newConversation();
    const before = (await prisma.conversation.findUniqueOrThrow({ where: { id } })).updatedAt;
    await messages.append(id, [user('hi')]);
    const after = (await prisma.conversation.findUniqueOrThrow({ where: { id } })).updatedAt;
    expect(after.getTime()).toBeGreaterThan(before.getTime());
  });

  it("refuses another user's conversation and leaves it untouched", async () => {
    const { id } = await prisma.conversation.create({ data: { userId: otherUserId } });
    await expect(messages.append(id, [user('hi')])).rejects.toThrow(NotFoundException);
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id } })).lastSeq).toBe(0);
  });
});

describe('GET /conversations/:id/messages', () => {
  it('returns messages ordered by seq', async () => {
    const id = await newConversation();
    await messages.append(id, [user('first'), user('second')]);
    const res = await request(app.getHttpServer()).get(`/conversations/${id}/messages`).expect(200);
    expect(res.body.map((m: { seq: number; content: string }) => [m.seq, m.content])).toEqual([
      [1, 'first'],
      [2, 'second'],
    ]);
  });

  it("returns 404 for another user's conversation", async () => {
    const { id } = await prisma.conversation.create({ data: { userId: otherUserId } });
    await request(app.getHttpServer()).get(`/conversations/${id}/messages`).expect(404);
  });
});
