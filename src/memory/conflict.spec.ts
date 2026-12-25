import { buildConflictPrompt, validateDecisions, type ConflictItem, type ConflictOutput, type Neighbor } from './conflict.js';
import type { MemoryCandidate } from './validate.js';

const on = new Date('2026-12-01T10:00:00Z');
const candidate = (content: string, type: MemoryCandidate['type'] = 'SEMANTIC'): MemoryCandidate => ({
  type,
  content,
  importance: 3,
  prefKey: null,
  prefValue: null,
  messageIds: ['msg-1'],
});
const neighbor = (id: string, content: string, type: Neighbor['type'] = 'SEMANTIC'): Neighbor => ({
  id,
  type,
  content,
  createdAt: on,
  similarity: 0.8,
});

const acme = neighbor('mem-acme', 'The user works at Acme.');
const riyadh = neighbor('mem-riyadh', 'The user lives in Riyadh.');
const tokyo = neighbor('mem-tokyo', 'The user visited Tokyo in October 2025.', 'EPISODIC');
const items: ConflictItem[] = [
  { candidate: candidate('The user works at Globex.'), neighbors: [acme, riyadh] },
  { candidate: candidate('The user is based in Riyadh.'), neighbors: [riyadh] },
  { candidate: candidate('The user visited Tokyo again in December 2026.', 'EPISODIC'), neighbors: [tokyo] },
];
const decide = (...decisions: ConflictOutput['decisions']) => {
  const { existing } = buildConflictPrompt(items);
  return validateDecisions({ decisions }, items, existing);
};

describe('buildConflictPrompt', () => {
  it('gives candidates n-refs and each stored memory one e-ref, even when shared; never ids', () => {
    const { prompt, existing } = buildConflictPrompt(items);
    const parsed = JSON.parse(prompt);
    expect(parsed.candidates.map((c: { ref: string; existing: { ref: string }[] }) => [c.ref, c.existing.map((e) => e.ref)])).toEqual([
      ['n1', ['e1', 'e2']],
      ['n2', ['e2']], // Riyadh again: same ref
      ['n3', ['e3']],
    ]);
    expect(parsed.candidates[0].existing[0]).toEqual({ ref: 'e1', type: 'semantic', content: 'The user works at Acme.', recordedOn: '2026-12-01' });
    expect(prompt).not.toContain('mem-');
    expect([...existing.keys()]).toEqual(['e1', 'e2', 'e3']);
  });
});

describe('validateDecisions', () => {
  it('maps valid update and noop decisions to the stored memory ids', () => {
    expect(
      decide(
        { candidate: 'n1', action: 'update', target: 'e1' },
        { candidate: 'n2', action: 'noop', target: 'e2' },
        { candidate: 'n3', action: 'add', target: null },
      ),
    ).toEqual({
      decisions: [{ action: 'update', targetId: 'mem-acme' }, { action: 'noop', targetId: 'mem-riyadh' }, { action: 'add' }],
      invalid: 0,
    });
  });

  it('a candidate with no decision is added', () => {
    expect(decide({ candidate: 'n1', action: 'update', target: 'e1' }).decisions.slice(1)).toEqual([{ action: 'add' }, { action: 'add' }]);
  });

  it.each([
    ['a target from another candidate', { candidate: 'n2', action: 'update', target: 'e1' }],
    ['an unknown target', { candidate: 'n1', action: 'update', target: 'e9' }],
    ['update without a target', { candidate: 'n1', action: 'update', target: null }],
    ['an episodic candidate updating', { candidate: 'n3', action: 'update', target: 'e3' }],
  ] as const)('falls back to add on %s', (_, d) => {
    const { decisions, invalid } = decide(d);
    expect(decisions).toEqual([{ action: 'add' }, { action: 'add' }, { action: 'add' }]);
    expect(invalid).toBe(1);
  });

  it('never supersedes an episodic memory, but an episodic noop is fine', () => {
    const episodicTarget: ConflictItem[] = [{ candidate: candidate('The user was in Tokyo.'), neighbors: [tokyo] }];
    const { existing } = buildConflictPrompt(episodicTarget);
    const run = (action: 'update' | 'noop') =>
      validateDecisions({ decisions: [{ candidate: 'n1', action, target: 'e1' }] }, episodicTarget, existing).decisions;
    expect(run('update')).toEqual([{ action: 'add' }]);
    expect(run('noop')).toEqual([{ action: 'noop', targetId: 'mem-tokyo' }]);
  });

  it('ignores unknown candidates and second decisions for the same candidate (the first stands)', () => {
    expect(
      decide(
        { candidate: 'n7', action: 'noop', target: 'e1' },
        { candidate: 'x', action: 'noop', target: 'e1' },
        { candidate: 'n1', action: 'noop', target: 'e1' },
        { candidate: 'n1', action: 'update', target: 'e1' },
      ),
    ).toEqual({ decisions: [{ action: 'noop', targetId: 'mem-acme' }, { action: 'add' }, { action: 'add' }], invalid: 3 });
  });
});
