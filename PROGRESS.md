# Memora — Progress

**Phase:** 2 — LLM Integration ([BOARD](BOARD.md))
**Last session:** 2026-12-08. Phase 1 committed and pushed (`4af956e`).

## ▶ Resume here

**Next action:** Phase 2 step 1: decide LLM provider + model → write ADR-006.
This step is a **decision discussion, not code**. Present the options (structured outputs, streaming, cost, privacy / data retention of the provider, SDK quality), verified against current official docs, then ask the user to choose.

**Start the dev environment:**

```
docker compose up -d --wait     # Postgres
npm run start:dev               # app → http://localhost:3000/health
```

**Working agreement:** see [CLAUDE.md](CLAUDE.md) (loaded automatically by Claude Code).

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
- Business rules enforced as DB constraints (6, see 05-data-model §2), each covered by a test. Applied migrations are never edited; add a new one.
- `CurrentUserService` is the only source of the owner `userId`.
- Logs never contain message, memory, summary or prompt content (03-architecture §3).

## Knowledge gaps to cover

- Memory poisoning / self-reinforcing memory loops (revisit Phase 6/8).
- Atomicity vs detection in idempotency: "skip if processed" fails without atomic commit.
- Persistent prompt injection via memory; allowlist needs constrained values, not just keys.
- Postgres sequences are assigned at insert, not commit: unsafe as a watermark cursor.
- Prisma self-relations (`supersededBy` / `supersedes`), `onDelete` choices, and why the pointer lives on the old row.

## Implementation status

- Stack: NestJS 12 (ESM only), TypeScript 6 strict, Vitest 4, oxlint, npm. Node 22.16 (Nest CLI 12 wants ≥22.22.3: warnings only; upgrade when convenient).
- Phase 1 step 1 done: scaffold + env validation (`src/config/env.ts`, zod via `ConfigModule` `validationSchema`). App refuses to boot on invalid env.
- Phase 1 step 2 done: `compose.yaml` runs Postgres 18.7 + pgvector 0.8.7 on `127.0.0.1:5432` (dev creds `memora/memora`), healthcheck, named volume; persistence across container recreate verified. Start with `docker compose up -d --wait`.
- Phase 1 step 3 done: Prisma 7.10.1 (pinned; npm `latest` points to an 8.0 RC) with `@prisma/adapter-pg`. Config in `prisma7.config.ts` (CLI 7.10 default name). Client generated to `src/generated/prisma` (gitignored, `postinstall` regenerates). Global `PrismaModule`. Init migration + 5 hand-written constraints, 8 DB tests green. `npm run db:migrate` to apply migrations.
- Phase 1 step 4 done: `MEMORA_USER_ID` (UUID, required) in env. Global `CurrentUserService` exposes `id` and upserts the user on boot. All owned queries must take `userId` from it.
- Phase 1 step 5 done: built-in `ConsoleLogger` with `LOG_LEVEL` threshold, boot logs buffered, shutdown hooks enabled. `GET /health` (200 / 503 on DB down, verified live). Scaffold sample controller removed. Logging rule: never log message/memory/prompt content (03-architecture §3).
- **Phase 1 complete (2026-12-08):** 8 unit + 11 e2e tests green; 6 DB constraints (2 migrations), build + lint clean. Committed + pushed as `4af956e`.
- Open housekeeping: upgrade Node to 24 LTS (or ≥22.22.3) when convenient.
