# Memora flow after Phase 7 (2026-12-26)

Memories now have a lifecycle. A new fact can replace an old one, a restatement is not stored twice, a wrong replacement can be undone, and every memory can be traced to its messages or deleted. This page shows:
- how the batch decides `ADD / UPDATE / NOOP`,
- how chat finds memories for follow-up questions,
- how a memory is inspected, deleted and restored,
- what the three evals measured.

It marks where input is **validated** (V19–V23, continuing Phase 6's V15–V18), where it is **logged** (L15–L16), and where it can fail.

> Viewing: GitHub renders these diagrams. In VS Code, install the "Markdown Preview Mermaid Support" extension, then open the preview with `Ctrl+Shift+V`.

---

## 1. The batch, now with a conflict check

```mermaid
flowchart TD
    ex["extract → validate (Phase 4: V7–V11)<br/>candidates: semantic · episodic · procedural"] --> proc{"procedural?"}
    proc -- yes --> key["same key → supersede (Phase 4)"]
    proc -- no --> emb["embed candidates: 1 embedMany (Ollama bge-m3)"]
    emb -- "Ollama down" --> skip[/"L15 · WARN conflict check skipped<br/>→ all ADD, vectors filled by the pass later"/]
    emb --> near["RetrievalService.nearest: top 3 ACTIVE, non-procedural<br/>(the same filters as chat retrieval)"]
    near --> gate{"V19 · gate: a neighbor ≥ 0.70?"}
    gate -- no --> add(["ADD, no LLM call"])
    gate -- yes --> call["≤ 6 candidates per LLM call<br/>{ candidates: [n1 + its e-refs] } — refs, never ids"]
    call --> val{"V20 · each decision valid?<br/>own neighbor · no episodic update · one per candidate"}
    val -- no --> add2(["fallback ADD (a duplicate is recoverable, a lost fact is not)"])
    val -- yes --> dec["ADD · NOOP · UPDATE e1"]
    add & add2 & dec & key & skip --> tx["one TX with the watermark (ADR-004):<br/>ADD = insert + vector · NOOP = nothing<br/>UPDATE = insert + V21 guarded supersede (target still ACTIVE, not episodic)"]
    tx --> l16[/"L16 · conversation=… memories=N conflicts=checked:…,superseded:…,unchanged:…,invalid:…"/]
    call -- "call fails / 429" --> fail(["conversation failed → retried next run<br/>(a 429 stops the run)"])

    classDef check fill:#fff4d6,stroke:#c99a00,color:#000
    classDef log fill:#e3f0ff,stroke:#2f6fb5,color:#000
    classDef fail fill:#ffe1e1,stroke:#c0392b,color:#000
    class gate,val check
    class skip,l16 log
    class fail fail
```

Example from the e2e test:

```
stored:  "The user works at Acme."                       ACTIVE
new:     "The user works at Globex."  → nearest 1.00 ≥ 0.70 → LLM: { candidate: n1, action: update, target: e1 }
commit:  Globex ACTIVE (vector stored now) · Acme SUPERSEDED, supersededById = Globex
report:  conflicts: { checked: 1, superseded: 1, unchanged: 0, invalid: 0 }
```

Why at most 6 candidates per call: on 2026-12-26 a call with 26 candidates spent all 4 000 output tokens on reasoning and returned nothing, twice. With 6 per call, the most seen was 2 084 output tokens against a limit of 8 000.

---

## 2. Chat retrieval for follow-ups (option D)

```mermaid
sequenceDiagram
    autonumber
    participant C as ChatService
    participant Q as retrievalQueries
    participant R as RetrievalService
    C->>C: load history first (q2 needs the previous user message)
    C->>Q: history ending with the new message
    Q-->>C: [new] (first message) · [new, previousUser + "\n" + new]
    C->>R: retrieve(queries)
    Note over R: 1 embedMany · 1 HNSW search per vector (top 3 each)<br/>V22 · best similarity per memory → ≥ 0.40 → top 3
    R-->>C: memories for the system prompt (Phase 6)
```

```
turn 1  "Help me write a message to my manager."
turn 2  "What's his name again?"
          q1 alone → manager 0.44 (too weak)   q2 (both turns) → 0.59 → #1
```

---

## 3. Inspect, delete, restore

| Endpoint | What it does |
|---|---|
| `GET /memories/:id` | The memory, `supersedesIds`, and its source messages with their text: why Memora believes it |
| `DELETE /memories/:id` | Hard delete; source links cascade; whatever it superseded stays superseded, with its pointer set to null |
| `POST /memories/:id/restore` | V23 · only a `SUPERSEDED` memory (else 409); swaps with the memory **active now** |

```
before:   Acme → Globex → Initech (ACTIVE)
restore Acme
after:    Acme ACTIVE · Initech SUPERSEDED → Acme · Globex untouched
order:    retire Initech first, then activate Acme (reversed, the DB rejects it: Memory_active_pref_key)
```

---

## 4. What the evals say

| Eval | Command | Cost | Result (2026-12-26) |
|---|---|---|---|
| Retrieval, follow-ups + topic changes | `npm run eval:retrieval` | free (Ollama) | recall@3: A 86%, B 93%, **D 100%** |
| Conflict gate | `npm run eval:conflict` | free | 0.70 lets through 19/19 update/noop (and 7/11 adds) |
| Conflict decisions | `npm run eval:conflict -- --llm` | ~5 requests | **30/30** right (target right on every update) |
| Extraction quality | `npm run eval:extraction [ids]` | 1 request per case | **15/15** facts, 0 flipped, 0 forbidden, 14/14 preference cases |

Lessons kept in the code:
- **Embeddings are blind to negation and hedges.** "eats meat" and "does not eat meat" are close vectors. So the extraction eval also checks required words, and the conflict prompt states the contradiction rules explicitly.
- **Keep a prompt's examples out of its eval.** The first fix for merged facts copied the eval's own sentence; it was replaced with held-out content and then re-measured.
- **Reasoning models eat the output budget.** Extraction and conflict calls have 8 000 tokens, and conflict calls carry at most 6 candidates.

---

What each guard prevents:

| Guard | Prevents |
|---|---|
| V19 gate 0.70 | an LLM call for a conversation whose facts resemble nothing stored |
| V20 decision validation | a hallucinated ref, another candidate's neighbor, or an episodic update corrupting memory; failures become ADD |
| V21 guarded supersede | superseding a row another change already retired, or an episodic memory (also a DB `CHECK`) |
| V22 merge by best similarity | a follow-up losing its memory (q2) and a topic change losing its match (q1) |
| V23 restore = swap with the memory active now | two active versions of one fact after undoing a replacement |
| refs instead of ids | database ids in prompts |

Known windows (accepted):
- **The gate rarely saves the whole call:** bge-m3 scores unrelated facts at ≥ 0.70, so expect about 1 call per conversation that has new facts.
- **No checks within a batch:** two candidates of the same conversation are not compared with each other (extraction is told to merge), and a `NOOP` adds no source link to the existing memory.
- **Small, hand-written evals:** 14–30 clean cases each. Re-run them when the model, a prompt, k or a threshold changes. Real chats are messier.
- **Free cap:** a full eval pass costs about 20 requests of the 50/day. Check `GET /api/v1/key` (`free_model_daily_requests`) first.
- Deferred items reviewed: none is justified by data yet (04-memory-system "Deferred").

Files: `src/memory/conflict.ts` · `src/memory/processing.service.ts` (`checkConflicts`) · `src/memory/retrieval.service.ts` (`retrieve(string[])`, `nearest`) · `src/chat/retrieval-queries.ts` · `src/memory/memories.service.ts` (`get`, `remove`, `restore`) · `eval/{retrieval,conflict,extraction}-set.json` · `scripts/eval-{retrieval,conflict,extraction}.mjs` · `test/memories.e2e-spec.ts`
