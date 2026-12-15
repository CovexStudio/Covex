// kaspaAddress.test.js - unit gate for the pure Kaspa address -> x-only pubkey decoder
// (multi-party plan I1: member keys are contributed by pasting an ADDRESS, decoded
// locally; a wrong decode would lock funds to a key nobody holds, so this suite is
// deliberately paranoid).
//
// GROUND TRUTH: every positive vector below was generated from the canonical
// @onekeyfe/kaspa-wasm 1.0.2 library (the exact codec the app's wallet + redeemer
// use) by loading the wasm in node and calling
// PrivateKey(k).toPublicKey().toXOnlyPublicKey() / .toAddress(net) / .toAddressECDSA(net)
// and payToScriptHashScript + addressFromScriptPublicKey for the P2SH vectors.
// kaspa-wasm itself cannot load under vitest (wasm-bindgen web build), which is the
// whole reason the pure decoder exists; these captured vectors pin it to the wasm
// codec byte-for-byte. Vector 2's mainnet address is also the well-known rusty-kaspa
// test vector (kaspa:qr0lr4ml9fn3...), independently confirming the capture.

import { describe, it, expect } from 'vitest';
import {
  decodeKaspaAddress,
  addressToXonlyPubkey,
  memberInputToXonly,
  expectedPrefixForNetwork,
} from '../kaspaAddress';

const VECTORS = [
  {
    // privkey 0x...01 (the secp256k1 generator point)
    xonly: '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    mainnet: 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf',
    testnet: 'kaspatest:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes5z8rkmpd',
    ecdsaMainnet: 'kaspa:qyp8n0nx0muaewav2ksx99wwsu9swq5mlndjmn3gm9vl9q2mzmup0xqyr5q6q2p',
    ecdsaTestnet: 'kaspatest:qyp8n0nx0muaewav2ksx99wwsu9swq5mlndjmn3gm9vl9q2mzmup0xq0h3afp95',
  },
  {
    xonly: 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659',
    mainnet: 'kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva',
    testnet: 'kaspatest:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jhtkdksae',
  },
  {
    xonly: 'fac2114c2fbb091527eb7c64ecb11f8021cb45e8e7809d3c0938e4b8c0e5f84b',
    mainnet: 'kaspa:qravyy2v97asj9f8ad7xfm93r7qzrj69arncp8fupyuwfwxquhuykdsu7g0nw',
    testnet: 'kaspatest:qravyy2v97asj9f8ad7xfm93r7qzrj69arncp8fupyuwfwxquhuykvk6983z2',
  },
];
const P2SH_MAINNET = 'kaspa:ppdasck4wy4wtn7p8fht0g4hjyzf57yzqrahvqdvg8707sjevhtvxpwqv8e5a';
const P2SH_TESTNET = 'kaspatest:ppdasck4wy4wtn7p8fht0g4hjyzf57yzqrahvqdvg8707sjevhtvxqgxhg89e';

// ── Test-local Kaspa cashaddr ENCODER ─────────────────────────────────────────
// Used ONLY to build hostile inputs the wasm library will not produce (an address
// whose payload is off-curve, an unknown version byte). It is proven against the
// same kaspa-wasm ground-truth vectors first (see "test-local encoder" spec), so
// the hostile inputs are known-well-formed at the format layer and the decoder's
// rejection must come from the SEMANTIC check under test, not a format accident.
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(values) {
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    if (c0 & 0x01n) c ^= 0x98f2bc8e61n;
    if (c0 & 0x02n) c ^= 0x79b76d99e2n;
    if (c0 & 0x04n) c ^= 0xf33e5fb3c4n;
    if (c0 & 0x08n) c ^= 0xae2eabe2a8n;
    if (c0 & 0x10n) c ^= 0x1e4f43e470n;
  }
  return c ^ 1n;
}
function conv8to5(bytes) {
  const out = [];
  let buff = 0, bits = 0;
  for (const b of bytes) {
    buff = (buff << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out.push((buff >> bits) & 0x1f);
      buff &= (1 << bits) - 1;
    }
  }
  if (bits > 0) out.push((buff << (5 - bits)) & 0x1f);
  return out;
}
function encodeAddress(prefix, version, payloadBytes) {
  const data5 = conv8to5([version, ...payloadBytes]);
  const prefix5 = [...prefix].map((ch) => ch.charCodeAt(0) & 0x1f);
  const checksum = polymod([...prefix5, 0, ...data5, 0, 0, 0, 0, 0, 0, 0, 0]);
  const check5 = [];
  for (let i = 7n; i >= 0n; i--) check5.push(Number((checksum >> (5n * i)) & 0x1fn));
  return `${prefix}:${[...data5, ...check5].map((v) => CHARSET[v]).join('')}`;
}
const hexToBytes = (h) => Uint8Array.from(h.match(/.{2}/g).map((b) => parseInt(b, 16)));

describe('test-local encoder is anchored to the kaspa-wasm ground truth', () => {
  it('reproduces every schnorr vector exactly (mainnet + testnet)', () => {
    for (const v of VECTORS) {
      expect(encodeAddress('kaspa', 0, hexToBytes(v.xonly))).toBe(v.mainnet);
      expect(encodeAddress('kaspatest', 0, hexToBytes(v.xonly))).toBe(v.testnet);
    }
  });
  it('reproduces the P2SH (version 8) vectors exactly', () => {
    // payload = blake2b256 of the redeem script used at capture time; we only need
    // the version-8 encoding to round-trip, so recover the payload via the decoder
    // and re-encode it.
    const { payload, version } = decodeKaspaAddress(P2SH_MAINNET);
    expect(version).toBe(8);
    expect(encodeAddress('kaspa', 8, payload)).toBe(P2SH_MAINNET);
    expect(encodeAddress('kaspatest', 8, payload)).toBe(P2SH_TESTNET);
  });
});

describe('decodeKaspaAddress (format layer)', () => {
  it('decodes a schnorr address to version 0 + the exact 32-byte x-only payload', () => {
    const d = decodeKaspaAddress(VECTORS[0].mainnet);
    expect(d.prefix).toBe('kaspa');
    expect(d.version).toBe(0);
    expect(Array.from(d.payload)).toEqual(Array.from(hexToBytes(VECTORS[0].xonly)));
  });

  it('decodes ECDSA (version 1, 33-byte) and P2SH (version 8, 32-byte) addresses structurally', () => {
    const e = decodeKaspaAddress(VECTORS[0].ecdsaMainnet);
    expect(e.version).toBe(1);
    expect(e.payload.length).toBe(33);
    const p = decodeKaspaAddress(P2SH_MAINNET);
    expect(p.version).toBe(8);
    expect(p.payload.length).toBe(32);
  });

  it('accepts an ALL-UPPERCASE address (bech32 case rule) and rejects mixed case', () => {
    const d = decodeKaspaAddress(VECTORS[1].mainnet.toUpperCase());
    expect(d.version).toBe(0);
    const mixed = VECTORS[1].mainnet.slice(0, -4) + VECTORS[1].mainnet.slice(-4).toUpperCase();
    expect(() => decodeKaspaAddress(mixed)).toThrow(/mixed/i);
  });

  it('rejects a single-character typo via the real checksum, not a length check', () => {
    const good = VECTORS[0].mainnet;
    const last = good.slice(-1);
    const swapped = good.slice(0, -1) + (last === 'x' ? 'd' : 'x');
    expect(swapped.length).toBe(good.length);
    expect(() => decodeKaspaAddress(swapped)).toThrow(/checksum/i);
  });

  it('rejects a truncated address', () => {
    expect(() => decodeKaspaAddress(VECTORS[0].testnet.slice(0, 20))).toThrow();
  });

  it('rejects characters outside the Kaspa base32 charset with a clear message', () => {
    expect(() => decodeKaspaAddress('kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xbumm1lqtes4ypce9sf')).toThrow(/character/i);
  });

  it('rejects unknown prefixes (kaspadev/kaspasim/other coins) instead of guessing', () => {
    expect(() => decodeKaspaAddress('kaspadev:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf')).toThrow(/prefix/i);
    expect(() => decodeKaspaAddress('bitcoincash:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf')).toThrow(/prefix/i);
  });

  it('rejects an address with no network prefix', () => {
    expect(() => decodeKaspaAddress('qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf')).toThrow(/prefix/i);
  });

  it('rejects empty / non-string input', () => {
    expect(() => decodeKaspaAddress('')).toThrow();
    expect(() => decodeKaspaAddress('   ')).toThrow();
    expect(() => decodeKaspaAddress(null)).toThrow();
    expect(() => decodeKaspaAddress(undefined)).toThrow();
  });

  it('rejects an unknown version byte instead of mis-decoding it', () => {
    const addr = encodeAddress('kaspa', 2, hexToBytes(VECTORS[0].xonly));
    expect(() => decodeKaspaAddress(addr)).toThrow(/version/i);
  });

  it('rejects a version-0 address whose payload is not 32 bytes', () => {
    const addr = encodeAddress('kaspa', 0, hexToBytes(VECTORS[0].xonly).slice(0, 31));
    expect(() => decodeKaspaAddress(addr)).toThrow(/32/);
  });
});

describe('expectedPrefixForNetwork (network coverage decision)', () => {
  it("maps mainnet* -> kaspa and REFUSES testnet ids (mirrors covenantRedeemer's mainnet-only deployAddrPrefix)", () => {
    expect(expectedPrefixForNetwork('mainnet')).toBe('kaspa');
    expect(expectedPrefixForNetwork('mainnet-1')).toBe('kaspa');
    expect(() => expectedPrefixForNetwork('testnet-10')).toThrow(/mainnet-only/);
    expect(() => expectedPrefixForNetwork('testnet-12')).toThrow(/mainnet-only/);
  });
  it('refuses networks the app does not support rather than guessing a prefix', () => {
    expect(() => expectedPrefixForNetwork('devnet')).toThrow(/network/i);
    expect(() => expectedPrefixForNetwork('')).toThrow(/network/i);
  });
});

describe('addressToXonlyPubkey (semantic layer)', () => {
  it('decodes every schnorr ground-truth vector to the exact x-only pubkey on its own network', () => {
    for (const v of VECTORS) {
      expect(addressToXonlyPubkey(v.mainnet, 'mainnet')).toBe(v.xonly);
      expect(addressToXonlyPubkey(v.mainnet, 'mainnet-1')).toBe(v.xonly);
    }
  });

  it('rejects a testnet address outright (mainnet-only prefix gate)', () => {
    expect(() => addressToXonlyPubkey(VECTORS[0].testnet, 'mainnet')).toThrow(/prefix|mainnet/i);
    expect(() => addressToXonlyPubkey(VECTORS[0].mainnet, 'testnet-10')).toThrow(/mainnet-only/);
  });

  it('rejects an ECDSA-version address with an actionable message (no mis-decode of the 33-byte key)', () => {
    expect(() => addressToXonlyPubkey(VECTORS[0].ecdsaMainnet, 'mainnet')).toThrow(/ECDSA/i);

  });

  it('rejects a P2SH (script-hash) address: it contains no member public key at all', () => {
    expect(() => addressToXonlyPubkey(P2SH_MAINNET, 'mainnet')).toThrow(/script/i);
  });
});

describe('memberInputToXonly (what the multisig member field accepts)', () => {
  it('accepts a raw 64-hex x-only pubkey, normalizing case and an optional 0x prefix', () => {
    expect(memberInputToXonly(VECTORS[0].xonly, 'mainnet')).toBe(VECTORS[0].xonly);
    expect(memberInputToXonly(VECTORS[0].xonly.toUpperCase(), 'mainnet')).toBe(VECTORS[0].xonly);
    expect(memberInputToXonly('0x' + VECTORS[1].xonly, 'mainnet')).toBe(VECTORS[1].xonly);
  });

  it('accepts an address and yields the identical key as the raw-hex form', () => {
    expect(memberInputToXonly(VECTORS[2].mainnet, 'mainnet')).toBe(memberInputToXonly(VECTORS[2].xonly, 'mainnet'));
  });

  it('tells the user the exact expected length for a hex value that is not 64 chars', () => {
    expect(() => memberInputToXonly(VECTORS[0].xonly.slice(0, 63), 'mainnet')).toThrow(/64/);
    expect(() => memberInputToXonly(VECTORS[0].xonly + 'ab', 'mainnet')).toThrow(/64/);
  });

  it('rejects an off-curve x as raw hex: no one could ever sign for it (funds would be unspendable)', () => {
    // x = 0xff..ff is >= the field prime p, x = 5 has no square root for y^2 = x^3 + 7.
    expect(() => memberInputToXonly('ff'.repeat(32), 'mainnet')).toThrow(/valid public key/i);
    expect(() => memberInputToXonly('00'.repeat(31) + '05', 'mainnet')).toThrow(/valid public key/i);
  });

  it('rejects an off-curve x even when smuggled inside a checksum-valid ADDRESS', () => {
    const burnAddr = encodeAddress('kaspa', 0, hexToBytes('ff'.repeat(32)));
    // Proves the rejection is the on-curve check, not a format accident:
    expect(decodeKaspaAddress(burnAddr).version).toBe(0);
    expect(() => memberInputToXonly(burnAddr, 'mainnet')).toThrow(/valid public key/i);
  });

  it('rejects empty input with a message saying what to enter', () => {
    expect(() => memberInputToXonly('', 'mainnet')).toThrow(/address|pubkey|public key/i);
    expect(() => memberInputToXonly('   ', 'mainnet')).toThrow(/address|pubkey|public key/i);
  });

  it('routes non-hex garbage through the address decoder for a real diagnosis', () => {
    expect(() => memberInputToXonly('not-an-address', 'mainnet')).toThrow();
    expect(() => memberInputToXonly('kaspatest:zzzz', 'mainnet')).toThrow();
  });
});
