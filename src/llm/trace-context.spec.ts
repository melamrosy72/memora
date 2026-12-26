import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AiModule, AiService, type AiUsageEvent } from '@nestjs/ai';
import { FakeModel } from '@nestjs/ai/testing';
import { Test } from '@nestjs/testing';
import { currentTrace, withTrace, type TraceContext } from './trace-context.js';

// The risk of option B: does the context survive into the usage hook of a STREAMED call, whose usage
// arrives after the last chunk, driven by whoever reads the stream? Real @nestjs/ai + a fake model.
const seen: { label?: string; trace: TraceContext }[] = [];
const onUsage = (e: AiUsageEvent) => {
  seen.push({ label: e.label, trace: currentTrace() });
};

let ai: AiService;
let model: FakeModel;

beforeEach(async () => {
  seen.length = 0;
  model = new FakeModel(() => 'Hello there, friend.');
  const moduleRef = await Test.createTestingModule({
    imports: [AiModule.forRoot({ models: { default: model }, onUsage })],
  }).compile();
  ai = moduleRef.get(AiService);
});

// A real HTTP server, like Nest's: the socket's backpressure drives the stream, as in production.
// Each request runs the handler in its own trace context, then pipes the reply, as ChatService does.
let server: Server;
let base: string;
beforeAll(async () => {
  server = createServer((req, res) => {
    const id = new URL(req.url ?? '/', 'http://x').searchParams.get('id') ?? '?';
    void withTrace({ conversationId: `c-${id}`, messageId: id }, async () => {
      const stream = ai.streamText({ prompt: id, label: id });
      await stream.pipeUIMessageStreamToResponse(res);
      await stream.result;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

// The usage hook fires after the last chunk, possibly just after the client has read the end.
const chat = async (id: string) => {
  await (await fetch(`${base}/?id=${id}`)).text();
  await vi.waitFor(() => expect(seen.some((s) => s.label === id)).toBe(true));
};

describe('trace context (AsyncLocalStorage)', () => {
  it('reaches the usage hook of a generateText call', async () => {
    await withTrace({ runId: 'r1', conversationId: 'c1' }, () => ai.generateText({ prompt: 'hi', label: 'gen' }));

    expect(seen).toEqual([{ label: 'gen', trace: { runId: 'r1', conversationId: 'c1' } }]);
  });

  it('reaches the usage hook of a streamText call piped to an HTTP response, as ChatService does', async () => {
    await chat('m2');

    expect(seen).toEqual([{ label: 'm2', trace: { conversationId: 'c-m2', messageId: 'm2' } }]);
  });

  it('keeps concurrent contexts apart (three chats streaming at once)', async () => {
    await Promise.all([chat('a'), chat('b'), chat('c')]);

    expect(seen.map((s) => [s.label, s.trace.messageId]).sort((x, y) => String(x[0]).localeCompare(String(y[0])))).toEqual([
      ['a', 'a'],
      ['b', 'b'],
      ['c', 'c'],
    ]);
  });

  it('nests: an inner context adds to the outer one', async () => {
    await withTrace({ runId: 'r3' }, () =>
      withTrace({ conversationId: 'c3' }, () => ai.generateText({ prompt: 'hi', label: 'inner' })),
    );

    expect(seen[0]?.trace).toEqual({ runId: 'r3', conversationId: 'c3' });
  });
});
