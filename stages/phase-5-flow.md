# Memora flow after Phase 5 (2026-12-21)

How memories get a vector and how they are found again: the embedding pass at the end of each batch run, the one retrieval method, and what the numbers look like for real questions. It shows where input is **validated** (V12–V14, continuing Phase 4's V7–V11), where it is **logged** (L10–L11), and where it can fail.

Retrieval works but is not called from chat yet: the prompt assembler that injects memories is Phase 6.

> Viewing: GitHub renders these diagrams. In VS Code, install the "Markdown Preview Mermaid Support" extension, then open the preview with `Ctrl+Shift+V`.

---

## 1. Who does what

```mermaid
flowchart LR
    app["Memora (NestJS)"]
    app -- "chat, extraction, summary<br/>(LLM_MODEL, 50 free requests/day)" --> or["OpenRouter"]
    app -- "embeddings: memories + queries<br/>(bge-m3, 1024 dims, no cap)" --> ol["Ollama on this machine<br/>localhost:11434 · RTX 3050 Ti"]
    app -- "Memory.embedding vector(1024)<br/>HNSW cosine, ACTIVE rows only" --> pg[("Postgres + pgvector")]
```

Memory text leaves the machine for extraction (OpenRouter), never for embedding ([ADR-008](../specs/decisions/ADR-008-embedding-model.md)). Embeddings are derived data: rebuildable from `content`, like a projection.

---

## 2. The embedding pass (end of every batch run)

```mermaid
flowchart TD
    conv["per conversation: extract → validate → COMMIT<br/>(memories stored with embedding = NULL)"] --> stopped{"run stopped on a 429?"}
    stopped -- yes --> skip(["skip: the call would hit the same limit"])
    stopped -- no --> sel["SELECT up to 256 memories<br/>WHERE embedding IS NULL AND type ≠ PROCEDURAL<br/>(new ones + anything a failed run left behind)"]
    sel --> none{"any?"}
    none -- no --> done(["embedded: 0"])
    none -- yes --> call["ai.embedMany(contents) → Ollama bge-m3<br/>one request, texts as written (no prefixes)"]
    call --> l10[/"L10 · [Llm] call=embedding model=bge-m3 inputs=N tokens=… attempts=… ms<br/>(never the text)"/]
    l10 --> v12{"V12 · toVector: exactly 1024 values,<br/>finite, non-zero → normalize to length 1"}
    v12 -- no --> fail
    v12 -- yes --> upd["one TX: UPDATE Memory SET embedding = v<br/>WHERE id AND embedding IS NULL"]
    upd --> l11[/"L11 · log: embedded=N"/]
    call -- "Ollama down / error" --> fail[/"L11 · error: embedding N memories failed: …; retried next run"/]
    fail --> keep(["rows stay NULL → not retrievable until the next run fills them"])

    classDef check fill:#fff4d6,stroke:#c99a00,color:#000
    classDef log fill:#e3f0ff,stroke:#2f6fb5,color:#000
    classDef fail fill:#ffe1e1,stroke:#c0392b,color:#000
    class v12,stopped check
    class l10,l11 log
    class fail,keep fail
```

Why a separate pass, not "embed before the commit": the first embedding provider (free nemotron on OpenRouter) was down for a day. Inline embedding would have failed every conversation and wasted its extraction requests; as a pass, an outage only delays vectors. Phase 7's conflict check will embed candidates before the commit and can store those vectors directly.

Procedural memories never get a vector: they are rendered by key as trusted text (ADR-005), never searched.

Observed (2026-12-21): the 2 old dev memories were backfilled in 256 ms, 1024 dims, norm 1.0000.

---

## 3. Retrieval: the only way a memory reaches a prompt by similarity

```mermaid
sequenceDiagram
    autonumber
    participant C as caller (Phase 6: chat)
    participant R as RetrievalService
    participant O as Ollama bge-m3
    participant DB as Postgres

    C->>R: retrieve("أنا ساكن فين؟")
    R->>O: embed(query as written)
    Note over R: V12 · toVector (1024, finite, normalized)
    R->>DB: SELECT …, 1 − (embedding <=> q) AS similarity<br/>WHERE userId AND status = 'ACTIVE' AND type ≠ 'PROCEDURAL'<br/>AND embedding IS NOT NULL ORDER BY embedding <=> q LIMIT 3
    Note over DB: V13 · the filters live only here (ADR-003)<br/>status = 'ACTIVE' matches the partial HNSW index
    DB-->>R: top 3 by cosine
    Note over R: V14 · drop similarity < 0.40
    R-->>C: [{ content, type, importance, similarity }]
```

Real top results (bge-m3, eval memories, 2026-12-21):

```
"أنا ساكن فين؟" (where do I live?)
  #1 0.532  The user lives in Riyadh.                     ✓ returned
  #2 0.472  The user's sister Mona lives in Alexandria.   returned (noise)
  #3 0.454  The user does not have children.              returned (noise)
  ── k = 3 cut ──
  #4 0.445  The user is considering buying a car.

"شغلي ايه؟" (what's my job?)
  #1 0.494  The user listens to Umm Kulthum while working.  ← word "working" pulls it up
  #2 0.462  The user works as a backend engineer at Globex. ✓ returned (k = 1 would miss it)
  #3 0.431  The user lives in Riyadh.

"What's the capital of France?"
  #1 0.364  The user lives in Riyadh.                     ── all under 0.40 → nothing returned
```

What the numbers say: Arabic and Egyptian questions find English memories (recall@3 = 99% on the eval set, 100% for both Arabic sets), but relevant and unrelated memories sit close together (0.43–0.53). So k = 3 is the real limit on noise, and the 0.40 threshold mainly silences off-topic questions.

---

What each guard prevents:

| Guard | Prevents |
|---|---|
| V12 `toVector` | a wrong-size, NaN or all-zero provider answer being stored or searched with |
| V13 `status = 'ACTIVE'` | a superseded belief ("lives in Cairo") reaching the prompt, even when it is the exact match (tested) |
| V13 `type ≠ 'PROCEDURAL'` | a preference arriving as untrusted retrieved data instead of trusted rendered text (ADR-005) |
| V13 `userId` | another user's memories (tested) |
| V13 `embedding IS NOT NULL` | NULL vectors sorting last and still filling the top k |
| V14 threshold 0.40 | memories attached to questions they have nothing to do with |
| `IS NULL` in the UPDATE | a rerun overwriting vectors (content never changes, so a vector stays valid) |

Known windows (accepted):
- Ollama must be running. If not: the batch stores memories without vectors (filled next run), and from Phase 6 chat retrieval has no query vector.
- Cold start: the first call after Ollama loads the model took ~30 s (warm: 0.25–2.5 s). Phase 6 must keep it loaded (`keep_alive`) or accept a slow first chat.
- Close scores: a word overlap ("working") can outrank the real answer; k = 3 absorbs it today. Recall@3 will degrade before recall@5 as the store grows: re-run `npm run eval:retrieval`.
- Compositional questions ("Plan a weekend for me" → "plays chess online", rank 16) are a reasoning gap, not a search one.
- HNSW filters `userId` / `type` after the index scan: fine for one user, revisit (`hnsw.iterative_scan`) if multi-user.

Files: `src/memory/embedding.ts` · `src/memory/retrieval.service.ts` · `src/memory/processing.service.ts` (`embedPending`) · `src/llm/ai-options.ts` (Ollama provider) · `prisma/migrations/*_memory_embedding` · `eval/retrieval-set.json` · `scripts/eval-retrieval.mjs`
