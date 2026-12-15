import { describe, it, expect } from 'vitest';
import { covenantLife } from '../covenantLife.js';

const GAME = [
  'contract Four(pubkey host, int entry_fee) {',
  '  int seats = 0;',
  '  entry join(sig s, pubkey p) {',
  '    require(checkSig(s, p));',
  '    validateOutputState(0, State { seats: seats + 1 });',
  '  }',
  '  entry forfeit(sig s) {',
  '    require(checkSig(s, host));',
  '  }',
  '  entry resign(sig s) {',
  '    require(checkSig(s, host));',
  '    if (seats == 2) { validateOutputState(0, State { seats: 0 }); }',
  '  }',
  '}',
].join('\n');

const OPEN = [
  'contract Drain(int n) {',
  '  entry take() {',
  '    require(tx.time >= n);',
  '  }',
  '}',
].join('\n');

const SAME = [
  'contract Keep(pubkey o) {',
  '  entry roll(sig s) {',
  '    require(checkSig(s, o));',
  '    require(tx.outputs[0].scriptPubKey == tx.inputs[this.activeInputIndex].scriptPubKey);',
  '  }',
  '}',
].join('\n');

describe('covenantLife', () => {
  it('flags a forfeit that spends the whole event', () => {
    const r = covenantLife(GAME);
    const by = Object.fromEntries(r.entries.map((e) => [e.name, e.keeps]));
    expect(by).toEqual({ join: 'all', forfeit: 'none', resign: 'some' });
    expect(r.issues.map((i) => [i.entry, i.level])).toEqual([['forfeit', 'warn'], ['resign', 'warn']]);
    expect(r.issues[0].text).toContain('the event is spent and gone');
  });
  it('flags an open entry that ends the covenant', () => {
    const r = covenantLife(OPEN);
    expect(r.issues[0].level).toBe('error');
    expect(r.issues[0].text).toContain('anyone can call it');
  });
  it('accepts a same script output', () => {
    const r = covenantLife(SAME);
    expect(r.entries[0].keeps).toBe('all');
    expect(r.issues).toEqual([]);
  });
  it('follows a helper and an alias of its own script', () => {
    const src = ['contract M(int n) {', '  function keep(int i) : (int) {', '    require(tx.outputs[i].scriptPubKey == tx.inputs[this.activeInputIndex].scriptPubKey);', '    return (i);', '  }', '  entry a(int i) {', '    (int me) = keep(i);', '  }', '  entry b() {', '    byte[] me = tx.inputs[this.activeInputIndex].scriptPubKey;', '    require(tx.outputs[0].scriptPubKey == me);', '  }', '}'].join('\n');
    const r = covenantLife(src);
    expect(r.entries.map((e) => e.keeps)).toEqual(['all', 'all']);
  });
  it('never throws on bad source', () => {
    expect(covenantLife('nope').issues).toEqual([]);
  });
});
