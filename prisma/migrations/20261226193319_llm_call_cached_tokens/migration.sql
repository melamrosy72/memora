-- AlterTable
ALTER TABLE "LlmCall" ADD COLUMN     "cachedInputTokens" INTEGER;

-- Hand-written (specs/05-data-model.md §2): the cached part is a part of the input.
ALTER TABLE "LlmCall" ADD CONSTRAINT "LlmCall_cached_tokens_valid"
  CHECK ("cachedInputTokens" IS NULL OR ("cachedInputTokens" >= 0 AND "cachedInputTokens" <= coalesce("inputTokens", 0)));
