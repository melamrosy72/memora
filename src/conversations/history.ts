// Conversation history within a token budget (03-architecture §1.2, part 5).

export type HistoryMessage = { role: 'USER' | 'ASSISTANT'; content: string };

// No tokenizer for the OpenRouter model in JS, so estimate on the safe side: UTF-8 bytes / 3.
// English is ~4 bytes per token and Arabic letters are 2 bytes each (~4–6 bytes per token), so this
// over-counts both: a wrong estimate drops an old message early instead of overflowing the context.
// Calibrate against the provider's real count: the `in=` field of the [Llm] usage log.
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3);
}

// Keeps the most recent whole messages that fit the budget, oldest first.
// - The newest message (the one being answered) is always kept, even over budget.
// - Stops at the first message that does not fit: the window stays contiguous (no gaps that
//   would make the model read an answer without its question).
// - A window that starts with an assistant reply drops it: its question fell outside the window,
//   and some providers reject a conversation that does not start with a user turn.
export function fitToBudget<T extends HistoryMessage>(messages: T[], budget: number) {
  const kept: T[] = [];
  let tokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const cost = estimateTokens(messages[i]!.content);
    if (kept.length > 0 && tokens + cost > budget) break;
    kept.push(messages[i]!);
    tokens += cost;
  }
  kept.reverse();
  while (kept.length > 1 && kept[0]!.role === 'ASSISTANT') tokens -= estimateTokens(kept.shift()!.content);
  return { kept, tokens };
}
