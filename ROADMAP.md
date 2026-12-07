# Memora — Roadmap

Estimates assume phases go roughly to plan. Phases 4 and 7 are the most likely to overrun (prompt iteration).

## Phase 0 · Specs — Done

## Phase 1 · Foundation (~2–3h)
1. NestJS scaffold, strict TS, env-validated config
2. Docker Compose: Postgres (`pgvector/pgvector` image)
3. Prisma schema + first migration + raw-SQL constraints + tests that constraints reject bad rows
4. Seed single user; `MEMORA_USER_ID` config
5. Logging, Jest setup, health endpoint

**Done when:** `docker compose up` → migrate → tests green.

## Phase 2 · LLM Integration (~3–4h)
1. Provider + model choice (ADR-006); LLM client module
2. Completion with timeout + retry on retryable errors only
3. Streaming
4. Structured output with schema validation (output treated as untrusted)
5. Token usage + cost logging per call

**Done when:** one streamed reply and one validated structured output work.

## Phase 3 · Conversations (~3–4h)
1. Conversation endpoints (create / list / get)
2. Message insert with per-conversation `seq` counter + ordering test
3. Send-message SSE stream + lifecycle (STREAMING → COMPLETED / FAILED / INTERRUPTED), abort on disconnect
4. Startup recovery of stale STREAMING rows
5. Conversation history in prompt within a token budget

**Done when:** you can chat with Memora (no memory yet).

## Phase 4 · Memory Extraction (~1–2 days)
1. Extraction prompt + output schema (`m1` refs)
2. Validator: refs exist, user role, in `(W, M]`, enum preferences
3. Summary generation
4. Batch run: watermark + atomic commit + optimistic check; `POST /processing/run`
5. `GET /memories` for inspection; scheduling (decide BullMQ vs `@nestjs/schedule`)

**Done when:** chat → run batch → correct memories with sources, including after a simulated crash and retry.

## Phase 5 · Embeddings & Retrieval (~1 day)
1. Embedding model + dimension + memory language (ADR)
2. Migration: `embedding` column + partial HNSW index on `ACTIVE`
3. Embed in batch, before the commit transaction
4. Single retrieval method (user, active, top-k, threshold) + superseded-never-returned test
5. Small hand-written eval set; measure recall@k

## Phase 6 · Context Injection (~0.5–1 day) — loop closes
1. Prompt assembler: base + rendered prefs + memory rules + nonce'd memory block
2. Escaping + injection tests (closing tag, instructions inside memory)
3. Token budget split: memories vs history
4. End-to-end test: fact in conversation A → batch → used in conversation B

**Done when:** the full memory loop works (core MVP).

## Phase 7 · Lifecycle & Quality (~1–2 days)
1. Conflict pipeline: top-k similar → LLM `ADD / UPDATE / NOOP`
2. Procedural same-key supersede
3. Delete, restore (swap), `GET /memories/:id` with sources
4. Extraction-quality and dedupe eval sets
5. Deferred items only where data justifies (pre-filter, chunking, importance policy)

## Phase 8 · Production Readiness (~1–2 days)
1. Memory-poisoning / prompt-injection test suite
2. Observability: LLM call traces, batch run reports
3. Cost review; prompt caching where the provider supports it
4. Dockerize app + CI
5. Privacy review: data minimization to provider, secrets handling

**Total:** ~8–12 working days.
