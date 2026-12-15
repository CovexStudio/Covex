import { describe, it, expect } from 'vitest';
import { covenantProfile, blocksRemaining, readScriptNumberLE, commitmentVerified, KINDS, DEPLOYABLE_KINDS } from '../covenantProfile.js';
import { redeemLeaf, buildComposedRedeem, redeemBinaryOracleSelect, redeemDeadman, redeemChannel, redeemHtlc } from '../composer/redeem.js';
import { blake2b256, emptyBoard, redeemRaffle, termsFrom } from '../ticket10.js';
import { expectedP2shScriptHex } from '../redeemer/covenantRedeemer.js';

// THE CLASSIFIER IS THE INVERSE OF THE SCRIPT WRITER, AND THIS PROVES IT.
//
// These tests do not hand covenantProfile a hand-typed hex string that I believe looks like
// a hashlock. They BUILD each script with composer/redeem.js, the same function the deploy
// path compiles with, whose output is itself pinned byte-for-byte against the Rust
// ScriptBuilder in composer.redeem.test.js. So the chain here is:
//
//     Rust ScriptBuilder  ==  composer/redeem.js  ->  covenantProfile reads it back
//
// If the writer ever changes shape, these go red rather than the Studio quietly describing
// covenants with a stale reader.
//
// WHAT THIS REPLACED. matchTemplate() lowercased one string and asked whether it CONTAINED a
// keyword, so "p2sh-hashlock" contains "lock" and a covenant that releases on a SECRET was
// handed the page for one that releases on a DATE. Four of the six real deploy types were
// wrong or unhandled.

const KEY = 'a'.repeat(64);   // a 32-byte x-only key
const HASH = 'b'.repeat(64);  // a 32-byte blake2b commitment

const toHex = (u8) => Array.from(u8).map((b) => b.toString(16).padStart(2, '0')).join('');

// A record shaped exactly like GET /api/covenants/:id serves one.
const rec = (over = {}) => ({
  tx_id: 'deadbeef',
  covenant_type: 'p2sh-commitment',
  funding_state: 'funded',
  spendable: true,
  enforcement_reality: 'on-chain',
  ...over,
});

// A record whose LOCK SCRIPT genuinely commits to the given redeem script, which is what a
// real Covex deploy stores (covenant_builder.rs writes the aa20<hash>87 wrapper into script_hex).
const bound = (redeemHex, over = {}) => rec({
  redeem_script_hex: redeemHex,
  script_hex: expectedP2shScriptHex(hexToBytes(redeemHex)),
  ...over,
});
const hexToBytes = (h) => {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};

describe('reading the real script bytes', () => {
  it('reads a singlesig leaf the composer built', () => {
    const script = toHex(redeemLeaf('singlesig', { pubkey: KEY }));
    const p = covenantProfile(bound(script));
    expect(p.kind).toBe('singlesig');
    // The commitment matches, so the bytes provably open THIS covenant.
    expect(p.confidence).toBe('verified');
    expect(p.commitmentVerified).toBe(true);
    expect(p.params.pubkey).toBe(KEY);
    expect(p.unknowns).toEqual([]);
  });

  it('reads a hashlock, and does NOT mistake it for a timelock', () => {
    const script = toHex(redeemLeaf('hashlock', { hash32: HASH, pubkey: KEY }));
    const p = covenantProfile(bound(script));
    expect(p.kind).toBe('hashlock');
    expect(p.confidence).toBe('verified');
    expect(p.params.secretHash).toBe(HASH);
    expect(p.params.pubkey).toBe(KEY);
  });

  it('reads an absolute timelock and recovers the committed DAA score', () => {
    const script = toHex(redeemLeaf('timelock', { lock_daa: 112640000, pubkey: KEY }));
    const p = covenantProfile(rec({ redeem_script_hex: script }));
    expect(p.kind).toBe('timelock');
    expect(p.params.lockDaa).toBe(112640000);
  });

  it('reads a relative timelock and recovers the block count, distinctly from the absolute one', () => {
    const script = toHex(redeemLeaf('rcsv', { min_sequence: 4320, pubkey: KEY }));
    const p = covenantProfile(rec({ redeem_script_hex: script }));
    expect(p.kind).toBe('relative_timelock');
    expect(p.params.blocks).toBe(4320);
    expect(p.params.lockDaa).toBeUndefined();
  });

  it('reads a binary outcome selector as conditional outcome, not as htlc', () => {
    const script = toHex(redeemBinaryOracleSelect({
      hA: HASH,
      winnerA: KEY,
      hB: 'c'.repeat(64),
      winnerB: 'd'.repeat(64),
      minSequence: 120,
      refund: KEY,
    }));
    const p = covenantProfile(bound(script, { redeem_kind: 'binary_oracle_select:120' }));
    expect(p.kind).toBe('conditional_outcome');
    expect(p.kind).not.toBe('htlc');
    expect(p.params.hashA).toBe(HASH);
    expect(p.params.minSequence).toBe(120);
    expect(p.releaseCondition.toLowerCase()).toMatch(/yes|secret/);
  });

  it('reads a two-path OR script as a multi-path covenant, not as whichever branch comes first', () => {
    const script = toHex(buildComposedRedeem({
      node: 'or',
      children: [
        { node: 'leaf', kind: 'hashlock', params: { hash32: HASH, pubkey: KEY } },
        { node: 'leaf', kind: 'timelock', params: { lock_daa: 900, pubkey: KEY } },
      ],
    }));
    const p = covenantProfile(rec({ redeem_script_hex: script }));
    expect(p.kind).toBe('htlc');
    // The dangerous failure would be reporting "hashlock" and telling a visitor a secret is
    // the only way in, while a timeout path silently exists.
    expect(p.kind).not.toBe('hashlock');
    expect(p.params.secretHash).toBe(HASH);
    expect(p.params.lockDaa).toBe(900);
    expect(p.params.receiver).toBe(KEY);
    expect(p.params.sender).toBe(KEY);
  });

  it('reads a deadman as owner now and heir after DAA, not as an HTLC', () => {
    const script = toHex(redeemDeadman({ owner: KEY, heir: 'c'.repeat(64), lock_daa: 502000000 }));
    const p = covenantProfile(bound(script, { redeem_kind: 'deadman' }));
    expect(p.kind).toBe('deadman');
    expect(p.kind).not.toBe('htlc');
    expect(p.params.owner).toBe(KEY);
    expect(p.params.lockDaa).toBe(502000000);
  });

  it('reads a channel as both keys or party 1 after DAA', () => {
    const script = toHex(redeemChannel({ p1: KEY, p2: 'c'.repeat(64), lock_daa: 502000000 }));
    const p = covenantProfile(bound(script, { redeem_kind: 'channel' }));
    expect(p.kind).toBe('channel');
    expect(p.params.p1).toBe(KEY);
    expect(p.params.lockDaa).toBe(502000000);
  });

  it('reads an HTLC with receiver secret and sender timeout', () => {
    const script = toHex(redeemHtlc({ hash32: HASH, receiver: 'c'.repeat(64), lock_daa: 900, sender: KEY }));
    const p = covenantProfile(bound(script, { redeem_kind: 'htlc' }));
    expect(p.kind).toBe('htlc');
    expect(p.params.secretHash).toBe(HASH);
    expect(p.params.sender).toBe(KEY);
    expect(p.params.lockDaa).toBe(900);
  });

  it('reads the ten-seat ticket redeem', () => {
    const key = new Uint8Array(32).fill(7);
    const script = toHex(redeemRaffle(emptyBoard(), termsFrom(key, key, blake2b256('secret'), 565768305n)));
    const p = covenantProfile(bound(script, { redeem_kind: 'raffle_ten' }));
    expect(p.kind).toBe('raffle_ten');
    expect(p.params.tickets).toBe(10);
    expect(p.commitmentVerified).toBe(true);
    expect(p.title).toBe('Ten-seat ticket board');
  });

  it('a fifty-seat redeem is a ticket board, not an undisclosed commitment', () => {
    const script = `4d880c${'00'.repeat(3208)}b0aac3ac`;
    const p = covenantProfile(rec({ redeem_script_hex: script, redeem_kind: 'silverscript', covenant_type: 'p2sh-silverscript' }));
    expect(p.kind).toBe('raffle_lucky');
    expect(p.title).toBe('Fifty-seat ticket board');
    expect(p.summary).not.toMatch(/has not been disclosed/);
    expect(p.params.tickets).toBe(50);
  });

  it('round-trips every DAA value the script number encoder produces', () => {
    for (const n of [0, 1, 127, 128, 255, 256, 65535, 1_000_000, 112_640_000, 501_818_410]) {
      const script = toHex(redeemLeaf('timelock', { lock_daa: n, pubkey: KEY }));
      const p = covenantProfile(rec({ redeem_script_hex: script }));
      expect(p.params.lockDaa, `lock_daa ${n}`).toBe(n);
    }
  });
});

describe('the six real deploy types are each identified', () => {
  // The exact covenant_type strings submit_deploy_handler writes.
  const cases = [
    ['p2sh-singlesig', 'singlesig'],
    ['p2sh-timelock', 'timelock'],
    ['p2sh-relative_timelock', 'relative_timelock'],
    ['p2sh-hashlock', 'hashlock'],
    ['p2sh-multisig', 'multisig'],
    ['p2sh-htlc', 'htlc'],
  ];
  for (const [type, kind] of cases) {
    it(`${type} is read as ${kind}, from the record when no script is present`, () => {
      const p = covenantProfile(rec({ covenant_type: type }));
      expect(p.kind).toBe(kind);
      // No script was read, so the profile must SAY it is going on the index.
      expect(p.confidence).toBe('record');
      expect(p.unknowns.join(' ')).toMatch(/not been read here/i);
    });
  }

  it('a hashlock is never described as a vesting schedule, which is the bug this replaced', () => {
    const p = covenantProfile(rec({ covenant_type: 'p2sh-hashlock' }));
    expect(p.kind).toBe('hashlock');
    expect(p.title.toLowerCase()).not.toContain('vest');
    expect(p.summary.toLowerCase()).toContain('secret');
  });
});

describe('the script outranks the label', () => {
  it('trusts the bytes when the indexed type disagrees with them', () => {
    // A mislabelled row: the index says timelock, the script is plainly a hashlock.
    const script = toHex(redeemLeaf('hashlock', { hash32: HASH, pubkey: KEY }));
    const p = covenantProfile(bound(script, { covenant_type: 'p2sh-timelock' }));
    expect(p.kind).toBe('hashlock');
    expect(p.confidence).toBe('verified');
  });
});

describe('what is NOT known is stated, never invented', () => {
  it('the dominant imported row is honestly undisclosed', () => {
    // 78k of these in production: crawled, type "unknown", no redeem script.
    const p = covenantProfile(rec({ covenant_type: 'unknown', redeem_script_hex: null, source: 'import' }));
    expect(p.kind).toBe('undisclosed');
    expect(p.confidence).toBe('none');
    expect(p.unknowns.length).toBeGreaterThan(0);
    expect(p.summary).toMatch(/not been disclosed/i);
    expect(p.releaseCondition).toMatch(/not knowable/i);
  });

  it('an unrecognised script shape is admitted, not forced into the nearest kind', () => {
    const p = covenantProfile(rec({ redeem_script_hex: 'deadbeefcafe' }));
    expect(p.kind).toBe('undisclosed');
    expect(p.evidence).toMatch(/not one this reader recognises/i);
  });

  it('never claims script confidence without a script', () => {
    for (const t of ['p2sh-hashlock', 'p2sh-timelock', 'unknown', '']) {
      const p = covenantProfile(rec({ covenant_type: t }));
      expect(p.confidence, t).not.toBe('script');
      expect(p.confidence, t).not.toBe('verified');
    }
  });
});

describe('the release sentence never inverts the safety property', () => {
  it('a hashlock says the secret alone cannot move the funds', () => {
    // Every Covex lock ALSO requires the deployer key. Saying "reveal the secret to claim"
    // would tell a visitor their funds are gone the moment a secret leaks, which is false
    // and is the most dangerous sentence this page could carry.
    expect(KINDS.hashlock.release).toMatch(/secret alone cannot/i);
    expect(KINDS.hashlock.release).toMatch(/key holder/i);
  });

  it('every kind states who can redeem it', () => {
    for (const [id, k] of Object.entries(KINDS)) {
      expect(k.title.length, id).toBeGreaterThan(0);
      expect(k.summary.length, id).toBeGreaterThan(20);
      expect(k.release.length, id).toBeGreaterThan(20);
    }
  });

  it('requires the configured outcome provider to be identified and checked', () => {
    expect(KINDS.oracle_bound.release).toMatch(/Confirm the provider identity, relationship, and current status/i);
  });
});

describe('lifecycle keeps "nobody looked" distinct from "it is empty"', () => {
  it('reports funded, empty, unverified and spent separately', () => {
    expect(covenantProfile(rec({ funding_state: 'funded' })).lifecycle).toBe('funded');
    expect(covenantProfile(rec({ funding_state: 'empty' })).lifecycle).toBe('empty');
    expect(covenantProfile(rec({ funding_state: 'unverified' })).lifecycle).toBe('unverified');
    expect(covenantProfile(rec({ spent_tx_id: 'abc' })).lifecycle).toBe('spent');
    expect(covenantProfile(rec({ spendable: false })).lifecycle).toBe('spent');
  });
});

describe('deployability', () => {
  it('marks exactly the locks a Covex deploy can put on chain', () => {
    expect([...DEPLOYABLE_KINDS].sort()).toEqual(['binary_oracle_select', 'conditional_outcome', 'hashlock', 'parimutuel_bid', 'relative_timelock', 'singlesig', 'timelock']);
    expect(covenantProfile(rec({ covenant_type: 'p2sh-hashlock' })).deployable).toBe(true);
    expect(covenantProfile(rec({ covenant_type: 'binary_oracle_select' })).deployable).toBe(true);
    expect(covenantProfile(rec({ covenant_type: 'p2sh-htlc' })).deployable).toBe(false);
    expect(covenantProfile(rec({ covenant_type: 'unknown' })).deployable).toBe(false);
  });
});

describe('the enforcement label is passed through, never softened', () => {
  it('carries the server value verbatim', () => {
    expect(covenantProfile(rec({ enforcement_reality: 'oracle-attested' })).enforcement).toBe('oracle-attested');
    expect(covenantProfile(rec({ enforcement_reality: 'decorative' })).enforcement).toBe('decorative');
    expect(covenantProfile(rec({ enforcement_reality: null })).enforcement).toBe('unknown');
  });
});

describe('timelock distance', () => {
  it('reports the block distance, and nothing when it cannot be computed', () => {
    const p = covenantProfile(rec({ redeem_script_hex: toHex(redeemLeaf('timelock', { lock_daa: 1000, pubkey: KEY })) }));
    expect(blocksRemaining(p, 400)).toBe(600);
    expect(blocksRemaining(p, 1000)).toBe(0);
    expect(blocksRemaining(p, 2000)).toBe(0);
    expect(blocksRemaining(p, undefined)).toBeNull();
    expect(blocksRemaining(covenantProfile(rec({ covenant_type: 'unknown' })), 400)).toBeNull();
  });
});

describe('script number decoding', () => {
  it('decodes little-endian minimal numbers', () => {
    expect(readScriptNumberLE('')).toBe(0);
    expect(readScriptNumberLE('01')).toBe(1);
    expect(readScriptNumberLE('ff00')).toBe(255);
    expect(readScriptNumberLE('0001')).toBe(256);
  });
  it('refuses malformed input rather than returning a plausible zero', () => {
    expect(readScriptNumberLE('abc')).toBeNull();
  });
});

describe('a script on file is not proof it opens THIS covenant', () => {
  // Parsing redeem_script_hex proves the shape of a stored string. What makes those bytes
  // authoritative is the P2SH commitment: the covenant's own lock is aa20<blake2b256(redeem)>87.
  //
  // This matters because db::p2sh_key_for strips the ":N" outpoint suffix, so covenant rows
  // <txid>:0 and <txid>:3 join to the SAME p2sh_covenants row and are served the SAME
  // redeem_script_hex. At most one of them can be that output's real script, and the detail
  // endpoint never re-checks the commitment before serving it.
  const script = toHex(redeemLeaf('hashlock', { hash32: HASH, pubkey: KEY }));
  const otherScript = toHex(redeemLeaf('singlesig', { pubkey: KEY }));

  it('says VERIFIED only when the commitment actually matches', () => {
    const p = covenantProfile(bound(script));
    expect(p.commitmentVerified).toBe(true);
    expect(p.confidence).toBe('verified');
  });

  it('drops to the weaker tier when there is no lock script to check against', () => {
    // The norm, not the exception: script_hex is empty across the whole imported population.
    const p = covenantProfile(rec({ redeem_script_hex: script }));
    expect(p.commitmentVerified).toBeNull();
    expect(p.confidence).toBe('script');
    expect(p.unknowns.join(' ')).toMatch(/nothing proves the script shown here is the one that opens these funds/i);
  });

  it('WARNS when the stored script does not open this covenant, which is the aliasing case', () => {
    // The lock commits to one script; a different one was served alongside it.
    const p = covenantProfile(rec({
      redeem_script_hex: otherScript,
      script_hex: expectedP2shScriptHex(hexToBytes(script)),
    }));
    expect(p.commitmentVerified).toBe(false);
    expect(p.confidence).not.toBe('verified');
    expect(p.unknowns.join(' ')).toMatch(/does not match the lock this covenant publishes/i);
    expect(p.unknowns.join(' ')).toMatch(/does not open these funds/i);
  });

  it('keeps the three answers distinct, because only one of them is reassuring', () => {
    expect(covenantProfile(bound(script)).commitmentVerified).toBe(true);
    expect(covenantProfile(rec({ redeem_script_hex: script })).commitmentVerified).toBeNull();
    expect(covenantProfile(rec({ redeem_script_hex: otherScript, script_hex: expectedP2shScriptHex(hexToBytes(script)) })).commitmentVerified).toBe(false);
  });

  it('commitmentVerified is exported so any surface can check it directly', () => {
    expect(commitmentVerified(bound(script))).toBe(true);
    expect(commitmentVerified(rec({}))).toBeNull();
    expect(commitmentVerified(null)).toBeNull();
  });
});

describe('the aa20 collision trap', () => {
  // The P2SH LOCK script and a HASHLOCK redeem script begin with the same three tokens:
  //     lock:     aa 20 <32-byte hash> 87   (OP_BLAKE2B, push32, OP_EQUAL)
  //     hashlock: aa 20 <32-byte hash> 88 20 <32-byte key> ac
  // They differ only at byte 34: OP_EQUAL (0x87) versus OP_EQUALVERIFY (0x88). A reader that
  // matched on the opening bytes alone would report every covenant's own LOCK as a hashlock
  // whose "committed secret hash" is really the script hash, which is a fabricated release
  // condition on a money surface.
  const redeem = toHex(redeemLeaf('hashlock', { hash32: HASH, pubkey: KEY }));
  const lock = expectedP2shScriptHex(hexToBytes(redeem));

  it('the two really do share their opening bytes, so the trap is real', () => {
    expect(lock.slice(0, 4)).toBe('aa20');
    expect(redeem.slice(0, 4)).toBe('aa20');
  });

  it('and they really do differ only at the verify opcode', () => {
    expect(lock.slice(68, 70)).toBe('87');   // OP_EQUAL
    expect(redeem.slice(68, 70)).toBe('88'); // OP_EQUALVERIFY
  });

  it('a lock script handed in as a redeem script is NOT read as a hashlock', () => {
    const p = covenantProfile(rec({ redeem_script_hex: lock }));
    expect(p.kind).not.toBe('hashlock');
    expect(p.kind).toBe('undisclosed');
    expect(p.params.secretHash).toBeUndefined();
  });

  it('while the genuine redeem script still reads as one', () => {
    expect(covenantProfile(rec({ redeem_script_hex: redeem })).kind).toBe('hashlock');
  });
});

describe('L1-G5: silverscript redeems never misclassify as Multisig on caeb push bytes', () => {
  const LIVE_PROBE_HEX = '7604926fea0e876375768201419d757620f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caebac697551677604b15e045d8763750300002020f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb7e01ac7e00c378876900c2b9be02204e94a269b4519c6903ff100500a2697551676a6868';
  const LIVE_FIRST_HEX = '7604c722438d876375b3529c690300002020f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb7e01ac7e00c378876900c200be51be930320a10794a269b4519c6903ce310c00a2697551677604926fea0e876375768201419d757620f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caebac697551676a6868';

  it('reads 7b1285f0 and 25692d01 as silverscript Compiled contract, not multisig', () => {
    for (const redeemHex of [LIVE_PROBE_HEX, LIVE_FIRST_HEX]) {
      const p = covenantProfile(rec({
        redeem_script_hex: redeemHex,
        redeem_kind: 'silverscript',
        covenant_type: 'p2sh-silverscript',
      }));
      expect(p.kind).toBe('silverscript');
      expect(p.title).toBe('Compiled contract');
      expect(p.title.toLowerCase()).not.toContain('multisig');
    }
  });
});
