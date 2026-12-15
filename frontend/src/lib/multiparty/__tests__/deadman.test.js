// deadman.test.js - unit gate for multi-party plan I6: the pure dead-man's-switch
// deploy config (real owner = the DEPLOYER's key, heir = a user-supplied address).
//
// THE BACKEND CONTRACT (covenant_builder.rs build_redeem_from_spec "deadman", ~5451):
//   redeem spec = { kind: 'deadman', pubkeys_hex: [heir_xonly], lock_daa }
//   owner       = the DEPLOYER's x-only pubkey, derived server-side from
//                 deployer_addr - the spec must NOT carry an owner key at all.
//   script      = OP_IF <owner> OpCheckSig
//                 OP_ELSE <lock_daa> OpCheckLockTimeVerify <heir> OpCheckSig OP_ENDIF
// A wrong heir key = an heir branch nobody can ever sign = the inheritance path is
// a burn. So this suite is deliberately paranoid, reusing the kaspa-wasm-captured
// ground-truth vectors from kaspaAddress.test.js.

import { describe, it, expect } from 'vitest';
import {
  validateDeadmanConfig,
  buildDeadmanRedeemSpec,
  deadmanScheduleSummary,
} from '../deadman';

// Ground-truth vectors captured from @onekeyfe/kaspa-wasm (see kaspaAddress.test.js).
const V1 = {
  xonly: '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
  mainnet: 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf',
  testnet: 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf',
  ecdsaTestnet: 'kaspa:qyp8n0nx0muaewav2ksx99wwsu9swq5mlndjmn3gm9vl9q2mzmup0xqyr5q6q2p',
};
const V2_XONLY = 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659';
const P2SH_TESTNET = 'kaspa:ppdasck4wy4wtn7p8fht0g4hjyzf57yzqrahvqdvg8707sjevhtvxpwqv8e5a';

describe('validateDeadmanConfig (the heir field is a money-safety layer)', () => {
  it('accepts a schnorr mainnet address and returns the exact x-only pubkey', () => {
    const r = validateDeadmanConfig(V1.testnet, 'mainnet');
    expect(r.ok).toBe(true);
    expect(r.heir_xonly).toBe(V1.xonly);
  });

  it('accepts a raw 64-hex x-only pubkey (0x prefix and case are normalized)', () => {
    const r = validateDeadmanConfig(`0x${V2_XONLY.toUpperCase()}`, 'mainnet');
    expect(r.ok).toBe(true);
    expect(r.heir_xonly).toBe(V2_XONLY);
  });

  it('refuses an empty heir with an actionable message', () => {
    const r = validateDeadmanConfig('', 'mainnet');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/heir/i);
  });

  it('refuses an ECDSA-version address (its payload is not a schnorr member key)', () => {
    const r = validateDeadmanConfig(V1.ecdsaTestnet, 'mainnet');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/ECDSA/);
  });

  it('refuses a P2SH address (it contains no public key at all)', () => {
    const r = validateDeadmanConfig(P2SH_TESTNET, 'mainnet');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/no public key/i);
  });

  it('refuses a testnet-prefixed heir address on the mainnet-only app (wrong network)', () => {
    const r = validateDeadmanConfig('kaspatest:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes5z8rkmpd', 'mainnet');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/prefix|mainnet/i);
  });

  it('refuses an off-curve x (no signature can ever exist for it)', () => {
    const r = validateDeadmanConfig('f'.repeat(64), 'mainnet');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not a valid public key/i);
  });

  it('refuses heir === owner: the switch would pass funds to no one else', () => {
    const r = validateDeadmanConfig(V1.testnet, 'mainnet', { ownerXonly: V1.xonly });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/owner/i);
    expect(r.error).toMatch(/heir/i);
  });

  it('the heir === owner check is case-insensitive (same key in different clothes)', () => {
    const r = validateDeadmanConfig(V2_XONLY, 'mainnet', { ownerXonly: V2_XONLY.toUpperCase() });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/owner/i);
  });

  it('a DIFFERENT owner does not block a valid heir', () => {
    const r = validateDeadmanConfig(V1.testnet, 'mainnet', { ownerXonly: V2_XONLY });
    expect(r.ok).toBe(true);
    expect(r.heir_xonly).toBe(V1.xonly);
  });
});

describe('buildDeadmanRedeemSpec (the exact prepare-deploy wire shape)', () => {
  it('builds { kind, pubkeys_hex: [heir], lock_daa } and NOTHING else', () => {
    const spec = buildDeadmanRedeemSpec({ heirXonly: V1.xonly, lockDaa: 12345 });
    expect(spec).toEqual({ kind: 'deadman', pubkeys_hex: [V1.xonly], lock_daa: 12345 });
    // The owner key must NEVER appear in the spec: the backend derives the owner
    // branch from deployer_addr (the USER's key), which is the whole point of I6.
    expect(Object.keys(spec).sort()).toEqual(['kind', 'lock_daa', 'pubkeys_hex']);
    expect(spec.pubkeys_hex).toHaveLength(1);
  });

  it('normalizes the heir key to lowercase hex', () => {
    const spec = buildDeadmanRedeemSpec({ heirXonly: V2_XONLY.toUpperCase(), lockDaa: 7 });
    expect(spec.pubkeys_hex).toEqual([V2_XONLY]);
  });

  it('refuses a malformed heir key (not 64 hex chars)', () => {
    expect(() => buildDeadmanRedeemSpec({ heirXonly: V1.xonly.slice(1), lockDaa: 7 })).toThrow(/64/);
    expect(() => buildDeadmanRedeemSpec({ heirXonly: 'zz'.repeat(32), lockDaa: 7 })).toThrow(/64|hex/i);
    expect(() => buildDeadmanRedeemSpec({ heirXonly: '', lockDaa: 7 })).toThrow();
  });

  it('refuses a non-positive / non-integer / unsafe lock_daa (the deadline is consensus data)', () => {
    for (const bad of [0, -1, 2.5, NaN, undefined, Infinity, 2 ** 53]) {
      expect(() => buildDeadmanRedeemSpec({ heirXonly: V1.xonly, lockDaa: bad })).toThrow(/lock/i);
    }
    // Strings are refused too: the caller must pass the computed DAA number.
    expect(() => buildDeadmanRedeemSpec({ heirXonly: V1.xonly, lockDaa: '100' })).toThrow(/lock/i);
  });
});

describe('deadmanScheduleSummary (who can do what, when - honest and DAA-based)', () => {
  it('always states both truths: owner any time, heir only from the deadline DAA', () => {
    const s = deadmanScheduleSummary({ lockDaa: 5000 });
    expect(s).toMatch(/owner/i);
    expect(s).toMatch(/any time/i);
    expect(s).toMatch(/heir/i);
    expect(s).toMatch(/DAA score reaches 5000/);
    expect(s).toMatch(/OpCheckLockTimeVerify/);
  });

  it('says the heir branch is claimable NOW once the tip passed the deadline', () => {
    const s = deadmanScheduleSummary({ lockDaa: 5000, tipDaa: 6000 });
    expect(s).toMatch(/already passed/i);
  });

  it('reports the remaining blocks (and the ~10 blocks/sec conversion) before the deadline', () => {
    const s = deadmanScheduleSummary({ lockDaa: 5000, tipDaa: 4000 });
    expect(s).toMatch(/1000 blocks/);
    expect(s).toMatch(/100 seconds/);
  });

  it('refuses a non-positive lockDaa rather than describing a nonsense schedule', () => {
    expect(() => deadmanScheduleSummary({ lockDaa: 0 })).toThrow(/lock/i);
  });
});
