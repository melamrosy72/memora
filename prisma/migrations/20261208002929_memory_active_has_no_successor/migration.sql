-- Hand-written (specs/05-data-model.md §2).
-- ADR-003: an ACTIVE memory has no successor. Only SUPERSEDED rows may point to the
-- memory that replaced them (and may have a null pointer if that memory was deleted).
ALTER TABLE "Memory" ADD CONSTRAINT "Memory_active_has_no_successor_check"
  CHECK (NOT ("status" = 'ACTIVE' AND "supersededById" IS NOT NULL));
