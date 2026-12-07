# ADR-003 — Memory Lifecycle: Supersede, Not Overwrite

**Status:** Accepted
**Date:** 2026-12-08

## Context

Atomic memories (ADR-002) conflict when facts change ("works at Acme" → "joined Globex"). The pipeline's `UPDATE` decision is made by an LLM and can be wrong.

## Options

| | Overwrite / delete | Supersede | Temporal validity (`validFrom`/`validTo`) |
|---|---|---|---|
| History | Lost | Kept | Kept + time queries |
| Undo a wrong LLM decision | Impossible | Reactivate old row | Possible |
| Retrieval | Simple | Must filter `active` | Must filter validity window |
| Main risk | Silent data loss | Forgotten filter injects stale facts | LLMs extract dates unreliably; most facts have no clear start |

## Decision

**Supersede.** Statuses `active | superseded`, with `supersededById`. Only semantic and procedural memories can be superseded; episodic memories cannot.

## Consequences

- Positive: wrong `UPDATE` decisions are recoverable (satisfies "failures do not silently corrupt memory data"); user can see and undo replacements; the chain makes the conflict pipeline debuggable.
- Negative: every retrieval must exclude superseded rows. Mitigation is structural, not procedural: one retrieval method owns the filter, a partial vector index on `status = 'active'`, and a regression test.
- Temporal validity is deferred; revisit if "what was true at time T" queries become a real need.
