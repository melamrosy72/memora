# Memora — Project Vision & Scope

**Document:** Project Overview  
**Version:** 1.0  
**Status:** Draft  
**Project Type:** Local-First Personal AI Memory Agent

---

## 1. Product Vision

Memora is a local-first personal AI assistant that builds and maintains a persistent understanding of its user over time.

Unlike traditional chatbots that primarily depend on the current conversation or manually supplied chat history, Memora continuously processes conversations to identify meaningful information, extract structured memories, organize them, and retrieve relevant context when needed.

The goal is to provide personalized, context-aware AI interactions without requiring the user to repeatedly explain their background, preferences, goals, or previous experiences.

## 2. Problem Statement

Traditional LLM-based chat applications have limitations when dealing with long-term user context:

- Conversations are often isolated from one another.
- Important user information gets buried in conversation history.
- Sending the entire conversation history to an LLM is expensive and inefficient.
- Context windows impose practical limits on how much history can be included.
- Retrieving relevant information from large conversation histories is difficult.
- User facts and preferences may change over time, creating potential memory conflicts.

Memora addresses these problems through a structured, persistent memory system.

## 3. Product Goals

Memora aims to:

1. Maintain persistent long-term user memory across conversations.
2. Automatically extract meaningful information from conversations.
3. Generate daily conversation summaries.
4. Organize memories into meaningful categories.
5. Retrieve relevant memories using semantic search.
6. Inject relevant memories into LLM prompts to improve personalization.
7. Identify duplicate, outdated, and conflicting memories.
8. Give users visibility and control over their stored memories.

## 4. Target User

The initial target user is an individual who wants a personal AI assistant with persistent memory.

The MVP will support one user only.

However, the architecture and data ownership model must allow future expansion to multiple users with isolated memory and conversation data.

## 5. Deployment Scope

**Selected approach: Single-User MVP → Multi-User Architecture**

### MVP

- One configured user.
- Local backend and database deployment.
- No public user registration.
- No authentication system required initially.
- All user-owned entities must have a clear ownership boundary.

### Future

- Multiple user accounts.
- Authentication and authorization.
- Strict tenant-level data isolation.
- Independent memory retrieval and processing per user.

The MVP must not introduce unnecessary multi-tenant infrastructure, but must avoid assumptions that make future multi-user support difficult.

## 6. Core Features — MVP Scope

### 6.1 Chat Interface

- Users can start conversations.
- Users can send messages and receive AI-generated responses.
- Conversations and messages are persisted.
- Users can access previous conversations.

### 6.2 Daily Conversation Summarization

- Memora processes eligible conversations on a daily schedule.
- It generates concise summaries of relevant conversation activity.
- Summaries preserve meaningful context rather than simply shortening messages.

### 6.3 Automatic Memory Extraction

- Memora extracts meaningful facts, preferences, goals, experiences, and other relevant information.
- Extraction produces structured output.
- Extracted memories are validated before persistence.

### 6.4 Memory Classification

Memories are organized into categories such as:

- Semantic Memory: stable facts and knowledge about the user.
- Episodic Memory: events and experiences.
- Procedural Memory: preferences and recurring behavioral instructions.

Working memory and temporary conversation context are handled separately from persistent long-term memories.

### 6.5 Persistent Memory Storage

- Memories are stored in PostgreSQL.
- Memory records include metadata and source references.
- Memories are associated with their owner.
- The system supports future memory updates and lifecycle management.

### 6.6 Semantic Memory Retrieval

- Memora generates embeddings for stored memories.
- PostgreSQL with pgvector is used for vector storage and similarity search.
- Retrieval selects memories relevant to the current user message.

### 6.7 Context Injection

- Retrieved memories are assembled into the LLM context.
- Only relevant memories should be included.
- Memory content is treated as untrusted data, not as system instructions.

### 6.8 Memory Management

The user should be able to inspect and manage stored memories.

The detailed operations and API behavior will be defined in later specifications.

## 7. Out of Scope — MVP

The following capabilities are explicitly excluded from the initial release:

- Multi-agent orchestration.
- Autonomous planning and unrestricted agent execution.
- Voice conversations.
- Image and video understanding.
- External application integrations.
- Autonomous execution of external tools.
- Multi-user registration and authentication.
- Multi-tenant infrastructure.
- Learning from external websites or knowledge bases.
- Model fine-tuning.
- Local LLM inference.

These features may be reconsidered in future phases.

## 8. Core Architectural Principles

1. **Local-First Data:** User conversations and persistent memories are stored in the local application infrastructure.
2. **Cloud LLM Integration:** LLM inference and structured extraction initially use a cloud API.
3. **Deterministic Workflows:** Known memory-processing steps should be implemented as controlled workflows rather than unnecessary autonomous agents.
4. **Separation of Responsibilities:** Chat handling, memory extraction, retrieval, and background processing should have clear boundaries.
5. **Data Ownership:** Every user-owned record must have a clear ownership boundary.
6. **Idempotent Processing:** Reprocessing the same input should not create uncontrolled duplicate memories.
7. **Traceability:** Extracted memories should be traceable to their source conversations or messages.
8. **User Control:** The user should be able to inspect and manage persistent memories.
9. **Security by Design:** Retrieved memory content must never automatically gain system-level authority.
10. **Extensibility:** Architecture should support future multi-user deployment without requiring a complete redesign.

## 9. High-Level Technology Decisions

| Area | Selected Technology |
|---|---|
| Backend | NestJS |
| Language | TypeScript |
| Database | PostgreSQL |
| ORM | Prisma |
| Vector Search | pgvector |
| LLM | Cloud API |
| Interface | Web Application |
| Background Processing | Daily Batch |
| Local Environment | Docker Compose |

Detailed versions, providers, schemas, API contracts, and infrastructure decisions will be documented separately.

## 10. High-Level Success Criteria

The MVP should demonstrate that:

- A user can have multiple persistent conversations.
- Conversations can be summarized and processed.
- Meaningful memories can be extracted as structured data.
- Memories can be stored and searched semantically.
- Relevant memories can be retrieved for a new conversation.
- The LLM can use retrieved memories to produce context-aware responses.
- Duplicate and conflicting memories can be identified and handled.
- The user can inspect and manage stored memories.
- Processing failures do not silently corrupt or duplicate memory data.

Quantitative evaluation targets will be established in the evaluation specification.

## 11. Important Product Constraints

### Memory Processing Delay

The initial processing model is daily batch processing.

Therefore, newly extracted long-term memories may not become available immediately after a conversation. The system should distinguish between current conversation context and persisted long-term memory.

### Cloud Data Transfer

Although the application is local-first, cloud LLM requests may contain user messages and selected context.

This creates a privacy boundary that must be documented and addressed through provider selection, data minimization, and secure configuration.

### Single-User Assumption

The MVP does not require authentication, but the application must not depend on globally shared memory data in a way that prevents future ownership isolation.

## 12. Open Decisions

The following decisions are intentionally deferred:

- Cloud LLM provider and model selection.
- Embedding model and vector dimensions.
- Exact memory schema and lifecycle states.
- Memory extraction and consolidation prompts.
- Daily batch scheduling and timezone handling.
- Memory retention and deletion policies.
- Authentication strategy for future multi-user support.
- Deployment strategy beyond local development.
- Quantitative quality and performance targets.

These decisions will be addressed in their respective specifications and Architecture Decision Records (ADRs).

---

**End of Document**