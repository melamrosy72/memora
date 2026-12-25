import type { MemoryType } from '../generated/prisma/enums.js';
import type { ExtractionMessage, ExtractionOutput } from './extraction.js';
import { PREFERENCES, type PrefKey } from './preferences.js';

// What the batch inserts: one shape for all three types (05-data-model `Memory` + its sources).
export interface MemoryCandidate {
  type: MemoryType;
  content: string;
  importance: number;
  prefKey: PrefKey | null;
  prefValue: string | null;
  messageIds: string[];
}

export type RejectReason = 'unknownRef' | 'assistantRef' | 'badContent' | 'duplicateKey';

// An atomic claim is short; a long "memory" is more likely pasted or injected text.
// Also a DB CHECK (Memory_content_length_check) and the chat input budget relies on it: change all together.
export const MAX_CONTENT_LENGTH = 500;
// Preferences have no importance in the extractor output; a standing instruction is top importance.
const PREFERENCE_IMPORTANCE = 5;

// Meaning checks the schema cannot express (04-memory-system §1 rule 3). One bad source rejects
// the whole item, never just the ref: a fact that cites an assistant message may well come from it.
// `refs` holds only the batch (W, M], so a context ref or a made-up one is simply "unknown".
export function validateExtraction(
  output: ExtractionOutput,
  refs: ReadonlyMap<string, ExtractionMessage>,
) {
  const rejected: Record<RejectReason, number> = {
    unknownRef: 0,
    assistantRef: 0,
    badContent: 0,
    duplicateKey: 0,
  };

  // Source refs → message ids (deduped), or the reason to reject the item.
  const resolve = (sources: string[]): string[] | RejectReason => {
    const ids = new Set<string>();
    for (const ref of sources) {
      const message = refs.get(ref);
      if (!message) return 'unknownRef';
      if (message.role !== 'USER') return 'assistantRef';
      ids.add(message.id);
    }
    return [...ids];
  };

  const memories: MemoryCandidate[] = [];
  for (const m of output.memories) {
    const ids = resolve(m.sources);
    const content = m.content.trim();
    const reason = typeof ids === 'string' ? ids : !content || content.length > MAX_CONTENT_LENGTH ? 'badContent' : null;
    if (reason) {
      rejected[reason]++;
      continue;
    }
    memories.push({
      type: m.type === 'semantic' ? 'SEMANTIC' : 'EPISODIC',
      content,
      importance: m.importance,
      prefKey: null,
      prefValue: null,
      messageIds: ids as string[],
    });
  }

  // Same key twice in one batch ("English" … later "actually Arabic"): the latest source wins.
  const order = [...refs.keys()];
  const latest = (sources: string[]) => Math.max(...sources.map((r) => order.indexOf(r)));
  const byKey = new Map<PrefKey, { value: string; at: number; messageIds: string[] }>();
  for (const p of output.preferences) {
    const ids = resolve(p.sources);
    if (typeof ids === 'string') {
      rejected[ids]++;
      continue;
    }
    const current = byKey.get(p.key);
    const at = latest(p.sources);
    if (current) rejected.duplicateKey++;
    if (!current || at > current.at) byKey.set(p.key, { value: p.value, at, messageIds: ids });
  }
  for (const [key, p] of byKey) {
    memories.push({
      type: 'PROCEDURAL',
      content: PREFERENCES[key][p.value as keyof (typeof PREFERENCES)[typeof key]],
      importance: PREFERENCE_IMPORTANCE,
      prefKey: key,
      prefValue: p.value,
      messageIds: p.messageIds,
    });
  }

  return { memories, rejected };
}
