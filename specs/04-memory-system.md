# 04 — Memory System

**Status:** In progress (Phase 0)

---

## 1. Processing Pipeline — Confirmed ([ADR-001](decisions/ADR-001-extraction-source.md))

The background batch reads **raw conversation messages** and produces two independent outputs:

| Output | Read from | Purpose | Authority |
|---|---|---|---|
| **Memories** | Raw messages | Long-term facts about the user; retrieved and injected into future prompts | Source of truth for context injection |
| **Conversation summary** | Raw messages | Reference context: shown when the user opens an old conversation or asks what it was about | Display / reference only |

### Rules

1. Memories are **never** extracted from summaries.
2. Only **user messages** are evidence for a memory. Assistant messages are passed to the extractor as context only, to prevent the assistant's guesses from becoming stored "facts".
3. Every memory cites its source messages. The LLM receives short refs (`m1`, `m2`, …) that the server maps back to message IDs. A memory that cites an unknown ref or a non-user message fails validation.
4. Summary and memories may disagree. For injection, memories win.
5. Extractor output includes per-memory `type` and `importance`. MVP policy: store every memory that passes validation, regardless of importance.

### Summary granularity — Confirmed

One summary **per conversation**. Goal 3 in the overview ("daily conversation summaries") means *summaries produced by the daily batch*, not one summary per calendar day.

How a summary is refreshed when a conversation continues on a later day → topic 3 (processing unit & trigger).

---

## 2. Memory Unit & Lifecycle

### 2.1 Memory Unit — Confirmed ([ADR-002](decisions/ADR-002-memory-unit.md))

A memory is an **atomic statement**: one natural-language claim per row.

Every memory must be:

1. **One claim.** Compound sentences are split into separate memories.
2. **Self-contained.** Understandable without its source conversation: explicit subject ("The user …"), no pronouns or "this/that" referring to conversation context.
3. **Qualifier-preserving.** Hedges ("considering"), negation, and time references are kept.

Every memory carries: `type` (semantic | episodic | procedural), `importance`, and ≥1 source reference to a **user** message (see §1 rules).

**Procedural memories** additionally carry an allowlisted preference `key` and enum `value` ([ADR-005](decisions/ADR-005-procedural-memory-trust.md)). A procedural candidate that fits no key is stored as a **semantic** memory (soft preference). Procedural conflicts are deterministic: same key → supersede.

**Conflict detection approach for semantic memories (implementation in Phase 7):** embed candidate → vector-search top-k similar active memories of the same owner → LLM decides `ADD | UPDATE | NOOP`.

### 2.2 Lifecycle — Confirmed ([ADR-003](decisions/ADR-003-memory-lifecycle.md))

Memories are **superseded, never overwritten** by the processing pipeline.

| Status | Meaning | Retrieved for injection? |
|---|---|---|
| `active` | Current belief | Yes |
| `superseded` | Replaced by a newer memory; `supersededById` points to it | No |

Rules:

1. Only **semantic** and **procedural** memories can be superseded (`UPDATE`). **Episodic** memories record events and are never superseded; the conflict pipeline may only `ADD` or `NOOP` them.
2. The `status = 'active'` filter lives in **one** retrieval method. No other code path queries memories for injection.
3. The vector index is a **partial index** on `status = 'active'` (avoids post-filter result loss in approximate search; makes unfiltered queries visibly slow).
4. Required test: a superseded memory is never returned by retrieval.
5. The user can reactivate a superseded memory (undo a wrong `UPDATE`).

**Retrieval (Phase 5 step 4):** `RetrievalService.retrieve(query, k = 3, minSimilarity = 0.4)` in `src/memory/retrieval.service.ts` is that one method. It embeds the query text as written (bge-m3: no prefixes), then `WHERE userId AND status = 'ACTIVE' AND type <> 'PROCEDURAL' AND embedding IS NOT NULL ORDER BY embedding <=> q LIMIT k`, then drops results under the threshold. Procedural memories are excluded because they are rendered by key as trusted text (ADR-005). `k` = 3 and threshold = 0.40 were set from the eval (ADR-008 evidence): recall@3 = recall@5 = 99%; recall drops at 0.50. The threshold barely filters with bge-m3, so at most 3 memories reach a prompt. Known limit: HNSW filters `userId` / `type` after the index scan, so with many filtered-out rows it can return fewer than `k`; irrelevant for one user, revisit with pgvector iterative scans (`hnsw.iterative_scan`) if multi-user.

**User-initiated delete — Confirmed:** **hard delete** ("forget" means gone). Source links cascade. Memories it superseded keep `status = superseded` with `supersededById` set to null (they are not reactivated). No undo for user deletes in the MVP.

---

## 3. Processing Unit & Crash Safety — Confirmed ([ADR-004](decisions/ADR-004-processing-watermark.md))

**Unit:** per-conversation watermark. Each conversation stores `processedUpTo` (a message `seq`). A run processes only messages with `seq > processedUpTo`.

**Trigger:** daily BullMQ job scheduler + a manual trigger endpoint for development, both on one queue so runs never overlap ([ADR-007](decisions/ADR-007-processing-schedule.md)).

### Run algorithm

1. Read watermark `W`. Select messages with `seq > W`, capture max `seq` as `M`.
2. Outside any DB transaction: LLM extraction → validation → conflict decisions; LLM summary generation.
3. In **one** DB transaction:
   - insert memories + source links, apply supersedes, upsert conversation summary;
   - `UPDATE conversation SET processedUpTo = M WHERE id = :id AND processedUpTo = W`;
   - if 0 rows updated → rollback (another run already committed this range).
4. **Embedding pass**, once per run after all conversations (skipped when the run stopped on a rate limit): up to 256 non-procedural memories with `embedding IS NULL`, one `embedMany` call to local Ollama (`bge-m3`, ADR-008), then `UPDATE … SET embedding WHERE id AND embedding IS NULL`. A failure is logged; the rows stay NULL and the next run retries. Changed 2026-12-20 from "embed before the commit": the embedding provider can be down for hours (the free OpenRouter host was, for a day; Ollama can be stopped), and memories must not be lost or re-extracted because of it. Phase 7's conflict check will embed candidates before the commit and can store those vectors directly.

### Guarantees

| Failure | Outcome |
|---|---|
| Crash before commit | Nothing persisted; retry reprocesses cleanly |
| Crash after commit | Retry finds no new messages; no-op |
| Concurrent runs on same conversation | Optimistic check lets exactly one commit |

### Rules & defaults

1. Messages require a **monotonic `seq`** (not `createdAt`, not UUID ordering).
2. No LLM or network call inside a DB transaction.
3. The extractor receives up to ~10 messages before `W` as **context-only**; memories may cite only messages in `(W, M]`. _(Default, implementation-tunable.)_
4. Summary is regenerated from the full conversation on each run (display-only; conversations are small). _(Default.)_
5. One watermark covers both outputs; a summary failure retries extraction too. Acceptable at single-user volume.

---

## Deferred

| Item | Revisit when |
|---|---|
| Deterministic pre-filter to skip trivial conversations | Phase 4 (implementation decision) |
| Chunking for conversations over the extraction context budget | Phase 4 |
| Stricter policy for procedural / high-importance memories (higher confidence, user confirmation) | Phase 7 |
| Model tiering: cheap extractor + strong verifier for high-impact memories | Cost or quality data justifies it |
| Pre-extraction importance classifier | Multi-user or bulk history import. Must skip content, never route it to a lossy path |
| Summary as an episodic retrieval source | After basic retrieval works |
| Incremental summary (previous summary + new messages) | Conversations grow too long to resummarize |
| Separate watermarks for extraction and summary | Independent re-runs needed in production |
| Quiet period (skip messages newer than N minutes) | Mid-thought splits cause bad extractions |
