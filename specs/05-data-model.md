# 05 — Data Model

**Status:** Confirmed for Phase 1; embedding column added in Phase 5 (ADR-008).

---

## 1. Prisma Schema (MVP draft)

```prisma
model User {
  id            String         @id @default(uuid())
  createdAt     DateTime       @default(now())
  conversations Conversation[]
  memories      Memory[]
}

model Conversation {
  id               String    @id @default(uuid())
  userId           String
  user             User      @relation(fields: [userId], references: [id])
  title            String?
  lastSeq          Int       @default(0) // message seq allocator (§3)
  processedUpTo    Int       @default(0) // batch watermark (ADR-004)
  summary          String?               // display-only (ADR-001)
  summaryUpdatedAt DateTime?
  createdAt        DateTime  @default(now())
  updatedAt        DateTime  @updatedAt
  messages         Message[]

  @@index([userId, updatedAt])
}

model Message {
  id             String         @id @default(uuid())
  conversationId String
  conversation   Conversation   @relation(fields: [conversationId], references: [id], onDelete: Cascade)
  seq            Int
  role           MessageRole
  status         MessageStatus  @default(COMPLETED)
  content        String
  createdAt      DateTime       @default(now())
  memorySources  MemorySource[]

  @@unique([conversationId, seq])
}

enum MessageRole {
  USER
  ASSISTANT
}

enum MessageStatus {
  STREAMING
  COMPLETED
  FAILED
  INTERRUPTED
}

model Memory {
  id             String         @id @default(uuid())
  userId         String
  user           User           @relation(fields: [userId], references: [id])
  type           MemoryType
  content        String         // atomic, self-contained statement (ADR-002)
  importance     Int            // 1–5
  prefKey        String?        // PROCEDURAL only (ADR-005)
  prefValue      String?        // PROCEDURAL only, enum-validated in app
  status         MemoryStatus   @default(ACTIVE)
  supersededById String?
  supersededBy   Memory?        @relation("Supersede", fields: [supersededById], references: [id], onDelete: SetNull)
  supersedes     Memory[]       @relation("Supersede")
  sources        MemorySource[]
  createdAt      DateTime       @default(now())
  updatedAt      DateTime       @updatedAt
  embedding      Unsupported("vector(1024)")? // ADR-008; null = not embedded yet; raw SQL only

  @@index([userId, status, type])
}

enum MemoryType {
  SEMANTIC
  EPISODIC
  PROCEDURAL
}

enum MemoryStatus {
  ACTIVE
  SUPERSEDED
}

model MemorySource {
  memoryId  String
  messageId String
  memory    Memory  @relation(fields: [memoryId], references: [id], onDelete: Cascade)
  message   Message @relation(fields: [messageId], references: [id], onDelete: Cascade)

  @@id([memoryId, messageId])
}
```

## 2. Database Constraints (raw SQL in migration)

The Prisma schema cannot express these; they are added to the migration SQL so application bugs cannot violate the rules. Implemented in `prisma/migrations/` (actual names: `Memory_pref_check`, `Memory_episodic_not_superseded_check`, `Memory_active_pref_key`, `Memory_importance_check`, `Conversation_watermark_check` in `*_init`; `Memory_active_has_no_successor_check` in `*_memory_active_has_no_successor`; `Memory_content_length_check` in `*_memory_content_length`; `LlmCall_*` and `ProcessingRun_*` in `*_observability`; `LlmCall_cached_tokens_valid` in `*_llm_call_cached_tokens`); covered by `test/db-constraints.e2e-spec.ts`. Prisma's drift check ignores them, so `migrate dev` will not try to drop them.

```sql
-- ADR-005: procedural ⇔ has preference key/value
ALTER TABLE "Memory" ADD CONSTRAINT memory_pref_check
  CHECK ((type = 'PROCEDURAL') = ("prefKey" IS NOT NULL AND "prefValue" IS NOT NULL));

-- ADR-003: episodic memories are never superseded
ALTER TABLE "Memory" ADD CONSTRAINT memory_episodic_not_superseded
  CHECK (NOT (type = 'EPISODIC' AND status = 'SUPERSEDED'));

-- ADR-005: one active preference per key per user
CREATE UNIQUE INDEX memory_active_pref_unique
  ON "Memory" ("userId", "prefKey")
  WHERE status = 'ACTIVE' AND type = 'PROCEDURAL';

ALTER TABLE "Memory" ADD CONSTRAINT memory_importance_range
  CHECK (importance BETWEEN 1 AND 5);

-- Atomic claim, 1–500 chars; the chat input budget relies on it (03-architecture §1.6)
ALTER TABLE "Memory" ADD CONSTRAINT "Memory_content_length_check"
  CHECK (char_length("content") BETWEEN 1 AND 500);

-- ADR-003: an ACTIVE memory never points to a successor
ALTER TABLE "Memory" ADD CONSTRAINT memory_active_has_no_successor_check
  CHECK (NOT (status = 'ACTIVE' AND "supersededById" IS NOT NULL));

-- ADR-004: the watermark can never pass the last allocated seq
ALTER TABLE "Conversation" ADD CONSTRAINT conversation_watermark_check
  CHECK ("processedUpTo" >= 0 AND "processedUpTo" <= "lastSeq");

-- Phase 8 step 2 (observability): a trace says what happened; a run's status agrees with its end
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_failed_has_error_class"
  CHECK (("outcome" = 'FAILED') = ("errorClass" IS NOT NULL));
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_ok_has_metrics"
  CHECK ("outcome" <> 'OK' OR ("model" IS NOT NULL AND "attempt" IS NOT NULL AND "durationMs" IS NOT NULL));
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_counts_valid"   -- attempt ≥ 1, counts and duration ≥ 0
  CHECK (...);
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_cached_tokens_valid"   -- step 3: 0 ≤ cached ≤ input
  CHECK (...);
ALTER TABLE "ProcessingRun" ADD CONSTRAINT "ProcessingRun_finished_iff_not_running"
  CHECK (("status" = 'RUNNING') = ("finishedAt" IS NULL));
ALTER TABLE "ProcessingRun" ADD CONSTRAINT "ProcessingRun_done_has_report"
  CHECK ("status" <> 'DONE' OR "report" IS NOT NULL);
ALTER TABLE "ProcessingRun" ADD CONSTRAINT "ProcessingRun_failed_has_error_class"
  CHECK (("status" = 'FAILED') = ("errorClass" IS NOT NULL));

-- Phase 5 (ADR-003, ADR-008): cosine HNSW on active memories only; queries repeat the predicate
CREATE INDEX "Memory_embedding_active_hnsw_idx" ON "Memory"
  USING hnsw (embedding vector_cosine_ops) WHERE status = 'ACTIVE';
```

## 3. Message `seq` Allocation

`seq` is allocated per conversation inside the message-insert transaction:

```sql
UPDATE "Conversation" SET "lastSeq" = "lastSeq" + 1 WHERE id = $1 RETURNING "lastSeq";
-- then INSERT the message with that seq, same transaction
```

The row lock serializes inserts per conversation, so within a conversation **commit order = seq order**. The ADR-004 watermark depends on this.

**Why not a Postgres sequence / `autoincrement`:** sequence values are assigned at insert time, not commit time. Tx A gets 10 (uncommitted), Tx B gets 11 and commits, the batch processes up to 11 and sets the watermark to 11, then Tx A commits 10, which is below the watermark and is never processed. Silent data loss.

## 4. Ownership

- `Conversation` and `Memory` carry `userId` directly. `Message` is owned through its conversation.
- Every query on owned data filters by `userId`.
- Validator (app-level): a memory's source messages must belong to conversations of the same `userId` and have `role = USER` (ADR-001). Cross-table checks are not expressible as CHECK constraints.

## 5. Not in this draft

| Item | Added in |
|---|---|
| LLM usage / cost tracking table | Done in Phase 8 step 2: `LlmCall` + `ProcessingRun` (03-architecture §3.1). No `userId`: single user, and eval calls have none; ownership goes through the linked conversation. Cost column when a paid model is used |
| Conversation deletion policy (effect on derived memories) | Deferred; not in MVP scope |
