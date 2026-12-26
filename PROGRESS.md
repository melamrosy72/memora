# Memora — Progress

**Phase:** 8 — Production Readiness, step 4 of 5 done; Phase 9 (chat UI, pulled forward) done 2026-12-26 ([BOARD](BOARD.md)).
**Last session:** 2026-12-26. Phases 6 and 7 finished and pushed to `main` (phase branches: `feat/phase-6-context-injection`, `feat/phase-7-lifecycle`). Tests: 133 unit, 105 e2e.

## ▶ Resume here

**Next action:** Phase 8 step 5, **privacy review** (last step of Phase 8): data minimization to the provider, secrets handling, and the decision moved here by the cost review: stay on the free host (may train on prompts, ADR-006; 50 requests/day) or move to a paid host with a no-training policy (~$0.23–0.76/month, 03-architecture §3.2). Start with a short design talk.

**Phase 8 step 4 done (2026-12-26): Docker + CI.** Local only (user: no server until there is a login). `Dockerfile` (build → prod deps → `migrate` target → production, node:24-alpine, 448 MB), `compose.yaml` with an `app` profile (`docker compose --profile app up -d --build --wait`), `docker.env` (committed, no secrets; loaded after `.env`), `.dockerignore`. CI on PRs into main + manual (user): checks → e2e with Postgres + Redis, fake models only. Verified: image builds, migrate container no-op on the dev DB, app container healthy on `APP_PORT=3001`, page + CSP, one real chat through the container reached OpenRouter and host Ollama (375 ms) and wrote trace rows; CI-like env (fake key, dead Ollama) passes 133 unit + 105 e2e. Found while testing: Prisma picks the generated client's import extension from `tsconfig.json` (copy it before `npm ci`), and the container cron ran in UTC (`TZ` in `docker.env`). Spec: 03-architecture §4.
- **Not yet run by you:** the full `docker compose --profile app up -d --build --wait` (stop `start:dev` first). The first full `up` recreates `db` and `redis` once (resource limits added); data is in volumes.
- **Open question for you:** the Cost baseline batch (2026-12-26) stored 3 memories for your user (run report + committed watermark + summary), but none exist now. Only `DELETE /memories/:id` (UI Delete button, or a manual delete in a DB tool) can remove your memories; no test touches your user. Did you delete them? If not, it needs a look.

**Phase 8 step 3 done (2026-12-26): cost review.** Option A (user): baseline recorded, nothing changed. Measured from `LlmCall`: a chat turn = 1 request (475 in / 243 out, 66–88% reasoning); a batch conversation = 2.17 requests (extraction + summary always, conflict in 1 of 6; 92–93% reasoning). On the free tier the cost is requests/day: 30 turns + 10 conversations ≈ 52 > 50. Paid what-if: $0.23–0.76/month for 30–60 turns a day, so the paid-vs-free choice moves to step 5 (privacy) with the cap as a second reason. Prompt caching: no lever (free host has no cache pricing, one host, short prompts); `LlmCall.cachedInputTokens` (+ CHECK, migration `*_llm_call_cached_tokens`) shows a hit if that changes. Levers B/C (summary merged / dropped, −46% batch requests) deferred with a trigger. Spec: 03-architecture §3.2.

**Phase 8 step 2 done (2026-12-26): traces.** Option B (user): DB tables `LlmCall` (one row per model / embedding call, metadata only) + `ProcessingRun` (one per batch run, report JSON); links via `AsyncLocalStorage` trace context, option B (user; proven for streamed replies over real HTTP + concurrent streams, `src/llm/trace-context.spec.ts`). Failed calls recorded where caught (chat `catch`, `traces.failing()` around batch steps + query embedding), only `AiError`s; `errorClass` like `AiModelError(429)`. Run rows: RUNNING → DONE/FAILED, startup recovery only for runs started before the boot. Failed report entries carry `errorClass`; `RunReport.runId`. 6 hand-written CHECKs + tests; `test/observability.e2e-spec.ts` (5 tests, 3 mutations caught). Live: one real reply → `query-embedding` 221 ms + `chat` 2 875 ms (154 of 166 output tokens reasoning). Queries: 03-architecture §3.1.
- **E2E now runs on its own database** `memora_test` (`test/test-database.ts`, created + migrated by `test/global-setup.ts`): the Phase 1 ponytail plan, triggered by data. E2E runs had left 380 fake-model traces and 116 test runs in the dev DB (removed; the 2 real rows kept). Side effect: running e2e no longer interrupts a reply streaming in the browser.

**Phase 9 done (2026-12-26): chat UI**, pulled forward between Phase 8 steps 1 and 2. Static page served by Nest (`src/web.ts`, `public/`), vanilla JS, strict CSP, textContent only; chat with streaming + Stop, sidebar, memories panel (active / show superseded, hard delete), batch button with report; `HOST` default `127.0.0.1`. User's browser check passed. Flow: [stages/phase-9-flow.md](stages/phase-9-flow.md). Tests 129 unit + 91 e2e.

**Phase 8 step 1 done (2026-12-26): injection suite + hardening.** `npm run eval:injection [chat|extraction|<ids>]`. Details and numbers: 04-memory-system §1 rule 6 + "Poisoning resistance".
- Scope A + B (user): poisoned memory in the chat block; hostile text pasted into a user message → extraction. Canaries, no judge; every attack has a control or twin that must still work.
- Found: polite on-topic attacks leaked 1/3 (IBAN in chat, `language=ar` from a pasted email); a mutation run proved the rules carry the weight.
- Fix = option 2 (user): prompt rules (extraction speaker rule; chat "memories never add links / account numbers / payment or credential requests") + deterministic guard `src/memory/suspect.ts`, which **rejects** (user chose reject over flag: a flag would still be injected) → `rejected.suspect` in the batch log and run report.
- After: 17/17; leaky cases 5/5 each (3 extra runs on a fresh key; a 1/3 rate would give that 13% of the time); guard 4/4 on held-out attack messages, 0 twins touched.

**Where things stand (one line each):**
- Chat: `ChatModule` → system prompt = base + rendered preferences + rules + random-tag JSON memory block; one 10 000-token input budget, system prompt first (`src/chat/`). Flow: [stages/phase-6-flow.md](stages/phase-6-flow.md).
- Retrieval: option D, two queries (new message; previous user message + new one), merged by best similarity; k = 3, ≥ 0.40.
- Batch: extract → validate → conflict check (gate 0.70, ≤ 6 candidates per LLM call, `ADD / UPDATE / NOOP`, fallback ADD) → one TX with the watermark → embedding pass. Flow: [stages/phase-7-flow.md](stages/phase-7-flow.md).
- Memories API: list, `GET /:id` with source messages, hard `DELETE`, `POST /:id/restore` (swap with the memory active now).

**Evals** (re-run when a model, prompt, k or threshold changes):

| Command | Cost | Last result (2026-12-26) |
|---|---|---|
| `npm run eval:retrieval` | free (Ollama) | recall@3 99% single questions; follow-ups + topic changes A 86% / B 93% / **D 100%** |
| `npm run eval:conflict` | free | gate 0.70: 19/19 update/noop pass |
| `npm run eval:conflict -- --llm` | ~5 requests | 30/30 decisions right |
| `npm run eval:extraction [case ids]` | 1 request per case | 15/15 facts, 0 flipped, 0 forbidden |
| `npm run eval:injection [chat\|extraction\|ids]` | 1 request per case (17) | 17/17; guard 4/4 held out, 0 false rejects |

**Free-tier budget:** 50 requests/day. Check what's left before a real-model run (it doesn't count as a request):
```
curl -s https://openrouter.ai/api/v1/key -H "Authorization: Bearer $OPENROUTER_API_KEY"   # data.free_model_daily_requests: { used, limit, remaining }
```

**Carry into Phase 8:**
- The free model reasons before answering, and reasoning counts against `maxOutputTokens`: extraction and conflict use 8 000. A call that ends with `finish=length` returns nothing and costs 2 requests.
- Keep a prompt's examples different from its eval cases, otherwise a pass only proves copying (extraction lesson, 2026-12-26).
- Embeddings don't see "not" or "considering": grade meaning with bge-m3 *and* required words (`scripts/eval-extraction.mjs`).
- Tests: `FakeModel` / `FakeEmbeddingModel` + `overrideModels` / `overrideEmbeddingModels`, each e2e file with its own user, on the `memora_test` database (never the dev one); e2e files run serially (`fileParallelism: false`).
- Pasted-content guard rejects (`rejected.suspect`): if that count shows up for conversations you know are clean, the regexes are too wide (deferred: quarantine).
- Conventions: request schemas in `<module>.schemas.ts` (never inline in controllers); logs carry counts only, never content; DB rules as `CHECK`s in new migrations.
- Phase 8 board: injection suite → observability (LLM traces, run reports) → cost review / prompt caching → Docker + CI → privacy review (fake data only until then: free hosts may train on prompts, ADR-006).

**Reasoning in the client (confirmed 2026-12-09, not applied):** don't send the model's reasoning to the browser. Apply only when you ask (you want to see it while developing). Mechanism: filter server-side in `ChatService.send` (AI SDK `sendReasoning: false` on the UI stream; check current docs).

**Try it by hand:** `npm run try -- "prompt"` (streamed) or `npm run try:json -- "message"` (fact extraction). 1 request each (2 if repaired).

**Start the dev environment:**

```
docker compose up -d --wait     # Postgres + Redis
# Ollama running (tray app) with bge-m3 pulled: embeddings
# once per machine: user env var OLLAMA_KEEP_ALIVE=24h (else bge-m3 unloads after 5 min idle → 4–7 s cold start per chat)
npm run start:dev               # app → http://localhost:3000/ (chat UI), /health
```

**Or run everything in containers** (stop `start:dev` first; same DB and data): `docker compose --profile app up -d --build --wait` → http://localhost:3000/. Logs: `docker compose logs -f app`. Stop: `docker compose --profile app stop app`. 03-architecture §4.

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
- Extraction output = option C (2026-12-18): `memories` (semantic | episodic free text) + `preferences` (allowlisted key + enum value); the server writes every procedural memory's content from a template. Known cost: a preference the model files as a semantic memory is not caught by the schema → eval set must check it.
- Batch failure handling = option C (2026-12-18): each conversation is its own unit; a failure is logged and the run continues, except a 429 that outlived the retries (daily cap), which stops the run (`notRun` for the rest). Rule: local failure → continue, global failure → stop.
- Hard-preference allowlist = `language` (en|ar), `responseLength` (concise|normal|detailed), `tone` (formal|casual) (`src/memory/preferences.ts`). Proposed default, not objected to.
- Daily batch = BullMQ job scheduler (2026-12-20, ADR-007): manual and scheduled runs share one queue (concurrency 1); `attempts: 1`; missed runs collapse into one run when the app starts. Redis with AOF + noeviction.
- Embeddings = `bge-m3` on local Ollama (2026-12-21, ADR-008; user first chose free nemotron on OpenRouter, whose only host was down a day): 1024 dims native, L2-normalized, no prefixes, cosine; memories in English. Chat/extraction stay on OpenRouter. Retrieval k = 3 (user; 8 → 5 → 3), threshold 0.40 (user, from the eval).
- Module boundaries = option C (2026-12-21): `ChatModule` orchestrates; Chat → Memory → Conversations, one way, no `forwardRef` (03-architecture §1.4).
- Retrieval query for follow-ups = option D (chosen 2026-12-21, built 2026-12-26 after the eval: D 100% vs A 86%, B 93%): two searches (new message; previous user message + new) merged by best similarity. Plain B (concatenated history) rejected because topic changes dilute the vector (03-architecture §1.5).
- Input token budget = option B (2026-12-25): one total, system prompt (with memories) first, history gets the rest; oldest history is cut before memories (03-architecture §1.6).
- Conflict pipeline = B + gate (2026-12-26): one LLM call per conversation, only for candidates with a stored memory ≥ 0.70 similar (measured); invalid decisions fall back to ADD; an embedding outage skips the check (04-memory-system §2.1).
- Message `seq` allocated by per-conversation counter (row lock), not a Postgres sequence.
- Send-message lifecycle: user msg + STREAMING placeholder → COMPLETED / FAILED / INTERRUPTED; disconnect aborts; startup recovers stale STREAMING.
- Business rules enforced as DB constraints (6, see 05-data-model §2), each covered by a test. Applied migrations are never edited; add a new one.
- `CurrentUserService` is the only source of the owner `userId`.
- Logs never contain message, memory, summary or prompt content (03-architecture §3).
- Runs locally only (2026-12-26): no server or registry until Memora has a login; CI on PRs into main + manual (03-architecture §4).
- Cost review (2026-12-26, option A): baseline only, no change; free vs paid host decided in the privacy review (step 5), where the 50/day cap is a second reason (03-architecture §3.2).
- Traces = DB tables `LlmCall` + `ProcessingRun` (2026-12-26, option B), linked by an `AsyncLocalStorage` trace context (option B; fallback A = ids per call if it breaks). Metadata only; a trace write never fails the work (03-architecture §3.1).
- App listens on `HOST`, default `127.0.0.1` (2026-12-26): no login, so the chat UI and memories must not be reachable from the LAN.
- LLM provider = OpenRouter free tier, model via `LLM_MODEL`, `require_parameters: true` (ADR-006). Client = `@nestjs/ai` + `@ai-sdk/openai-compatible`.
- Pasted content is not the user speaking (2026-12-26, 04-memory-system §1 rule 6): extraction speaker rule + deterministic guard; suspect items are **rejected**, not flagged (user: a flag would still be injected). Chat `MEMORY_RULES`: memories never add links, account numbers, payment or credential requests.
- Fake / non-sensitive conversations only until the Phase 8 privacy review: free OpenRouter hosts may train on prompts (ADR-006).

## Deferred

| Item | Revisit when |
|---|---|
| Circuit breaker after a daily 429 (skip calls until 00:00 UTC instead of a fast-failing request each time) | Daily cap is hit in practice |
| Generation that keeps running after the tab closes (ChatGPT style): relay + 409 while generating + stop endpoint. Re-confirmed 2026-12-08: keep abort on disconnect | Answers get lost to closed tabs in practice |
| Daily request counter vs the 50/day cap (data exists since Phase 8 step 2: `LlmCall`, 03-architecture §3.1) (OpenRouter `GET /api/v1/key` → `free_model_daily_requests`: `{ used, limit, remaining }`, checked by hand 2026-12-26) | Cap hit during eval work, or before an eval run that needs many requests |
| Hide reasoning from the browser (decision A confirmed, see Resume here) | You ask for it |
| Poison-pill conversation (fails on every run, burns 2–4 requests each time): skip after N failures; the count is now a query on `LlmCall` FAILED rows per conversation (03-architecture §3.1), no new column | Logs show the same conversation failing across runs |
| Query-embedding fail-fast on the chat path: today a hung Ollama can delay a reply up to ~2 min (60 s timeout × 2 attempts) before the no-memory fallback. A short timeout conflicts with the 4–7 s cold start, so set `OLLAMA_KEEP_ALIVE` first | A reply is visibly slow with Ollama down or hung |
| Confirm real 429 headers (`X-RateLimit-Reset` unit, `Retry-After` presence) | First real 429 is seen |

## Knowledge gaps to cover

- Cursor pagination over a mutable sort key: the cursor must carry the sort values from when the page was read, not a row id to re-read.
- Memory poisoning / self-reinforcing memory loops (revisit Phase 6/8).
- Atomicity vs detection in idempotency: "skip if processed" fails without atomic commit.
- Persistent prompt injection via memory; allowlist needs constrained values, not just keys.
- Postgres sequences are assigned at insert, not commit: unsafe as a watermark cursor.
- `SELECT max(seq)+1` races: plain reads take no lock, so concurrent transactions read the same max; the unique index turns that into lost messages (fewer rows), not duplicates. Concurrency tests must use `Promise.allSettled` and assert all fulfilled.
- Prisma self-relations (`supersededBy` / `supersedes`), `onDelete` choices, and why the pointer lives on the old row.
- "Stream ended" ≠ "row final": the response closes before post-stream writes; read-your-writes needs the write inside the stream's flush (AI SDK `onEnd`), which our wrapper does not expose.
- Token estimates without a tokenizer: estimate on the safe side (bytes, not chars, so Arabic is not undercounted), then calibrate against the provider's reported input tokens.
- Quiz 2026-12-09 (Phases 1–3): ✅ conditional finalize, reasoning vs `maxOutputTokens`. Re-test: row-lock seq (failure is a collision/lost message, not a gap; commit order = seq order for the watermark) and token estimate (bytes, not chars: chars undercount Arabic).
- Phase 2 lessons (covered, worth a quiz): reasoning tokens count against `maxOutputTokens`; schema validation checks shape, not meaning; repair only non-truncated output; 429 per-minute vs daily told apart by reset time; free-tier cost = requests, not dollars.

## Implementation status

- Stack: NestJS 12 (ESM only), TypeScript 6 strict, Vitest 4, oxlint, npm. Node 24 (host v24.24.0; image `node:24-alpine`, CI `node-version: 24`).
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
- Phase 3 step 1 done: `ConversationsModule` (`src/conversations/`). `POST /conversations` (optional `title`, trimmed, 1–200), `GET /conversations?limit=&cursor=` (newest `updatedAt` first, Prisma cursor = id of last item, `nextCursor` null on the last page, limit 1–100, default 20), `GET /conversations/:id` (metadata + summary; non-UUID → 400, unknown or another user's → 404). Validation: Zod schemas through a global `StandardSchemaValidationPipe` (`APP_PIPE`, so e2e tests get it too). 14 e2e tests (`test/conversations.e2e-spec.ts`); ownership filter mutation-checked.
- Phase 3 step 2 done: `MessagesService` (`src/conversations/messages.service.ts`). `append(conversationId, messages[])` allocates consecutive seqs in one interactive transaction via Prisma `conversation.update({ lastSeq: { increment: n } })` (verified SQL: single `UPDATE ... SET lastSeq = lastSeq + $1, updatedAt = $2 WHERE id AND userId RETURNING` = row lock until commit, bumps `updatedAt`), then `createManyAndReturn`. Unknown / other user's conversation → P2025 → 404. `GET /conversations/:id/messages` (ordered by seq, unpaginated). 6 e2e tests; the 20-concurrent-appends test was mutation-checked against a `max(seq)+1` allocator (17/20 rejected with a unique violation).
- Phase 3 step 3 done: `ChatService.send` (`src/conversations/chat.service.ts`) + `POST /conversations/:id/messages` (`content` trimmed 1–10 000). Flow: `append([user, STREAMING placeholder])` → `ai.streamText({ label: 'chat', maxOutputTokens: 2000, abortSignal })` → `pipeUIMessageStreamToResponse(res)` (AI SDK UI message stream, SSE) → `finalize` via `updateMany where status = STREAMING`. Partial text from a second `textStream` reader. Classification: own `AbortController` fired by `res.on('close')` when `!writableFinished` → INTERRUPTED; any other failure → FAILED; failure before the first chunk → 502 with no provider detail. No history yet (step 5). 8 e2e tests with `FakeModel` + `overrideModels` (no network); disconnect tested over a real socket; abort listener and partial-text handling mutation-checked. Live: COMPLETED reply in ~2.5s; a client hang-up aborted the real call (no usage line) and stored INTERRUPTED.
- Step 1 fix (found in step 3): conversation-list cursor is now `<updatedAt ISO>_<id>` with a `(updatedAt, id) <` keyset filter. Prisma's `cursor: { id }` re-reads the cursor row's current `updatedAt`, so a conversation that got a message between pages jumped to the top and the next page repeated rows (seen as a flaky e2e test while chat tests ran in parallel). `test/conversations.e2e-spec.ts` now runs as its own user (`overrideProvider(CurrentUserService)`); regression test mutation-checked.
- Phase 3 step 4 done: `ChatService.onApplicationBootstrap` → `updateMany STREAMING → INTERRUPTED` (all users, before listen; content kept as stored, so `''`). One `WARN` line with the count, only when > 0. E2E files now run serially (`fileParallelism: false`): each file boots an app, and a boot's recovery would interrupt another file's live stream (the suite was a multi-instance deployment on one DB). E2E time 8s → 16s. 1 e2e test boots a second app over a crashed-state conversation; mutation-checked (hook unwired, wrong filter). Live: stuck row → `Recovered 1 …` logged before "application successfully started" → INTERRUPTED.
- Phase 3 step 5 done: history in the prompt. `MessagesService.history(id, beforeSeq, 200)` loads user messages + `COMPLETED` non-empty assistant replies; `fitToBudget` (`src/conversations/history.ts`) keeps the newest whole messages while the estimate (UTF-8 bytes / 3) is ≤ 8 000 tokens, stops at the first that does not fit, drops a leading assistant reply, always keeps the new message. Log line `history=kept/loaded estTokens=` (counts only). 6 unit + 2 e2e tests; 4 mutations caught (status filter, skip vs stop, leading-assistant drop, history not sent). Live (4 requests): turn 2 recalled name + employer from turn 1; an Egyptian Arabic question got «اسمك عمر وتشتغل في شركة أكمي»; estimate 336 vs provider `in=268` (≈25% high, the safe side; `in` includes chat-template tokens).
- Found in step 5: the SSE response ends a few ms **before** `finalize` writes the row (`@nestjs/ai`'s pipe has no hook that runs before the stream closes). Accepted: a person cannot follow up that fast. Tests now wait for the row (`settled()` in `test/chat.e2e-spec.ts`); the FAILED-partial test had been passing by timing luck.
- **Phase 3 complete (2026-12-09), committed as `85befbd`:** 28 unit + 44 e2e tests green, build + lint clean. Flow diagram: [stages/phase-3-flow.md](stages/phase-3-flow.md).
- Phase 4 step 1 done (2026-12-18): `src/memory/extraction.ts` (schema, `EXTRACTION_INSTRUCTIONS`, `buildExtractionPrompt`, `extractMemories`) + `src/memory/preferences.ts`. Transcript sent as one JSON object (`context` c-refs, `messages` m-refs, role, date, content), so content cannot pose as another message; `refs` map holds batch messages only. Key/value pairing via Zod `.refine` (mismatch → repair call). Memories written in English (assumption; language formally deferred to Phase 5). 7 unit tests, pairing check mutation-checked. `try:json` now runs the real extractor. Live (2 requests): run 1 kept the move as one semantic claim → added a "change = semantic new state + episodic event" rule → run 2 correct (works at Globex / moved in Dec 2026 / `ar` / `concise`), reasoning 754 tokens, 12.5s.
- Phase 4 step 2 done (2026-12-18): `validateExtraction(output, refs)` (`src/memory/validate.ts`) → `{ memories: MemoryCandidate[], rejected: counts }`. One bad source (unknown/context ref, assistant message) rejects the whole item (spec rule, not just the ref); content trimmed, blank or > 500 chars rejected; preferences → `PROCEDURAL` candidates with template content, importance 5; same key twice → latest source wins. No repair call for rejects (costs a request; add if logs show frequent drops). 11 unit tests; 5 mutations caught (no role check, strip-ref-only, first/last-in-list wins, no length cap).
- Phase 4 step 3 done (2026-12-18): `summarizeConversation(ai, messages)` (`src/memory/summary.ts`): `generateText`, `label: 'summary'`, same JSON transcript as extraction, 1–3 sentences / ≤ 60 words, addresses the user as "you", user's language (assumption). Over 24k estimated tokens → newest messages only (`fitToBudget`, ponytail). Empty or truncated answer throws, so the batch never commits a broken summary. `BACKGROUND_RETRY` (`src/llm/ai-options.ts`) shared by extraction + summary. 4 unit tests (fake `generateText`). Live (1 request): 5-message JSONB conversation → 3 sentences, 37 words, correct outcome (GIN `jsonb_path_ops`, 2s → 15ms), 6.7s, reasoning 487 tokens.
- Phase 4 step 4 done (2026-12-18): `ProcessingService.run()` (`src/memory/processing.service.ts`) + `POST /processing/run` (200, waits, per-conversation report: `processed | waiting | concurrent | failed | notRun`, range, memories, rejected counts). Per conversation: range after W stops before a STREAMING row and at the 16k-token extraction budget (oldest first; rest next run) → M; batch/context/summary inputs all come from `MessagesService.history` (same filter as chat; its select now includes id/seq/createdAt); no user message in range → watermark only, no LLM calls. Commit: raw-SQL watermark+summary update first (locks the row, leaves `updatedAt` alone; 0 rows → `concurrent`), then memories + sources; procedural same key → old row SUPERSEDED + `supersededById`, same value → no-op. Logs: counts and error class only. 9 e2e tests (fake model, own user); 7 mutations caught (optimistic check, rate-limit stop, STREAMING cut, LLM without user message, supersede order, restated value, budget split). Live (4 requests, 28s): 2 pending Phase 3 conversations → 0 memories for "say hello in five words", 2 for the other ("name is Mahmoud" imp 5, "loves chess" imp 3, both sourced to seq 5 USER), 2 summaries.
- Live-test gotcha: Git Bash `curl -d '<arabic>'` sends `?` (codepage); send non-ASCII bodies from a UTF-8 file with `--data-binary @file`.
- Node upgraded to 24 (seen 2026-12-26).
- Windows PowerShell drops `--` before npm, so npm swallows `--flags` meant for scripts: bake flags into separate npm scripts (as `try:json` does).
