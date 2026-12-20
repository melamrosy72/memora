import type { AiService } from '@nestjs/ai';
import { BACKGROUND_RETRY } from '../llm/ai-options.js';

// ADR-008 (model: EMBEDDING_MODEL in src/llm/ai-options.ts).
export const EMBEDDING_DIMENSIONS = 1024; // = vector(1024) in the migration

// Provider output is untrusted: a vector that is too short, or not finite, fails the call instead of
// being stored. The model is Matryoshka-trained: its first 1024 of 2048 values, L2-normalized, still
// retrieve well (model card).
export function toVector(raw: number[]): number[] {
  if (raw.length < EMBEDDING_DIMENSIONS) throw new Error(`embedding has ${raw.length} dimensions, need ${EMBEDDING_DIMENSIONS}`);
  const head = raw.slice(0, EMBEDDING_DIMENSIONS);
  const norm = Math.hypot(...head);
  if (!Number.isFinite(norm) || norm === 0) throw new Error('embedding is not a finite non-zero vector');
  return head.map((x) => x / norm);
}

// pgvector's text form, for `${toSql(v)}::vector` in raw SQL.
export const toSql = (vector: number[]) => `[${vector.join(',')}]`;

// Memories are documents: the model expects the "passage: " prefix ("query: " for search input).
export async function embedPassages(ai: AiService, texts: string[]): Promise<number[][]> {
  const { embeddings } = await ai.embedMany({
    label: 'embedding',
    values: texts.map((t) => `passage: ${t}`),
    retry: BACKGROUND_RETRY,
  });
  return embeddings.map(toVector);
}
