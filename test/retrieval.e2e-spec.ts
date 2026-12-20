import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FakeEmbeddingModel, overrideEmbeddingModels } from '@nestjs/ai/testing';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { toSql, toVector } from '../src/memory/embedding.js';
import { RetrievalService } from '../src/memory/retrieval.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CurrentUserService } from '../src/user/current-user.service.js';

// Real DB + fake embedder. Vectors are hand-picked directions, so every similarity is known:
// the query points along axis 0; cosine to a memory = how much it points that way too.
let app: INestApplication<App>;
let prisma: PrismaService;
let retrieval: RetrievalService;
let userId: string;
let otherUserId: string;

// 2048 values like the real model; only the first few are non-zero.
const dir = (...head: number[]) => [...head, ...Array<number>(2048 - head.length).fill(0)];
const embedder = new FakeEmbeddingModel((call) => ({ embeddings: call.values.map(() => dir(1)) }));

type Seed = { content: string; vector?: number[]; owner?: string; status?: 'ACTIVE' | 'SUPERSEDED'; supersededById?: string };
const memory = async ({ content, vector, owner = userId, status = 'ACTIVE', supersededById }: Seed, procedural = false) => {
  const { id } = await prisma.memory.create({
    data: {
      userId: owner,
      content,
      importance: 3,
      status,
      supersededById,
      type: procedural ? 'PROCEDURAL' : 'SEMANTIC',
      ...(procedural && { prefKey: 'tone', prefValue: 'casual' }),
    },
  });
  if (vector) await prisma.$executeRaw`UPDATE "Memory" SET embedding = ${toSql(toVector(vector))}::vector WHERE id = ${id}`;
  return id;
};

let riyadh: string;
let globex: string;

beforeAll(async () => {
  userId = crypto.randomUUID();
  const builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CurrentUserService)
    .useValue({ id: userId });
  app = (await overrideEmbeddingModels(builder, { default: embedder }).compile()).createNestApplication();
  await app.init();
  prisma = app.get(PrismaService);
  retrieval = app.get(RetrievalService);
  await prisma.user.create({ data: { id: userId } });
  otherUserId = (await prisma.user.create({ data: {} })).id;

  riyadh = await memory({ content: 'The user lives in Riyadh.', vector: dir(1, 0.1) }); //   similarity ≈ 0.995
  globex = await memory({ content: 'The user works at Globex.', vector: dir(0.6, 0.8) }); // similarity 0.6
  await memory({ content: 'The user likes chess.', vector: dir(0, 1) }); //                   similarity 0 (below threshold)
  // Each of these points exactly along the query (similarity 1) and must still never come back:
  await memory({ content: 'The user lives in Cairo.', vector: dir(1), status: 'SUPERSEDED', supersededById: riyadh });
  await memory({ content: 'The user prefers a casual tone.', vector: dir(1) }, true);
  await memory({ content: "Another user's fact.", vector: dir(1), owner: otherUserId });
  await memory({ content: 'The user has a cat.' }); // no vector yet
});

afterAll(async () => {
  const users = [userId, otherUserId];
  await prisma.memory.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await app.close();
});

describe('RetrievalService.retrieve', () => {
  it('embeds the query with the "query: " prefix and returns active memories, closest first', async () => {
    const found = await retrieval.retrieve('Where do I live?');

    expect(embedder.lastCall?.values).toEqual(['query: Where do I live?']);
    expect(found.map((m) => [m.id, m.type, m.content])).toEqual([
      [riyadh, 'SEMANTIC', 'The user lives in Riyadh.'],
      [globex, 'SEMANTIC', 'The user works at Globex.'],
    ]);
    expect(found[0]!.similarity).toBeCloseTo(0.995, 3);
    expect(found[1]!.similarity).toBeCloseTo(0.6, 5);
  });

  it('never returns a superseded memory, even when it is the exact match', async () => {
    const contents = (await retrieval.retrieve('Where do I live?', 100, -1)).map((m) => m.content);
    expect(contents).not.toContain('The user lives in Cairo.');
  });

  it("never returns procedural memories, another user's memories, or memories without a vector", async () => {
    // Threshold off and k large: only the WHERE clause can keep these out.
    const contents = (await retrieval.retrieve('Where do I live?', 100, -1)).map((m) => m.content);
    expect(contents.sort()).toEqual(['The user likes chess.', 'The user lives in Riyadh.', 'The user works at Globex.']);
  });

  it('applies k, then the similarity threshold', async () => {
    expect((await retrieval.retrieve('Where do I live?', 1)).map((m) => m.id)).toEqual([riyadh]);
    expect((await retrieval.retrieve('Where do I live?', 8, 0.7)).map((m) => m.id)).toEqual([riyadh]);
  });
});
