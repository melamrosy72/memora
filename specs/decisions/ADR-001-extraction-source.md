# ADR-001 — Extract Memories from Raw Messages, Not Summaries

**Status:** Accepted
**Date:** 2026-12-07

## Context

Memora produces both conversation summaries and structured long-term memories. The overview lists them as separate features without defining how they relate. The choice determines information loss, source attribution, and how each output can be evaluated and re-run.

## Options

| | A. Extract from summary | B. Extract from raw messages; summary separate | C. One call returns both |
|---|---|---|---|
| Info loss at extraction | Two lossy steps; summarizer errors compound | None | None |
| Attribution | Conversation/day level | Message level | Message level |
| Independent re-run / eval | Yes | Yes | No (coupled) |
| Token cost | Lowest | ~2× input | ~1× input |

A hybrid was also considered: route "unimportant" messages through A and "important" ones through B using an LLM classifier. Rejected: the classifier must read and understand raw messages (most of extraction's work), a false "unimportant" silently degrades the highest-value data, importance depends on context a per-message router lacks, and two attribution models would double downstream code paths.

## Decision

**Option B.** Memories and summaries are both derived directly from raw messages. Neither is derived from the other.

- Only user messages are evidence for a memory; assistant messages are context.
- Memories cite source messages via short refs mapped server-side.
- Importance is an **output field** of extraction, not a pre-extraction routing step.

## Consequences

- Positive: message-level traceability; validator can reject unverifiable memories; prompts are evaluated and iterated independently; summary bugs cannot corrupt memories.
- Negative: roughly 2× input tokens per batch (negligible at single-user volume); two prompts to maintain; long conversations will need chunking.
- Revisit if: volume grows (multi-user, bulk history import) to where raw-token cost dominates.
