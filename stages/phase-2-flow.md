# Memora flow after Phase 2 (2026-12-08)

How Memora works right now, from boot to the end of an LLM call: where each request starts, where it is **validated** (V1–V5), where it is **logged** (L1–L3), and where it can fail.

Today there are two entry points: `GET /health` (HTTP) and the `npm run try` playground. No chat endpoint yet: that is Phase 3.

> Viewing: GitHub renders these diagrams. In VS Code, install the "Markdown Preview Mermaid Support" extension, then open the preview with `Ctrl+Shift+V`.

---

## 1. Boot (once, when the app starts)

```mermaid
flowchart TD
    start(["npm run start:dev  /  npm run try"]) --> env["ConfigModule reads .env"]
    env --> v1{"V1 · zod envSchema valid?<br/>DATABASE_URL, MEMORA_USER_ID,<br/>OPENROUTER_API_KEY, LLM_MODEL"}
    v1 -- no --> refuse(["App refuses to start:<br/>Config validation error"])
    v1 -- yes --> db["PrismaModule connects to Postgres"]
    db --> user["CurrentUserService<br/>upserts MEMORA_USER_ID (idempotent)"]
    user --> l1[/"L1 · log: Current user id"/]
    l1 --> ai["AiModule → aiOptions(config)<br/>• provider openrouter + fetch wrapper<br/>• model default = LLM_MODEL + require_parameters<br/>• timeout 60s · 2 attempts · maxDelay 10s<br/>• onUsage → Llm logger"]
    ai --> listen(["main.ts: logger at LOG_LEVEL,<br/>shutdown hooks, listen :3000"])

    classDef check fill:#fff4d6,stroke:#c99a00,color:#000
    classDef log fill:#e3f0ff,stroke:#2f6fb5,color:#000
    classDef fail fill:#ffe1e1,stroke:#c0392b,color:#000
    class v1 check
    class l1 log
    class refuse fail
```

Files: `src/config/env.ts` · `src/prisma/` · `src/user/current-user.service.ts` · `src/llm/ai-options.ts` · `src/main.ts`

---

## 2. `GET /health`

```mermaid
flowchart LR
    req(["GET /health"]) --> ctrl["HealthController.check"] --> q{"Prisma: SELECT 1"}
    q -- ok --> ok(["200 · db up"])
    q -- error --> warn[/"L2 · warn: Database unreachable"/] --> down(["503 · db down"])

    classDef log fill:#e3f0ff,stroke:#2f6fb5,color:#000
    classDef fail fill:#ffe1e1,stroke:#c0392b,color:#000
    class warn log
    class down fail
```

---

## 3. A structured (JSON) LLM call, start to finish

Started today by `npm run try:json`. Phase 4 extraction will call it the same way.

```mermaid
sequenceDiagram
    autonumber
    participant C as Caller<br/>(try script → Phase 4 extraction)
    participant R as generateObjectWithRepair<br/>src/llm/generate-object.ts
    participant A as AiService<br/>(@nestjs/ai)
    participant S as AI SDK +<br/>openai-compatible
    participant W as fetch wrapper<br/>withRateLimitReset
    participant O as OpenRouter
    participant H as Model host

    C->>R: prompt + Zod schema
    R->>A: generateObject
    Note over A: pick model default, merge settings (call > model > defaults)<br/>retry policy: 2 attempts · timeout: 60s per attempt
    A->>S: model call
    S->>W: POST /chat/completions<br/>json_schema strict · require_parameters · max_tokens
    W->>O: HTTPS + Bearer key

    alt 429 rate limit
        O-->>W: 429 + X-RateLimit-Reset
        W-->>A: same 429 + retry-after-ms
        Note over A: wait ≤ 10s (per-minute limit) → retry after exact wait<br/>wait = hours (daily cap) → fail at once
    else 5xx / timeout
        O-->>A: error
        Note over A: retry once with backoff, then AiModelError
    else 401 / 400
        O-->>A: error
        Note over A: never retried → AiModelError
    else OK
        Note over O: V2 · route only to hosts that support json_schema
        O->>H: run the model
        Note over H: V3 · strict schema while generating
        H-->>O: answer
        O-->>S: 200 + usage
        S-->>A: text · usage · finishReason
    end

    Note over A: V4 · Zod validates the full JSON answer
    A->>A: L3 · log [Llm] call model attempt tokens finish ms (no content)

    alt valid
        A-->>R: object
        R-->>C: object
    else AiOutputError
        A-->>R: AiOutputError
        alt V5 · finishReason = length (cut off)
            R-->>C: throw, no repair
        else wrong shape
            R->>A: generateObject again:<br/>original prompt + its bad answer + validation error
            A-->>R: object, or AiOutputError
            R-->>C: object, or throw (no 3rd attempt)
        end
    end
```

---

## 4. A streamed text call (and a disconnect)

Started today by `npm run try`. Phase 3's chat endpoint will pipe it to the browser.

```mermaid
sequenceDiagram
    autonumber
    participant C as Caller<br/>(try script → Phase 3 chat endpoint)
    participant A as AiService.streamText<br/>(@nestjs/ai)
    participant O as OpenRouter + host

    C->>A: prompt + abortSignal
    A->>O: POST /chat/completions<br/>stream: true · include_usage
    Note over A,O: timeout 60s until the FIRST chunk<br/>(hidden reasoning happens here: ~1–3s)
    loop each SSE chunk
        O-->>A: data: delta
        A-->>C: textStream yields text
    end
    O-->>A: usage chunk, then [DONE]
    A->>A: L3 · log [Llm] stream=true tokens finish ms

    opt client disconnects mid-stream (decision A)
        C-xA: abortSignal fires
        A-xO: request cancelled, never retried
    end
```

---

## 5. What happens on each failure

| Failure | Where | Retried? | Result | Requests used |
|---|---|---|---|---|
| Bad `.env` | Boot, V1 | — | App doesn't start | 0 |
| 401 bad key, 400 bad request | Retry policy | No | `AiModelError` | 1 |
| 502 / 5xx / network / timeout | Retry policy | Once, with backoff | `AiModelError` after 2 tries | ≤ 2 |
| 429, resets in ≤ 10s (per-minute) | Fetch wrapper → retry policy | Yes, after the exact wait | Answer | 2 |
| 429, resets in hours (daily cap) | Fetch wrapper → retry policy | No | `AiModelError` at once | 1 |
| No host supports `json_schema` | OpenRouter, V2 | No | Error, no silent free text | 1 |
| JSON doesn't match schema | V4 → repair | Repair once | Object, or `AiOutputError` | 2 |
| JSON cut off (`finishReason: length`) | V4 → V5 | No | `AiOutputError` | 1 |
| Client disconnects mid-stream | `abortSignal` | Never | OpenRouter call cancelled | 1 |

---

## 6. Validation and logging, at a glance

| # | What is checked | Where | File |
|---|---|---|---|
| V1 | Env vars: types and formats | Boot | `src/config/env.ts` |
| V2 | Host supports every parameter sent | OpenRouter routing | `src/llm/ai-options.ts` (`require_parameters`) |
| V3 | Output follows the JSON schema while being generated | Model host | `strict: true` (default) |
| V4 | Output matches the Zod schema after generation | `@nestjs/ai` | `generateObject` |
| V5 | Cut-off output is not repaired | Repair helper | `src/llm/generate-object.ts` |
| ✖ | Meaning: is the fact correct, typed right, self-contained? | **Not checked yet** | Phase 4 validator + eval set |

| # | What is logged | Level | Content? |
|---|---|---|---|
| L1 | Boot: current user id | log | No |
| L2 | Health: DB unreachable + error message | warn | No |
| L3 | Each answered LLM call: label, model, attempt, stream, tokens, finish, ms | log | **Never** |

---

## 7. Not built yet

- HTTP chat endpoint, conversations, messages, `seq`, SSE to the browser → Phase 3
- Memory extraction, validator, batch + watermark → Phase 4
- Embeddings, retrieval → Phase 5
- Memories in the prompt → Phase 6
