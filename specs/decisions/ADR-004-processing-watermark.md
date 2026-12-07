# ADR-004 — Per-Conversation Watermark with Atomic Commit

**Status:** Accepted
**Date:** 2026-12-08

## Context

Conversations span multiple days; the batch must decide which messages to process. LLM output is non-deterministic, so retrying a partially-persisted run rephrases the same facts and creates near-duplicates that exact-match dedupe cannot catch.

## Options

| | Day window | Whole conversation, reprocessed | Per-conversation watermark |
|---|---|---|---|
| Extraction context | Broken across days | Full | New messages + recent context |
| Re-extraction | No | Every run (relies on dedupe) | No |
| Cost growth | Constant | Grows with conversation | Constant |
| State | None | None | One watermark per conversation |

## Decision

**Per-conversation watermark** (`processedUpTo` = message `seq`). All persisted outputs of a run (memories, sources, supersedes, summary) and the watermark advance are committed in **one transaction**, guarded by an optimistic check `WHERE processedUpTo = W`. LLM calls run before the transaction.

A per-message "processed" flag was rejected: marking after persisting duplicates on crash; marking before loses memories on crash. The problem is atomicity, not detection.

## Consequences

- Positive: crash at any point is safe; concurrent runs cannot double-commit; cost independent of conversation length.
- Negative: messages need a monotonic `seq`; a summary failure forces re-extraction (shared watermark).
- Extraction sees only limited prior context; long-range context relies on existing memories.
