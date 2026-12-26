import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { AiCallOptions, AiModuleOptions, AiUsageEvent } from '@nestjs/ai';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import type { TracesService } from '../observability/traces.service.js';

// Also the key under which providerOptions are merged into the request body.
const PROVIDER = 'openrouter';
const logger = new Logger('Llm');

// ADR-008: local Ollama. Changing it means re-embedding every memory (vectors of different models are
// not comparable), so it is a constant, not config: set every `embedding` to NULL in the same change.
export const EMBEDDING_MODEL = 'bge-m3';

// OpenRouter through its OpenAI-compatible API (ADR-006).
// `fetchFn` is the HTTP layer; tests pass a fake one. `traces` stores one LlmCall row per call
// (Phase 8 step 2); without it (unit tests) only the log line is written.
export function aiOptions(
  config: ConfigService<Env, true>,
  fetchFn: typeof fetch = fetch,
  traces?: TracesService,
): AiModuleOptions {
  const openrouter = createOpenAICompatible({
    name: PROVIDER,
    baseURL: 'https://openrouter.ai/api/v1',
    apiKey: config.get('OPENROUTER_API_KEY', { infer: true }),
    includeUsage: true, // usage chunk at the end of streams
    supportsStructuredOutputs: true, // send json_schema (strict), not json_object
    fetch: withRateLimitReset(fetchFn),
  });
  // Embeddings stay on the machine (ADR-008). Ollama's OpenAI-compatible API ignores the key.
  const ollama = createOpenAICompatible({
    name: 'ollama',
    baseURL: `${config.get('OLLAMA_URL', { infer: true })}/v1`,
    apiKey: 'ollama',
    fetch: fetchFn,
  });

  return {
    models: {
      default: {
        model: openrouter(config.get('LLM_MODEL', { infer: true })),
        // Route only to hosts that support every parameter we send (json_schema),
        // so an unsupported host fails loudly instead of ignoring the schema.
        providerOptions: {
          [PROVIDER]: { provider: { require_parameters: true } },
        },
      },
    },
    embeddingModels: { default: ollama.embeddingModel(EMBEDDING_MODEL) },
    // Local and uncapped, but the first call after Ollama starts loads the model (seconds).
    embeddingDefaults: { timeout: '60s', retry: { attempts: 2, backoff: { maxDelay: '10s' } } },
    onEmbeddingUsage: (e) => {
      logger.log(
        `call=${e.label ?? 'unlabeled'} model=${e.model.modelId} inputs=${e.inputCount} tokens=${e.usage.tokens} attempts=${e.attempts} ${Math.round(e.durationMs)}ms`,
      );
      return traces?.embeddingUsage(e);
    },
    defaults: {
      // Per attempt: the whole answer for generateText/generateObject, the first chunk for streamText.
      timeout: '60s',
      retry: {
        // 1 retry: every request counts against the 50/day free cap.
        attempts: 2,
        // Interactive default: a user is waiting. A 429 asking for a longer wait fails at once.
        // Background jobs pass a larger maxDelay per call (e.g. '65s' to ride out the per-minute limit).
        backoff: { maxDelay: '10s' },
      },
    },
    // Tokens only: the free model costs $0. Add `pricing` to the model when switching to a paid
    // one and @nestjs/ai reports `cost` too.
    onUsage: (event) => {
      logger.log(formatUsage(event));
      return traces?.usage(event);
    },
  };
}

// Background jobs (extraction, summary): nobody is waiting, so ride out the per-minute limit.
export const BACKGROUND_RETRY: AiCallOptions['retry'] = { attempts: 2, backoff: { maxDelay: '65s' } };

// One line per model call that answered. Metadata only: never prompt or answer content.
export function formatUsage(e: AiUsageEvent): string {
  const u = e.usage;
  return [
    `call=${e.label ?? 'unlabeled'}`,
    `model=${e.model.modelId}`,
    `attempt=${e.attempt}`,
    `stream=${e.stream}`,
    `in=${u.inputTokens}`,
    `out=${u.outputTokens}`,
    `reasoning=${u.reasoningTokens}`,
    `finish=${e.finishReason}`,
    `${Math.round(e.durationMs)}ms`,
  ].join(' ');
}

// OpenRouter reports when a rate limit resets in `X-RateLimit-Reset`, not `Retry-After`.
// Translate it into `retry-after-ms`, which @nestjs/ai honors: a wait within backoff.maxDelay
// (per-minute limit) is retried after exactly that wait; a longer one (daily limit, resets at
// 00:00 UTC) is not retried at all.
export function withRateLimitReset(fetchFn: typeof fetch): typeof fetch {
  return async (input, init) => {
    const res = await fetchFn(input, init);
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    if (res.status !== 429 || res.headers.has('retry-after') || !reset)
      return res;

    const resetMs = reset < 1e12 ? reset * 1000 : reset; // epoch seconds or ms: docs don't say which
    const headers = new Headers(res.headers);
    headers.set('retry-after-ms', String(Math.max(0, resetMs - Date.now())));
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  };
}
