# Memora flow after Phase 4 (2026-12-20)

How Memora turns chats into memories: what triggers the batch, the queue that serializes runs, one run from pending conversations to a committed watermark, and how a crash replays. It shows where input is **validated** (V7–V11, continuing Phase 3's V1–V6), where it is **logged** (L6–L9), and where it can fail.

Memories are stored and inspectable (`GET /memories`) but not used in chat yet: retrieval arrives in Phase 5, context assembly in Phase 6.

> Viewing: GitHub renders these diagrams. In VS Code, install the "Markdown Preview Mermaid Support" extension, then open the preview with `Ctrl+Shift+V`.

---

## 1. What starts a run

```mermaid
flowchart TD
    boot(["boot · onApplicationBootstrap"]) --> cron{"PROCESSING_CRON = off?"}
    cron -- yes --> rm["removeJobScheduler('daily-processing')"]
    cron -- no --> up["upsertJobScheduler('daily-processing',<br/>{ pattern: '0 3 * * *', tz: machine tz })<br/>idempotent · not awaited (Redis down ≠ boot hangs)"]
    rm --> l6[/"L6 · log: daily processing … / off"/]
    up --> l6
    up --> delayed[("Redis: exactly ONE delayed job")]
    delayed -- "03:00, or first worker start<br/>after a missed 03:00" --> q
    manual(["POST /processing/run"]) --> add["queue.add('run', {}, attempts: 1)"]
    add --> q[["processing queue"]]
    q --> w["ProcessingWorker · concurrency 1<br/>→ ProcessingService.run()"]
    w --> res(["manual caller gets { conversations: [...] }<br/>via job.waitUntilFinished"])

    classDef log fill:#e3f0ff,stroke:#2f6fb5,color:#000
    class l6 log
```

Why a queue for one job a day ([ADR-007](../specs/decisions/ADR-007-processing-schedule.md)):

| Problem | What handles it |
|---|---|
| Laptop asleep at 03:00 | the delayed job waits in Redis (AOF on a volume); it runs once when the worker starts, however many days were missed |
| Manual run during the scheduled one | same queue, concurrency 1: the second job waits, then finds nothing pending |
| A failed job retried by BullMQ re-spends the daily cap | `attempts: 1`; failed conversations are picked up by the next run instead |
| Process killed mid-job | stalled-job check (lock expires after 30s) re-runs it once; the watermark skips committed work |

---

## 2. One run, one conversation at a time

```mermaid
sequenceDiagram
    autonumber
    participant W as ProcessingWorker
    participant P as ProcessingService
    participant DB as Postgres
    participant AI as AiService → OpenRouter

    W->>P: run()
    P->>DB: pending = Conversation WHERE userId AND lastSeq > processedUpTo<br/>ORDER BY updatedAt
    loop each pending conversation (own unit)
        P->>DB: messages seq > W (≤ 200)
        Note over P: stop before a STREAMING reply (not final yet) → status waiting<br/>M = last message within EXTRACTION_INPUT_BUDGET (16 000 est. tokens)
        alt no USER message in (W, M]
            Note over P: no possible evidence → skip LLM, just advance W
        else has USER messages
            P->>AI: extraction · context (≤ 10 before W) + batch (W, M] as m1, m2…
            Note over AI: V7 · zod schema (structured output, 1 repair)<br/>L7 · [Llm] call=extraction in= out= reasoning= finish=
            AI-->>P: { memories, preferences }
            Note over P: V8 · validateExtraction: refs in batch · USER role only ·<br/>content ≤ 500 · one preference per key → whole item rejected otherwise
            P->>AI: summary over the conversation (own budget)
        end
        P->>DB: TX: UPDATE Conversation SET processedUpTo = M, summary<br/>WHERE processedUpTo = W   (V9 · optimistic check)
        alt 0 rows (another run got there first)
            Note over P: status concurrent · nothing written
        else 1 row
            P->>DB: INSERT memories + MemorySource rows<br/>preference: V10 · supersede old value (one ACTIVE per key, unique index)
        end
        Note over P: L8 · log: conversation=… range=(W,M] committed memories=N rejected=…
    end
    Note over P: on error: L9 · log error class only · status failed → next run retries<br/>429 after retries (daily cap) → stop · rest = notRun
```

Real example (2026-12-20 check, real model):

```
m1 USER       "I just moved from Cairo to Riyadh and started a new job as a backend engineer
               at Globex. Please keep your answers short from now on."
m2 ASSISTANT  (short congratulation)

→ SEMANTIC   3  The user lives in Riyadh.                                      sources=[m1]
→ SEMANTIC   3  The user works as a backend engineer at Globex.                sources=[m1]
→ EPISODIC   3  The user moved from Cairo to Riyadh in December 2026.          sources=[m1]
→ EPISODIC   3  The user started a new job as a backend engineer at Globex…    sources=[m1]
→ PROCEDURAL 5  responseLength=concise · "The user prefers concise answers."   (server template)
→ Conversation: processedUpTo 0 → 2, summary set
```

---

## 3. Crash replay (as observed on 2026-12-20)

```
t=0     POST /processing/run              job #1 → active, lock held by the process
t=2.5s  kill -9 (LLM call in flight)      DB: memories=0 · processedUpTo=0 · summary=null
                                          Redis: job #1 still "active", lock no longer renewed
t=restart  boot                           worker's stalled check finds job #1 once its lock expires
t+51s   job #1 runs again                 extraction 17s + summary 2s → TX commits
                                          DB: memories=5 · processedUpTo=2 · summary set
second POST /processing/run               { conversations: [] } · 0 LLM calls
Redis: completed=2 · failed=0 · active=0
```

Nothing is written before the transaction, so a crash at any point before COMMIT leaves `W` unchanged, and the re-run extracts the same range once. A crash after COMMIT re-runs a job that finds nothing pending.

---

## 4. Inspecting memories

`GET /memories?type=&status=` (V11 · enum values, else 400) → newest first, every status unless filtered, each with `sourceMessageIds`. Only the current user's rows. Unpaginated in MVP.

---

What each guard prevents:

| Guard | Prevents |
|---|---|
| V7 schema + V8 validator | a fact sourced from the assistant's words, a made-up ref, a pasted wall of text, two values for one preference |
| V9 `WHERE processedUpTo = W` | two runs committing the same range twice (duplicates) |
| V10 supersede + unique index | two active values for one preference |
| Watermark + one TX, no LLM inside | partial commits; re-extraction of committed ranges (rephrased near-duplicates) |
| Queue, concurrency 1 | scheduled and manual runs overlapping |

Known windows (accepted):
- A preference the model files as a plain semantic memory passes the schema; the Phase 4/7 eval set must catch it.
- A poison-pill conversation (fails every run) spends requests each night (Deferred).
- Memories are not deduplicated across conversations yet: the conflict pipeline is Phase 7.
- "Missed runs collapse into one" was verified by hand against BullMQ 6.9; there is no automated test for it.

Files: `src/memory/` (`processing.service.ts`, `processing.worker.ts`, `processing.controller.ts`, `extraction.ts`, `validate.ts`, `summary.ts`, `preferences.ts`, `memories.service.ts`, `memories.controller.ts`) · `compose.yaml`
