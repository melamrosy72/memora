# Memora — Progress

**Phase:** 3 — Conversations ([BOARD](BOARD.md))
**Last session:** 2026-12-08. Phase 2 committed and pushed (`1e0f483`).

## ▶ Resume here

**Next action:** Phase 3 step 1: conversation endpoints (create / list / get). Read [03-architecture §2](specs/03-architecture.md) (APIs & chat lifecycle) and [05-data-model](specs/05-data-model.md) first; the tables already exist (Phase 1 migrations). Every query takes `userId` from `CurrentUserService`.

**Carry into Phase 3 (from Phase 2):**
- Send-message SSE: `ai.streamText({ messages, label: 'chat', abortSignal })` + `pipeUIMessageStreamToResponse(res)`. A disconnecting reader aborts the call (decision A, re-confirmed); map to `INTERRUPTED`.
- LLM APIs are stateless: history must be loaded from the DB and re-sent on every call (Phase 3 step 5, token budget).
- The default model is a reasoning model: set `maxOutputTokens` high enough (≥1000) or answers come back empty with `finishReason: 'length'`. ~1–3s of hidden reasoning before the first chunk → UI needs a "thinking" state.
- Keep live LLM calls out of tests: fake `fetch` via `aiOptions(config, fakeFetch)` (see `src/llm/ai-options.spec.ts`). 50 requests/day cap.
- Flow docs: one Mermaid file per phase in `stages/` (see `stages/phase-2-flow.md`); write `stages/phase-3-flow.md` when Phase 3 is done.

**Try it by hand:** `npm run try -- "prompt"` (streamed) or `npm run try:json -- "message"` (fact extraction). 1 request each (2 if repaired).

**Start the dev environment:**

```
docker compose up -d --wait     # Postgres
npm run start:dev               # app → http://localhost:3000/health
```

**Working agreement:** see [CLAUDE.md](CLAUDE.md) (loaded automatically by Claude Code).

## Phase 0 — Done (2026-12-08)

| # | Topic | Outcome |
|---|---|---|
| 1 | Pipeline shape | [ADR-001](specs/decisions/ADR-001-extraction-source.md) |
| 2 | Memory unit & lifecycle | [ADR-002](specs/decisions/ADR-002-memory-unit.md), [ADR-003](specs/decisions/ADR-003-memory-lifecycle.md) |
| 3 | Processing unit & idempotency | [ADR-004](specs/decisions/ADR-004-processing-watermark.md) |
| 4 | Context assembly & trust | [ADR-005](specs/decisions/ADR-005-procedural-memory-trust.md), [03-architecture §1](specs/03-architecture.md) |
| 5 | Data model | [05-data-model](specs/05-data-model.md) |
| 6 | APIs & chat lifecycle | [03-architecture §2](specs/03-architecture.md) |

`02-requirements.md` intentionally not written: overview + specs 03–05 cover it. Add if requirements start drifting.

## Confirmed decisions

- Memories extracted from raw messages; summary is a separate, per-conversation reference artifact (ADR-001).
- Memory unit = atomic, self-contained, qualifier-preserving statement with per-row sources (ADR-002).
- Lifecycle = supersede (`active | superseded`); episodic never superseded; filter enforced in one method + partial index (ADR-003).
- Processing = per-conversation watermark; outputs + watermark committed in one transaction with optimistic check; no LLM calls inside transactions (ADR-004).
- Procedural memories = allowlisted keys + enum values, server-rendered into system prompt; all other memories = untrusted JSON data block (ADR-005).
- Prompt layout confirmed; per-request random memory tag + `<`/`>` escaping as hardening.
- User-initiated memory delete = hard delete.
- Message `seq` allocated by per-conversation counter (row lock), not a Postgres sequence.
- Send-message lifecycle: user msg + STREAMING placeholder → COMPLETED / FAILED / INTERRUPTED; disconnect aborts; startup recovers stale STREAMING.
- Business rules enforced as DB constraints (6, see 05-data-model §2), each covered by a test. Applied migrations are never edited; add a new one.
- `CurrentUserService` is the only source of the owner `userId`.
- Logs never contain message, memory, summary or prompt content (03-architecture §3).
- LLM provider = OpenRouter free tier, model via `LLM_MODEL`, `require_parameters: true` (ADR-006). Client = `@nestjs/ai` + `@ai-sdk/openai-compatible`.
- Fake / non-sensitive conversations only until the Phase 8 privacy review: free OpenRouter hosts may train on prompts (ADR-006).

## Deferred

| Item | Revisit when |
|---|---|
| Circuit breaker after a daily 429 (skip calls until 00:00 UTC instead of a fast-failing request each time) | Daily cap is hit in practice |
| Generation that keeps running after the tab closes (ChatGPT style): relay + 409 while generating + stop endpoint. Re-confirmed 2026-12-08: keep abort on disconnect | Answers get lost to closed tabs in practice |
| Daily request counter vs the 50/day cap (OpenRouter `GET /api/v1/key` → `free_model_daily_requests`) | Cap hit during Phase 4/7 eval work |
| Confirm real 429 headers (`X-RateLimit-Reset` unit, `Retry-After` presence) | First real 429 is seen |

## Knowledge gaps to cover

- Memory poisoning / self-reinforcing memory loops (revisit Phase 6/8).
- Atomicity vs detection in idempotency: "skip if processed" fails without atomic commit.
- Persistent prompt injection via memory; allowlist needs constrained values, not just keys.
- Postgres sequences are assigned at insert, not commit: unsafe as a watermark cursor.
- Prisma self-relations (`supersededBy` / `supersedes`), `onDelete` choices, and why the pointer lives on the old row.
- Phase 2 lessons (covered, worth a quiz): reasoning tokens count against `maxOutputTokens`; schema validation checks shape, not meaning; repair only non-truncated output; 429 per-minute vs daily told apart by reset time; free-tier cost = requests, not dollars.

## Implementation status

- Stack: NestJS 12 (ESM only), TypeScript 6 strict, Vitest 4, oxlint, npm. Node 22.16 (Nest CLI 12 wants ≥22.22.3: warnings only; upgrade when convenient).
- Phase 1 step 1 done: scaffold + env validation (`src/config/env.ts`, zod via `ConfigModule` `validationSchema`). App refuses to boot on invalid env.
- Phase 1 step 2 done: `compose.yaml` runs Postgres 18.7 + pgvector 0.8.7 on `127.0.0.1:5432` (dev creds `memora/memora`), healthcheck, named volume; persistence across container recreate verified. Start with `docker compose up -d --wait`.
- Phase 1 step 3 done: Prisma 7.10.1 (pinned; npm `latest` points to an 8.0 RC) with `@prisma/adapter-pg`. Config in `prisma7.config.ts` (CLI 7.10 default name). Client generated to `src/generated/prisma` (gitignored, `postinstall` regenerates). Global `PrismaModule`. Init migration + 5 hand-written constraints, 8 DB tests green. `npm run db:migrate` to apply migrations.
- Phase 1 step 4 done: `MEMORA_USER_ID` (UUID, required) in env. Global `CurrentUserService` exposes `id` and upserts the user on boot. All owned queries must take `userId` from it.
- Phase 1 step 5 done: built-in `ConsoleLogger` with `LOG_LEVEL` threshold, boot logs buffered, shutdown hooks enabled. `GET /health` (200 / 503 on DB down, verified live). Scaffold sample controller removed. Logging rule: never log message/memory/prompt content (03-architecture §3).
- **Phase 1 complete (2026-12-08):** 8 unit + 11 e2e tests green; 6 DB constraints (2 migrations), build + lint clean. Committed + pushed as `4af956e`.
- Phase 2 step 1 done: ADR-006 written; `@nestjs/ai`, `@nestjs/resilience`, `ai`, `@ai-sdk/openai-compatible` installed; `OPENROUTER_API_KEY` + `LLM_MODEL` env (required); `AiModule` registered globally from `src/llm/ai-options.ts`. Live call verified: `generateText` → `OK`, ~1s, usage reported. Default model is a reasoning model: `maxOutputTokens` must leave room for reasoning tokens (limit 20 → empty text, `finishReason: 'length'`). Keys live in `.env` only, never `.env.example` (tracked).
- Phase 2 step 2 done: retry/timeout defaults in `aiOptions` + `withRateLimitReset` fetch wrapper (ADR-006 §5). 5 tests via fake `fetch` (no live calls): request body, per-minute 429 retried, daily 429 not retried, 5xx retried once, 401 not retried. Mutation-checked.
- Phase 2 step 3 done: `streamText` verified. Tests with a fake OpenRouter SSE stream (keep-alive comment, usage chunk, `[DONE]`): chunks in order, usage at end, `stream_options.include_usage` sent; abort mid-stream cancels the upstream request, not retried. Live: first chunk at ~2.1s (81 hidden reasoning tokens before any text), total 2.2s. Browser SSE endpoint is Phase 3 (`pipeUIMessageStreamToResponse`; a disconnecting reader aborts the call = decision A).
- Phase 2 step 4 done: `generateObjectWithRepair` (`src/llm/generate-object.ts`): strict `json_schema`, Zod-validated; on `AiOutputError` one repair call with the bad answer + validation error; truncated (`finishReason: 'length'`) not repaired. 5 tests (fake fetch). Live: valid JSON, but all 3 facts typed `procedural` (2 should be semantic/episodic): schema validation checks shape, not meaning → Phase 4 validator + eval set.
- Phase 2 step 5 done: `onUsage` → one `[Llm]` log line per model call (`call=<label> model= attempt= stream= in= out= reasoning= finish= <ms>`), no content; test asserts the prompt/answer never appear. Cost not computed: free model; add `pricing` to the model when switching to paid. Callers should set `label` (e.g. `chat`, `extraction`).
- **Phase 2 complete (2026-12-08), committed + pushed as `1e0f483`:** 22 unit tests green, build + lint clean. Live: streamed reply, validated structured output, usage log line. Flow diagram (boot → call → validation → logging): [stages/phase-2-flow.md](stages/phase-2-flow.md).
- Open housekeeping: upgrade Node to 24 LTS (or ≥22.22.3) when convenient.
- Windows PowerShell drops `--` before npm, so npm swallows `--flags` meant for scripts: bake flags into separate npm scripts (as `try:json` does).
