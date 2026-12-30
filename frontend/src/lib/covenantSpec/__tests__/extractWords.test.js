// a DAA score reads as score plus UTC (never sompi), rules read as words, grammar.
import { describe, expect, it } from 'vitest';
import { DAA_ANCHOR, daaScoreText, extractSpec, humanName, summarize, wordsFor } from '../extract.js';

const ctx = (constants = {}) => ({ constants, phases: {}, functionNames: [] });

describe('tx.daa deadlines', () => {
  it('writes a later score as score plus a UTC estimate, never as sompi or KAS', () => {
    const w = wordsFor('tx.daa >= 700000000', ctx());
    expect(w.kind).toBe('timelock');
    expect(w.text).toMatch(/^only once the network clock reaches DAA score 700,000,000 \(about \d+ \w{3} 20\d\d, \d\d:\d\d UTC\)$/);
    expect(w.text).not.toMatch(/sompi|KAS/);
  });
  it('estimates from the pinned clock reading at the measured block rate', () => {
    // 9,997,500 DAA after the anchor is 1,000,000 s (11.6 days) at 9.9975 a second.
    const t = daaScoreText(DAA_ANCHOR.daa + 9997500, DAA_ANCHOR);
    expect(t).toContain('DAA score 620,213,689');
    expect(t).toContain('about 16 Dec 2026, 17:31 UTC');
  });
  it('says an earlier score is already reached instead of guessing a date', () => {
    expect(wordsFor('tx.daa >= 1000000', ctx()).text).toBe('only once the network clock reaches DAA score 1,000,000 (already reached on the network)');
  });
  it('reads a deadline and a constant the same way', () => {
    expect(wordsFor('tx.daa < 650000000', ctx()).text).toMatch(/^only before the network clock reaches DAA score 650,000,000 \(about /);
    const c = wordsFor('tx.daa >= OPEN_DAA', ctx({ OPEN_DAA: '660000000' }));
    expect(c.text).toMatch(/^only once the network clock reaches open daa \(DAA score 660,000,000 \(about /);
  });
  it('reads a coin age in DAA, not sompi', () => {
    expect(wordsFor('this.ageDaa < 6000', ctx()).text).toBe('only while this coin is younger than 6,000 DAA, about 10 minutes');
  });
});

describe('rules as words', () => {
  it('reads equality, boolean and arithmetic rules', () => {
    expect(wordsFor('phase == 2', ctx()).kind).toBe('phase');
    expect(wordsFor('count != 0', ctx()).text).toBe('count is not 0');
    expect(wordsFor('step >= 1 && step <= 10', ctx()).kind).toBe('bound');
    expect(wordsFor('a == 1 || b == 2', ctx()).text).toBe('a is exactly 1 or b is exactly 2');
    expect(wordsFor('a == 1 && b > 2', ctx()).text).toBe('a is exactly 1 and b is more than 2');
    expect(wordsFor('count + step < 100', ctx()).text).toBe('count plus step is less than 100');
  });
  it('reads a value floor with the constant and its KAS meaning', () => {
    const w = wordsFor('tx.outputs[0].value + FEE_CAP >= value_in', ctx({ FEE_CAP: '5000000' }));
    expect(w.text).toBe("output 0's value plus fee cap (0.05 KAS) is at least value in");
    expect(wordsFor('tx.outputs[0].value >= tx.inputs[0].value - 1000000', ctx()).text).toBe("output 0 carries at least input 0's value minus 0.01 KAS");
  });
  it('reads a bare flag', () => {
    expect(wordsFor('armed', ctx()).text).toBe('armed is true');
    expect(wordsFor('!armed', ctx()).text).toBe('armed is false');
  });
  it('keeps code it cannot read out of the sentence and offers the raw rule', () => {
    const w = wordsFor('blake2b(x || y) == z', ctx());
    expect(w.kind).toBe('check');
    expect(w.text).toBe('a custom rule written in the code (open Raw rule to read it)');
    expect(w.raw).toBe('blake2b(x || y) == z');
    expect(w.text).not.toMatch(/blake2b|==/);
  });
});

const ONE = `pragma silverscript ^0.1.0;
contract Vault(pubkey owner) {
    entry withdraw(sig s) {
        require(tx.daa >= 700000000);
        require(checkSig(s, owner));
    }
}`;
const TWO = `pragma silverscript ^0.1.0;
contract Mix(pubkey owner) {
    entry a(sig s) { require(checkSig(s, owner)); }
    entry b() { require(tx.daa >= 700000000); }
}`;
const TWO_KEYLESS = `pragma silverscript ^0.1.0;
contract Open(int x) {
    entry a() { require(tx.daa >= 700000000); }
    entry b() { require(tx.daa >= 710000000); }
}`;

describe('summary grammar', () => {
  it('says 1 way to spend, and never prints an empty list', () => {
    const line = summarize(extractSpec(ONE)).find((l) => /way/.test(l));
    expect(line).toBe('Vault has 1 way to spend its coin: 1 needs a key (withdraw).');
    expect(line).not.toMatch(/none|\(\)|0 /);
  });
  it('keeps a key and a keyless path apart', () => {
    expect(summarize(extractSpec(TWO)).find((l) => /way/.test(l))).toBe('Mix has 2 ways to spend its coin: 1 needs a key (a) and 1 can be sent by anyone (b).');
  });
  it('says all when every path is keyless', () => {
    expect(summarize(extractSpec(TWO_KEYLESS)).find((l) => /way/.test(l))).toBe('Open has 2 ways to spend its coin: all can be sent by anyone (a, b).');
  });
  it('carries the UTC estimate into an entry time lock', () => {
    const e = extractSpec(ONE).entries[0];
    expect(e.when[0]).toMatch(/DAA score 700,000,000 \(about .* UTC\)/);
  });
});

describe('oracle constructor names stay generic', () => {
  it('describes the verified role and never infers an operator from a field label', () => {
    expect(humanName('feed_pk')).toBe('price signer key');
    expect(humanName('init_example_pk', 'price')).toBe('price signer key');
    expect(humanName('sample_sig', 'price')).toBe('price signer signature');
    expect(humanName('feed_round')).toBe('price round');
    expect(humanName('attestor')).toBe('price signer');
    expect(humanName('sample_pk', 'message')).toBe('message verification key');
    expect(humanName('owner_pk')).toBe('owner key');
  });
});
