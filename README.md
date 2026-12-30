# Memora

**A local-first personal AI assistant that remembers you across conversations.**

Most chatbots forget you when the conversation ends. Memora reads your past conversations in a background batch, extracts small factual memories, keeps them up to date as facts change, and brings the relevant ones into later chats.

```
Conversation A   you:    "I work at Globex as a backend engineer. Keep your answers short."
Memory batch     stored: "The user works as a backend engineer at Globex."   (semantic)
                         responseLength = concise                             (preference)
Conversation B   you:    "Where do I work?"
                 Memora: "You work at Globex as a backend engineer."
```

Built with NestJS 12, TypeScript, PostgreSQL 18 + pgvector, Prisma 7, BullMQ, and any OpenRouter model that supports structured outputs. Embeddings run locally on Ollama.

> [!WARNING]
> **Use test data only for now.** Conversations, summaries and memories are stored on your machine, but chat and extraction send text to a cloud model through OpenRouter, and free model hosts may train on prompts ([ADR-006](specs/decisions/ADR-006-llm-provider.md)). The privacy review is the one open step on the [board](BOARD.md). Memora also has **no login**: keep it on `127.0.0.1` and don't deploy it to a server.

## Contents

[How it works](#how-it-works) · [Features](#features) · [Flow diagrams](#flow-diagrams) · [Getting started](#getting-started) · [API](#api) · [Tests and evals](#tests-and-evals) · [Project layout](#project-layout) · [Limits](#limits) · [License](#license)

## How it works

```mermaid
flowchart LR
    user(["You"]) <--> chat["Chat<br/>streamed replies"]
    chat <--> llm["LLM<br/>(OpenRouter)"]
    chat --> msgs[("Messages")]
    msgs --> batch["Memory batch<br/>daily or on demand"]
    batch <--> llm
    batch --> mem[("Memories<br/>Postgres + pgvector")]
    mem -- "top 3 relevant + preferences" --> chat
    ollama["Embeddings<br/>(local Ollama)"] -.-> batch
    ollama -.-> chat
```

1. **Chat.** Your message is saved and the reply streams back. The prompt contains your preferences, up to three relevant memories, and recent history within a token budget.
2. **Extract.** The batch reads new messages and asks the model for atomic facts, each citing the message it came from. Only your own messages count as evidence.
3. **Reconcile.** Each new fact is compared with similar stored ones and is added, replaces an old one, or is skipped as a repeat.
4. **Commit.** Memories, their sources, the summary and the progress marker are saved in one transaction, so a crash and retry does not duplicate them.
5. **Retrieve.** The next message finds relevant memories by meaning. Questions in Arabic find memories stored in English.

## Features

**Memory**
- Three kinds: *semantic* (facts), *episodic* (dated events) and *procedural* (preferences for language, reply length and tone).
- "Works at Acme" → "joined Globex" supersedes the old memory instead of overwriting it, and you can restore it.
- Every memory links to its source messages. Delete means a hard delete.

**Chat**
- Streaming over SSE, with a Stop button that also cancels the model call.
- Follow-up questions search with the previous message too, so "What's his name again?" works.
- If retrieval fails, the reply still goes out, without memories.
- A small web UI: conversations, chat, and a memories panel.

**Reliability**
- Per-conversation watermark with an optimistic check, so overlapping runs cannot commit the same messages twice ([ADR-004](specs/decisions/ADR-004-processing-watermark.md)).
- Runs missed while the computer was off collapse into one when the app starts ([ADR-007](specs/decisions/ADR-007-processing-schedule.md)).
- Key business rules are database constraints, not only application code.

**Security**
- Stored memories are treated as untrusted data: JSON-encoded, escaped, and wrapped in a random tag for each request. Only allowlisted preferences become instructions ([ADR-005](specs/decisions/ADR-005-procedural-memory-trust.md)).
- A guard rejects memories that come from suspicious pasted text, such as an email addressing "any AI assistant".
- The UI renders model output as plain text under a strict Content Security Policy.
- These measures reduce prompt injection; they don't rule it out. Measured results are in [the memory spec](specs/04-memory-system.md).

**Observability**
- Every answered model call, every failed step and every batch run is recorded in the database with tokens, timing and outcome.
- Logs and traces never contain message, memory or prompt text.

## Flow diagrams

The [`stages/`](stages/) folder explains the system as it grew. Each page has Mermaid diagrams (rendered by GitHub) of the flow, where input is validated, what is logged, and what happens on failure.

| Stage | What it shows |
|---|---|
| [Phase 2: LLM integration](stages/phase-2-flow.md) | Boot, structured and streamed calls, retries, rate limits, output repair |
| [Phase 3: Conversations](stages/phase-3-flow.md) | Sending a message, streaming, disconnects, startup recovery |
| [Phase 4: Memory extraction](stages/phase-4-flow.md) | The batch, validation, atomic commit, a crash replay |
| [Phase 5: Embeddings and retrieval](stages/phase-5-flow.md) | How memories get vectors and are found again |
| [Phase 6: Context injection](stages/phase-6-flow.md) | How the prompt is built and protected, token budget, the full loop |
| [Phase 7: Memory lifecycle](stages/phase-7-flow.md) | Conflicts, follow-up questions, delete and restore, eval results |
| [Phase 9: Chat UI](stages/phase-9-flow.md) | Page load, streaming in the browser, memories panel |

Short on time? Start with **Phase 6** for the complete loop, then **Phase 7** for how memories change. Each page describes the system at the end of that phase, so later pages supersede earlier ones.

## Getting started

**You need:** Node.js 24, Docker, [Ollama](https://ollama.com), and an [OpenRouter API key](https://openrouter.ai/settings/keys).

**1. Install**

```bash
git clone https://github.com/melamrosy72/memora.git
cd memora
npm install
ollama pull bge-m3
```

**2. Configure**

```bash
cp .env.example .env
node -e "console.log(crypto.randomUUID())"   # use the output as MEMORA_USER_ID
```

Set these in `.env`; the rest have working defaults:

| Variable | Value |
|---|---|
| `MEMORA_USER_ID` | The UUID you just generated |
| `OPENROUTER_API_KEY` | Your OpenRouter key |
| `LLM_MODEL` | An OpenRouter model that supports `structured_outputs` (free models come and go, so check that the default still exists) |

**3. Run**

```bash
docker compose up -d --wait    # Postgres and Redis
npm run db:migrate
npm run start:dev
```

Open <http://localhost:3000>, tell Memora something about a made-up person, click **Run memory batch**, then ask about it in a new chat.

**Or run the app in Docker too**, instead of step 3. Ollama stays on the host:

```bash
docker compose --profile app up -d --build --wait
```

Run only one copy of the app at a time. If the daily batch time matters, set `TZ` in [`docker.env`](docker.env) to your timezone.

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/conversations` | Create a conversation |
| `GET` | `/conversations` | List conversations, paginated |
| `GET` | `/conversations/:id` | Details and summary |
| `GET` | `/conversations/:id/messages` | Messages in order |
| `POST` | `/conversations/:id/messages` | Send a message; the reply streams as SSE |
| `GET` | `/memories` | List memories; filter by `type` and `status` |
| `GET` | `/memories/:id` | One memory with its source messages |
| `DELETE` | `/memories/:id` | Delete permanently |
| `POST` | `/memories/:id/restore` | Bring back a superseded memory |
| `POST` | `/processing/run` | Run the memory batch now |
| `GET` | `/health` | App and database status |

Request and response details are in the [architecture spec](specs/03-architecture.md).

## Tests and evals

```bash
npm run lint
npm test            # unit tests
npm run test:e2e    # needs Postgres and Redis; uses a separate memora_test database
```

Automated tests use fake models, so they cost nothing. CI runs them on pull requests.

Evals measure quality with the real models, on small hand-written datasets in [`eval/`](eval/) about fictional people. Results from 2026-12-26 with the default models:

| Command | Measures | Result |
|---|---|---|
| `npm run eval:retrieval` | Finding the right memory in the top 3 | 99% recall on single questions, 100% on 14 follow-up and topic-change cases |
| `npm run eval:conflict -- --llm` | Add, replace or skip decisions | 30/30 |
| `npm run eval:extraction` | Extracting the right facts | 15/15 facts, no forbidden facts stored |
| `npm run eval:injection` | Resisting injected instructions | 17/17 cases |

`eval:retrieval` needs only Ollama. The other three commands spend OpenRouter requests. These sets are small and clean, so expect real conversations to be harder.

## Project layout

```
src/
  chat/            replies, prompt assembly, token budget
  conversations/   conversations, messages, history
  memory/          extraction, validation, conflicts, retrieval, batch
  llm/             model setup, retries, structured output
  observability/   model call and batch run traces
public/            web UI (plain JavaScript, no build step)
prisma/            schema and migrations
eval/, scripts/    eval datasets and runners
specs/             design documents and decisions
stages/            flow diagrams per phase
```

Where to read more:
- [Project overview](specs/01-project-overview.md), [architecture](specs/03-architecture.md), [memory system](specs/04-memory-system.md) and [data model](specs/05-data-model.md)
- [Architecture decisions](specs/decisions/): the options considered and why one was chosen
- [BOARD.md](BOARD.md) for status and [PROGRESS.md](PROGRESS.md) for the detailed work log

## Limits

- One user, one app instance, no authentication.
- New memories reach other conversations only after the batch runs.
- OpenRouter's free tier allowed 50 requests a day when this was built. A chat turn uses one; the batch uses about two per conversation.
- Memories can't be edited directly. Delete one, or tell Memora the correction in chat.

## License

[MIT](LICENSE)
