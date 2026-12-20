# ADR-008 — Embedding Model, Dimension and Memory Language

**Status:** Accepted
**Date:** 2026-12-20

## Context

Phase 5 stores one vector per memory and retrieves memories by similarity. From Phase 6, every chat message also embeds the user's message as the query. The model is a lock-in: vectors from different models are not comparable, so a switch means re-embedding every memory. The user writes English and Egyptian Arabic; memories are short English statements. Budget is zero (ADR-006).

## Options

| | A. Ollama `bge-m3` (local) | B. OpenRouter `nemotron-3.5-embed-1b:free` | C. OpenRouter paid (`nemotron-3.5-embed-1b` $0.015/M, `bge-m3` $0.01/M) | D. Gemini free tier |
|---|---|---|---|---|
| Cost | free, ~3.3 GB download | free | needs credits | free |
| Privacy | stays on the machine | free hosts may train | `data_collection: deny` | content used to improve Google products |
| Reliability | local | **one host, no fallback** | DeepInfra | Google |
| Dimension | 1024 | 2048 native, truncatable (Matryoshka) | 2048 / 1024 | 3072 default, 128–3072 |

## Decision

**B, `nvidia/nemotron-3.5-embed-1b:free`** (chosen by the user; the assistant had recommended C, then A if no spending).

1. **Dimension 1024**: the client requests the native 2048 vector, keeps the first 1024 values and L2-normalizes them (the model card's truncation rule). Done in our code, not via OpenRouter's `dimensions` parameter, whose support for this model is undocumented. `vector(1024)` stays under pgvector's 2000-dimension HNSW limit and also fits fallbacks A and C (`bge-m3` is natively 1024).
2. **Prefixes** (model card): memories are embedded as `passage: <content>`, queries as `query: <text>`.
3. **Memory language: English**, whatever language the user wrote in (already in the extraction prompt). Proposed default, not objected to. Reason: the Phase 7 conflict check compares memories with each other; same-language statements compare best. Cost: Arabic queries must match English memories across languages; the Phase 5 eval set includes Arabic queries to measure it.
4. **Similarity: cosine** (`vector_cosine_ops`, `<=>`).

## Consequences

- **Availability risk, observed on day one:** on 2026-12-20 the only host of both free variants (Nvidia) showed 0% uptime; 3 calls returned 504 after 60s. While it is down, the nightly batch fails (each conversation retried next run) and, from Phase 6, chat retrieval has no query vector. Fallback without a schema change: C with the paid twin (DeepInfra serves `nemotron-3.5-embed-1b` at fp16, the free variant runs at bf16, so plan a re-embed) or A.
- Embeddings are derived data, rebuildable from `content` like a projection. A model switch = clear and re-embed all memories, one script.
- Unverified until the first successful call: whether embedding requests count against the 50/day free-model cap (`GET /api/v1/key` before and after), and the actual cross-lingual match quality.
- ADR-006 rule applies: fake / non-sensitive conversations only until the Phase 8 privacy review.
