// walletSigner.test.js
//
// Unit tests for the WALLET-EXTENSION covenant signer (walletSigner.js). These cover the
// PURE, wasm-free parts of the money path:
//   - signature extraction from a wallet's signed tx / PSKT, in the { index, signature_hex }
//     shape /submit-deploy and /submit-signed expect;
//   - byte-parity with the shared cross-language golden fixture
//     (tests/fixtures/satisfier_golden.json): the 64-byte BIP340 signature a wallet returns,
//     once extracted, MUST match the same golden placeholder the dev-key path frames via push65.
//     This is the same byte the buildSatisfier golden test pins, so a drift on either side fails.
//   - fail-closed rejections (unparseable blob, unsigned input, malformed push, wrong length);
//   - deploy fails closed with an honest reason.
//
// The pure helpers are tested against the REAL modules. The sign path (signWithKasware /
// signWithKastle / signDeployWithWallet) is driven end to end against a vi.mock of
// '@onekeyfe/kaspa-wasm' (the real package is a wasm-bindgen web build vitest cannot load)
// with a fake wallet provider instead of a real popup, so `npm test` still never loads the
// ~15MB wasm.
//
// WHAT CHANGED, 2026-08-15, AND WHY IT MATTERS. This mock used to define a FAKE
// verifyInputSignature that recorded its arguments and returned a boolean the test chose.
// Every "the signature is verified fail-closed" assertion in this file was therefore an
// assertion about the mock, not about any cryptography: the suite was green the whole time the
// SHIPPED build could not verify a single signature, because the installed @onekeyfe/kaspa-wasm
// exports no verifyInputSignature at all. The mock no longer provides one, and it never will
// again - walletSigner.wasmContract.test.js fails if the source starts depending on a wasm
// export the installed package does not have.
//
// Verification is now real BIP340 over a locally recomputed digest, so the tests below produce
// REAL signatures with a REAL key over the REAL sighash and assert the genuine verdict. The
// negative vectors (different output value, different key, tampered recipient script, garbage
// signature, signatures with no signer key) are the deliverable: each one must refuse.

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// ── Faithful minimal fake of the kaspa-wasm surface the SIGN path touches ────────────────
// (mirrors covenantRedeemer.wasm.test.js). The factory runs lazily on the first dynamic
// `import('@onekeyfe/kaspa-wasm')` inside walletSigner/covenantRedeemer.
//
// It deliberately mirrors what the INSTALLED package actually exports. There is no
// verifyInputSignature here because there is none in the real build; a mock that invented one
// is what let this suite certify a money path that could not run.
vi.mock('@onekeyfe/kaspa-wasm', () => {
  class Transaction {
    constructor(spec) { Object.assign(this, spec); }
    serializeToSafeJSON() {
      return JSON.stringify(this, (key, v) => (typeof v === 'bigint' ? v.toString() : v));
    }
  }
  class ScriptPublicKey {
    constructor(version, script) { this.version = version; this.script = script; }
  }
  return {
    Transaction,
    ScriptPublicKey,
    payToScriptHashScript: (redeem) => ({ kind: 'p2sh', version: 0, fromRedeemLen: redeem.length }),
    payToAddressScript: (addr) => ({ kind: 'address-spk', version: 0, addr }),
    SighashType: { All: 'all' },
  };
});

import {
  normalizeSig64,
  extractLeadingSig64,
  parseSignedInputs,
  extractWalletSignatures,
  signDeployWithWallet,
  signWithKasware,
  signWithKastle,
  verifyWalletSignedSpend,
  verifyDeployBeforeSubmit,
  buildWalletSpendPayload,
  COVEX_TO_KASWARE_NETWORK,
  COVEX_TO_KASTLE_NETWORK,
  normalizeNetworkId,
} from './walletSigner.js';
import {
  push65, pushData, bytesToHex, hexToBytes, buildSatisfier, expectedP2shScriptHex, deployPayload,
} from './covenantRedeemer.js';
import {
  spendPlanSighashHex, deployPlanSighashes, calcTxSighashHex, outputScriptForAddress,
} from './spendSighash.js';
import { schnorr } from '@noble/curves/secp256k1';
import {
  DEPLOYER_PRIV,
  DEPLOYER_XONLY,
  DEPLOYER_ADDR,
  OTHER_PRIV,
  OTHER_XONLY,
  ALT_XONLY,
  ALT_REDEEM_HEX,
  REDEEM_HEX,
  COVENANT_SPK_HEX,
  deployPlan,
  singleInputDeployPlan,
  deployOpts,
  signDigests,
  serverSighashes,
  spendPlan,
  spendOpts,
  SPEND_DEST_ADDR,
  SPEND_PAYLOAD_MARKER_HEX,
  addressFor,
} from './__tests__/walletSignerFixtures.js';

const HERE = dirname(fileURLToPath(import.meta.url));
// frontend/src/lib/redeemer -> repo root is five levels up (mirrors the golden test).
const FIXTURE = resolve(HERE, '..', '..', '..', '..', 'tests', 'fixtures', 'satisfier_golden.json');
const golden = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const SIG_A_HEX = golden.fixed_inputs.sig_a; // 64-byte placeholder "11"*64
const SIG_A = hexToBytes(SIG_A_HEX);

// Build a fake "signed input" object (kaspa-wasm ITransactionInput shape) whose signatureScript
// is the given hex - so we can drive the extractor exactly like a real wallet result.
function signedTxWithInput0Script(scriptHex) {
  return { inputs: [{ signatureScript: scriptHex }] };
}

describe('normalizeSig64', () => {
  it('unwraps a 66-byte push-framed signature [0x41 || sig64 || 0x01]', () => {
    const framed = push65(SIG_A); // 0x41 || sig || 0x01
    expect(framed.length).toBe(66);
    expect(bytesToHex(normalizeSig64(framed))).toBe(SIG_A_HEX);
  });

  it('drops the trailing sighash byte of a 65-byte (sig || type) form', () => {
    const sig65 = new Uint8Array(65);
    sig65.set(SIG_A, 0);
    sig65[64] = 0x01;
    expect(bytesToHex(normalizeSig64(sig65))).toBe(SIG_A_HEX);
  });

  it('accepts a bare 64-byte signature unchanged', () => {
    expect(bytesToHex(normalizeSig64(SIG_A))).toBe(SIG_A_HEX);
  });

  it('rejects a wrong-length blob (fail-closed)', () => {
    expect(() => normalizeSig64(new Uint8Array(33))).toThrow();
  });
});

describe('extractLeadingSig64 byte-parity with the golden push65 framing', () => {
  it('recovers the exact 64-byte BIP340 signature the dev-key path frames via push65', () => {
    // push65(SIG_A) is the leading push of a singlesig satisfier; extracting it must yield SIG_A.
    const leading = push65(SIG_A);
    expect(bytesToHex(extractLeadingSig64(leading))).toBe(SIG_A_HEX);
  });

  it('extracts the signature from a full singlesig satisfier (push65 only)', () => {
    // The singlesig golden satisfier IS push65(sig_a): the extractor reads its leading push.
    const sat = buildSatisfier({ kind: 'singlesig', sig65: SIG_A });
    expect(bytesToHex(sat)).toBe(golden.vectors.find((v) => v.kind === 'singlesig').expected_satisfier_hex);
    expect(bytesToHex(extractLeadingSig64(sat))).toBe(SIG_A_HEX);
  });

  it('extracts the leading signature from a hashlock satisfier (push65 then preimage push)', () => {
    // hashlock satisfier = push65(sig) || pushData(preimage); the LEADING push is the signature,
    // so extraction recovers sig_a and ignores the trailing preimage push.
    const pre = hexToBytes(golden.fixed_inputs.preimage);
    const sat = buildSatisfier({ kind: 'hashlock', sig65: SIG_A, preimageBytes: pre });
    expect(bytesToHex(extractLeadingSig64(sat))).toBe(SIG_A_HEX);
  });

  it('handles an OpPushData1-framed push (76..255 bytes path) for a long leading push', () => {
    // Not a real signature length, but exercises the 0x4c length-prefix branch deterministically.
    const data = new Uint8Array(80).fill(0xcd);
    const pushed = pushData(data); // [0x4c, 80, ...80 bytes]
    expect(pushed[0]).toBe(0x4c);
    expect(() => extractLeadingSig64(pushed)).toThrow(/64-byte/); // 80 != 64 -> fail-closed
  });

  it('rejects an empty signatureScript (wallet did not sign)', () => {
    expect(() => extractLeadingSig64(new Uint8Array(0))).toThrow(/empty/i);
  });

  it('rejects a push that runs past the end of the script', () => {
    // OpData32 claims 32 data bytes but only 3 follow.
    expect(() => extractLeadingSig64(Uint8Array.from([0x20, 0x01, 0x02, 0x03]))).toThrow(/past the end/i);
  });

  it('rejects a non-push leading opcode', () => {
    // 0xac (OpCheckSig) is not a data push.
    expect(() => extractLeadingSig64(Uint8Array.from([0xac, 0x00]))).toThrow(/leading opcode/i);
  });
});

describe('parseSignedInputs', () => {
  it('parses a JSON string (KasWare signPskt returns a PSKT JSON string)', () => {
    const json = JSON.stringify(signedTxWithInput0Script(bytesToHex(push65(SIG_A))));
    const inputs = parseSignedInputs(json);
    expect(Array.isArray(inputs)).toBe(true);
    expect(inputs.length).toBe(1);
  });

  it('parses an object with .transaction nesting', () => {
    const obj = { transaction: signedTxWithInput0Script(bytesToHex(push65(SIG_A))) };
    expect(parseSignedInputs(obj).length).toBe(1);
  });

  it('throws on a non-JSON string (fail-closed)', () => {
    expect(() => parseSignedInputs('not json at all {')).toThrow(/non-JSON/i);
  });

  it('throws when there is no inputs array', () => {
    expect(() => parseSignedInputs({ foo: 'bar' })).toThrow(/no inputs/i);
  });
});

describe('extractWalletSignatures (the { index, signature_hex } shape submit-* expects)', () => {
  it('extracts input 0 in the exact submit shape, byte-equal to the golden placeholder', () => {
    const signed = signedTxWithInput0Script(bytesToHex(push65(SIG_A)));
    const out = extractWalletSignatures(signed, [0]);
    expect(out).toEqual([{ index: 0, signature_hex: SIG_A_HEX }]);
  });

  it('accepts the snake_case signature_script field shape', () => {
    const signed = { inputs: [{ signature_script: bytesToHex(push65(SIG_A)) }] };
    expect(extractWalletSignatures(signed, [0])[0].signature_hex).toBe(SIG_A_HEX);
  });

  it('accepts a raw byte-array signatureScript', () => {
    const signed = { inputs: [{ signatureScript: Array.from(push65(SIG_A)) }] };
    expect(extractWalletSignatures(signed, [0])[0].signature_hex).toBe(SIG_A_HEX);
  });

  it('FAILS CLOSED on an unsigned input (empty signatureScript)', () => {
    const signed = { inputs: [{ signatureScript: '' }] };
    expect(() => extractWalletSignatures(signed, [0])).toThrow(/did not produce a signature|recovery key/i);
  });

  it('FAILS CLOSED when a requested input index is missing', () => {
    const signed = signedTxWithInput0Script(bytesToHex(push65(SIG_A)));
    expect(() => extractWalletSignatures(signed, [1])).toThrow(/missing input 1/i);
  });

  it('extracts multiple inputs in order', () => {
    const SIG_B = hexToBytes(golden.fixed_inputs.sig_b);
    const signed = {
      inputs: [
        { signatureScript: bytesToHex(push65(SIG_A)) },
        { signatureScript: bytesToHex(push65(SIG_B)) },
      ],
    };
    const out = extractWalletSignatures(signed, [0, 1]);
    expect(out[0].signature_hex).toBe(SIG_A_HEX);
    expect(out[1].signature_hex).toBe(golden.fixed_inputs.sig_b);
  });
});

// ── PSKT partialSigs (the REAL KasWare / OKX signPskt output shape) ──────────────────────────
// A real signPskt does NOT finalize the input into a signatureScript; the signature it produced
// lives in a per-input partialSigs map (or array) keyed by the SIGNER'S pubkey. These tests feed
// that realistic shape and assert (a) a 64-byte sig is extracted and (b) it is the entry for the
// EXPECTED signer x-only, plus the fail-closed cases where the expected signer's partial sig is
// absent. SIGNER_XONLY is a real BIP340 x-only key (derived from a throwaway secret) so the
// pubkey-match logic is exercised against a genuine 32-byte key, not a placeholder.
const SIGNER_XONLY = DEPLOYER_XONLY; // 32-byte x-only, 64 hex (OTHER_XONLY is a DIFFERENT signer); the shared fixture key

// One PSKT input the way KasWare signPskt returns it: a partialSigs MAP of pubkeyHex -> sigHex,
// and NO finalized signatureScript. `entries` is [pubkeyHex, sigHex][].
function psktInputWithPartialSigs(entries) {
  const partialSigs = {};
  for (const [pk, sig] of entries) partialSigs[pk] = sig;
  return { partialSigs }; // deliberately no signatureScript: signPskt did not finalize.
}

describe('extractWalletSignatures - PSKT partialSigs (real signPskt shape)', () => {
  it('extracts a 64-byte sig from a partialSigs MAP and matches the expected signer x-only', () => {
    // KasWare signPskt: input 0 carries partialSigs { <signerXonly>: <sig64hex> }, no sigScript.
    const pskt = JSON.stringify({
      inputs: [psktInputWithPartialSigs([[SIGNER_XONLY, SIG_A_HEX]])],
    });
    const out = extractWalletSignatures(pskt, [0], SIGNER_XONLY);
    // (a) a 64-byte BIP340 signature was extracted...
    expect(hexToBytes(out[0].signature_hex).length).toBe(64);
    // (b) ...and it is the partial sig recorded under the EXPECTED signer's key.
    expect(out).toEqual([{ index: 0, signature_hex: SIG_A_HEX }]);
  });

  it('selects the EXPECTED signer entry when the map carries several signers', () => {
    // Two signers signed; we must pick OUR key's entry, not the other one.
    const pskt = {
      inputs: [psktInputWithPartialSigs([
        [OTHER_XONLY, golden.fixed_inputs.sig_b],
        [SIGNER_XONLY, SIG_A_HEX],
      ])],
    };
    const out = extractWalletSignatures(pskt, [0], SIGNER_XONLY);
    expect(out[0].signature_hex).toBe(SIG_A_HEX); // OUR signer, not sig_b
  });

  it('matches a 33-byte compressed-pubkey map key against the 32-byte signer x-only', () => {
    // Some wallets key partialSigs by the full 33-byte compressed pubkey (02|03 || x). The
    // extractor normalizes both sides to the x-only, so the 32-byte signer_xonly still matches.
    const compressed = '02' + SIGNER_XONLY; // 33-byte compressed form of the same key
    const pskt = { inputs: [psktInputWithPartialSigs([[compressed, SIG_A_HEX]])] };
    const out = extractWalletSignatures(pskt, [0], SIGNER_XONLY);
    expect(out[0].signature_hex).toBe(SIG_A_HEX);
  });

  it('reads an ARRAY-shaped partialSigs [{ pubkey, signature }]', () => {
    // The other observed shape: an array of { pubkey, signature } records.
    const pskt = {
      inputs: [{ partialSigs: [
        { pubkey: OTHER_XONLY, signature: golden.fixed_inputs.sig_b },
        { pubKey: SIGNER_XONLY, sig: SIG_A_HEX }, // camelCase + short key variants too
      ] }],
    };
    const out = extractWalletSignatures(pskt, [0], SIGNER_XONLY);
    expect(out[0].signature_hex).toBe(SIG_A_HEX);
  });

  it('reads the snake_case partial_sigs container', () => {
    const pskt = { inputs: [{ partial_sigs: { [SIGNER_XONLY]: SIG_A_HEX } }] };
    expect(extractWalletSignatures(pskt, [0], SIGNER_XONLY)[0].signature_hex).toBe(SIG_A_HEX);
  });

  it('strips the trailing sighash byte of a 65-byte partial sig (normalizeSig64 applied)', () => {
    // A wallet that appends the sighash type byte gives a 65-byte value; it must normalize to 64.
    const sig65 = SIG_A_HEX + '01';
    const pskt = { inputs: [psktInputWithPartialSigs([[SIGNER_XONLY, sig65]])] };
    expect(extractWalletSignatures(pskt, [0], SIGNER_XONLY)[0].signature_hex).toBe(SIG_A_HEX);
  });

  it('FAILS CLOSED when the PSKT lacks the expected signer\'s partial sig (only another signer present)', () => {
    // The wallet signed for a DIFFERENT key (or never signed for ours). There is no finalized
    // sigScript either, so extraction must throw rather than return the wrong signer's signature.
    const pskt = JSON.stringify({
      inputs: [psktInputWithPartialSigs([[OTHER_XONLY, golden.fixed_inputs.sig_b]])],
    });
    expect(() => extractWalletSignatures(pskt, [0], SIGNER_XONLY)).toThrow(
      /did not produce a signature|recovery key/i,
    );
  });

  it('FAILS CLOSED on an empty partialSigs map (wallet returned the container but signed nothing)', () => {
    const pskt = { inputs: [{ partialSigs: {} }] };
    expect(() => extractWalletSignatures(pskt, [0], SIGNER_XONLY)).toThrow(
      /did not produce a signature|recovery key/i,
    );
  });

  it('does NOT guess when several signers are present but no expected signer is named (ambiguous -> fail closed)', () => {
    const pskt = { inputs: [psktInputWithPartialSigs([
      [OTHER_XONLY, golden.fixed_inputs.sig_b],
      [SIGNER_XONLY, SIG_A_HEX],
    ])] };
    // No expectedSignerXonly + multiple entries => ambiguous; must not silently pick one.
    expect(() => extractWalletSignatures(pskt, [0])).toThrow(/did not produce a signature|recovery key/i);
  });

  it('accepts a SOLE partial sig with no expected signer (deploy: one key signs every input)', () => {
    // A deploy signs all inputs with the SAME deployer key; a single-entry map is unambiguous.
    const pskt = { inputs: [psktInputWithPartialSigs([[SIGNER_XONLY, SIG_A_HEX]])] };
    expect(extractWalletSignatures(pskt, [0])[0].signature_hex).toBe(SIG_A_HEX);
  });

  it('still falls back to a finalized signatureScript when there is no partialSigs container', () => {
    // Regression guard: the synthetic finalized-input path (the original code) must keep working
    // even with an expected signer passed, so a wallet that DOES finalize is unaffected.
    const signed = signedTxWithInput0Script(bytesToHex(push65(SIG_A)));
    expect(extractWalletSignatures(signed, [0], SIGNER_XONLY)[0].signature_hex).toBe(SIG_A_HEX);
  });

  it('prefers the partialSigs entry over a stale/placeholder signatureScript on the same input', () => {
    // If both are present, the per-signer partial sig is authoritative (the real wallet output).
    const input = {
      partialSigs: { [SIGNER_XONLY]: SIG_A_HEX },
      signatureScript: bytesToHex(push65(hexToBytes(golden.fixed_inputs.sig_b))),
    };
    const out = extractWalletSignatures({ inputs: [input] }, [0], SIGNER_XONLY);
    expect(out[0].signature_hex).toBe(SIG_A_HEX); // partialSigs wins, not sig_b
  });
});

describe('network maps (mainnet-only)', () => {
  it('maps mainnet ids to wallet network strings and carries NO testnet entries', () => {
    expect(COVEX_TO_KASWARE_NETWORK['mainnet']).toBe('kaspa_mainnet');
    expect(COVEX_TO_KASWARE_NETWORK['mainnet-1']).toBe('kaspa_mainnet');
    expect(COVEX_TO_KASWARE_NETWORK['testnet-10']).toBeUndefined();
    expect(COVEX_TO_KASWARE_NETWORK['testnet-12']).toBeUndefined();
    expect(COVEX_TO_KASTLE_NETWORK['mainnet']).toBe('mainnet');
    expect(COVEX_TO_KASTLE_NETWORK['mainnet-1']).toBe('mainnet');
    expect(COVEX_TO_KASTLE_NETWORK['testnet-10']).toBeUndefined();
  });

  it('normalizeNetworkId folds mainnet-1 to mainnet', () => {
    expect(normalizeNetworkId('mainnet-1')).toBe('mainnet');
    expect(normalizeNetworkId('mainnet')).toBe('mainnet');
  });
});

// ── Redeem-path P1: verifyWalletSignedSpend is WIRED into the wallet sign path ────────────
// These run the REAL signWithKasware / signWithKastle end to end over the mocked wasm and a
// fake wallet provider: rebuild the tx from the plan, "sign" via the provider, extract the
// 64-byte signature, then PROVE the extracted signature is verified against the covenant
// signer key (prepare-spend signer_xonly) before the signatures are returned.
//
// The wallet's "signature" is now produced by really signing the really-recomputed digest with
// the fixture key, so the positive case is evidence and not configuration. The negative cases
// hand back a signature over a DIFFERENT digest, or by a DIFFERENT key, or garbage.
const SPEND_PLAN = Object.freeze(spendPlan());
const SIGN_OPTS = Object.freeze(spendOpts());

// The digest the backend-prepared spend actually commits: the plan's marker payload, the
// destination the USER chose. This is what an honest wallet signature is over.
const SPEND_SIGHASH = spendPlanSighashHex(SPEND_PLAN, {
  intendedDest: SPEND_DEST_ADDR,
  payloadHex: SPEND_PLAN.payload_hex,
});
// The digest a PRE-ACTIVATION wallet commits for the same transaction: the empty-payload rule.
const SPEND_SIGHASH_PRE_ACTIVATION = spendPlanSighashHex(SPEND_PLAN, {
  intendedDest: SPEND_DEST_ADDR,
  payloadHex: '',
});
const HONEST_SPEND_SIG = bytesToHex(schnorr.sign(SPEND_SIGHASH, DEPLOYER_PRIV));

// A KasWare-shaped provider whose signPskt returns the REAL PSKT partialSigs shape.
function fakeKasware(sigHex = HONEST_SPEND_SIG) {
  return {
    signPskt: vi.fn(async () => JSON.stringify({
      inputs: [{ partialSigs: { [SIGNER_XONLY]: sigHex } }],
    })),
  };
}

// A Kastle-shaped provider whose signTx returns a finalized-input tx JSON.
function fakeKastle(sigHex = HONEST_SPEND_SIG) {
  return {
    signTx: vi.fn(async () => ({ inputs: [{ signatureScript: bytesToHex(push65(hexToBytes(sigHex))) }] })),
  };
}

describe('the recomputed spend digest is the one the network will check', () => {
  it('the payload marker constant really is the bytes the backend commits', () => {
    // walletSigner carries the marker as a hex literal (import-time work breaks the page suites
    // that partially mock covenantRedeemer). This is the pin that keeps the literal honest.
    expect(SPEND_PLAN.payload_hex).toBe(bytesToHex(new TextEncoder().encode('covex-p2sh-spend')));
    expect(readFileSync(resolve(HERE, 'walletSigner.js'), 'utf8'))
      .toContain(`const SPEND_PAYLOAD_MARKER_HEX = '${SPEND_PLAN.payload_hex}'`);
  });

  it('is a 32-byte digest and the two payload rules give DIFFERENT digests', () => {
    expect(SPEND_SIGHASH).toMatch(/^[0-9a-f]{64}$/);
    // The whole point of carrying plan.payload_hex: the marker moves the digest. Verifying
    // against the empty-payload one would accept a signature the node rejects.
    expect(SPEND_SIGHASH).not.toBe(SPEND_SIGHASH_PRE_ACTIVATION);
  });

  it('POSITIVE: a signature by the covenant key over that digest really verifies', () => {
    expect(schnorr.verify(HONEST_SPEND_SIG, SPEND_SIGHASH, SIGNER_XONLY)).toBe(true);
  });
});

// An INDEPENDENT rebuild of the two-output cooperative-close digest, written from the
// consensus field layout rather than by calling the source's own helper, so the split path is
// graded against a second implementation instead of against itself.
function splitSpendDigest(split) {
  const a = outputScriptForAddress(split.destination_a);
  const b = outputScriptForAddress(split.destination_b);
  return calcTxSighashHex({
    version: 0,
    inputs: [{
      transactionId: SPEND_PLAN.input.transaction_id,
      index: SPEND_PLAN.input.index,
      amountSompi: SPEND_PLAN.input.amount_sompi,
      sequence: SPEND_PLAN.sequence,
      sigOpCount: SPEND_PLAN.sig_op_count,
      prevSpkVersion: 0,
      prevSpkHex: expectedP2shScriptHex(hexToBytes(SPEND_PLAN.redeem_hex)),
    }],
    outputs: [
      { valueSompi: split.amount_a_sompi, scriptVersion: a.version, scriptHex: a.scriptHex },
      { valueSompi: split.amount_b_sompi, scriptVersion: b.version, scriptHex: b.scriptHex },
    ],
    lockTime: SPEND_PLAN.lock_time,
    gas: 0,
    payloadHex: SPEND_PLAN.payload_hex,
    inputIndex: 0,
  });
}

describe('signWithKasware / signWithKastle: fail-closed verify wiring (redeem-path P1)', () => {
  it('KasWare: a signature over the rebuilt tx is accepted and returned', async () => {
    const provider = fakeKasware();
    const res = await signWithKasware(provider, SPEND_PLAN, SIGN_OPTS);
    expect(res.signatures).toEqual([{ index: 0, signature_hex: HONEST_SPEND_SIG }]);
  });

  it('NEGATIVE: a signature over a DIFFERENT OUTPUT VALUE is refused', async () => {
    // The wallet signed the same spend with one sompi more going out. Nothing about the
    // signature is malformed; it simply is not over this transaction.
    const otherValueDigest = spendPlanSighashHex(
      { ...SPEND_PLAN, output_amount_sompi: 99990001, fee_sompi: 9999 },
      { intendedDest: SPEND_DEST_ADDR, payloadHex: SPEND_PLAN.payload_hex },
    );
    expect(otherValueDigest).not.toBe(SPEND_SIGHASH);
    const sig = bytesToHex(schnorr.sign(otherValueDigest, DEPLOYER_PRIV));
    await expect(signWithKasware(fakeKasware(sig), SPEND_PLAN, SIGN_OPTS)).rejects.toThrow(
      /does not verify against the covenant spend/i,
    );
  });

  it('NEGATIVE: a signature over a TAMPERED RECIPIENT is refused', async () => {
    // Right amount, right fee, right payload: only the destination script differs.
    const tamperedDigest = spendPlanSighashHex(SPEND_PLAN, {
      intendedDest: addressFor(ALT_XONLY),
      payloadHex: SPEND_PLAN.payload_hex,
    });
    expect(tamperedDigest).not.toBe(SPEND_SIGHASH);
    const sig = bytesToHex(schnorr.sign(tamperedDigest, DEPLOYER_PRIV));
    await expect(signWithKasware(fakeKasware(sig), SPEND_PLAN, SIGN_OPTS)).rejects.toThrow(
      /does not verify against the covenant spend/i,
    );
  });

  it('NEGATIVE: a signature by a DIFFERENT KEY over the right digest is refused', async () => {
    const sig = bytesToHex(schnorr.sign(SPEND_SIGHASH, OTHER_PRIV));
    expect(schnorr.verify(sig, SPEND_SIGHASH, OTHER_XONLY)).toBe(true); // valid, wrong signer
    await expect(signWithKasware(fakeKasware(sig), SPEND_PLAN, SIGN_OPTS)).rejects.toThrow(
      /does not verify against the covenant spend/i,
    );
  });

  it('NEGATIVE: a GARBAGE signature of the right length is refused', async () => {
    const sig = 'ab'.repeat(64);
    await expect(signWithKasware(fakeKasware(sig), SPEND_PLAN, SIGN_OPTS)).rejects.toThrow(
      /does not verify against the covenant spend/i,
    );
  });

  it('NEGATIVE: a TRUNCATED signature is refused at the framing gate, not passed to the verifier', async () => {
    // 63 bytes: @noble THROWS on this rather than returning false, so it must never reach it.
    await expect(signWithKasware(fakeKasware('cd'.repeat(63)), SPEND_PLAN, SIGN_OPTS)).rejects.toThrow(
      /64-byte/i,
    );
  });

  it('NEGATIVE: a PRE-ACTIVATION payload-rule signature is refused, and named', async () => {
    // A wallet that still folds ZERO_HASH in for a non-empty native payload signs this digest.
    // It is a perfectly valid signature by the right key over the wrong message.
    const sig = bytesToHex(schnorr.sign(SPEND_SIGHASH_PRE_ACTIVATION, DEPLOYER_PRIV));
    expect(schnorr.verify(sig, SPEND_SIGHASH_PRE_ACTIVATION, SIGNER_XONLY)).toBe(true);
    expect(schnorr.verify(sig, SPEND_SIGHASH, SIGNER_XONLY)).toBe(false);
    await expect(signWithKasware(fakeKasware(sig), SPEND_PLAN, SIGN_OPTS)).rejects.toThrow(
      /older payload rule/i,
    );
  });

  // ── THE TRANSACTION HANDED OVER MUST BE THE TRANSACTION GRADED ─────────────────────────
  //
  // The refusal above only tells the truth because of this. Covex used to hand the wallet an
  // EMPTY-payload transaction (buildUnsignedSpend hardcoded it) and then grade the signature
  // against the digest of the backend's MARKER-payload transaction, which is what actually gets
  // broadcast. Native + empty payload commits ZERO_HASH under BOTH the old and the new rule, so
  // every wallet of every generation produced the empty-payload digest for that transaction:
  // every honest wallet spend was refused, and told, by name and with an action, that the WALLET
  // was out of date. It was not. A refusal on a trust surface must not invent a reason.
  it('hands the wallet the same marker-payload transaction that gets broadcast', async () => {
    const { tx } = await buildWalletSpendPayload(SPEND_PLAN, SIGN_OPTS);
    expect(bytesToHex(tx.payload)).toBe(SPEND_PAYLOAD_MARKER_HEX);
    expect(tx.payload.length).toBeGreaterThan(0);
  });

  it('REGRESSION: a wallet signing exactly what it was handed now PASSES', async () => {
    // The whole round trip with no cheating: take the transaction Covex hands over, compute the
    // digest of THAT transaction, sign it, and hand the signature back. Before the payload fix
    // this rejected with the false "your wallet is out of date" message.
    const { tx } = await buildWalletSpendPayload(SPEND_PLAN, SIGN_OPTS);
    const handedDigest = spendPlanSighashHex(SPEND_PLAN, {
      intendedDest: SPEND_DEST_ADDR,
      payloadHex: bytesToHex(tx.payload),
    });
    expect(handedDigest).toBe(SPEND_SIGHASH);
    const sig = bytesToHex(schnorr.sign(handedDigest, DEPLOYER_PRIV));
    const res = await signWithKasware(fakeKasware(sig), SPEND_PLAN, SIGN_OPTS);
    expect(res.signatures[0]).toEqual({ index: 0, signature_hex: sig });
  });

  it('KasWare FAILS CLOSED without signerXonly - BEFORE the wallet popup is even requested', async () => {
    const provider = fakeKasware();
    await expect(
      signWithKasware(provider, SPEND_PLAN, { intendedDest: SPEND_DEST_ADDR, networkId: 'mainnet' }),
    ).rejects.toThrow(/signerXonly/);
    expect(provider.signPskt).not.toHaveBeenCalled();
  });

  it('Kastle: same wiring (extract -> verify against signer_xonly -> return)', async () => {
    const provider = fakeKastle();
    const res = await signWithKastle(provider, SPEND_PLAN, { ...SIGN_OPTS, walletNetworkId: 'mainnet' });
    expect(res.signatures[0]).toEqual({ index: 0, signature_hex: HONEST_SPEND_SIG });
  });

  it('Kastle FAILS CLOSED on a signature that does not bind to the rebuilt tx', async () => {
    await expect(
      signWithKastle(fakeKastle('ab'.repeat(64)), SPEND_PLAN, { ...SIGN_OPTS, walletNetworkId: 'mainnet' }),
    ).rejects.toThrow(/does not verify against the covenant spend/i);
  });

  it('Kastle FAILS CLOSED without signerXonly - BEFORE the wallet popup is even requested', async () => {
    const provider = fakeKastle();
    await expect(
      signWithKastle(provider, SPEND_PLAN, { intendedDest: SPEND_DEST_ADDR, networkId: 'mainnet', walletNetworkId: 'mainnet' }),
    ).rejects.toThrow(/signerXonly/);
    expect(provider.signTx).not.toHaveBeenCalled();
  });

  it('defense in depth: verifyWalletSignedSpend itself fails closed on a missing signerXonly', async () => {
    await expect(
      verifyWalletSignedSpend(SPEND_PLAN, HONEST_SPEND_SIG, { intendedDest: SPEND_DEST_ADDR, networkId: 'mainnet' }),
    ).rejects.toThrow(/signerXonly/);
  });

  it('refuses a plan whose payload is not the known spend marker', async () => {
    const plan = { ...SPEND_PLAN, payload_hex: 'deadbeef' };
    await expect(verifyWalletSignedSpend(plan, HONEST_SPEND_SIG, SIGN_OPTS)).rejects.toThrow(
      /payload/i,
    );
  });

  it('REGRESSION: an ABSENT payload_hex is a refusal, not a fall-through to the empty digest', async () => {
    // This was the same defect arriving by omission instead of substitution. `if (payloadHex &&
    // payloadHex !== MARKER) throw` let an absent field through, and the digest then landed on
    // the EMPTY-payload rule while submit-signed broadcasts the marker transaction: a signature
    // over a transaction that is not the one going on the wire would have been accepted.
    const noPayload = { ...SPEND_PLAN };
    delete noPayload.payload_hex;
    await expect(verifyWalletSignedSpend(noPayload, HONEST_SPEND_SIG, SIGN_OPTS)).rejects.toThrow(
      /payload/i,
    );
    // And prove the omission really does move the message: the empty-payload digest differs from
    // the marker one, so "fall through to empty" was never harmless.
    const marker = spendPlanSighashHex(SPEND_PLAN, { intendedDest: SPEND_DEST_ADDR, payloadHex: SPEND_PAYLOAD_MARKER_HEX });
    const empty = spendPlanSighashHex(SPEND_PLAN, { intendedDest: SPEND_DEST_ADDR, payloadHex: '' });
    expect(marker).not.toBe(empty);
  });

  // THE FEE CEILING. `output == input - fee` is satisfied by ANY fee, so on its own it bounds
  // nothing: the signature over a 99.9%-fee plan is a real signature over a real transaction that
  // pays the user's own address, and anyone can broadcast it. The in-browser key path has capped
  // this since it was written; the wallet path is the same money.
  it('refuses a spend whose fee siphons the balance, matching the in-browser key path', async () => {
    const greedy = { ...SPEND_PLAN, fee_sompi: 99900000, output_amount_sompi: 100000 };
    await expect(verifyWalletSignedSpend(greedy, HONEST_SPEND_SIG, SIGN_OPTS)).rejects.toThrow(
      /99900000 sompi in fees, outside the \(0, \d+\] range/i,
    );
  });

  it('refuses a zero or negative fee too, and honours an explicit ceiling', async () => {
    await expect(
      verifyWalletSignedSpend({ ...SPEND_PLAN, fee_sompi: 0, output_amount_sompi: 100000000 }, HONEST_SPEND_SIG, SIGN_OPTS),
    ).rejects.toThrow(/outside the \(0, \d+\] range/i);
    // A caller that raises the ceiling gets the raised ceiling reported back, so the number in
    // the sentence is always the number actually applied.
    await expect(
      verifyWalletSignedSpend({ ...SPEND_PLAN, fee_sompi: 60000, output_amount_sompi: 99940000 }, HONEST_SPEND_SIG, { ...SIGN_OPTS, maxFee: 50000 }),
    ).rejects.toThrow(/outside the \(0, 50000\] range/i);
  });

  it('refuses a plan that pays a destination other than the one the user entered', async () => {
    const swapped = { ...SPEND_PLAN, destination_addr: addressFor(ALT_XONLY) };
    await expect(verifyWalletSignedSpend(swapped, HONEST_SPEND_SIG, SIGN_OPTS)).rejects.toThrow(
      /different destination than the one you entered/i,
    );
  });

  it('a cooperative-close SPLIT is verified against the TWO-output digest, not the one-output one', async () => {
    // prepare-spend returns the split block beside the plan. Both halves and both destinations
    // are derivable, so the digest is rebuilt properly instead of refused.
    const split = {
      destination_a: SPEND_DEST_ADDR,
      amount_a_sompi: 49995000,
      destination_b: addressFor(ALT_XONLY),
      amount_b_sompi: 49995000,
    };
    const optsWithSplit = { ...SIGN_OPTS, split };
    // A signature over the ONE-output digest must NOT pass a split payout.
    await expect(verifyWalletSignedSpend(SPEND_PLAN, HONEST_SPEND_SIG, optsWithSplit)).rejects.toThrow(
      /does not verify against the covenant spend/i,
    );
    // ...and a signature over the independently rebuilt TWO-output digest does pass.
    const okSig = bytesToHex(schnorr.sign(splitSpendDigest(split), DEPLOYER_PRIV));
    await expect(verifyWalletSignedSpend(SPEND_PLAN, okSig, optsWithSplit)).resolves.toBe(true);
  });

  // THE ONE THING THAT MAKES THE SINGLE-OUTPUT PATH SAFE, RESTORED TO THE SPLIT PATH. On a normal
  // spend the payout script is derived from the destination the USER typed and the server's echo
  // is never hashed. The split path took BOTH destinations from the server and never looked at
  // intendedDest at all, so a split could pay two addresses of the server's choosing and verify
  // cleanly. Unreachable today (no caller asks for a split, so the backend never emits one), which
  // makes it a loaded gun rather than a live hole: the moment someone threads a split through, the
  // destination check has to already be here.
  it('refuses a split that does not pay the destination the user entered', async () => {
    const hijacked = {
      destination_a: addressFor(ALT_XONLY), // not the user's
      amount_a_sompi: 49995000,
      destination_b: addressFor(OTHER_XONLY),
      amount_b_sompi: 49995000,
    };
    const sig = bytesToHex(schnorr.sign(splitSpendDigest(hijacked), DEPLOYER_PRIV));
    // The signature is a REAL signature over that exact two-output transaction, so only the
    // destination check can refuse it.
    await expect(
      verifyWalletSignedSpend(SPEND_PLAN, sig, { ...SIGN_OPTS, split: hijacked }),
    ).rejects.toThrow(/does not pay the destination you chose/i);
  });

  it('refuses a split whose two halves do not add up to the amount less the fee', async () => {
    const split = {
      destination_a: SPEND_DEST_ADDR,
      amount_a_sompi: 49995000,
      destination_b: addressFor(ALT_XONLY),
      amount_b_sompi: 49995001,
    };
    await expect(
      verifyWalletSignedSpend(SPEND_PLAN, HONEST_SPEND_SIG, { ...SIGN_OPTS, split }),
    ).rejects.toThrow(/do not add up/i);
  });
});

// ── DEPLOY: the bug this whole change exists for ─────────────────────────────────────────
// Before 2026-08-15 every one of these paths ended in
//   "cannot verify the wallet deploy signature in this build (verifyInputSignature
//    unavailable); use the in-browser key path"
// because the wasm export the code called does not exist. Verification is real now, so the
// positive case completes and each negative case refuses for a stated reason.
const DEPLOY_PLAN = deployPlan();
const DEPLOY_OPTS = deployOpts(DEPLOY_PLAN);
const DEPLOY_SIGHASHES = deployPlanSighashes(DEPLOY_PLAN, DEPLOY_OPTS);
const DEPLOY_SIGS = signDigests(DEPLOY_SIGHASHES);

function fakeDeployWallet(signatures = DEPLOY_SIGS) {
  return {
    signPskt: vi.fn(async () => JSON.stringify({
      inputs: signatures.map((s) => ({ signatureScript: `41${s.signature_hex}01` })),
    })),
  };
}

describe('deployPlanSighashes: the local rebuild that makes the bind possible', () => {
  it('produces one digest per funding input, and they DIFFER (same outputs, other outpoint)', () => {
    expect(DEPLOY_SIGHASHES).toHaveLength(2);
    for (const h of DEPLOY_SIGHASHES) expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(DEPLOY_SIGHASHES[0]).not.toBe(DEPLOY_SIGHASHES[1]);
  });

  it('input ORDER is committed: swapping the two inputs moves BOTH digests', () => {
    const swapped = deployPlan({ inputs: [DEPLOY_PLAN.inputs[1], DEPLOY_PLAN.inputs[0]] });
    const other = deployPlanSighashes(swapped, deployOpts(swapped));
    expect(other[0]).not.toBe(DEPLOY_SIGHASHES[0]);
    expect(other[1]).not.toBe(DEPLOY_SIGHASHES[1]);
  });

  it('txid BYTE ORDER is committed: reversing one txid moves the digests', () => {
    // Every sighash fixture in this repo before now used a palindromic txid, so no test could
    // tell a reversed txid from a correct one. These txids are not palindromes.
    const rev = DEPLOY_PLAN.inputs[0].transaction_id.match(/.{2}/g).reverse().join('');
    expect(rev).not.toBe(DEPLOY_PLAN.inputs[0].transaction_id);
    const p = deployPlan();
    p.inputs[0] = { ...p.inputs[0], transaction_id: rev };
    expect(deployPlanSighashes(p, deployOpts(p))[0]).not.toBe(DEPLOY_SIGHASHES[0]);
  });

  it('refuses a plan whose payload does not carry the covenant being deployed', () => {
    const p = deployPlan({ payload_hex: `aa20${'11'.repeat(32)}${REDEEM_HEX}` });
    expect(() => deployPlanSighashes(p, deployOpts(p))).toThrow(/payload does not carry the covenant/i);
  });

  it('refuses a funding input that is not one of the deployer own coins', () => {
    const p = deployPlan();
    p.inputs[1] = { ...p.inputs[1], prev_script_public_key_hex: `000020${OTHER_XONLY}ac` };
    expect(() => deployPlanSighashes(p, deployOpts(p))).toThrow(/does not spend one of your own/i);
  });

  it('refuses change that does not return to the deployer', () => {
    const p = deployPlan();
    p.outputs[1] = { ...p.outputs[1], script_public_key_hex: `000020${OTHER_XONLY}ac` };
    expect(() => deployPlanSighashes(p, deployOpts(p))).toThrow(/change output does not return/i);
  });

  it('refuses a funding key that does not belong to the connected address', () => {
    const p = deployPlan();
    expect(() => deployPlanSighashes(p, { ...deployOpts(p), deployerAddress: addressFor(OTHER_XONLY) }))
      .toThrow(/does not belong to the connected address/i);
  });

  it('refuses a lock that is not the amount the UI showed', () => {
    const p = deployPlan();
    expect(() => deployPlanSighashes(p, { ...deployOpts(p), stakeSompi: 400000000 }))
      .toThrow(/not the 400000000 you asked to lock/i);
  });

  it('refuses a duplicate funding outpoint', () => {
    const p = deployPlan();
    p.inputs[1] = { ...p.inputs[1], transaction_id: p.inputs[0].transaction_id, index: 0 };
    expect(() => deployPlanSighashes(p, deployOpts(p))).toThrow(/same coin twice/i);
  });

  it('refuses an abusive implied fee', () => {
    const p = deployPlan();
    p.outputs[1] = { ...p.outputs[1], value_sompi: 1 };
    expect(() => deployPlanSighashes(p, deployOpts(p))).toThrow(/in fees, above the/i);
  });
});

describe('signDeployWithWallet (the path that could never complete before)', () => {
  it('POSITIVE: a wallet that signs the rebuilt funding tx completes and returns every signature', async () => {
    const provider = fakeDeployWallet();
    const res = await signDeployWithWallet(provider, { deploy_plan: DEPLOY_PLAN, signer_xonly: DEPLOYER_XONLY }, {
      networkId: 'mainnet',
      intendedRedeemHex: REDEEM_HEX,
      deployerAddress: DEPLOYER_ADDR,
      stakeSompi: DEPLOY_PLAN.outputs[0].value_sompi,
    });
    expect(res.signatures).toEqual(DEPLOY_SIGS);
    expect(provider.signPskt).toHaveBeenCalledTimes(1);
  });

  it('NEGATIVE: a signature by a DIFFERENT KEY is refused', async () => {
    const wrong = signDigests(DEPLOY_SIGHASHES, OTHER_PRIV);
    await expect(
      signDeployWithWallet(fakeDeployWallet(wrong), { deploy_plan: DEPLOY_PLAN, signer_xonly: DEPLOYER_XONLY }, {
        networkId: 'mainnet', intendedRedeemHex: REDEEM_HEX, deployerAddress: DEPLOYER_ADDR,
        stakeSompi: DEPLOY_PLAN.outputs[0].value_sompi,
      }),
    ).rejects.toThrow(/does not verify against the funding tx/i);
  });

  it('NEGATIVE: signatures over a plan with a DIFFERENT CHANGE VALUE are refused', async () => {
    // One sompi diverted from change. The covenant output and its script are untouched, so the
    // pure output check cannot be what catches this: only the recomputed digest can.
    const tampered = deployPlan();
    tampered.outputs[1] = { ...tampered.outputs[1], value_sompi: 149990001 };
    const tamperedDigests = deployPlanSighashes(tampered, deployOpts(tampered));
    expect(tamperedDigests[0]).not.toBe(DEPLOY_SIGHASHES[0]);
    expect(tamperedDigests[1]).not.toBe(DEPLOY_SIGHASHES[1]);
    await expect(
      signDeployWithWallet(fakeDeployWallet(signDigests(tamperedDigests)), { deploy_plan: DEPLOY_PLAN, signer_xonly: DEPLOYER_XONLY }, {
        networkId: 'mainnet', intendedRedeemHex: REDEEM_HEX, deployerAddress: DEPLOYER_ADDR,
        stakeSompi: DEPLOY_PLAN.outputs[0].value_sompi,
      }),
    ).rejects.toThrow(/does not verify against the funding tx/i);
  });

  it('NEGATIVE: a wallet that signs only SOME inputs is refused', async () => {
    await expect(
      signDeployWithWallet(fakeDeployWallet([DEPLOY_SIGS[0]]), { deploy_plan: DEPLOY_PLAN, signer_xonly: DEPLOYER_XONLY }, {
        networkId: 'mainnet', intendedRedeemHex: REDEEM_HEX, deployerAddress: DEPLOYER_ADDR,
        stakeSompi: DEPLOY_PLAN.outputs[0].value_sompi,
      }),
    ).rejects.toThrow(/missing input 1|1 of 2 funding inputs/i);
  });

  it('refuses a plan it could not verify BEFORE opening the wallet popup', async () => {
    const redirected = deployPlan();
    redirected.outputs[1] = { ...redirected.outputs[1], script_public_key_hex: `000020${OTHER_XONLY}ac` };
    const provider = fakeDeployWallet();
    await expect(
      signDeployWithWallet(provider, { deploy_plan: redirected, signer_xonly: DEPLOYER_XONLY }, {
        networkId: 'mainnet', intendedRedeemHex: REDEEM_HEX, deployerAddress: DEPLOYER_ADDR,
        stakeSompi: DEPLOY_PLAN.outputs[0].value_sompi,
      }),
    ).rejects.toThrow(/change output does not return/i);
    expect(provider.signPskt).not.toHaveBeenCalled();
  });

  it('throws an honest reason when prepare-deploy returned no deploy_plan', async () => {
    // No deploy_plan (e.g. an old backend): must fail closed, never return a partial signature.
    await expect(signDeployWithWallet({}, { signer_xonly: DEPLOYER_XONLY }, {})).rejects.toThrow(
      /deploy_plan|wallet-signable funding transaction/i,
    );
  });

  it('throws when a deploy_plan is present but the wallet exposes no signPskt/signTx', async () => {
    await expect(
      signDeployWithWallet({}, { signer_xonly: DEPLOYER_XONLY, deploy_plan: singleInputDeployPlan() }, {}),
    ).rejects.toThrow(/does not expose signPskt or signTx/i);
  });
});

// ── verifyDeployBeforeSubmit: the fail-open at the old line 735 ──────────────────────────
// `if (!signerXonly || !Array.isArray(signatures) || signatures.length === 0) return true;`
// returned TRUE, meaning VERIFIED, from the function whose entire job is the cryptographic
// bind, whenever the signer key was absent. These pin that each of those states is a refusal.
describe('verifyDeployBeforeSubmit: the fail-open is closed', () => {
  it('POSITIVE: honest signatures over the locally rebuilt tx are accepted', async () => {
    await expect(
      verifyDeployBeforeSubmit(DEPLOY_PLAN, DEPLOY_SIGS, {
        ...DEPLOY_OPTS,
        serverSighashes: serverSighashes(DEPLOY_SIGHASHES),
      }),
    ).resolves.toBe(true);
  });

  it('REGRESSION: signatures present with NO signer key is a refusal (was: return true)', async () => {
    await expect(
      verifyDeployBeforeSubmit(DEPLOY_PLAN, DEPLOY_SIGS, { ...DEPLOY_OPTS, signerXonly: undefined }),
    ).rejects.toThrow(/no signer key|reconnect the wallet/i);
  });

  it('REGRESSION: an EMPTY signature list is a refusal (was: return true)', async () => {
    await expect(verifyDeployBeforeSubmit(DEPLOY_PLAN, [], DEPLOY_OPTS)).rejects.toThrow(
      /no signatures to check/i,
    );
  });

  it('REGRESSION: a non-array signature value is a refusal (was: return true)', async () => {
    await expect(verifyDeployBeforeSubmit(DEPLOY_PLAN, undefined, DEPLOY_OPTS)).rejects.toThrow(
      /no signatures to check/i,
    );
  });

  it('COVERAGE: one signature for a two-input funding tx is a refusal', async () => {
    await expect(verifyDeployBeforeSubmit(DEPLOY_PLAN, [DEPLOY_SIGS[0]], DEPLOY_OPTS)).rejects.toThrow(
      /1 of 2 funding inputs/i,
    );
  });

  it('COVERAGE: a signature claiming an input that does not exist is a refusal', async () => {
    await expect(
      verifyDeployBeforeSubmit(DEPLOY_PLAN, [DEPLOY_SIGS[0], { index: 5, signature_hex: DEPLOY_SIGS[1].signature_hex }], DEPLOY_OPTS),
    ).rejects.toThrow(/outside the 2 inputs/i);
  });

  it('COVERAGE: two signatures claiming the same input is a refusal', async () => {
    await expect(
      verifyDeployBeforeSubmit(DEPLOY_PLAN, [DEPLOY_SIGS[0], { ...DEPLOY_SIGS[1], index: 0 }], DEPLOY_OPTS),
    ).rejects.toThrow(/two signatures claim funding input 0/i);
  });

  it('NEGATIVE: a signature over a tampered CHANGE VALUE is refused by the crypto, not by shape', async () => {
    const tampered = deployPlan();
    tampered.outputs[1] = { ...tampered.outputs[1], value_sompi: 149990001 };
    const tamperedDigests = deployPlanSighashes(tampered, deployOpts(tampered));
    // The pure output check in (1) still PASSES on this plan: both scripts are recognized and
    // the covenant value is untouched. Only the recomputed digest catches it.
    for (let i = 0; i < 2; i++) {
      expect(schnorr.verify(DEPLOY_SIGS[i].signature_hex, tamperedDigests[i], DEPLOYER_XONLY)).toBe(false);
    }
    await expect(
      verifyDeployBeforeSubmit(tampered, DEPLOY_SIGS, deployOpts(tampered)),
    ).rejects.toThrow(/does not verify against the funding tx/i);
  });

  // ── THE COVENANT-LOCK SUBSTITUTION. This is the one that lost the whole stake. ──────────
  //
  // Every derivation in the rebuild was honest EXCEPT its root: the covenant lock, the funding
  // payload and every per-input digest were derived from `deploy_plan.redeem_hex` and then
  // compared back to values the same response supplied. So a response that answered a
  // `{ kind: 'singlesig' }` request with a redeem over the ATTACKER'S key was self-consistent at
  // every step, the user's own wallet signed the funding transaction, and the stake landed in a
  // covenant only the attacker could open. The user never sees the script: BuildDeploy renders
  // the redeem and the P2SH address only AFTER the broadcast.
  //
  // The fix is a lock the browser compiled itself, and these prove it is load-bearing.
  describe('the covenant lock must be one this browser built', () => {
    // The lying plan: BOTH the lock script and the redeem swapped, payload rebuilt to match, the
    // stake exactly what was asked for, change home, every input the user's own.
    function lyingPlan() {
      const altSpk = `0000${expectedP2shScriptHex(hexToBytes(ALT_REDEEM_HEX))}`;
      const lying = deployPlan({ redeem_hex: ALT_REDEEM_HEX });
      lying.outputs[0] = { ...lying.outputs[0], script_public_key_hex: altSpk };
      lying.payload_hex = bytesToHex(deployPayload(hexToBytes(ALT_REDEEM_HEX)));
      expect(altSpk).not.toBe(COVENANT_SPK_HEX);
      return lying;
    }

    it('REGRESSION: a self-consistent substituted lock is refused, even with matching sighashes', async () => {
      const lying = lyingPlan();
      // A self-consistent server advertises the digests of its OWN plan, so check (c) agrees with
      // it and cannot be what catches this. Prove that first, then prove the refusal happens.
      const lyingDigests = deployPlanSighashes(lying, deployOpts(lying, { intendedRedeemHex: ALT_REDEEM_HEX }));
      expect(lyingDigests[0]).not.toBe(DEPLOY_SIGHASHES[0]);
      await expect(
        verifyDeployBeforeSubmit(lying, signDigests(lyingDigests), {
          ...deployOpts(lying), // intendedRedeemHex is the lock the USER built: the honest one
          serverSighashes: serverSighashes(lyingDigests), // the lie, told consistently
        }),
      ).rejects.toThrow(/different covenant than the one you built/i);
    });

    it('the rebuild itself refuses it, so no digest is ever computed over a foreign lock', () => {
      expect(() => deployPlanSighashes(lyingPlan(), deployOpts(deployPlan())))
        .toThrow(/different covenant than the one you built/i);
    });

    it('the WALLET path refuses it before the popup ever opens', async () => {
      const provider = fakeDeployWallet();
      await expect(
        signDeployWithWallet(provider, { deploy_plan: lyingPlan(), signer_xonly: DEPLOYER_XONLY }, {
          networkId: 'mainnet', intendedRedeemHex: REDEEM_HEX, deployerAddress: DEPLOYER_ADDR,
          stakeSompi: DEPLOY_PLAN.outputs[0].value_sompi,
        }),
      ).rejects.toThrow(/different covenant than the one you built/i);
      expect(provider.signPskt).not.toHaveBeenCalled();
    });

    it('REGRESSION: no locally built lock at all is a refusal, never a default to the plan\'s own', async () => {
      await expect(
        verifyDeployBeforeSubmit(DEPLOY_PLAN, DEPLOY_SIGS, { ...DEPLOY_OPTS, intendedRedeemHex: undefined }),
      ).rejects.toThrow(/no locally built covenant/i);
      expect(() => deployPlanSighashes(DEPLOY_PLAN, { ...DEPLOY_OPTS, intendedRedeemHex: undefined }))
        .toThrow(/no locally built covenant/i);
    });

    it('the honest lock still passes, so this is a bind and not a blanket refusal', async () => {
      await expect(verifyDeployBeforeSubmit(DEPLOY_PLAN, DEPLOY_SIGS, DEPLOY_OPTS)).resolves.toBe(true);
    });
  });

  // ── THE AMOUNT AND THE ADDRESS. Both checks existed; neither was reachable. ─────────────
  // They were optional opts that no caller passed, so on every real wallet deploy the only bound
  // on the lock was "positive, with an implied fee under the ceiling" - which a plan that selects
  // every UTXO the address holds and locks the lot satisfies.
  describe('the amount and the funding address must be the user\'s own', () => {
    it('REGRESSION: no intended amount is a refusal, not an unchecked lock', async () => {
      await expect(
        verifyDeployBeforeSubmit(DEPLOY_PLAN, DEPLOY_SIGS, { ...DEPLOY_OPTS, stakeSompi: undefined }),
      ).rejects.toThrow(/no intended amount/i);
      expect(() => deployPlanSighashes(DEPLOY_PLAN, { ...DEPLOY_OPTS, stakeSompi: undefined }))
        .toThrow(/no intended amount/i);
    });

    it('REGRESSION: no connected address is a refusal, not an unchecked funding key', () => {
      expect(() => deployPlanSighashes(DEPLOY_PLAN, { ...DEPLOY_OPTS, deployerAddress: undefined }))
        .toThrow(/no connected funding address/i);
    });

    it('locking the whole balance instead of the amount asked for is refused', () => {
      // The shape an unchecked amount permits: one output, no change, every input swept in.
      const greedy = deployPlan();
      greedy.outputs = [{ value_sompi: 649990000, script_public_key_hex: COVENANT_SPK_HEX, script_public_key_version: 0 }];
      expect(() => deployPlanSighashes(greedy, deployOpts(DEPLOY_PLAN)))
        .toThrow(/is 649990000 sompi, not the 500000000 you asked to lock/i);
    });

    it('the WALLET path refuses all three absences before the popup opens', async () => {
      const base = { deploy_plan: DEPLOY_PLAN, signer_xonly: DEPLOYER_XONLY };
      const full = {
        networkId: 'mainnet', intendedRedeemHex: REDEEM_HEX, deployerAddress: DEPLOYER_ADDR,
        stakeSompi: DEPLOY_PLAN.outputs[0].value_sompi,
      };
      for (const [missing, pattern] of [
        ['intendedRedeemHex', /no locally built covenant/i],
        ['deployerAddress', /no connected funding address/i],
        ['stakeSompi', /no intended amount/i],
      ]) {
        const provider = fakeDeployWallet();
        await expect(
          signDeployWithWallet(provider, base, { ...full, [missing]: undefined }),
        ).rejects.toThrow(pattern);
        expect(provider.signPskt).not.toHaveBeenCalled();
      }
    });
  });

  it('(c) a prepare step that advertises a digest it did not store is refused', async () => {
    const lied = serverSighashes(DEPLOY_SIGHASHES).map((e, i) => (i === 1 ? { ...e, sighash: 'ab'.repeat(32) } : e));
    await expect(
      verifyDeployBeforeSubmit(DEPLOY_PLAN, DEPLOY_SIGS, { ...DEPLOY_OPTS, serverSighashes: lied }),
    ).rejects.toThrow(/different transaction than the one it described \(funding input 1\)/i);
  });

  it('KEEPS the pure output check: an output paying a third party is still refused', async () => {
    const redirected = deployPlan();
    redirected.outputs[1] = { ...redirected.outputs[1], script_public_key_hex: `000020${OTHER_XONLY}ac` };
    await expect(verifyDeployBeforeSubmit(redirected, DEPLOY_SIGS, DEPLOY_OPTS)).rejects.toThrow(
      /pays neither the covenant P2SH nor your own change address/i,
    );
  });

  it('KEEPS the stake-amount check', async () => {
    await expect(
      verifyDeployBeforeSubmit(DEPLOY_PLAN, DEPLOY_SIGS, { ...DEPLOY_OPTS, stakeSompi: 123 }),
    ).rejects.toThrow(/the covenant lock is 500000000 sompi, not your 123/i);
  });

  it('KEEPS the "no verifiable deploy_plan" refusal', async () => {
    await expect(verifyDeployBeforeSubmit(null, DEPLOY_SIGS, DEPLOY_OPTS)).rejects.toThrow(
      /did not return a verifiable deploy_plan/i,
    );
  });

  it('no error message tells the user to go find a different build', async () => {
    // The old refusal was "Use a build with signature verification", which named something the
    // user cannot do anything about. Every refusal on this path now names an action.
    const cases = [
      [DEPLOY_PLAN, DEPLOY_SIGS, { ...DEPLOY_OPTS, signerXonly: undefined }],
      [DEPLOY_PLAN, [], DEPLOY_OPTS],
      [DEPLOY_PLAN, [DEPLOY_SIGS[0]], DEPLOY_OPTS],
    ];
    for (const [plan, sigs, opts] of cases) {
      const err = await verifyDeployBeforeSubmit(plan, sigs, opts).then(() => null, (e) => e);
      expect(err).toBeTruthy();
      expect(err.message).not.toMatch(/build with signature verification|verifyInputSignature|in this build/i);
    }
  });
});
