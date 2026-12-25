import type { HistoryMessage } from '../conversations/history.js';

// Option D (03-architecture §1.5, measured 2026-12-26: recall@3 100% on follow-ups and topic changes, vs
// A 86% and B 93%). q1 = the new message alone keeps direct questions and topic changes sharp;
// q2 = the previous *user* message + the new one catches follow-ups ("Is it safe for me to eat there?").
// No assistant text: long replies would dominate the vector. Same join as eval/retrieval-set.json.
// `messages` = history oldest first, ending with the new message (MessagesService.history).
export function retrievalQueries(messages: HistoryMessage[]): string[] {
  const latest = messages.at(-1);
  if (!latest) return [];
  const previous = messages.slice(0, -1).findLast((m) => m.role === 'USER');
  return previous ? [latest.content, `${previous.content}\n${latest.content}`] : [latest.content];
}
