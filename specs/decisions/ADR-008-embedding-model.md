# ADR-008 — Embedding Model, Dimension and Memory Language

**Status:** Accepted (revised 2026-12-21: B → A)
**Date:** 2026-12-20

## Context

Phase 5 stores one vector per memory and retrieves memories by similarity. From Phase 6, every chat message also embeds the user's message as the query. The model is a lock-in: vectors from different models are not comparable, so a switch means re-embedding every memory. The user writes English and Egyptian Arabic; memories are short English statements. Budget is zero (ADR-006). Machine: RTX 3050 Ti (4 GB VRAM), 16 GB RAM.

## Options

| | A. Ollama `bge-m3` (local) | B. OpenRouter `nemotron-3.5-embed-1b:free` | C. OpenRouter paid (`nemotron-3.5-embed-1b` $0.015/M, `bge-m3` $0.01/M) | D. Gemini free tier |
|---|---|---|---|---|
| Cost | free, ~3.3 GB download | free | needs credits | free |
| Privacy | stays on the machine | free hosts may train | `data_collection: deny` | content used to improve Google products |
| Reliability | local | **one host, no fallback** | DeepInfra | Google |
| Dimension | 1024 | 2048 native, truncatable (Matryoshka) | 2048 / 1024 | 3072 default, 128–3072 |

## Decision

**A: `bge-m3` on local Ollama** (`http://localhost:11434`, OpenAI-compatible `/v1/embeddings`), for embeddings only. Chat and extraction stay on OpenRouter (ADR-006).

History: on 2026-12-20 the user chose **B** (the assistant had recommended C, then A). The only host of both free nemotron variants was down from the morning until at least 00:00 (0% uptime; 504s, then `400 DEGRADED function cannot be invoked`), and Phase 5 could not be verified. On 2026-12-21 the user installed Ollama and the decision moved to A. No vector had been stored yet, so nothing was re-embedded.

1. **Dimension 1024**, bge-m3's native size. `vector(1024)`, under pgvector's 2000-dimension HNSW limit. The client checks the size and L2-normalizes (`toVector`); no truncation.
2. **No prefixes**: bge-m3 needs no query instructions (model card).
3. **Memory language: English**, whatever language the user wrote in (already in the extraction prompt). Proposed default, not objected to. Reason: the Phase 7 conflict check compares memories with each other; same-language statements compare best. Cross-lingual retrieval measured below.
4. **Similarity: cosine** (`vector_cosine_ops`, `<=>`).
5. **Retrieval: k = 3, threshold 0.40** (user's choices from the tables below, 2026-12-21; k was 5 first). recall@3 equals recall@5 on the eval with less prompt noise. The threshold keeps a margin below the recall cliff at 0.50 but barely filters, so k is the real limit: at most 3 memories per prompt. Re-run the eval as the store grows; recall@3 should degrade before recall@5.

## Evidence (2026-12-21, `npm run eval:retrieval`, 20 memories, 27 queries)

| | k=1 | k=3 | k=5 | k=8 |
|---|---|---|---|---|
| all (23 answerable) | 75% | 99% | 99% | 99% |
| English (11) | 71% | 97% | 97% | 97% |
| Arabic MSA (5) | 80% | 100% | 100% | 100% |
| Egyptian Arabic (7) | 79% | 100% | 100% | 100% |

Arabic and Egyptian queries find English memories as well as English queries do. The one miss is compositional ("Plan a weekend for me" → "plays chess online", rank 16). bge-m3's similarities run high: unrelated memories score above 0.4, so a threshold only starts filtering around 0.45, and recall drops at 0.50.

| threshold (top 5) | recall@5 | irrelevant / query | no-answer queries with a hit |
|---|---|---|---|
| 0.30 | 99% | 4.0 | 4/4 |
| **0.40** | 99% | 3.6 | 3/4 |
| 0.45 | 99% | 2.7 | 2/4 |
| 0.50 | 77% | 1.1 | 2/4 |
| 0.55 | 67% | 0.1 | 0/4 |

## Consequences

- Memory text no longer leaves the machine for embedding (it still does for extraction, ADR-006). No daily cap on embeddings or queries.
- Ollama must be running for the batch's embedding pass and, from Phase 6, for chat retrieval. When it is down, memories are stored with NULL vectors and the next run fills them (04-memory-system §3 step 4).
- Cold start: the first call after Ollama loads the model took ~30 s; warm calls take ~0.25–2.5 s. Phase 6 must keep the model loaded (Ollama `keep_alive`) or accept a slow first chat retrieval.
- Embeddings are derived data, rebuildable from `content`. A model switch = set every `embedding` to NULL and let the batch re-embed (256 per run).
- Ollama setup on this machine: models folder set in Ollama's own Settings (its app settings override `OLLAMA_MODELS`); the NVIDIA driver must be recent (546.30 failed with `device kernel image is invalid`, 621.47 works).
