import type { AiService } from '@nestjs/ai';
import type { ExtractionMessage } from './extraction.js';
import { SUMMARY_INPUT_BUDGET, summarizeConversation } from './summary.js';

const msg = (role: 'USER' | 'ASSISTANT', content: string): ExtractionMessage => ({
  id: content.slice(0, 8),
  role,
  content,
  createdAt: new Date('2026-12-18T10:00:00Z'),
});

// Only generateText is used; the fake records what it was sent.
function fakeAi(text: string, finishReason = 'stop') {
  const generateText = vi.fn().mockResolvedValue({ text, finishReason });
  return { ai: { generateText } as unknown as AiService, generateText };
}

describe('summarizeConversation', () => {
  it('sends the transcript as JSON and returns the trimmed text', async () => {
    const { ai, generateText } = fakeAi('  You asked how to index JSONB.  \n');
    const messages = [msg('USER', 'How do I index JSONB?'), msg('ASSISTANT', 'Use a GIN index.')];

    await expect(summarizeConversation(ai, messages)).resolves.toBe('You asked how to index JSONB.');

    const call = generateText.mock.calls[0]![0];
    expect(call.label).toBe('summary');
    expect(JSON.parse(call.prompt).messages.map((m: { content: string }) => m.content)).toEqual([
      'How do I index JSONB?',
      'Use a GIN index.',
    ]);
  });

  it.each([
    ['empty text', '   ', 'stop'],
    ['a truncated answer', 'You asked how to', 'length'],
  ])('throws on %s', async (_, text, finishReason) => {
    const { ai } = fakeAi(text, finishReason);

    await expect(summarizeConversation(ai, [msg('USER', 'hi')])).rejects.toThrow('Summary not usable');
  });

  it('drops the oldest messages when the conversation is over the budget', async () => {
    const { ai, generateText } = fakeAi('ok');
    const big = 'x'.repeat(SUMMARY_INPUT_BUDGET * 3); // estimate = bytes / 3 = the whole budget
    const messages = [msg('USER', `old ${big}`), msg('USER', 'newest question')];

    await summarizeConversation(ai, messages);

    const sent = JSON.parse(generateText.mock.calls[0]![0].prompt).messages;
    expect(sent.map((m: { content: string }) => m.content)).toEqual(['newest question']);
  });
});
