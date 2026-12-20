import { EMBEDDING_DIMENSIONS, toSql, toVector } from './embedding.js';

describe('toVector', () => {
  it('L2-normalizes a vector of the column size', () => {
    const v = toVector([3, 4, ...Array<number>(EMBEDDING_DIMENSIONS - 2).fill(0)]);
    expect(v).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(v.slice(0, 2)).toEqual([0.6, 0.8]);
    expect(Math.hypot(...v)).toBeCloseTo(1, 12);
  });

  it('rejects a vector of any other size', () => {
    expect(() => toVector(Array<number>(512).fill(1))).toThrow('512 dimensions');
    expect(() => toVector(Array<number>(2048).fill(1))).toThrow('2048 dimensions');
  });

  it('rejects non-finite or all-zero vectors', () => {
    expect(() => toVector([NaN, ...Array<number>(EMBEDDING_DIMENSIONS - 1).fill(1)])).toThrow('finite');
    expect(() => toVector(Array<number>(EMBEDDING_DIMENSIONS).fill(0))).toThrow('finite');
  });
});

it('toSql writes pgvector text form', () => {
  expect(toSql([0.5, -1])).toBe('[0.5,-1]');
});
