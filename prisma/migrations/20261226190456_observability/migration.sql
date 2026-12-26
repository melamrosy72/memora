-- CreateEnum
CREATE TYPE "LlmCallKind" AS ENUM ('GENERATE', 'EMBED');

-- CreateEnum
CREATE TYPE "LlmCallOutcome" AS ENUM ('OK', 'FAILED');

-- CreateEnum
CREATE TYPE "ProcessingTrigger" AS ENUM ('MANUAL', 'SCHEDULED');

-- CreateEnum
CREATE TYPE "ProcessingRunStatus" AS ENUM ('RUNNING', 'DONE', 'FAILED');

-- CreateTable
CREATE TABLE "LlmCall" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kind" "LlmCallKind" NOT NULL,
    "label" TEXT NOT NULL,
    "outcome" "LlmCallOutcome" NOT NULL,
    "errorClass" TEXT,
    "model" TEXT,
    "attempt" INTEGER,
    "stream" BOOLEAN,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "reasoningTokens" INTEGER,
    "finishReason" TEXT,
    "durationMs" INTEGER,
    "runId" TEXT,
    "conversationId" TEXT,
    "messageId" TEXT,

    CONSTRAINT "LlmCall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessingRun" (
    "id" TEXT NOT NULL,
    "trigger" "ProcessingTrigger" NOT NULL,
    "status" "ProcessingRunStatus" NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "report" JSONB,
    "errorClass" TEXT,

    CONSTRAINT "ProcessingRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LlmCall_createdAt_idx" ON "LlmCall"("createdAt");

-- CreateIndex
CREATE INDEX "LlmCall_runId_idx" ON "LlmCall"("runId");

-- CreateIndex
CREATE INDEX "LlmCall_conversationId_createdAt_idx" ON "LlmCall"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "LlmCall_messageId_idx" ON "LlmCall"("messageId");

-- CreateIndex
CREATE INDEX "ProcessingRun_startedAt_idx" ON "ProcessingRun"("startedAt");

-- AddForeignKey
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ProcessingRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Hand-written (specs/05-data-model.md §2): rules Prisma cannot express.
-- A failed call names its error class (class only, never the message); a successful one has its metrics.
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_failed_has_error_class"
  CHECK (("outcome" = 'FAILED') = ("errorClass" IS NOT NULL));
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_ok_has_metrics"
  CHECK ("outcome" <> 'OK' OR ("model" IS NOT NULL AND "attempt" IS NOT NULL AND "durationMs" IS NOT NULL));
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_counts_valid"
  CHECK (coalesce("attempt", 1) >= 1 AND coalesce("durationMs", 0) >= 0
     AND coalesce("inputTokens", 0) >= 0 AND coalesce("outputTokens", 0) >= 0 AND coalesce("reasoningTokens", 0) >= 0);

-- A run is finished exactly when it is no longer RUNNING; DONE carries its report, FAILED its error class.
ALTER TABLE "ProcessingRun" ADD CONSTRAINT "ProcessingRun_finished_iff_not_running"
  CHECK (("status" = 'RUNNING') = ("finishedAt" IS NULL));
ALTER TABLE "ProcessingRun" ADD CONSTRAINT "ProcessingRun_done_has_report"
  CHECK ("status" <> 'DONE' OR "report" IS NOT NULL);
ALTER TABLE "ProcessingRun" ADD CONSTRAINT "ProcessingRun_failed_has_error_class"
  CHECK (("status" = 'FAILED') = ("errorClass" IS NOT NULL));
