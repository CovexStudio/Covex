import { describe, expect, it } from 'vitest';
import { lastWordParts } from '../mintTitles.js';

describe('title accent', () => {
  it('keeps the last word for the green span', () => {
    expect(lastWordParts('How a request is checked')).toEqual({
      head: 'How a request is ',
      word: 'checked',
      tail: '',
    });
    expect(lastWordParts('Wallet actions')).toEqual({
      head: 'Wallet ',
      word: 'actions',
      tail: '',
    });
    expect(lastWordParts('Developer API')).toEqual({
      head: 'Developer ',
      word: 'API',
      tail: '',
    });
  });

  it('leaves punctuation outside the word', () => {
    expect(lastWordParts('Money that keeps its own rules.')).toEqual({
      head: 'Money that keeps its own ',
      word: 'rules',
      tail: '.',
    });
  });
});
