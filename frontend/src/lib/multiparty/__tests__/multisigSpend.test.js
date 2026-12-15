// multisigSpend.test.js - gates for multi-party plan I2: true m-of-n multisig spend
// + client-side co-signature validation BEFORE anything reaches the server.
//
// What this pins (the plan's I2 gate list, verified red-first):
//   1. parseMultisigRedeem reads the ON-CHAIN quorum (OP_m <keys> OP_n OpCheckMultiSig,
//      the exact layout backend redeem_multisig / rusty-kaspa multisig_redeem_script
//      emits) and fail-closed rejects everything else - including every committed
//      redeem-golden leaf of the other kinds.
//   2. A 2-of-3 spend is accepted with ANY 2 valid member signatures (m, not n).
//   3. One signature is rejected (below quorum), with the missing members named.
//   4. A wrong-key signature is rejected client-side.
//   5. A VALID signature over the WRONG sighash is rejected client-side.
//   6. A corrupted pasted line poisons the whole submission (fail-closed: the
//      co-signer must resend; silently dropping it would hide the corruption).
//   7. The selected m signatures are emitted in SCRIPT (pubkey) order - the order
//      OpCheckMultiSig pops - and their satisfier framing byte-matches the committed
//      satisfier golden.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import {
  parseMultisigRedeem,
  parseCosigLines,
  collectQuorum,
} from '../multisigSpend';
import { buildSatisfier, hexToBytes, bytesToHex } from '../../redeemer/covenantRedeemer';

// ---- deterministic member keys (throwaway; only used to sign test vectors) ----
const PRIV1 = '11'.repeat(32);
const PRIV2 = '22'.repeat(32);
const PRIV3 = '33'.repeat(32);
const PRIV4 = '44'.repeat(32); // NOT a member
const PK1 = bytesToHex(schnorr.getPublicKey(PRIV1));
const PK2 = bytesToHex(schnorr.getPublicKey(PRIV2));
const PK3 = bytesToHex(schnorr.getPublicKey(PRIV3));
const PK4 = bytesToHex(schnorr.getPublicKey(PRIV4));

// OP_m <0x20 pk>*n OP_n OpCheckMultiSig - the exact bytes redeem_multisig emits for
// 1 <= m <= n <= 16 (ScriptBuilder add_i64 small-int form Op1..Op16 = 0x51..0x60).
const msRedeem = (m, pks, n = pks.length) =>
  (0x50 + m).toString(16) + pks.map((p) => '20' + p).join('') + (0x50 + n).toString(16) + 'ae';

const REDEEM_2OF3 = msRedeem(2, [PK1, PK2, PK3]);

// A fixed 32-byte sighash "message" and a different one for the wrong-sighash case.
const SIGHASH = 'ab'.repeat(32);
const WRONG_SIGHASH = 'cd'.repeat(32);

const sign = (priv, msg = SIGHASH) => bytesToHex(schnorr.sign(msg, priv));

describe('parseMultisigRedeem: the on-chain quorum is the source of truth', () => {
  it('parses a 2-of-3 (required, total, members in script order)', () => {
    const got = parseMultisigRedeem(REDEEM_2OF3);
    expect(got.required).toBe(2);
    expect(got.total).toBe(3);
    expect(got.members).toEqual([PK1, PK2, PK3]);
  });

  it('parses the boundary quorums (1-of-2 and 16-of-16)', () => {
    expect(parseMultisigRedeem(msRedeem(1, [PK1, PK2]))).toMatchObject({ required: 1, total: 2 });
    const sixteen = Array.from({ length: 16 }, (_, i) =>
      bytesToHex(schnorr.getPublicKey((i + 1).toString(16).padStart(2, '0').repeat(32))));
    expect(parseMultisigRedeem(msRedeem(16, sixteen))).toMatchObject({ required: 16, total: 16 });
  });

  it('rejects an encoded m > n (an unspendable quorum)', () => {
    expect(() => parseMultisigRedeem(msRedeem(3, [PK1, PK2]))).toThrow(/quorum|required|exceed/i);
  });

  it('rejects a declared n that disagrees with the listed key count', () => {
    // 2 keys listed but OP_3 declared.
    expect(() => parseMultisigRedeem(msRedeem(2, [PK1, PK2], 3))).toThrow();
  });

  it('rejects the ECDSA multisig opcode (0xaf) - schnorr member sigs cannot satisfy it', () => {
    const bad = REDEEM_2OF3.slice(0, -2) + 'af';
    expect(() => parseMultisigRedeem(bad)).toThrow(/ECDSA|OpCheckMultiSig/i);
  });

  it('rejects trailing bytes, truncation, and duplicate member keys', () => {
    expect(() => parseMultisigRedeem(REDEEM_2OF3 + '51')).toThrow();
    expect(() => parseMultisigRedeem(REDEEM_2OF3.slice(0, -4))).toThrow();
    expect(() => parseMultisigRedeem(msRedeem(2, [PK1, PK1, PK2]))).toThrow(/duplicate/i);
  });

  it('rejects every committed non-multisig redeem golden leaf', () => {
    const fx = JSON.parse(readFileSync(
      fileURLToPath(new URL('../../../../../tests/fixtures/redeem_golden.json', import.meta.url)), 'utf8'));
    for (const [name, hex] of Object.entries(fx.leaves)) {
      expect(() => parseMultisigRedeem(hex), `leaf ${name} must not parse as multisig`).toThrow();
    }
    for (const [name, entry] of Object.entries(fx.composites)) {
      const hex = typeof entry === 'string' ? entry : entry.redeem_hex || entry.hex;
      if (typeof hex === 'string') {
        expect(() => parseMultisigRedeem(hex), `composite ${name} must not parse as multisig`).toThrow();
      }
    }
  });

  it('rejects garbage hex and empty input', () => {
    expect(() => parseMultisigRedeem('')).toThrow();
    expect(() => parseMultisigRedeem('zz')).toThrow();
    expect(() => parseMultisigRedeem('20' + PK1 + 'ac')).toThrow(); // singlesig shape
  });
});

describe('parseCosigLines: the pasted "xonly:signature" transport', () => {
  it('parses one entry per line, tolerating 0x prefixes, blank lines and either separator', () => {
    const text = [
      `${PK1}:${'aa'.repeat(64)}`,
      '',
      `0x${PK2} ${'bb'.repeat(64)}`,
      `${PK3},${'cc'.repeat(64)}`,
    ].join('\n');
    const got = parseCosigLines(text);
    expect(got).toHaveLength(3);
    expect(got[0]).toMatchObject({ xonly: PK1, sig: 'aa'.repeat(64) });
    expect(got[1]).toMatchObject({ xonly: PK2, sig: 'bb'.repeat(64) });
    expect(got[2]).toMatchObject({ xonly: PK3, sig: 'cc'.repeat(64) });
  });

  it('flags malformed lines with the 1-based line number instead of guessing', () => {
    const got = parseCosigLines(`${PK1}:${'aa'.repeat(64)}\nnot-a-signature`);
    expect(got).toHaveLength(2);
    expect(got[0].error).toBeUndefined();
    expect(got[1].error).toMatch(/line 2/i);
  });

  it('flags a wrong-length signature and a wrong-length pubkey', () => {
    const shortSig = parseCosigLines(`${PK1}:abcd`);
    expect(shortSig[0].error).toMatch(/128|signature/i);
    const shortKey = parseCosigLines(`abcd:${'aa'.repeat(64)}`);
    expect(shortKey[0].error).toMatch(/64|x-only/i);
  });
});

describe('collectQuorum: the I2 acceptance semantics (m-of-n, validated client-side)', () => {
  it('ACCEPTS a 2-of-3 with any 2 valid member signatures, emitting exactly m in script order', () => {
    const pairs = [
      [[PRIV1, PK1], [PRIV2, PK2]],
      [[PRIV1, PK1], [PRIV3, PK3]],
      [[PRIV2, PK2], [PRIV3, PK3]],
    ];
    for (const combo of pairs) {
      const entries = combo.map(([priv, pk]) => ({ xonly: pk, sig: sign(priv) }));
      // Feed them in REVERSED paste order to prove output order is script order, not paste order.
      const got = collectQuorum({ redeemHex: REDEEM_2OF3, sighashHex: SIGHASH, entries: [...entries].reverse() });
      expect(got.ok).toBe(true);
      expect(got.signatures).toHaveLength(2);
      const wantOrder = combo.map(([, pk]) => pk);
      expect(got.signatures.map((s) => s.signer_xonly)).toEqual(wantOrder);
      for (const s of got.signatures) expect(s.signature_hex).toMatch(/^[0-9a-f]{128}$/);
    }
  });

  it('REJECTS a single signature (below quorum), naming the members still needed', () => {
    const got = collectQuorum({
      redeemHex: REDEEM_2OF3,
      sighashHex: SIGHASH,
      entries: [{ xonly: PK2, sig: sign(PRIV2) }],
    });
    expect(got.ok).toBe(false);
    expect(got.signedCount).toBe(1);
    expect(got.required).toBe(2);
    expect(got.missingXonlys).toEqual([PK1, PK3]);
    expect(got.errors).toHaveLength(0); // nothing invalid - just not enough yet
  });

  it('REJECTS a signature from a non-member key (wrong key), even when quorum is otherwise met', () => {
    const got = collectQuorum({
      redeemHex: REDEEM_2OF3,
      sighashHex: SIGHASH,
      entries: [
        { xonly: PK1, sig: sign(PRIV1) },
        { xonly: PK2, sig: sign(PRIV2) },
        { xonly: PK4, sig: sign(PRIV4) }, // not a member
      ],
    });
    expect(got.ok).toBe(false);
    expect(got.errors.join('\n')).toMatch(/not .*member/i);
  });

  it('REJECTS a VALID signature made over the WRONG sighash (caught locally, never sent)', () => {
    const wrong = bytesToHex(schnorr.sign(WRONG_SIGHASH, PRIV2));
    // Sanity: that signature IS valid for the wrong message...
    expect(schnorr.verify(wrong, WRONG_SIGHASH, PK2)).toBe(true);
    // ...but the quorum collector must refuse it for THIS spend's sighash.
    const got = collectQuorum({
      redeemHex: REDEEM_2OF3,
      sighashHex: SIGHASH,
      entries: [
        { xonly: PK1, sig: sign(PRIV1) },
        { xonly: PK2, sig: wrong },
      ],
    });
    expect(got.ok).toBe(false);
    expect(got.errors.join('\n')).toMatch(/does not verify|invalid signature/i);
  });

  it('REJECTS a corrupted pasted signature outright (fail-closed, the co-signer must resend)', () => {
    const good = sign(PRIV2);
    const corrupted = (good[0] === '0' ? '1' : '0') + good.slice(1);
    const got = collectQuorum({
      redeemHex: REDEEM_2OF3,
      sighashHex: SIGHASH,
      entries: [
        { xonly: PK1, sig: sign(PRIV1) },
        { xonly: PK3, sig: sign(PRIV3) }, // quorum WOULD be met without the bad line
        { xonly: PK2, sig: corrupted },
      ],
    });
    expect(got.ok).toBe(false);
    expect(got.errors.length).toBeGreaterThan(0);
  });

  it('REJECTS the same member pasted twice (a duplicate seat must not double-count)', () => {
    const got = collectQuorum({
      redeemHex: REDEEM_2OF3,
      sighashHex: SIGHASH,
      entries: [
        { xonly: PK1, sig: sign(PRIV1) },
        { xonly: PK1, sig: sign(PRIV1) },
      ],
    });
    expect(got.ok).toBe(false);
    expect(got.errors.join('\n')).toMatch(/twice|duplicate/i);
  });

  it('counts the LOCAL seat toward the quorum and reports surplus members as unused', () => {
    const got = collectQuorum({
      redeemHex: REDEEM_2OF3,
      sighashHex: SIGHASH,
      entries: [
        { xonly: PK2, sig: sign(PRIV2) },
        { xonly: PK3, sig: sign(PRIV3) },
      ],
      local: { xonly: PK1, sigHex: sign(PRIV1) },
    });
    expect(got.ok).toBe(true);
    // Exactly m = 2, in script order: PK1 (local) and PK2; PK3 is valid but unused.
    expect(got.signatures.map((s) => s.signer_xonly)).toEqual([PK1, PK2]);
    expect(got.surplusXonlys).toEqual([PK3]);
  });

  it('a local seat that is NOT a member is simply not counted (coordinator-only spend)', () => {
    const got = collectQuorum({
      redeemHex: REDEEM_2OF3,
      sighashHex: SIGHASH,
      entries: [
        { xonly: PK1, sig: sign(PRIV1) },
        { xonly: PK2, sig: sign(PRIV2) },
      ],
      local: { xonly: PK4, sigHex: sign(PRIV4) },
    });
    expect(got.ok).toBe(true);
    expect(got.signatures.map((s) => s.signer_xonly)).toEqual([PK1, PK2]);
  });

  it('a LOCAL signature that fails verification is refused like any other (tripwire, not trust)', () => {
    const got = collectQuorum({
      redeemHex: REDEEM_2OF3,
      sighashHex: SIGHASH,
      entries: [{ xonly: PK2, sig: sign(PRIV2) }],
      local: { xonly: PK1, sigHex: bytesToHex(schnorr.sign(WRONG_SIGHASH, PRIV1)) },
    });
    expect(got.ok).toBe(false);
  });

  it('accepts raw pasted text via `text` exactly like pre-parsed entries', () => {
    const text = `${PK1}:${sign(PRIV1)}\n${PK3}:${sign(PRIV3)}`;
    const got = collectQuorum({ redeemHex: REDEEM_2OF3, sighashHex: SIGHASH, text });
    expect(got.ok).toBe(true);
    expect(got.signatures.map((s) => s.signer_xonly)).toEqual([PK1, PK3]);
  });
});

describe('byte-parity with the committed satisfier golden (the exact wire framing)', () => {
  it('the selected script-order signatures assemble to the golden multisig satisfier bytes', () => {
    const fx = JSON.parse(readFileSync(
      fileURLToPath(new URL('../../../../../tests/fixtures/satisfier_golden.json', import.meta.url)), 'utf8'));
    const vector = fx.vectors.find((v) => v.kind === 'multisig');
    expect(vector).toBeTruthy();
    // The golden's fixed placeholder sigs, in member order, through the SAME
    // buildSatisfier the offline redeem path uses.
    const sigA = hexToBytes(fx.fixed_inputs.sig_a);
    const sigB = hexToBytes(fx.fixed_inputs.sig_b);
    const sat = buildSatisfier({ kind: 'multisig', multisigSigs: [sigA, sigB] });
    expect(bytesToHex(sat)).toBe(vector.expected_satisfier_hex);
  });

  it('quorum output feeds buildSatisfier to the identical framing for real signatures', () => {
    const got = collectQuorum({
      redeemHex: REDEEM_2OF3,
      sighashHex: SIGHASH,
      entries: [
        { xonly: PK3, sig: sign(PRIV3) },
        { xonly: PK1, sig: sign(PRIV1) },
      ],
    });
    expect(got.ok).toBe(true);
    const sat = buildSatisfier({
      kind: 'multisig',
      multisigSigs: got.signatures.map((s) => hexToBytes(s.signature_hex)),
    });
    // push65 framing: 0x41 || sig(64) || 0x01 per member, PK1 first (script order).
    const want = '41' + got.signatures[0].signature_hex + '01'
      + '41' + got.signatures[1].signature_hex + '01';
    expect(bytesToHex(sat)).toBe(want);
    expect(got.signatures.map((s) => s.signer_xonly)).toEqual([PK1, PK3]);
  });
});
