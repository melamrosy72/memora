import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CurrentUserService } from '../src/user/current-user.service.js';

// Real app against the dev DB (docker compose up -d --wait).
// Runs as its own throwaway user: other test files (run in parallel) and manual use write
// conversations for the configured user, which would move rows under the pagination tests.
let app: INestApplication<App>;
let prisma: PrismaService;
let userId: string;
let otherUserId: string;

const http = () => request(app.getHttpServer());
const create = async (body?: object) => {
  const res = await http().post('/conversations').send(body).expect(201);
  return res.body as { id: string; title: string | null };
};

beforeAll(async () => {
  userId = crypto.randomUUID();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CurrentUserService)
    .useValue({ id: userId })
    .compile();
  app = moduleRef.createNestApplication();
  await app.init();
  prisma = app.get(PrismaService);
  await prisma.user.create({ data: { id: userId } });
  otherUserId = (await prisma.user.create({ data: {} })).id;
});

afterAll(async () => {
  const users = [userId, otherUserId];
  await prisma.conversation.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await app.close();
});

type Page = { items: { id: string }[]; nextCursor: string | null };
const page = async (query: object): Promise<Page> => (await http().get('/conversations').query(query).expect(200)).body;
const ids = (p: Page) => p.items.map((i) => i.id);

describe('POST /conversations', () => {
  it('creates a titled conversation for the current user', async () => {
    const { id, title } = await create({ title: '  Trip planning  ' });
    expect(title).toBe('Trip planning');

    const row = await prisma.conversation.findUniqueOrThrow({ where: { id } });
    expect(row.userId).toBe(userId);
  });

  it('creates an untitled conversation when the body is empty', async () => {
    expect((await create()).title).toBeNull();
  });

  it.each([{ title: '' }, { title: 'x'.repeat(201) }, { title: 42 }])('rejects %o with 400', async (body) => {
    await http().post('/conversations').send(body).expect(400);
  });
});

describe('GET /conversations/:id', () => {
  it('returns metadata and summary', async () => {
    const { id } = await create({ title: 'Detail' });
    const res = await http().get(`/conversations/${id}`).expect(200);
    expect(res.body).toMatchObject({ id, title: 'Detail', summary: null, summaryUpdatedAt: null });
  });

  it('rejects a non-UUID id with 400', async () => {
    await http().get('/conversations/not-a-uuid').expect(400);
  });

  it('returns 404 for an unknown id', async () => {
    await http().get(`/conversations/${crypto.randomUUID()}`).expect(404);
  });

  it("returns 404 for another user's conversation", async () => {
    const { id } = await prisma.conversation.create({ data: { userId: otherUserId } });
    await http().get(`/conversations/${id}`).expect(404);
  });
});

describe('GET /conversations', () => {
  beforeEach(() => prisma.conversation.deleteMany({ where: { userId } }));

  it('lists newest activity first and pages through every row exactly once', async () => {
    const a = await create({ title: 'A' });
    const b = await create({ title: 'B' });
    const c = await create({ title: 'C' });
    // Activity on A (any update bumps updatedAt) moves it to the top.
    await prisma.conversation.update({ where: { id: a.id }, data: { title: 'A2' } });

    const first = await page({ limit: 2 });
    expect(ids(first)).toEqual([a.id, c.id]);
    const second = await page({ limit: 2, cursor: first.nextCursor });
    expect(ids(second)).toEqual([b.id]);
    expect(second.nextCursor).toBeNull();
  });

  // The cursor carries the values page 1 ended with. Prisma's `cursor: { id }` re-reads the
  // cursor row instead: once C jumps to the top, "after C" restarts from the top and repeats A.
  it('does not repeat rows when the cursor conversation gets activity between pages', async () => {
    const b = await create({ title: 'B' });
    const c = await create({ title: 'C' });
    const a = await create({ title: 'A' });

    const first = await page({ limit: 2 });
    expect(ids(first)).toEqual([a.id, c.id]);
    await prisma.conversation.update({ where: { id: c.id }, data: { title: 'C2' } }); // C: new message

    expect(ids(await page({ limit: 2, cursor: first.nextCursor }))).toEqual([b.id]);
  });

  it('never lists conversations of another user', async () => {
    await prisma.conversation.create({ data: { userId: otherUserId } });
    expect(ids(await page({ limit: 100 }))).toEqual([]);
  });

  it.each([{ limit: 0 }, { limit: 101 }, { cursor: 'nope' }, { cursor: `not-a-date_${crypto.randomUUID()}` }])(
    'rejects %o with 400',
    async (query) => {
      await http().get('/conversations').query(query).expect(400);
    },
  );
});
