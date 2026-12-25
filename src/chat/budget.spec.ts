import { estimateTokens, fitToBudget, type HistoryMessage } from '../conversations/history.js';
import { historyBudget, TOTAL_INPUT_BUDGET } from './budget.js';
import { buildSystemPrompt } from './prompt.js';

const recorded = new Date('2026-12-01T10:00:00Z');
const system = (contents: string[]) =>
  buildSystemPrompt({
    preferences: [],
    memories: contents.map((content) => ({ type: 'SEMANTIC' as const, content, createdAt: recorded })),
    nonce: 'n',
  });

describe('historyBudget (option B: system prompt first, history gets the rest)', () => {
  it('gives history the total minus the estimated system prompt', () => {
    const prompt = system(['The user works at Globex.']);
    expect(historyBudget(prompt)).toEqual({
      system: estimateTokens(prompt),
      history: TOTAL_INPUT_BUDGET - estimateTokens(prompt),
    });
  });

  it('keeps today\'s 8 000 for history even with the largest memories allowed (3 × 500 Arabic chars)', () => {
    expect(historyBudget(system(Array(3).fill('ا'.repeat(500)))).history).toBeGreaterThanOrEqual(8000);
  });

  it('never goes negative', () => {
    expect(historyBudget('x'.repeat(60_000), 10).history).toBe(0);
  });

  it('long chat: bigger memories push out the oldest turns, never the newest', () => {
    // 40 turns of ~300 estimated tokens each: more than any budget here.
    const turns: HistoryMessage[] = Array.from({ length: 40 }, (_, i) => ({
      role: i % 2 ? 'ASSISTANT' : 'USER',
      content: `${i} ${'x'.repeat(900)}`,
    }));
    const kept = (memories: string[]) => fitToBudget(turns, historyBudget(system(memories)).history).kept;

    const small = kept(['The user works at Globex.']);
    const large = kept(Array(3).fill('ا'.repeat(500)));
    expect(large.length).toBeLessThan(small.length);
    expect(large.at(-1)).toBe(turns.at(-1)); // the newest message always survives
    expect(small.slice(-large.length)).toEqual(large); // what is lost comes off the old end
  });
});
