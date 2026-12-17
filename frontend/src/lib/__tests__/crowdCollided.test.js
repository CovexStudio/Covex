import { describe, it, expect } from 'vitest';
import { writeCrowd, readCrowd, removeCrowd, potEntries, hasCrowd, CROWD_MAX, CROWD_TICKET_SOURCE } from '../crowdEntry.js';
import { COLLIDED_COPY, isCollidedSpend, plainSpendError, collidedError } from '../collidedSpend.js';

const POT = [
  'pragma silverscript ^0.1.0;',
  'contract Pot(int fee, int init_entries) {',
  '    int entries = init_entries;',
  '    entry enter(int n) {',
  '        int value_in = tx.inputs[0].value;',
  '        require(tx.outputs[0].value == value_in + n * fee);',
  '        validateOutputState(0, State { entries: entries + n });',
  '    }',
  '}',
  '',
].join('\n');

describe('crowd entry', () => {
  it('finds a pot style entry and writes, reads and removes the block', () => {
    expect(potEntries(POT)).toEqual(['enter']);
    const r = writeCrowd(POT, { entryKas: '1.5', counter: 'entries' });
    expect(r.ok).toBe(true);
    expect(hasCrowd(r.source)).toBe(true);
    expect(r.source).toContain('entry crowd_merge(');
    expect(r.source).toContain('validateOutputState(0, State { entries: entries + n });');
    expect(r.source).toContain('int constant CROWD_ENTRY = 150000000;');
    expect(r.source).toContain('int constant CROWD_MAX = 8;');
    expect(readCrowd(r.source)).toEqual({ entryKas: '1.5', counter: 'entries' });
    expect(removeCrowd(r.source)).toBe(POT);
    expect(writeCrowd(r.source, { entryKas: '1.5', counter: 'entries' }).source).toBe(r.source);
    expect(potEntries(r.source)).toEqual(['enter']);
  });
  it('refuses a bad amount or a counter that is not a whole number field', () => {
    expect(writeCrowd(POT, { entryKas: 'x' }).ok).toBe(false);
    expect(writeCrowd(POT, { entryKas: '0' }).ok).toBe(false);
    expect(writeCrowd(POT, { entryKas: '1', counter: 'fee' }).ok).toBe(false);
  });
  it('stays under the storage mass limit by design and uses plain words', () => {
    expect(CROWD_MAX).toBe(8);
    expect(CROWD_TICKET_SOURCE).toContain('int constant RECEIPT = 100000000;');
    const all = CROWD_TICKET_SOURCE + writeCrowd(POT, { entryKas: '1' }).source;
    expect(/template/i.test(all.replace(/receipt_template|WithTemplate/g, ''))).toBe(false);
    expect(/[\u2013\u2014]/.test(all)).toBe(false);
  });
});

describe('collided spend copy', () => {
  it('maps the node words for a taken coin to the plain sentence', () => {
    for (const t of [
      'The node rejected the transaction (HTTP 400): transaction abc input 0 already spent by transaction def in the memory pool',
      'rejected: double spend',
      'transaction is an orphan, missing outpoint',
      'missing outpoint 12ab:0',
    ]) {
      expect(isCollidedSpend(t)).toBe(true);
      expect(plainSpendError(new Error(t))).toBe(COLLIDED_COPY);
    }
    expect(plainSpendError(new Error('fee too low'))).toBe('fee too low');
    const e = collidedError('already spent by x');
    expect(e.code).toBe('coin_moved');
    expect(e.message).toBe(COLLIDED_COPY);
    expect(e.nodeText).toContain('already spent');
  });
});
