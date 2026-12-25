import { estimateTokens } from '../conversations/history.js';

// One input budget for a chat call (03-architecture §1.6, option B): the system prompt (base, preferences,
// rules, memories) is measured first and history gets the rest. When space is tight, the oldest history
// turns go before memories: memories come from other conversations and nothing else can supply them.
//
// 10 000 keeps today's behavior: the history alone used to get 8 000, and the system prompt is at most
// ~1 400 (k = 3 memories × 500 chars, the DB CHECK `Memory_content_length_check`, in Arabic, plus 3 preferences).
// Same estimator as history (UTF-8 bytes / 3), which over-counts by ~10% against the provider's `in=`.
export const TOTAL_INPUT_BUDGET = 10_000;

// Never negative: fitToBudget keeps the newest message whatever the budget, so the call still goes out.
export function historyBudget(systemPrompt: string, total = TOTAL_INPUT_BUDGET) {
  const system = estimateTokens(systemPrompt);
  return { system, history: Math.max(0, total - system) };
}
