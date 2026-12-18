import type { ExtractionMessage, ExtractionOutput } from './extraction.js';
import { MAX_CONTENT_LENGTH, validateExtraction } from './validate.js';

// Batch (W, M]: m1 user, m2 assistant, m3 user. Context refs (c1) are never in the map.
const refs = new Map<string, ExtractionMessage>(
  (['USER', 'ASSISTANT', 'USER'] as const).map((role, i) => [
    `m${i + 1}`,
    { id: `msg-${i + 1}`, role, content: '…', createdAt: new Date() },
  ]),
);

const memory = (sources: string[], content = 'The user works at Globex.') => ({
  sources,
  content,
  type: 'semantic' as const,
  importance: 4,
});
const run = (output: Partial<ExtractionOutput>) =>
  validateExtraction({ memories: [], preferences: [], ...output }, refs);

describe('validateExtraction', () => {
  it('keeps a memory cited by user messages, with deduped message ids', () => {
    const { memories, rejected } = run({ memories: [memory(['m1', 'm3', 'm1'])] });

    expect(memories).toEqual([
      {
        type: 'SEMANTIC',
        content: 'The user works at Globex.',
        importance: 4,
        prefKey: null,
        prefValue: null,
        messageIds: ['msg-1', 'msg-3'],
      },
    ]);
    expect(Object.values(rejected).every((n) => n === 0)).toBe(true);
  });

  it.each([
    ['an unknown ref', ['m9'], 'unknownRef'],
    ['a context ref', ['c1'], 'unknownRef'],
    ['an assistant message', ['m2'], 'assistantRef'],
    ['an assistant message next to a user one', ['m1', 'm2'], 'assistantRef'],
  ])('rejects the whole memory when it cites %s', (_, sources, reason) => {
    const { memories, rejected } = run({ memories: [memory(sources)] });

    expect(memories).toEqual([]);
    expect(rejected[reason as keyof typeof rejected]).toBe(1);
  });

  it.each([
    ['blank', '   '],
    ['too long', 'x'.repeat(MAX_CONTENT_LENGTH + 1)],
  ])('rejects %s content', (_, content) => {
    const { memories, rejected } = run({ memories: [memory(['m1'], content)] });

    expect(memories).toEqual([]);
    expect(rejected.badContent).toBe(1);
  });

  it('turns a preference into a procedural memory with server-written content', () => {
    const { memories } = run({ preferences: [{ sources: ['m3'], key: 'language', value: 'ar' }] });

    expect(memories).toEqual([
      {
        type: 'PROCEDURAL',
        content: 'The user wants answers in Arabic.',
        importance: 5,
        prefKey: 'language',
        prefValue: 'ar',
        messageIds: ['msg-3'],
      },
    ]);
  });

  it('rejects a preference cited by an assistant message', () => {
    const { memories, rejected } = run({ preferences: [{ sources: ['m2'], key: 'tone', value: 'casual' }] });

    expect(memories).toEqual([]);
    expect(rejected.assistantRef).toBe(1);
  });

  it.each([
    ['latest last', 'en', 'ar'],
    ['latest first', 'ar', 'en'],
  ])('keeps the latest of two values for one key (%s)', (_, first, second) => {
    const sources = (v: string) => [v === 'ar' ? 'm3' : 'm1'];
    const { memories, rejected } = run({
      preferences: [
        { sources: sources(first), key: 'language', value: first },
        { sources: sources(second), key: 'language', value: second },
      ],
    });

    expect(memories.map((m) => m.prefValue)).toEqual(['ar']);
    expect(rejected.duplicateKey).toBe(1);
  });
});
