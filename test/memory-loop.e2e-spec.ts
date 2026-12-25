import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  FakeEmbeddingModel,
  FakeModel,
  overrideEmbeddingModels,
  overrideModels,
  type FakeModelCall,
} from '@nestjs/ai/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { BASE_INSTRUCTIONS } from '../src/chat/prompt.js';
import { EXTRACTION_INSTRUCTIONS } from '../src/memory/extraction.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CurrentUserService } from '../src/user/current-user.service.js';

// Phase 6 done-when: the full memory loop, through HTTP only (as a client would use it).
//   conversation A: the user states facts → POST /processing/run → conversation B: the model is given them.
// Automates the real-model check of 2026-12-21 with fakes: no network, no Ollama, no free-tier requests.
let app: INestApplication<App>;
let prisma: PrismaService;
const userId = crypto.randomUUID();

// One fake model plays all three roles, told apart by the system prompt it receives.
const isChat = (c: FakeModelCall) => c.instructions?.startsWith(BASE_INSTRUCTIONS) ?? false;
const model = new FakeModel((call) => {
  // Extraction finds facts only in a transcript that states them (the prompt is the JSON transcript).
  if (call.instructions === EXTRACTION_INSTRUCTIONS && !call.lastUserMessage?.includes('I work at Globex'))
    return { object: { memories: [], preferences: [] } };
  if (call.instructions === EXTRACTION_INSTRUCTIONS)
    return {
      object: {
        memories: [
          { sources: ['m1'], content: 'The user works at Globex as a backend engineer.', type: 'semantic', importance: 4 },
          { sources: ['m1'], content: 'The user loves chess.', type: 'semantic', importance: 3 },
        ],
        preferences: [{ sources: ['m1'], key: 'responseLength', value: 'concise' }],
      },
    };
  if (!isChat(call)) return 'You talked about your job and chess.'; // the summary call
  // The chat "model" can only know where the user works from its system prompt.
  return call.instructions!.includes('Globex') ? 'You work at Globex.' : 'I do not know where you work.';
});

// A tiny "semantic" space: work-related text points along axis 0, everything else along axis 1.
const dir = (...head: number[]) => [...head, ...Array<number>(1024 - head.length).fill(0)];
const embedder = new FakeEmbeddingModel((call) => ({
  embeddings: call.values.map((v) => (/work|globex/i.test(v) ? dir(1) : dir(0, 1))),
}));

const http = () => request(app.getHttpServer());
const newConversation = async () => (await http().post('/conversations').expect(201)).body.id as string;
const messages = (id: string) => prisma.message.findMany({ where: { conversationId: id }, orderBy: { seq: 'asc' } });
// The reply row is finalized a few ms after the response ends (see chat.e2e-spec.ts).
const send = async (id: string, content: string) => {
  await http().post(`/conversations/${id}/messages`).send({ content }).expect(200);
  await vi.waitFor(async () => expect((await messages(id)).some((m) => m.status === 'STREAMING')).toBe(false));
  return model.calls.filter(isChat).at(-1)!;
};
const memoryBlock = (instructions: string) =>
  JSON.parse(instructions.match(/<user_memories_[0-9a-f]{16}>\n([\s\S]*)\n<\/user_memories_/)![1]!) as { content: string }[];

beforeAll(async () => {
  const builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CurrentUserService)
    .useValue({ id: userId });
  overrideModels(builder, { default: model });
  overrideEmbeddingModels(builder, { default: embedder });
  app = (await builder.compile()).createNestApplication();
  await app.init();
  prisma = app.get(PrismaService);
  await prisma.user.create({ data: { id: userId } });
});

afterAll(async () => {
  await prisma.memory.deleteMany({ where: { userId } });
  await prisma.conversation.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
  await app.close();
});

describe('memory loop: fact in conversation A → batch → used in conversation B', () => {
  it('closes the loop', async () => {
    // 1. Conversation A: the user states facts and a standing preference.
    const a = await newConversation();
    await send(a, 'I work at Globex as a backend engineer, and I love chess. Keep your answers short from now on.');

    // 2. Before the batch: another conversation knows nothing yet (same-day gap, 03-architecture §1.2).
    const early = await send(await newConversation(), 'Where do I work?');
    expect(memoryBlock(early.instructions!)).toEqual([]);
    expect(early.instructions).not.toContain('User preferences');

    // 3. The batch extracts, validates, stores and embeds.
    const { body: report } = await http().post('/processing/run').expect(200);
    expect(report.conversations).toEqual(
      expect.arrayContaining([expect.objectContaining({ conversationId: a, status: 'processed', memories: 3 })]),
    );
    expect(report.embedded).toBeGreaterThanOrEqual(2); // semantic only: the preference is never embedded

    // 4. Conversation B: a new chat, no shared history.
    const b = await newConversation();
    const call = await send(b, 'Where do I work?');

    // Only the relevant memory is retrieved (chess points the other way: similarity 0, below the threshold)…
    expect(memoryBlock(call.instructions!).map((m) => m.content)).toEqual(['The user works at Globex as a backend engineer.']);
    // …the preference is rendered as trusted text…
    expect(call.instructions).toContain('User preferences (follow these):\n- The user prefers concise answers.');
    // …and it came through memory, not history: B's prompt holds B's message only.
    expect(call.lastUserMessage).toBe('Where do I work?');
    expect(call.options.prompt.filter((m) => m.role !== 'system')).toHaveLength(1);

    // 5. The answer uses it, and is stored.
    expect((await messages(b)).map((m) => [m.role, m.status, m.content])).toEqual([
      ['USER', 'COMPLETED', 'Where do I work?'],
      ['ASSISTANT', 'COMPLETED', 'You work at Globex.'],
    ]);
  });
});
