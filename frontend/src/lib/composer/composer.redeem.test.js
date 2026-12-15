// composer.redeem.test.js
//
// LOCK-side byte-parity gate. Proves composer/redeem.js reproduces the REAL Rust ScriptBuilder
// output (tests/fixtures/redeem_golden.json, captured from the live prepare-deploy) by
// composing atomic leaves: the four leaves, plus htlc as OR(hashlock, timelock) and channel
// as OR(AND(sig p1, sig p2), timelock p1). A correct add_lock_time + AND-verify-form + OR
// IF/ELSE ladder is the only way these match. Any drift = a wrong P2SH = stranded funds, so
// this fails the build.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { leaf, allOf, either } from './tree';
import { buildComposedRedeem, redeemLeaf, redeemBinaryOracleSelect, redeemConditionalPool, scriptNumberLE, lockTimeNumberLE } from './redeem';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(HERE, '..', '..', '..', '..', 'tests', 'fixtures', 'redeem_golden.json');
const g = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const fi = g.fixed_inputs;
const bytesToHex = (u8) => Array.from(u8).map((b) => b.toString(16).padStart(2, '0')).join('');

describe('scriptNumberLE keeps the signed script-number pad', () => {
  it('sign-pads when the top bit is set, and leaves other values unchanged', () => {
    expect(bytesToHex(scriptNumberLE(5000000))).toBe('404b4c');
    expect(bytesToHex(scriptNumberLE(4320))).toBe('e010');
    expect(bytesToHex(scriptNumberLE(128))).toBe('8000');
  });
});

describe('lockTimeNumberLE matches rusty-kaspa add_lock_time (unsigned, no sign pad)', () => {
  it('encodes 3600, 6000, 18000, 36000 and the 0x80 / 0x8000 boundaries', () => {
    expect(bytesToHex(lockTimeNumberLE(3600))).toBe('100e');
    expect(bytesToHex(lockTimeNumberLE(6000))).toBe('7017');
    expect(bytesToHex(lockTimeNumberLE(18000))).toBe('5046');
    expect(bytesToHex(lockTimeNumberLE(36000))).toBe('a08c');
    expect(bytesToHex(lockTimeNumberLE(0x80))).toBe('80');
    expect(bytesToHex(lockTimeNumberLE(0x8000))).toBe('0080');
    expect(bytesToHex(lockTimeNumberLE(5000000))).toBe('404b4c');
    expect(bytesToHex(lockTimeNumberLE(4320))).toBe('e010');
    expect(bytesToHex(lockTimeNumberLE(128))).toBe('80');
    expect(bytesToHex(lockTimeNumberLE(32768))).toBe('0080');
  });
});

describe('funded showcase locks still reproduce byte-exactly', () => {
  // SC-B and SC-C as they sit on mainnet. See studioCoinRule.test.jsx.
  const KEY = 'f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb';
  it('SC-B after-score 600263957 and SC-C age 3600 match the funded scripts', () => {
    expect(bytesToHex(redeemLeaf('timelock', { lock_daa: 600263957, pubkey: KEY }, true))).toBe('04154dc723b020' + KEY + 'ac');
    expect(bytesToHex(redeemLeaf('rcsv', { min_sequence: 3600, pubkey: KEY }, true))).toBe('02100eb120' + KEY + 'ac');
  });
  it('a relative lock of 36000 encodes a08c, not the signed a08c00 form', () => {
    expect(bytesToHex(redeemLeaf('rcsv', { min_sequence: 36000, pubkey: KEY }, true))).toBe('02a08cb120' + KEY + 'ac');
    expect(bytesToHex(redeemLeaf('rcsv', { min_sequence: 36000, pubkey: KEY }, true))).not.toContain('a08c00');
  });
});

describe('redeem leaves reproduce the Rust ground truth', () => {
  it('singlesig', () => {
    expect(bytesToHex(redeemLeaf('singlesig', { pubkey: fi.xonly }, true))).toBe(g.leaves.singlesig);
  });
  it('hashlock', () => {
    expect(bytesToHex(redeemLeaf('hashlock', { hash32: fi.hash_of_ab32, pubkey: fi.xonly }, true))).toBe(g.leaves.hashlock);
  });
  it('timelock (CLTV + add_lock_time)', () => {
    expect(bytesToHex(redeemLeaf('timelock', { lock_daa: fi.lock_daa, pubkey: fi.xonly }, true))).toBe(g.leaves.timelock);
  });
  it('rcsv (CSV + add_lock_time)', () => {
    expect(bytesToHex(redeemLeaf('rcsv', { min_sequence: fi.rcsv_seq, pubkey: fi.xonly }, true))).toBe(g.leaves.rcsv);
  });
});

describe('composed redeem scripts reproduce the existing kinds byte-for-byte', () => {
  it('htlc = OR(hashlock, timelock) [IF/ELSE ladder]', () => {
    const htlc = either(
      leaf('hashlock', { hash32: fi.hash_of_ab32, pubkey: fi.xonly }),
      leaf('timelock', { lock_daa: fi.lock_daa, pubkey: fi.xonly }, 'backstop'),
    );
    expect(bytesToHex(buildComposedRedeem(htlc))).toBe(g.composites.htlc_OR_hashlock_timelock);
  });

  it('channel = OR(AND(sig p1, sig p2), timelock p1) [AND verify-form + OR]', () => {
    const channel = either(
      allOf(leaf('singlesig', { pubkey: fi.p1 }), leaf('singlesig', { pubkey: fi.p2 })),
      leaf('timelock', { lock_daa: fi.lock_daa, pubkey: fi.p1 }, 'backstop'),
    );
    expect(bytesToHex(buildComposedRedeem(channel))).toBe(g.composites.channel_OR_AND_p1p2_timelock_p1);
  });

  it('binary_oracle_select is the nested OR of two hashlocks and a CSV refund', () => {
    // Same IF/ELSE ladder redeem_binary_oracle_select emits in Rust.
    const composed = either(
      leaf('hashlock', { hash32: fi.hash_of_ab32, pubkey: fi.xonly }),
      either(
        leaf('hashlock', { hash32: fi.p1, pubkey: fi.p2 }),
        leaf('rcsv', { min_sequence: fi.rcsv_seq, pubkey: fi.xonly }, 'backstop'),
      ),
    );
    const direct = redeemBinaryOracleSelect({
      hA: fi.hash_of_ab32,
      winnerA: fi.xonly,
      hB: fi.p1,
      winnerB: fi.p2,
      minSequence: fi.rcsv_seq,
      refund: fi.xonly,
    });
    expect(bytesToHex(direct)).toBe(bytesToHex(buildComposedRedeem(composed)));
    expect(bytesToHex(direct).startsWith('63aa20')).toBe(true);
    expect(bytesToHex(direct).endsWith('68')).toBe(true);
  });

  it('conditional_pool is a nested IF of claim, concede, and CSV refund', () => {
    const hex = bytesToHex(redeemConditionalPool({
      owner: fi.xonly,
      side: 0,
      hA: fi.hash_of_ab32,
      hB: fi.p1,
      feePk: fi.p2,
      feeSompi: 600000,
      minSequence: fi.rcsv_seq,
    }));
    expect(hex.startsWith('63aa20')).toBe(true);
    expect(hex.endsWith('68')).toBe(true);
    expect(hex).toContain('b3'); // OpTxInputCount
    expect(hex).toContain('b4'); // OpTxOutputCount
  });
});
