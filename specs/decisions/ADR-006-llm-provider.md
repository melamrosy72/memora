# ADR-006 — LLM Provider: OpenRouter, Free Tier

**Status:** Accepted
**Date:** 2026-12-08

## Context

Phase 2 needs one LLM provider for chat (streaming), extraction (structured output) and later embeddings. Constraints: zero budget for now, model choice will change (cheap model for extraction, better one for chat), and Memora sends personal conversations to the provider.

## Options

| | A. OpenRouter, free models only | B. OpenRouter + $10 credit | C. Direct provider (OpenAI / Anthropic / Gemini) |
|---|---|---|---|
| Cost | $0 | $10 once, then per token on paid models | Per token |
| Daily cap | 50 free-model requests/day, 20/min | 1000 free/day, 20/min | No small cap |
| Privacy | Free hosts may train on or publish prompts; ZDR + free not documented | Paid ZDR models for real data | One vendor's terms |
| Structured output | Per host; few free models support it | Pick a supporting model | Native |
| Model switching | Change model id | Change model id | Code change per vendor |

## Decision

**A. OpenRouter with a free model.** User decision.

1. **Gateway:** OpenRouter's OpenAI-compatible API (`https://openrouter.ai/api/v1`), one key in `OPENROUTER_API_KEY`.
2. **Model:** `LLM_MODEL` env var. It must list `structured_outputs` in its `supported_parameters` (`GET /api/v1/models`). Default `nvidia/nemotron-3.5-super-vl:free`: on 2026-12-08 only 3 of 11 free models supported structured outputs.
3. **Routing:** every request sends `provider.require_parameters: true`, so OpenRouter routes only to hosts that support `json_schema`. If none does, the call fails instead of returning unvalidated text.
4. **Client:** `@nestjs/ai` with `@ai-sdk/openai-compatible` (first-party, see AGENTS.md). It provides per-attempt timeout, retry on retryable errors only (408/409/429/5xx/network/timeout), stream usage, schema-validated `generateObject` (`AiOutputError` on invalid output) and an `onUsage` hook. Config: `src/llm/ai-options.ts`.
5. **Timeout + retry:** 60s per attempt; 2 attempts (every request spends the daily cap); `backoff.maxDelay` 10s for interactive calls, background jobs override per call (e.g. `'65s'`). OpenRouter signals rate-limit resets with `X-RateLimit-Reset`, which `@nestjs/ai` does not read: a `fetch` wrapper translates it into `retry-after-ms`. Result: per-minute 429 → retried after the exact wait (if within `maxDelay`); daily 429 → not retried; 401/400 → never retried.

## Consequences

- Positive: $0; switching model or moving to option B or C later is an env change (B) or a provider-package swap (C), not a rewrite.
- Negative: 50 requests/day limits prompt iteration and eval runs (Phases 4, 5, 7). Retries and failures likely count. Batch evals into one sitting; keep LLM calls out of automated tests (mock `AiService`).
- Negative: free models appear and disappear; `LLM_MODEL` may need updating.
- **Privacy (confirmed by the user):** until the Phase 8 privacy review, Memora runs on fake / non-sensitive conversations only. Real personal data requires switching to a ZDR-capable paid route (option B or C).
- The default model is a reasoning model: reasoning tokens count toward `maxOutputTokens`. Smoke test: limit 20 → empty text, `finishReason: 'length'`, 20/20 tokens spent on reasoning.
- Embeddings model: [ADR-008](ADR-008-embedding-model.md) (`bge-m3` on local Ollama, 1024 dims). Embeddings do not go through OpenRouter.
