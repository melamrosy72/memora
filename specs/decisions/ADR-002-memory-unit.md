# ADR-002 — Memory Unit: Atomic Statements

**Status:** Accepted
**Date:** 2026-12-07

## Context

The unit of memory determines embedding precision, conflict detection, and traceability.

## Options

| | Atomic statements | Profile document | Triples (S-P-O) |
|---|---|---|---|
| Retrieval | Precise (1 claim = 1 vector) | Diluted | Poor for embeddings |
| Conflict detection | Similarity search + LLM judgment | Implicit in LLM rewrite | Deterministic on (subject, predicate) |
| Traceability | Per row | Lost | Per row |
| History | Natural | Overwritten | Natural |
| Rigidity | Flexible | Flexible | Requires a fixed predicate list |

## Decision

**Atomic statements**: one self-contained, qualifier-preserving natural-language claim per row, with per-row source references.

## Consequences

- Positive: precise semantic retrieval; per-memory traceability (consistent with ADR-001); flexible enough for any claim.
- Negative: conflict detection is not deterministic. Mitigation: top-k similarity search over the owner's active memories narrows candidates; an LLM classifies `ADD | UPDATE | NOOP` (Phase 7).
- Requires the extraction prompt and validator to enforce atomicity and self-containment.
