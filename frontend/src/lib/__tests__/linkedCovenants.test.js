import { describe, expect, it } from 'vitest';
import { linkedCovenantIds } from '../linkedCovenants.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

describe('linked covenants', () => {
  it('keeps up to eight other transaction ids and drops the page itself', () => {
    expect(linkedCovenantIds({ linked_covenants: [A, `${B}:0`, 'nope', A] }, A)).toEqual([B]);
    expect(linkedCovenantIds({ linked_covenants: '  ' + B + '\n' + A }, B)).toEqual([A]);
  });
});
