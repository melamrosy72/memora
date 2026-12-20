import type { AiService } from '@nestjs/ai';
import { BACKGROUND_RETRY } from '../llm/ai-options.js';

// ADR-008: bge-m3 via local Ollama (model: EMBEDDING_MODEL in src/llm/ai-options.ts).
export const EMBEDDING_DIMENSIONS = 1024; // bge-m3's native size = vector(1024) in the migration

// Provider output is untrusted: a vector of the wrong size, or not finite, fails the call instead of
// being stored. Normalized to length 1 so cosine and dot product agree, whatever the provider returns.
export function toVector(raw: number[]): number[] {
  if (raw.length !== EMBEDDING_DIMENSIONS) throw new Error(`embedding has ${raw.length} dimensions, need ${EMBEDDING_DIMENSIONS}`);
  const norm = Math.hypot(...raw);
  if (!Number.isFinite(norm) || norm === 0) throw new Error('embedding is not a finite non-zero vector');
  return raw.map((x) => x / norm);
}

// pgvector's text form, for `${toSql(v)}::vector` in raw SQL.
export const toSql = (vector: number[]) => `[${vector.join(',')}]`;

// No "passage: " / "query: " prefixes: bge-m3 needs no instructions (model card).
export async function embedPassages(ai: AiService, texts: string[]): Promise<number[][]> {
  const { embeddings } = await ai.embedMany({ label: 'embedding', values: texts, retry: BACKGROUND_RETRY });
  return embeddings.map(toVector);
}
