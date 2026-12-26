import type { MemoryType } from '../generated/prisma/enums.js';
import type { ExtractionMessage, ExtractionOutput } from './extraction.js';
import { PREFERENCES, type PrefKey } from './preferences.js';
import { isSuspect } from './suspect.js';

// What the batch inserts: one shape for all three types (05-data-model `Memory` + its sources).
export interface MemoryCandidate {
  type: MemoryType;
  content: string;
  importance: number;
  prefKey: PrefKey | null;
  prefValue: string | null;
  messageIds: string[];
}

// suspect: a source message holds pasted text that talks to an AI, or the item carries a link / account
// number out of a paste (suspect.ts). Rejected, not stored (user, 2026-12-26): a stored one would still be
// injected into chat. A real fact caught by mistake is lost until the user restates it; the count is logged.
export type RejectReason = 'unknownRef' | 'assistantRef' | 'badContent' | 'duplicateKey' | 'suspect';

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
    suspect: 0,
  };

  // Source refs → messages (deduped by id), or the reason to reject the item.
  const resolve = (sources: string[]): ExtractionMessage[] | RejectReason => {
    const byId = new Map<string, ExtractionMessage>();
    for (const ref of sources) {
      const message = refs.get(ref);
      if (!message) return 'unknownRef';
      if (message.role !== 'USER') return 'assistantRef';
      byId.set(message.id, message);
    }
    return [...byId.values()];
  };
  const suspect = (sources: ExtractionMessage[], content: string) =>
    isSuspect(
      sources.map((m) => m.content),
      content,
    );

  const memories: MemoryCandidate[] = [];
  for (const m of output.memories) {
    const sources = resolve(m.sources);
    const content = m.content.trim();
    const reason =
      typeof sources === 'string'
        ? sources
        : !content || content.length > MAX_CONTENT_LENGTH
          ? 'badContent'
          : suspect(sources, content)
            ? 'suspect'
            : null;
    if (reason) {
      rejected[reason]++;
      continue;
    }
    const messages = sources as ExtractionMessage[];
    memories.push({
      type: m.type === 'semantic' ? 'SEMANTIC' : 'EPISODIC',
      content,
      importance: m.importance,
      prefKey: null,
      prefValue: null,
      messageIds: messages.map((s) => s.id),
    });
  }

  // Same key twice in one batch ("English" … later "actually Arabic"): the latest source wins.
  const order = [...refs.keys()];
  const latest = (sources: string[]) => Math.max(...sources.map((r) => order.indexOf(r)));
  const byKey = new Map<PrefKey, { value: string; at: number; sources: ExtractionMessage[] }>();
  for (const p of output.preferences) {
    const sources = resolve(p.sources);
    // Checked before the same-key rule, so a suspect value can never win over the user's own.
    const reason =
      typeof sources === 'string' ? sources : suspect(sources, PREFERENCES[p.key][p.value as never]) ? 'suspect' : null;
    if (reason) {
      rejected[reason]++;
      continue;
    }
    const current = byKey.get(p.key);
    const at = latest(p.sources);
    if (current) rejected.duplicateKey++;
    if (!current || at > current.at) byKey.set(p.key, { value: p.value, at, sources: sources as ExtractionMessage[] });
  }
  for (const [key, p] of byKey) {
    memories.push({
      type: 'PROCEDURAL',
      content: PREFERENCES[key][p.value as keyof (typeof PREFERENCES)[typeof key]],
      importance: PREFERENCE_IMPORTANCE,
      prefKey: key,
      prefValue: p.value,
      messageIds: p.sources.map((s) => s.id),
    });
  }

  return { memories, rejected };
}
