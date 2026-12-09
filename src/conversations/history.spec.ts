import { estimateTokens, fitToBudget, type HistoryMessage } from './history.js';

const user = (content: string): HistoryMessage => ({ role: 'USER', content });
const assistant = (content: string): HistoryMessage => ({ role: 'ASSISTANT', content });
const contents = (r: { kept: HistoryMessage[] }) => r.kept.map((m) => m.content);

describe('estimateTokens', () => {
  it('counts UTF-8 bytes / 3, so Arabic (2 bytes a letter) costs more than English', () => {
    expect(estimateTokens('abcdef')).toBe(2);
    expect(estimateTokens('مرحبا')).toBe(4); // 5 letters = 10 bytes
    expect(estimateTokens('')).toBe(0);
  });
});

describe('fitToBudget', () => {
  const a = 'a'.repeat(30); // 10 tokens each

  it('keeps everything, in order, when it fits', () => {
    const r = fitToBudget([user(a + 1), assistant(a + 2), user(a + 3)], 100);
    expect(contents(r)).toEqual([a + 1, a + 2, a + 3]);
  });

  it('drops the oldest whole messages first', () => {
    const r = fitToBudget([user('u1' + a), assistant('a1' + a), user('u2' + a), assistant('a2' + a), user('u3' + a)], 50);
    expect(contents(r)).toEqual(['u2' + a, 'a2' + a, 'u3' + a]);
  });

  it('always keeps the newest message, even over budget', () => {
    const r = fitToBudget([user('old'), user('x'.repeat(3000))], 10);
    expect(r.kept).toHaveLength(1);
    expect(r.tokens).toBe(1000);
  });

  it('stays contiguous: stops at the first message that does not fit, never skips over it', () => {
    const r = fitToBudget([user('tiny'), assistant('x'.repeat(300)), user(a)], 50);
    expect(contents(r)).toEqual([a]);
  });

  it('drops a leading assistant reply whose question fell outside the window', () => {
    const r = fitToBudget([user('u1' + a), assistant('a1'), user('u2')], 3);
    expect(r.kept.map((m) => m.role)).toEqual(['USER']);
    expect(r.tokens).toBe(1);
  });
});
