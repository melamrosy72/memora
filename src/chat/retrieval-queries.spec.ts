import type { HistoryMessage } from '../conversations/history.js';
import { retrievalQueries } from './retrieval-queries.js';

const user = (content: string): HistoryMessage => ({ role: 'USER', content });
const assistant = (content: string): HistoryMessage => ({ role: 'ASSISTANT', content });

describe('retrievalQueries (option D)', () => {
  it('first message: one query, the message itself', () => {
    expect(retrievalQueries([user('Where do I work?')])).toEqual(['Where do I work?']);
  });

  it('follow-up: the new message, then the previous user message + the new one; assistant text left out', () => {
    expect(
      retrievalQueries([
        user('Any good restaurants near my place?'),
        assistant('Try Najd Village, a long answer about Riyadh restaurants…'),
        user('Is it safe for me to eat there?'),
      ]),
    ).toEqual(['Is it safe for me to eat there?', 'Any good restaurants near my place?\nIs it safe for me to eat there?']);
  });

  it('uses only the latest earlier user message, skipping assistant replies in between', () => {
    expect(retrievalQueries([user('old'), user('previous'), assistant('a'), assistant('b'), user('new')])).toEqual([
      'new',
      'previous\nnew',
    ]);
  });

  it('nothing to search with: no queries', () => {
    expect(retrievalQueries([])).toEqual([]);
  });
});
