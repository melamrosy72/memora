import { AiService } from '@nestjs/ai';
import { Injectable } from '@nestjs/common';
import type { MemoryType } from '../generated/prisma/enums.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CurrentUserService } from '../user/current-user.service.js';
import { toSql, toVector } from './embedding.js';

export interface RetrievedMemory {
  id: string;
  type: Exclude<MemoryType, 'PROCEDURAL'>;
  content: string;
  importance: number;
  createdAt: Date;
  similarity: number; // cosine, 1 = same direction
}

// Calibrated 2026-12-21 on eval/retrieval-set.json with bge-m3 (ADR-008): recall@3 = recall@5 = 99%.
// bge-m3 scores unrelated memories above 0.4 and recall falls at 0.50; 0.40 keeps a margin below that
// cliff, so k is the real limit. Re-run `npm run eval:retrieval` as the store grows or the model changes.
export const RETRIEVAL_K = 3;
export const MIN_SIMILARITY = 0.4;

@Injectable()
export class RetrievalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly user: CurrentUserService,
  ) {}

  // THE retrieval path (04-memory-system §2.2 rules 2–4): every memory that reaches a prompt by
  // similarity comes through here, so the filters live only here.
  // - status = 'ACTIVE': superseded beliefs are never injected (ADR-003); also matches the partial HNSW index.
  // - type <> 'PROCEDURAL': preferences are rendered by key as trusted text, never retrieved as data (ADR-005).
  // - embedding IS NOT NULL: not embedded yet = not retrievable yet (NULLs would sort last, not drop out).
  async retrieve(query: string, k = RETRIEVAL_K, minSimilarity = MIN_SIMILARITY): Promise<RetrievedMemory[]> {
    const { embedding } = await this.ai.embed({ label: 'query-embedding', value: query });
    const q = toSql(toVector(embedding));
    // Plain ORDER BY distance LIMIT k (the shape HNSW serves); the threshold is applied after.
    const rows = await this.prisma.$queryRaw<RetrievedMemory[]>`
      SELECT id, type::text AS type, content, importance, "createdAt",
             1 - (embedding <=> ${q}::vector) AS similarity
      FROM "Memory"
      WHERE "userId" = ${this.user.id} AND status = 'ACTIVE' AND type <> 'PROCEDURAL' AND embedding IS NOT NULL
      ORDER BY embedding <=> ${q}::vector
      LIMIT ${k}`;
    return rows.filter((r) => r.similarity >= minSimilarity);
  }

  // The other way memories reach a prompt: hard preferences, by key, rendered as trusted text (ADR-005).
  // At most one ACTIVE row per key (partial unique index), so no ordering or dedup needed here.
  async activePreferences(): Promise<{ key: string; value: string }[]> {
    const rows = await this.prisma.memory.findMany({
      where: { userId: this.user.id, status: 'ACTIVE', type: 'PROCEDURAL' },
      select: { prefKey: true, prefValue: true },
    });
    // The CHECK constraint makes both non-null for PROCEDURAL; the filter only narrows the type.
    return rows.flatMap((r) => (r.prefKey && r.prefValue ? [{ key: r.prefKey, value: r.prefValue }] : []));
  }
}
