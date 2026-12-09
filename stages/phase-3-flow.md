# Memora flow after Phase 3 (2026-12-09)

How Memora works now that you can chat with it: boot (with startup recovery), the conversation endpoints, and one sent message from request to finalized row. It shows where input is **validated** (V1–V6), where it is **logged** (L1–L5), and where it can fail.

No memory yet: the model sees only the current conversation. Memories arrive in Phases 4–6.

> Viewing: GitHub renders these diagrams. In VS Code, install the "Markdown Preview Mermaid Support" extension, then open the preview with `Ctrl+Shift+V`.

---

## 1. Boot

```mermaid
flowchart TD
    start(["npm run start:dev"]) --> v1{"V1 · zod envSchema valid?"}
    v1 -- no --> refuse(["App refuses to start"])
    v1 -- yes --> db["PrismaModule connects to Postgres"]
    db --> user["onModuleInit · CurrentUserService<br/>upserts MEMORA_USER_ID"]
    user --> l1[/"L1 · log: Current user id"/]
    l1 --> rec["onApplicationBootstrap · ChatService<br/>UPDATE Message SET status = INTERRUPTED<br/>WHERE status = STREAMING (all users)"]
    rec --> l2[/"L2 · warn: Recovered N stale STREAMING message(s)<br/>(only when N > 0)"/]
    l2 --> listen(["listen :3000 · only now can requests arrive"])

    classDef check fill:#fff4d6,stroke:#c99a00,color:#000
    classDef log fill:#e3f0ff,stroke:#2f6fb5,color:#000
    classDef fail fill:#ffe1e1,stroke:#c0392b,color:#000
    class v1 check
    class l1,l2 log
    class refuse fail
```

Why recovery is safe here: it runs before `listen`, so no live stream exists yet. It assumes **one instance**: a second instance booting would interrupt the first one's live streams (this is also why the e2e test files run one at a time).

Files: `src/user/current-user.service.ts` · `src/conversations/chat.service.ts` · `src/main.ts`

---

## 2. Conversation endpoints

```mermaid
flowchart LR
    req(["HTTP request"]) --> v2{"V2 · StandardSchemaValidationPipe (APP_PIPE)<br/>:id is a UUID · title 1–200 · limit 1–100 · cursor shape"}
    v2 -- no --> bad(["400"])
    v2 -- yes --> own{"V3 · owned by CurrentUser?<br/>WHERE id AND userId"}
    own -- no --> nf(["404 (unknown and foreign look the same)"])
    own -- yes --> ok(["200"])

    classDef check fill:#fff4d6,stroke:#c99a00,color:#000
    classDef fail fill:#ffe1e1,stroke:#c0392b,color:#000
    class v2,own check
    class bad,nf fail
```

| Endpoint | Returns |
|---|---|
| `POST /conversations` | the new conversation |
| `GET /conversations?limit=&cursor=` | newest `updatedAt` first; keyset cursor `<updatedAt ISO>_<id>` |
| `GET /conversations/:id` | metadata + summary |
| `GET /conversations/:id/messages` | all messages by `seq`, every status |
| `POST /conversations/:id/messages` | SSE stream (section 3) |

---

## 3. Sending a message, start to finish

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant Ctl as ConversationsController
    participant Chat as ChatService
    participant Msg as MessagesService
    participant DB as Postgres
    participant AI as AiService → OpenRouter

    B->>Ctl: POST /conversations/:id/messages { content }
    Note over Ctl: V4 · content trimmed, 1–10 000 chars → else 400
    Ctl->>Chat: send(id, content, res)
    Chat->>Msg: append([USER, ASSISTANT STREAMING ''])
    Msg->>DB: TX: UPDATE Conversation lastSeq += 2 (row lock, V5 · owner → else 404)<br/>INSERT seq n-1 (user), seq n (placeholder)
    Chat->>Msg: history(id, before seq n, 200 rows)
    Msg->>DB: SELECT role, content WHERE seq < n AND<br/>(USER OR ASSISTANT COMPLETED non-empty)
    Note over Chat: fitToBudget: newest → oldest, whole messages,<br/>estimate = UTF-8 bytes / 3, stop at 8 000 · drop a leading assistant reply
    Note over Chat: L3 · log: message=… history=kept/loaded estTokens=…
    Chat->>AI: streamText({ messages: history, maxOutputTokens 2000, abortSignal })

    alt fails before the first chunk
        AI-->>Chat: error
        Chat->>DB: finalize FAILED
        Chat-->>B: 502 (no provider detail)
    else streams
        AI-->>B: SSE: start, reasoning-delta…, text-delta…, finish, [DONE]
        Note over AI: L4 · [Llm] usage line: in= out= reasoning= finish=
        Note over B: response ends here — the row is finalized a few ms later
        Chat->>DB: V6 · finalize: UPDATE WHERE status = STREAMING<br/>COMPLETED + text
    else browser disconnects
        B--xChat: res 'close' before finished
        Chat->>AI: abort()
        Chat->>DB: finalize INTERRUPTED + partial text
    else fails mid-stream
        AI-->>B: SSE error chunk (no provider detail)
        Chat->>DB: finalize FAILED + partial text
    end
    Note over Chat: L5 · log: message=… status=… chars=… (never content)
```

What each guard prevents:

| Guard | Prevents |
|---|---|
| V5 row lock on `lastSeq` | two concurrent sends getting the same `seq` (lost messages) |
| History filter | the model continuing a FAILED / INTERRUPTED / empty reply as if it were said |
| Token budget | an ever-growing conversation overflowing the context window |
| V6 `WHERE status = STREAMING` | a late finalize and startup recovery overwriting each other |

Known windows (accepted):
- The response ends a few ms before `finalize` writes the row: a follow-up sent in that instant would not see the previous reply in history. `@nestjs/ai`'s pipe has no hook that runs before the stream closes.
- Reasoning chunks still reach the browser: hiding them is confirmed (option A) but applied only when asked.
- A crash loses the partial text of a STREAMING reply: text is written only at finalize.

Files: `src/conversations/` (`chat.service.ts`, `messages.service.ts`, `history.ts`, `conversations.service.ts`, `conversations.controller.ts`)
