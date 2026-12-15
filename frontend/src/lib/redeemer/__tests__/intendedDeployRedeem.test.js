// intendedDeployRedeem.test.js
//
// THE LOCK THE BROWSER BUILDS FOR ITSELF, and the reason it has to exist.
//
// deploy_plan.redeem_hex is the script the stake gets locked to. Every other check the deploy
// verifier makes - the P2SH output, the funding payload, every per-input sighash - used to be
// DERIVED from that field and then compared back to values the same response supplied, which is
// a tautology any self-consistent response satisfies. A response that answered a
// `{ kind: 'singlesig' }` request with a redeem over a stranger's key passed every check, the
// user's own wallet signed the funding transaction, and the stake landed under a key the user
// had never seen. Nothing on screen contradicted it either: the redeem and the P2SH address are
// rendered only after the broadcast.
//
// So the browser compiles the lock itself, from the spec it posted and the key behind the address
// it is connected to. These tests grade TWO things, and both matter:
//   1. the bytes are RIGHT (a wrong byte is a wrong P2SH, which strands funds just as thoroughly
//      as an attack would), proven against the same Rust-captured golden the composer is pinned
//      to - tests/fixtures/redeem_golden.json;
//   2. a kind it cannot compile REFUSES, rather than falling back to trusting the response.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { blake2b } from '@noble/hashes/blake2b';
import { intendedDeployRedeemHex, fundingKeyXonly, LOCALLY_REBUILDABLE_DEPLOY_KINDS } from '../intendedDeployRedeem.js';
import { bytesToHex, hexToBytes } from '../covenantRedeemer.js';
import { PRODUCT_DEPLOY_KINDS } from '../../productDeployAvailability.js';
import { addressFor, DEPLOYER_XONLY, REDEEM_HEX } from './walletSignerFixtures.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(HERE, '..', '..', '..', '..', '..', 'tests', 'fixtures', 'redeem_golden.json');
const g = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const fi = g.fixed_inputs;

// The golden's hashlock leaf commits blake2b256(hash_of_ab32's PREIMAGE); the fixture stores the
// hash directly, so drive the builder with a preimage whose hash is that value by checking the
// builder's own hashing against the leaf we can reproduce.
describe('the locally built lock reproduces the Rust ScriptBuilder output', () => {
  it('singlesig', () => {
    expect(intendedDeployRedeemHex({ kind: 'singlesig' }, fi.xonly)).toBe(g.leaves.singlesig);
  });

  it('timelock (CLTV + add_lock_time)', () => {
    expect(intendedDeployRedeemHex({ kind: 'timelock', lock_daa: fi.lock_daa }, fi.xonly))
      .toBe(g.leaves.timelock);
  });

  it('relative_timelock (CSV), under both spellings the codebase uses', () => {
    expect(intendedDeployRedeemHex({ kind: 'relative_timelock', lock_daa: fi.rcsv_seq }, fi.xonly))
      .toBe(g.leaves.rcsv);
    // 'rcsv' is the canonical base every redeemer table keys on; the wizard says
    // 'relative_timelock'. A bind lost to a naming difference is a bind lost.
    expect(intendedDeployRedeemHex({ kind: 'rcsv', lock_daa: fi.rcsv_seq }, fi.xonly))
      .toBe(g.leaves.rcsv);
  });

  it('hashlock commits blake2b256 of the preimage, the way the backend does', () => {
    // parse_redeem_spec: RedeemKind::HashLock { hash: blake2b256(preimage) }. The page sends the
    // PREIMAGE, so the lock can only be rebuilt here by hashing that same preimage; trusting a
    // hash handed back would reintroduce the very field this module exists to stop trusting.
    // The golden's `hash_of_ab32` is the Rust blake2b256 of exactly this preimage, so the leaf
    // below is a direct byte comparison against Rust for BOTH the hashing and the script shape.
    const preimage = 'ab'.repeat(32);
    expect(bytesToHex(blake2b(hexToBytes(preimage), { dkLen: 32 }))).toBe(fi.hash_of_ab32);
    expect(intendedDeployRedeemHex({ kind: 'hashlock', preimage_hex: preimage }, fi.xonly))
      .toBe(g.leaves.hashlock);
  });

  it('a different preimage gives a different lock, so the hash is really committed', () => {
    const a = intendedDeployRedeemHex({ kind: 'hashlock', preimage_hex: 'ab'.repeat(32) }, fi.xonly);
    const b = intendedDeployRedeemHex({ kind: 'hashlock', preimage_hex: 'cd'.repeat(32) }, fi.xonly);
    expect(a).not.toBe(b);
  });
});

describe('the key comes from the connected address, not from the response', () => {
  it('decodes the funding address to the x-only key the backend derives the redeem from', () => {
    // prepare_deploy_handler reads owner_addr.payload and builds the redeem from it, so decoding
    // the same payload locally is what makes the comparison meaningful.
    expect(fundingKeyXonly(addressFor(DEPLOYER_XONLY))).toBe(DEPLOYER_XONLY);
    expect(intendedDeployRedeemHex({ kind: 'singlesig' }, fundingKeyXonly(addressFor(DEPLOYER_XONLY))))
      .toBe(REDEEM_HEX);
  });

  it('refuses an address that is not a 32-byte schnorr address', () => {
    expect(() => fundingKeyXonly('kaspa:notanaddress')).toThrow();
    expect(() => fundingKeyXonly('')).toThrow();
  });

  it('refuses a key that is not 32 bytes, rather than composing a malformed script', () => {
    expect(() => intendedDeployRedeemHex({ kind: 'singlesig' }, 'ab')).toThrow(/x-only public key/i);
    expect(() => intendedDeployRedeemHex({ kind: 'singlesig' }, undefined)).toThrow(/x-only public key/i);
  });
});

describe('a kind it cannot compile is refused, never trusted', () => {
  for (const kind of ['oracle_enforced', '']) {
    it(`refuses "${kind || '(none)'}" by name`, () => {
      expect(() => intendedDeployRedeemHex({ kind }, DEPLOYER_XONLY))
        .toThrow(/cannot rebuild|refused rather than signed/i);
    });
  }

  it('rebuilds timedecay to the live prepare-deploy bytes', () => {
    const k1 = 'a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628';
    const k2 = '2ca6845394d6a04125b56575561c31d74ab656ab6911743a737aa9ad1da0b771';
    const hex = intendedDeployRedeemHex({
      kind: 'timedecay',
      pubkeys_hex: [k1, k2],
      required: 2,
      req_after: 1,
      lock_daa: 560400000,
    }, k1);
    expect(hex).toBe('635220a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628202ca6845394d6a04125b56575561c31d74ab656ab6911743a737aa9ad1da0b77152ae670480066721b05120a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628202ca6845394d6a04125b56575561c31d74ab656ab6911743a737aa9ad1da0b77152ae68');
  });

  it('refuses a hashlock with no preimage instead of committing to a guess', () => {
    expect(() => intendedDeployRedeemHex({ kind: 'hashlock' }, DEPLOYER_XONLY))
      .toThrow(/no preimage/i);
  });

  it('refuses a timelock with no unlock point', () => {
    expect(() => intendedDeployRedeemHex({ kind: 'timelock' }, DEPLOYER_XONLY)).toThrow(/unlock DAA/i);
    expect(() => intendedDeployRedeemHex({ kind: 'timelock', lock_daa: 0 }, DEPLOYER_XONLY)).toThrow(/unlock DAA/i);
  });

  it('rebuilds a conditional-outcome lock from published hashes and two side keys', () => {
    const hex = intendedDeployRedeemHex({
      kind: 'binary_oracle_select',
      hash_a_hex: '11'.repeat(32),
      hash_b_hex: '22'.repeat(32),
      pubkeys_hex: ['aa'.repeat(32), 'bb'.repeat(32)],
      lock_daa: 1000,
    }, DEPLOYER_XONLY);
    expect(hex).toMatch(/^[0-9a-f]+$/);
    expect(hex).toContain(DEPLOYER_XONLY);
    expect(hex).toContain('aa'.repeat(32));
    expect(hex).toContain('bb'.repeat(32));
  });

  it('rebuilds a two-ticket pool from published hashes and a side', () => {
    const hex = intendedDeployRedeemHex({
      kind: 'conditional_pool',
      hash_a_hex: '11'.repeat(32),
      hash_b_hex: '22'.repeat(32),
      side: 0,
      lock_daa: 1000,
      fee_sompi: 600000,
    }, DEPLOYER_XONLY);
    expect(hex).toMatch(/^[0-9a-f]+$/);
    expect(hex).toContain(DEPLOYER_XONLY);
    expect(hex.startsWith('63aa20')).toBe(true);
  });

  it('rebuilds a 2-of-3 multisig as OP_2, key pushes, OP_3, OpCheckMultiSig and does not insert the funding key', () => {
    const keys = ['11'.repeat(32), '22'.repeat(32), '33'.repeat(32)];
    const hex = intendedDeployRedeemHex({ kind: 'multisig', required: 2, pubkeys_hex: keys }, DEPLOYER_XONLY);
    expect(hex).toBe(`52${keys.map((key) => `20${key}`).join('')}53ae`);
    expect(hex).not.toContain(DEPLOYER_XONLY);
  });

  it('refuses a multisig quorum above the listed keys', () => {
    expect(() => intendedDeployRedeemHex({
      kind: 'multisig',
      required: 3,
      pubkeys_hex: ['11'.repeat(32), '22'.repeat(32)],
    }, DEPLOYER_XONLY)).toThrow(/from 1 up to the number/i);
  });

  it('refuses a conditional-outcome lock with only one side key', () => {
    expect(() => intendedDeployRedeemHex({
      kind: 'binary_oracle_select',
      hash_a_hex: '11'.repeat(32),
      hash_b_hex: '22'.repeat(32),
      pubkeys_hex: ['aa'.repeat(32)],
      lock_daa: 1000,
    }, DEPLOYER_XONLY)).toThrow(/two side keys/i);
  });
});

// THE COVERAGE CLAIM, kept honest by the gating list rather than by a comment. Refusing a kind
// is the fail-closed direction, but it is only free while no deployable kind lands in it. If
// PRODUCT_DEPLOY_KINDS is ever widened, this goes red in the same change that widens it, which
// is exactly when the matching builder has to be written.
describe('every kind that can actually be deployed can be rebuilt locally', () => {
  it('covers every complete product deploy path', () => {
    for (const kind of PRODUCT_DEPLOY_KINDS) {
      expect(LOCALLY_REBUILDABLE_DEPLOY_KINDS, kind).toContain(kind);
    }
  });
});
