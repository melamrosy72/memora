# Memora flow after Phase 9 (2026-12-26)

You can now use Memora from a browser. Phase 9 (chat UI) was pulled forward between Phase 8 steps 1 and 2. It is frontend only: the page calls the API that Phases 3–7 built and changes no server behaviour. The one server change is `HOST`. This page shows:
- how the page is served and what the browser is allowed to run,
- how a reply streams into the page, and how Stop works,
- the memories panel and the batch button,
- what keeps the page safe when it shows text an LLM wrote.

It marks where input is **validated** (V24–V27, continuing Phase 7's V19–V23). Phase 9 adds no log lines: the chat and batch lines (L1–L16) are unchanged.

> Viewing: GitHub renders these diagrams. In VS Code, install the "Markdown Preview Mermaid Support" extension, then open the preview with `Ctrl+Shift+V`.

---

## 1. Boot and page load

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant N as Nest (main.ts)
    participant S as serveWebUi (src/web.ts)
    participant API as Controllers

    Note over N: V24 · env: HOST must be an IP or localhost<br/>default 127.0.0.1 → the LAN gets "connection refused"
    B->>N: GET /
    N->>S: express static, public/
    S-->>B: index.html + V25 · CSP: script/style/connect 'self' only, no inline code · nosniff
    B->>S: GET /app.js, /style.css (same origin)
    B->>API: GET /conversations?limit=50 (sidebar)
    B->>API: GET /memories?status=ACTIVE (panel)
    Note over S,API: a path with no file falls through to the controllers:<br/>/health, /conversations… stay JSON (e2e test)
```

Why `serveWebUi()` is a function: `main.ts` and `test/web.e2e-spec.ts` both call it. E2E tests never run `main.ts`, so a setup written inline there would go untested.

---

## 2. Sending a message and streaming the reply

```mermaid
sequenceDiagram
    autonumber
    participant P as Page (app.js)
    participant C as ChatService (Phase 3–6)
    participant M as Model

    opt first message of a new chat
        P->>C: POST /conversations { title: first 60 chars }
    end
    P->>C: POST /conversations/:id/messages { content } (fetch + AbortController)
    C->>M: streamText (system prompt + memories + history, Phase 6)
    C-->>P: SSE: data: {"type":"start"} … reasoning-* … text-delta … finish · data: [DONE]
    Note over P: uiMessageChunks(): buffer until "\n\n", JSON.parse each data: line<br/>text-delta → V26 · textContent += delta · reasoning-* → ignored · error → "failed: An error occurred."
    alt user presses Stop
        P->>P: controller.abort()
        P--xC: connection closed
        C->>M: abort (decision A, Phase 3)
        C->>C: finalize → INTERRUPTED, partial text kept
    end
```

What one real reply looked like on the wire (2026-12-26, "Say hello in exactly five words"):

```
content-type: text/event-stream
x-vercel-ai-ui-message-stream: v1
start 1 · start-step 1 · reasoning-start 1 · reasoning-delta 93 · reasoning-end 1
text-start 1 · text-delta 3 · text-end 1 · finish-step 1 · finish 1 · [DONE]
→ "Hello Mahmoud, how are you?"
```

The page's parser was run on those exact bytes, cut into random 1–40-byte reads 50 times: the same text every time. Network reads do not respect event boundaries, so the buffering matters.

Reloading a conversation (`GET /conversations/:id/messages`) shows the stored status: `INTERRUPTED` → "stopped before the end", `FAILED` → "failed".

---

## 3. Memories panel and the batch button

```mermaid
flowchart TD
    load["GET /memories?status=ACTIVE<br/>(what chat retrieval can inject)"] --> list["list: content (dir=auto) · type · date · importance"]
    toggle["☑ Show superseded"] --> all["GET /memories (all statuses)"] --> list
    list --> del{"V27 · confirm(): delete for good?"}
    del -- yes --> d["DELETE /memories/:id → 204 (hard delete, Phase 7)"] --> load
    run["Run memory batch<br/>(~2–3 requests per conversation with new messages)"] --> post["POST /processing/run<br/>waits for the BullMQ job (Phase 4)"]
    post --> rep["one line from RunReport:<br/>processed · stored · rejected by reason (incl. suspect) · failed · waiting · notRun"]
    rep --> load

    classDef check fill:#fff4d6,stroke:#c99a00,color:#000
    class del check
```

Example report line:

```
2 conversation(s) processed · 3 memory(ies) stored · rejected: suspect 1 · 1 not run: daily request cap reached.
```

---

## 4. Showing text an LLM wrote

Replies and memory contents are untrusted: an LLM wrote them, and Phase 8 step 1 showed that pasted text can steer it. The page treats them as data:

| Guard | Prevents | Checked by |
|---|---|---|
| V24 `HOST` = loopback by default, IP or `localhost` only | anyone on the LAN chatting as you and reading your memories (no login); a typo binding somewhere unexpected | `src/config/env.spec.ts`; live: LAN IP refused |
| V25 CSP `'self'`, no `'unsafe-inline'` + `nosniff` | injected HTML running a script, or sending data to another origin | `test/web.e2e-spec.ts` (header; `index.html` has no inline script, style or handlers) |
| V26 `textContent` only | a reply containing `<img onerror=…>` becoming markup | `test/web.e2e-spec.ts` fails on `.innerHTML =`, `insertAdjacentHTML(`, `document.write(` (mutation-checked) |
| V27 `confirm()` before delete | losing a memory to a misclick (hard delete, no undo) | manual check |
| `dir="auto"` | Arabic replies and memories shown left to right | manual check |

Known windows (accepted):
- **Reasoning reaches the browser.** The SDK sends `reasoning-*` chunks by default and the page ignores them. Hiding them server-side is decision A in PROGRESS, applied only when asked.
- **The stream format is parsed by hand.** Chunk names were read from `node_modules/ai` 7.1.1. A future major could rename them, and replies would then render empty. Re-check on an `ai` upgrade.
- **No login.** Safe only because of V24. The Docker step must publish the port on localhost only.
- **Lists are unpaginated:** the sidebar shows the newest 50 conversations, and the memories panel shows all of them.
- ~~Running e2e while you chat interrupts your reply~~ fixed in Phase 8 step 2: e2e runs on its own `memora_test` database, so its startup recovery never touches the dev DB.
- **Test data only** (banner) until the Phase 8 privacy review: free hosts may train on prompts (ADR-006).

Files: `src/web.ts` · `src/main.ts` · `src/config/env.ts` (`HOST`) · `public/index.html` · `public/app.js` · `public/style.css` · `test/web.e2e-spec.ts`
