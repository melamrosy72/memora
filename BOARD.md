# Memora — Board

Legend: `[x]` done · `[ ]` todo · **→** current step
Decisions, knowledge gaps and status notes live in [PROGRESS.md](PROGRESS.md).

| Phase | Status | Estimate |
|---|---|---|
| 0 · Specs | ✅ Done | — |
| 1 · Foundation | ✅ Done | ~2–3h |
| 2 · LLM Integration | ✅ Done | ~3–4h |
| 3 · Conversations | ✅ Done | ~3–4h |
| 4 · Memory Extraction | ✅ Done | ~1–2 days |
| 5 · Embeddings & Retrieval | ✅ Done | ~1 day |
| 6 · Context Injection | ✅ Done | ~0.5–1 day |
| 7 · Lifecycle & Quality | ✅ Done | ~1–2 days |
| 8 · Production Readiness | 🔄 4/5 | ~1–2 days |
| 9 · Chat UI (pulled forward) | ✅ Done | ~0.5 day |

Total ~8–12 working days. Phases 4 and 7 are the most likely to overrun (prompt iteration).

---

## Phase 0 · Specs ✅
- [x] Pipeline shape (ADR-001)
- [x] Memory unit & lifecycle (ADR-002, ADR-003)
- [x] Processing unit & idempotency (ADR-004)
- [x] Context assembly & trust (ADR-005)
- [x] Data model
- [x] APIs & chat lifecycle

## Phase 1 · Foundation ✅
- [x] NestJS scaffold, strict TS, env-validated config
- [x] Docker Compose: Postgres (`pgvector/pgvector` image)
- [x] Prisma schema + first migration + raw-SQL constraints + tests that constraints reject bad rows
- [x] Seed single user; `MEMORA_USER_ID` config
- [x] Logging, health endpoint (Vitest already set up by scaffold)

**Done when:** `docker compose up` → migrate → tests green.

## Phase 2 · LLM Integration ✅
- [x] Provider + model choice (ADR-006); LLM client module
- [x] Completion with timeout + retry on retryable errors only
- [x] Streaming
- [x] Structured output with schema validation (output treated as untrusted)
- [x] Token usage + cost logging per call (tokens only; cost when a paid model is used)

**Done when:** one streamed reply and one validated structured output work.

## Phase 3 · Conversations ✅
- [x] Conversation endpoints (create / list / get)
- [x] Message insert with per-conversation `seq` counter + ordering test
- [x] Send-message SSE stream + lifecycle (STREAMING → COMPLETED / FAILED / INTERRUPTED), abort on disconnect
- [x] Startup recovery of stale STREAMING rows
- [x] Conversation history in prompt within a token budget

**Done when:** you can chat with Memora (no memory yet).

## Phase 4 · Memory Extraction
- [x] Extraction prompt + output schema (`m1` refs)
- [x] Validator: refs exist, user role, in `(W, M]`, enum preferences
- [x] Summary generation
- [x] Batch run: watermark + atomic commit + optimistic check; `POST /processing/run`
- [x] `GET /memories` for inspection; scheduling: BullMQ job scheduler (ADR-007)
- [x] Phase 4 "done when" check (real model, `kill -9` mid-run → stalled job re-run, memories once) + `stages/phase-4-flow.md`

**Done when:** chat → run batch → correct memories with sources, including after a simulated crash and retry.

## Phase 5 · Embeddings & Retrieval
- [x] Embedding model + dimension + memory language (ADR-008: `bge-m3` on local Ollama, 1024, English; first chose free nemotron, its host was down a day)
- [x] Migration: `embedding` column + partial HNSW index on `ACTIVE`
- [x] Embed in batch: own pass after the commits + backfill of NULL vectors (spec §3 step 4); real-model check pending: free host down on 2026-12-20
- [x] Single retrieval method (user, active, non-procedural, top-k, threshold) + superseded-never-returned test
- [x] Small hand-written eval set; recall@5 99% (Arabic/Egyptian 100%), `npm run eval:retrieval`; k = 3, threshold 0.40
- [x] `stages/phase-5-flow.md`

## Phase 6 · Context Injection — loop closes
- [x] Prompt assembler: base + rendered prefs + memory rules + nonce'd memory block; `ChatModule` orchestrator (03-architecture §1.4–1.5)
- [x] Escaping + injection tests (closing tag, instructions inside memory): `src/chat/prompt-injection.spec.ts` + DB-level e2e
- [x] Token budget split: option B, one 10 000 input budget, system first (`src/chat/budget.ts`) + 500-char `Memory_content_length_check`
- [x] End-to-end test: fact in conversation A → batch → used in conversation B (`test/memory-loop.e2e-spec.ts`)
- [x] `stages/phase-6-flow.md`

**Done when:** the full memory loop works (core MVP).

## Phase 7 · Lifecycle & Quality
- [x] Conflict pipeline: B + gate (0.70, `npm run eval:conflict`), one LLM call per conversation, `ADD / UPDATE / NOOP` validated, fallback ADD (`src/memory/conflict.ts`)
- [x] Procedural same-key supersede (done early in Phase 4 step 4: the unique index requires it)
- [x] Delete, restore (swap, follows the chain to the active memory), `GET /memories/:id` with sources
- [x] Extraction-quality and dedupe eval sets: conflict 30/30 (`eval:conflict`), extraction 13/14 facts, 0 flipped, 0 forbidden (`eval:extraction`)
- [x] Retrieval query option D: 14 follow-up + topic-change eval cases (A 86%, B 93%, D 100%), two searches merged by best similarity (03-architecture §1.5)
- [x] Deferred items only where data justifies: reviewed 2026-12-26, none justified; chunking closed (built in Phase 4)
- [x] `stages/phase-7-flow.md`

## Phase 8 · Production Readiness
- [x] Memory-poisoning / prompt-injection suite (`npm run eval:injection`): leaks found (1/3), fixed with prompt rules + pasted-content guard that rejects (`src/memory/suspect.ts`)
- [x] Observability: `LlmCall` + `ProcessingRun` tables, `AsyncLocalStorage` trace context, failed calls recorded where caught; e2e moved to its own `memora_test` DB
- [x] Cost review (03-architecture §3.2): free tier = requests/day; paid ≈ $0.23–0.76/month; prompt caching no lever (free host, short prompts); `cachedInputTokens` tracked; option A: no change
- [x] Docker + CI: local only (compose `app` profile, `Dockerfile` with a `migrate` target, 448 MB), CI on PRs (checks → e2e, fake models)
- [ ] **→** Privacy review: data minimization to provider, secrets handling

## Phase 9 · Chat UI (pulled forward, 2026-12-26) ✅
Runs between Phase 8 steps 1 and 2: a test harness to chat by hand. Option A (user): static page served by Nest (`public/`, `useStaticAssets`), vanilla JS, no new packages, no build step. Frontend only: the API already covers it.
- [x] Serve `public/` (CSP, e2e test through the same `serveWebUi` as `main.ts`) + chat page: conversation sidebar, history, streamed reply, Stop, test-data banner
- [x] Memories panel (active by default, "Show superseded", hard delete with confirm) + "Run memory batch" button with a report summary; `HOST` env (default `127.0.0.1`: no login, so not on the LAN)
- [x] Manual check in the browser (user, 2026-12-26: worked as expected) + `stages/phase-9-flow.md`

**Done when:** you can chat, stop a reply, run the batch and see/delete memories from the browser; Phase 8 step 2 resumes after.
