-- Hand-written (specs/05-data-model.md §2).
-- A memory is an atomic claim: 1–500 characters. The chat input budget relies on this bound
-- (src/chat/budget.ts: k × 500 chars), and the extraction validator rejects longer content
-- (MAX_CONTENT_LENGTH in src/memory/validate.ts): change both with this constraint.
-- char_length counts code points; JS .length counts UTF-16 units (≥ code points), so anything the
-- validator accepts also passes here.
ALTER TABLE "Memory" ADD CONSTRAINT "Memory_content_length_check"
  CHECK (char_length("content") BETWEEN 1 AND 500);
