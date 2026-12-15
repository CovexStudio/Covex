// multisigMembers.test.js - unit gate for the real-member multisig deploy config
// (multi-party plan I1). The load-bearing regression here is the m-of-n contract:
// the backend accepts `pubkeys_hex[] + required` with ANY 1 <= required <= n
// (covenant_builder.rs build_redeem_from_spec: required = spec.required.unwrap_or(n)),
// but the old UI hard-wired n-of-n. These tests pin that m < n is a first-class,
// accepted configuration and that every invalid config is refused with a message
// naming the offending member - deploy locks real money, so no silent clamping.

import { describe, it, expect } from 'vitest';
import {
  MIN_MEMBERS,
  MAX_MEMBERS,
  clampRequired,
  validateMultisigConfig,
} from '../multisigMembers';

// Ground-truth pairs captured from @onekeyfe/kaspa-wasm (see kaspaAddress.test.js).
const A1 = {
  xonly: '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
  testnet: 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf',
  mainnet: 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf',
};
const A2 = {
  xonly: 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659',
  testnet: 'kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva',
};
const A3 = {
  xonly: 'fac2114c2fbb091527eb7c64ecb11f8021cb45e8e7809d3c0938e4b8c0e5f84b',
  testnet: 'kaspa:qravyy2v97asj9f8ad7xfm93r7qzrj69arncp8fupyuwfwxquhuykdsu7g0nw',
};

describe('validateMultisigConfig: the m-of-n contract (the n-of-n over-constraint fix)', () => {
  it('accepts 2-of-2 with mixed input forms (address + raw hex), preserving member order', () => {
    const r = validateMultisigConfig([A1.testnet, A2.xonly], 2, 'mainnet');
    expect(r.ok).toBe(true);
    expect(r.pubkeys_hex).toEqual([A1.xonly, A2.xonly]);
    expect(r.required).toBe(2);
  });

  it('REGRESSION: accepts required m strictly BELOW n (2-of-3) and sends m, never n', () => {
    const r = validateMultisigConfig([A1.testnet, A2.testnet, A3.xonly], 2, 'mainnet');
    expect(r.ok).toBe(true);
    expect(r.pubkeys_hex).toEqual([A1.xonly, A2.xonly, A3.xonly]);
    expect(r.required).toBe(2); // NOT coerced up to 3: the chain enforces the m the user chose
  });

  it('accepts the minimum quorum m=1 of n', () => {
    const r = validateMultisigConfig([A1.xonly, A2.xonly, A3.xonly], 1, 'mainnet');
    expect(r.ok).toBe(true);
    expect(r.required).toBe(1);
  });

  it('accepts required passed as a numeric string (the form field value)', () => {
    const r = validateMultisigConfig([A1.xonly, A2.xonly, A3.xonly], '2', 'mainnet');
    expect(r.ok).toBe(true);
    expect(r.required).toBe(2);
  });

  it('refuses required > n loudly (never silently clamps a money parameter)', () => {
    const r = validateMultisigConfig([A1.xonly, A2.xonly], 3, 'mainnet');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/exceed|more than|cannot/i);
  });

  it('refuses required < 1, non-integer, and unset required', () => {
    for (const bad of [0, -1, 2.5, 'x', '', null, undefined]) {
      const r = validateMultisigConfig([A1.xonly, A2.xonly], bad, 'mainnet');
      expect(r.ok).toBe(false);
      expect(typeof r.error).toBe('string');
      expect(r.error.length).toBeGreaterThan(10);
    }
  });
});

describe('validateMultisigConfig: member validation', () => {
  it(`requires at least ${MIN_MEMBERS} members`, () => {
    expect(validateMultisigConfig([], 1, 'mainnet').ok).toBe(false);
    expect(validateMultisigConfig([A1.xonly], 1, 'mainnet').ok).toBe(false);
    expect(validateMultisigConfig([A1.xonly], 1, 'mainnet').error).toMatch(new RegExp(String(MIN_MEMBERS)));
  });

  it(`caps at ${MAX_MEMBERS} members`, () => {
    const many = Array.from({ length: MAX_MEMBERS + 1 }, () => A1.xonly);
    const r = validateMultisigConfig(many, 2, 'mainnet');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(new RegExp(String(MAX_MEMBERS)));
  });

  it('names the exact member that is empty', () => {
    const r = validateMultisigConfig([A1.testnet, '  '], 2, 'mainnet');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/member 2/i);
  });

  it('names the exact member that fails to decode, with the underlying reason', () => {
    const r = validateMultisigConfig([A1.testnet, 'kaspatest:qqqqbad'], 2, 'mainnet');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/member 2/i);
  });

  it('rejects a testnet-prefixed member address, naming the member', () => {
    const r = validateMultisigConfig([A1.mainnet, 'kaspatest:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jhtkdksae'], 2, 'mainnet');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/member 2/i);
    expect(r.error).toMatch(/prefix|mainnet/i);
  });

  it('rejects duplicate members even across input forms (address vs raw hex = same key)', () => {
    const r = validateMultisigConfig([A1.testnet, A1.xonly], 2, 'mainnet');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/duplicate|same key/i);
    expect(r.error).toMatch(/member 2/i);
  });
});

describe('clampRequired (UI selector bounds when the member list changes)', () => {
  it('keeps a valid m unchanged', () => {
    expect(clampRequired(2, 3)).toBe(2);
    expect(clampRequired(1, 2)).toBe(1);
    expect(clampRequired(3, 3)).toBe(3);
  });
  it('clamps m down when members are removed', () => {
    expect(clampRequired(5, 3)).toBe(3);
  });
  it('clamps up to at least 1', () => {
    expect(clampRequired(0, 3)).toBe(1);
    expect(clampRequired(-2, 3)).toBe(1);
  });
  it('defaults unset/garbage to n (mirrors the backend default when `required` is omitted)', () => {
    expect(clampRequired('', 3)).toBe(3);
    expect(clampRequired(null, 3)).toBe(3);
    expect(clampRequired(undefined, 3)).toBe(3);
    expect(clampRequired('x', 3)).toBe(3);
    expect(clampRequired(NaN, 3)).toBe(3);
  });
  it('floors fractional input', () => {
    expect(clampRequired(2.7, 3)).toBe(2);
  });
});
