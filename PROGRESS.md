# Memora — Progress

**Phase:** 1 — Project Foundation ([ROADMAP](ROADMAP.md))
**Next action:** Phase 1 step 1: NestJS scaffold + Docker Compose (pgvector) + Prisma schema + first migration with raw-SQL constraints.

## Phase 0 — Done (2026-12-08)

| # | Topic | Outcome |
|---|---|---|
| 1 | Pipeline shape | [ADR-001](specs/decisions/ADR-001-extraction-source.md) |
| 2 | Memory unit & lifecycle | [ADR-002](specs/decisions/ADR-002-memory-unit.md), [ADR-003](specs/decisions/ADR-003-memory-lifecycle.md) |
| 3 | Processing unit & idempotency | [ADR-004](specs/decisions/ADR-004-processing-watermark.md) |
| 4 | Context assembly & trust | [ADR-005](specs/decisions/ADR-005-procedural-memory-trust.md), [03-architecture §1](specs/03-architecture.md) |
| 5 | Data model | [05-data-model](specs/05-data-model.md) |
| 6 | APIs & chat lifecycle | [03-architecture §2](specs/03-architecture.md) |

`02-requirements.md` intentionally not written: overview + specs 03–05 cover it. Add if requirements start drifting.

## Confirmed decisions

- Memories extracted from raw messages; summary is a separate, per-conversation reference artifact (ADR-001).
- Memory unit = atomic, self-contained, qualifier-preserving statement with per-row sources (ADR-002).
- Lifecycle = supersede (`active | superseded`); episodic never superseded; filter enforced in one method + partial index (ADR-003).
- Processing = per-conversation watermark; outputs + watermark committed in one transaction with optimistic check; no LLM calls inside transactions (ADR-004).
- Procedural memories = allowlisted keys + enum values, server-rendered into system prompt; all other memories = untrusted JSON data block (ADR-005).
- Prompt layout confirmed; per-request random memory tag + `<`/`>` escaping as hardening.
- User-initiated memory delete = hard delete.
- Message `seq` allocated by per-conversation counter (row lock), not a Postgres sequence.
- Send-message lifecycle: user msg + STREAMING placeholder → COMPLETED / FAILED / INTERRUPTED; disconnect aborts; startup recovers stale STREAMING.

## Knowledge gaps to cover

- Memory poisoning / self-reinforcing memory loops (revisit Phase 6/8).
- Atomicity vs detection in idempotency: "skip if processed" fails without atomic commit.
- Persistent prompt injection via memory; allowlist needs constrained values, not just keys.
- Postgres sequences are assigned at insert, not commit: unsafe as a watermark cursor.

## Implementation status

Not started.
