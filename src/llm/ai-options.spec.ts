import { AiModelError, AiModule, AiOutputError, AiService } from '@nestjs/ai';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Env } from '../config/env.js';
import { z } from 'zod';
import { aiOptions, EMBEDDING_MODEL } from './ai-options.js';
import { generateObjectWithRepair } from './generate-object.js';

const config = {
  get: (key: string) =>
    ({ OPENROUTER_API_KEY: 'sk-or-test', LLM_MODEL: 'vendor/model:free', OLLAMA_URL: 'http://localhost:11434' })[key],
} as unknown as ConfigService<Env, true>;

const ok = () =>
  Response.json({
    id: 'gen-1',
    object: 'chat.completion',
    created: 0,
    model: 'vendor/model:free',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: 'OK' },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
  });

const rateLimited = (resetInMs: number) =>
  Response.json(
    { error: { message: 'Rate limit exceeded', code: 429 } },
    {
      status: 429,
      headers: { 'X-RateLimit-Reset': String(Date.now() + resetInMs) },
    },
  );

// Answers each request with the next response in `responses`.
async function setup(...responses: (() => Response)[]) {
  const fetchFn = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error('unexpected request');
    return Promise.resolve(next());
  });
  const moduleRef = await Test.createTestingModule({
    imports: [AiModule.forRoot(aiOptions(config, fetchFn as typeof fetch))],
  }).compile();
  return { ai: moduleRef.get(AiService), fetchFn };
}

describe('aiOptions', () => {
  it('sends the model id and require_parameters to OpenRouter', async () => {
    const { ai, fetchFn } = await setup(ok);

    await ai.generateText({ prompt: 'hi' });

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: 'vendor/model:free',
      provider: { require_parameters: true },
    });
  });

  it('retries a 429 whose limit resets within maxDelay (per-minute limit)', async () => {
    const { ai, fetchFn } = await setup(() => rateLimited(50), ok);

    const { text } = await ai.generateText({ prompt: 'hi' });

    expect(text).toBe('OK');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('does not retry a 429 whose limit resets in hours (daily limit)', async () => {
    const { ai, fetchFn } = await setup(
      () => rateLimited(3 * 60 * 60 * 1000),
      ok,
    );

    await expect(ai.generateText({ prompt: 'hi' })).rejects.toBeInstanceOf(
      AiModelError,
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('retries a 5xx once, then gives up', async () => {
    const serverError = () => new Response('upstream down', { status: 502 });
    const { ai, fetchFn } = await setup(serverError, serverError, ok);

    await expect(ai.generateText({ prompt: 'hi' })).rejects.toBeInstanceOf(
      AiModelError,
    );
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('does not retry a 401 (bad key)', async () => {
    const { ai, fetchFn } = await setup(
      () => new Response('{"error":{"code":401}}', { status: 401 }),
      ok,
    );

    await expect(ai.generateText({ prompt: 'hi' })).rejects.toBeInstanceOf(
      AiModelError,
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

// OpenRouter's SSE format: `data:` lines, `: OPENROUTER PROCESSING` keep-alive comments,
// a last chunk with `usage` (include_usage), then `[DONE]`.
const sse = (...events: string[]) =>
  events
    .map((e) => (e.startsWith(':') ? `${e}\n\n` : `data: ${e}\n\n`))
    .join('');
const chunk = (delta: object, finish_reason: string | null = null) =>
  JSON.stringify({
    id: 'gen-1',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'vendor/model:free',
    choices: [{ index: 0, delta, finish_reason }],
  });
const usageChunk = JSON.stringify({
  id: 'gen-1',
  object: 'chat.completion.chunk',
  created: 0,
  model: 'vendor/model:free',
  choices: [],
  usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
});
const eventStream = (body: string | ReadableStream<Uint8Array>) =>
  new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });

describe('aiOptions streaming', () => {
  it('streams chunks in order and reports usage at the end', async () => {
    const { ai, fetchFn } = await setup(() =>
      eventStream(
        sse(
          ': OPENROUTER PROCESSING',
          chunk({ role: 'assistant', content: 'Hel' }),
          chunk({ content: 'lo' }),
          chunk({}, 'stop'),
          usageChunk,
          '[DONE]',
        ),
      ),
    );

    const stream = ai.streamText({ prompt: 'hi' });
    const parts: string[] = [];
    for await (const part of stream.textStream) parts.push(part);

    expect(parts.join('')).toBe('Hello');
    expect(await stream.finishReason).toBe('stop');
    expect(await stream.usage).toMatchObject({
      inputTokens: 3,
      outputTokens: 2,
    });
    const body = JSON.parse(fetchFn.mock.calls[0][1]?.body as string) as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
    });
  });

  it('cancels the OpenRouter request when the caller aborts (client disconnect)', async () => {
    // Sends one chunk, then hangs like a model still generating.
    const hanging = new ReadableStream<Uint8Array>({
      start: (c) =>
        c.enqueue(
          new TextEncoder().encode(
            sse(chunk({ role: 'assistant', content: 'Day 1: Visit the' })),
          ),
        ),
    });
    const { ai, fetchFn } = await setup(() => eventStream(hanging));
    const disconnect = new AbortController();

    const stream = ai.streamText({
      prompt: 'Plan my Cairo trip',
      abortSignal: disconnect.signal,
    });
    const iterator = stream.textStream[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toBe('Day 1: Visit the');

    disconnect.abort(new Error('client disconnected'));

    await expect(stream.text).rejects.toThrow('client disconnected');
    expect(fetchFn.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1); // an abort is never retried
  });
});

const reply =
  (content: string, finish_reason = 'stop') =>
  () =>
    Response.json({
      id: 'gen-1',
      object: 'chat.completion',
      created: 0,
      model: 'vendor/model:free',
      choices: [
        { index: 0, message: { role: 'assistant', content }, finish_reason },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 },
    });
const facts = z.object({ facts: z.array(z.object({ text: z.string() })) });
const valid = reply('{"facts":[{"text":"works at Acme"}]}');
const wrongShape = reply('{"facts":"none"}');

describe('generateObjectWithRepair', () => {
  it('returns the validated object without repair when the first answer matches', async () => {
    const { ai, fetchFn } = await setup(valid);

    const { object } = await generateObjectWithRepair(ai, {
      prompt: 'I work at Acme',
      schema: facts,
    });

    expect(object).toEqual({ facts: [{ text: 'works at Acme' }] });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('sends a strict json_schema', async () => {
    const { ai, fetchFn } = await setup(valid);

    await generateObjectWithRepair(ai, {
      prompt: 'I work at Acme',
      schema: facts,
    });

    const body = JSON.parse(fetchFn.mock.calls[0][1]?.body as string) as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({
      response_format: { type: 'json_schema', json_schema: { strict: true } },
    });
  });

  it('repairs a wrong shape once, sending back the bad answer and the validation error', async () => {
    const { ai, fetchFn } = await setup(wrongShape, valid);

    const { object } = await generateObjectWithRepair(ai, {
      prompt: 'I work at Acme',
      schema: facts,
    });

    expect(object.facts[0].text).toBe('works at Acme');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const { messages } = JSON.parse(
      fetchFn.mock.calls[1][1]?.body as string,
    ) as {
      messages: { role: string; content: string }[];
    };
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(messages[1].content).toBe('{"facts":"none"}');
    expect(messages[2].content).toContain('expected array, received string');
  });

  it('gives up after one failed repair', async () => {
    const { ai, fetchFn } = await setup(wrongShape, wrongShape, valid);

    await expect(
      generateObjectWithRepair(ai, { prompt: 'I work at Acme', schema: facts }),
    ).rejects.toBeInstanceOf(AiOutputError);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('does not repair a truncated answer (finish_reason: length)', async () => {
    const { ai, fetchFn } = await setup(
      reply('{"facts":[{"text":"works at Ac', 'length'),
      valid,
    );

    await expect(
      generateObjectWithRepair(ai, { prompt: 'I work at Acme', schema: facts }),
    ).rejects.toBeInstanceOf(AiOutputError);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('usage logging', () => {
  it('logs one metadata line per call, without prompt or answer content', async () => {
    const log = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const { ai } = await setup(reply('The user works at Acme.'));

    await ai.generateText({ prompt: 'secret: I work at Acme', label: 'chat' });

    // Nest's own boot messages also go through Logger; keep the Llm lines.
    const lines = log.mock.calls
      .map(([m]) => String(m))
      .filter((m) => m.startsWith('call='));
    expect(lines).toHaveLength(1);
    const line = lines[0];
    expect(line).toMatch(
      /^call=chat model=vendor\/model:free attempt=1 stream=false in=3 out=5 reasoning=0 finish=stop \d+ms$/,
    );
    expect(line).not.toContain('Acme');
    log.mockRestore();
  });
});

describe('embeddings', () => {
  const embedded = (n: number) => () =>
    Response.json({
      object: 'list',
      model: EMBEDDING_MODEL,
      data: Array.from({ length: n }, (_, i) => ({ object: 'embedding', index: i, embedding: [i, 1] })),
      usage: { prompt_tokens: 7, total_tokens: 7 },
    });

  it('sends one batch to the local Ollama embeddings endpoint and returns vectors in input order', async () => {
    const { ai, fetchFn } = await setup(embedded(2));
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});

    const { embeddings } = await ai.embedMany({ label: 'embedding', values: ['a memory', 'another memory'] });

    expect(embeddings).toEqual([
      [0, 1],
      [1, 1],
    ]);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('http://localhost:11434/v1/embeddings');
    expect(JSON.parse(init?.body as string)).toMatchObject({ model: EMBEDDING_MODEL, input: ['a memory', 'another memory'] });
    // Metadata only: never the input text.
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^call=embedding model=\S+ inputs=2 tokens=7 attempts=1 \d+ms$/));
    expect(log.mock.calls.flat().join(' ')).not.toContain('a memory');
    log.mockRestore();
  });
});
