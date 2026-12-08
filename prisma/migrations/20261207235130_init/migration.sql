-- CreateEnum
CREATE TYPE "MessageRole" AS ENUM ('USER', 'ASSISTANT');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('STREAMING', 'COMPLETED', 'FAILED', 'INTERRUPTED');

-- CreateEnum
CREATE TYPE "MemoryType" AS ENUM ('SEMANTIC', 'EPISODIC', 'PROCEDURAL');

-- CreateEnum
CREATE TYPE "MemoryStatus" AS ENUM ('ACTIVE', 'SUPERSEDED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT,
    "lastSeq" INTEGER NOT NULL DEFAULT 0,
    "processedUpTo" INTEGER NOT NULL DEFAULT 0,
    "summary" TEXT,
    "summaryUpdatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "role" "MessageRole" NOT NULL,
    "status" "MessageStatus" NOT NULL DEFAULT 'COMPLETED',
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Memory" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "MemoryType" NOT NULL,
    "content" TEXT NOT NULL,
    "importance" INTEGER NOT NULL,
    "prefKey" TEXT,
    "prefValue" TEXT,
    "status" "MemoryStatus" NOT NULL DEFAULT 'ACTIVE',
    "supersededById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Memory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemorySource" (
    "memoryId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,

    CONSTRAINT "MemorySource_pkey" PRIMARY KEY ("memoryId","messageId")
);

-- CreateIndex
CREATE INDEX "Conversation_userId_updatedAt_idx" ON "Conversation"("userId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Message_conversationId_seq_key" ON "Message"("conversationId", "seq");

-- CreateIndex
CREATE INDEX "Memory_userId_status_type_idx" ON "Memory"("userId", "status", "type");

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Memory" ADD CONSTRAINT "Memory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Memory" ADD CONSTRAINT "Memory_supersededById_fkey" FOREIGN KEY ("supersededById") REFERENCES "Memory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemorySource" ADD CONSTRAINT "MemorySource_memoryId_fkey" FOREIGN KEY ("memoryId") REFERENCES "Memory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemorySource" ADD CONSTRAINT "MemorySource_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written: rules Prisma schema cannot express (specs/05-data-model.md §2)
-- ---------------------------------------------------------------------------

-- pgvector, used from Phase 5. Enabled here so the schema lives only in migrations.
CREATE EXTENSION IF NOT EXISTS vector;

-- ADR-005: a memory is PROCEDURAL exactly when it carries a preference key and value.
ALTER TABLE "Memory" ADD CONSTRAINT "Memory_pref_check"
  CHECK (("type" = 'PROCEDURAL') = ("prefKey" IS NOT NULL AND "prefValue" IS NOT NULL));

-- ADR-003: episodic memories record events and are never superseded.
ALTER TABLE "Memory" ADD CONSTRAINT "Memory_episodic_not_superseded_check"
  CHECK (NOT ("type" = 'EPISODIC' AND "status" = 'SUPERSEDED'));

-- ADR-005: at most one active preference per key per user.
CREATE UNIQUE INDEX "Memory_active_pref_key"
  ON "Memory" ("userId", "prefKey")
  WHERE "status" = 'ACTIVE' AND "type" = 'PROCEDURAL';

ALTER TABLE "Memory" ADD CONSTRAINT "Memory_importance_check"
  CHECK ("importance" BETWEEN 1 AND 5);

-- Message ordering counters are never negative; the watermark never passes the allocator.
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_watermark_check"
  CHECK ("processedUpTo" >= 0 AND "processedUpTo" <= "lastSeq");
