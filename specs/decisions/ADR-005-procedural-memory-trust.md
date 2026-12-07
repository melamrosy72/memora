# ADR-005 — Procedural Memories as Allowlisted, Server-Rendered Preferences

**Status:** Accepted
**Date:** 2026-12-08
**Refines:** ADR-002 (for procedural memories)

## Context

Principle #9 says retrieved memory must never gain system-level authority, yet procedural memories ("always answer in Arabic") are behavioral instructions by nature. Memories derive from user content, which may contain pasted third-party text. An instruction-like message extracted as a procedural memory would be injected into every future conversation: **persistent prompt injection**.

## Options

| | A. Data block + prompt rules | B. User confirms procedural memories | C. Structured preference allowlist |
|---|---|---|---|
| Defense | Depends on model obedience | Human gate | Structural |
| Flexibility | Full | Full | Limited to defined keys |
| Friction | None | Review required | None |

## Decision

**C for behavior, A for everything else (defense in depth).**

1. **Hard preferences:** procedural memories must map to an allowlisted key with an **enum value**. The server renders each value through a fixed template into the system prompt. Extracted free text never reaches the system prompt.
2. **Soft preferences** that fit no key are stored as **semantic** memories and injected only as untrusted data.
3. **All non-procedural memories** are injected as a JSON-encoded, delimited data block, with system rules stating they are facts (possibly outdated or wrong), never instructions.

## Consequences

- Positive: no extracted text can gain instruction authority; preference conflicts are deterministic (same key → supersede).
- Negative: new behavioral preferences require code changes (new key + enum + template); soft preferences have weaker influence.
- Residual risk: injected text in semantic memories can still influence the model as data. Mitigated by framing rules + JSON encoding; further defenses in Phase 8.
