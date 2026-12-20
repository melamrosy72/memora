-- AlterTable
ALTER TABLE "Memory" ADD COLUMN     "embedding" vector(1024);

-- ADR-003 / ADR-008: cosine HNSW over ACTIVE memories only, so superseded rows never compete for
-- the top-k. Retrieval must repeat `status = 'ACTIVE'` for the planner to use it. NULL vectors are
-- not indexed. Hand-written: Prisma cannot express HNSW or partial indexes.
CREATE INDEX "Memory_embedding_active_hnsw_idx" ON "Memory"
  USING hnsw ("embedding" vector_cosine_ops) WHERE "status" = 'ACTIVE';
