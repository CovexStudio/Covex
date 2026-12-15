// walletSignerFixtures.js - shared, REAL fixtures for the wallet money-path suites.
//
// NOT a test file (no .test. in the name, so vitest does not collect it). It exists because
// the wallet suites used to run on placeholder data: a signature that was 64 bytes of 0x11, an
// address that was not a decodable address, and a vi.mock that injected a FAKE
// verifyInputSignature returning a boolean the test chose. Nothing about the actual
// cryptography was exercised, which is exactly why the suite stayed green while the shipped
// build could not verify a single signature (the installed @onekeyfe/kaspa-wasm exports no
// verifyInputSignature at all).
//
// Everything here is real: a real secp256k1 key, a real Kaspa mainnet address encoding that
// key, a real covenant redeem script over that key, and plans whose amounts balance. Tests
// then produce real BIP340 signatures over the real recomputed digests, so a passing test is
// evidence the verification works rather than evidence a mock was configured.

import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes, expectedP2shScriptHex, deployPayload } from '../covenantRedeemer.js';

// ── Kaspa cashaddr encoder ───────────────────────────────────────────────────
// The SAME encoder that is anchored byte-for-byte to kaspa-wasm ground-truth vectors in
// src/lib/multiparty/__tests__/kaspaAddress.test.js ("test-local encoder is anchored to the
// kaspa-wasm ground truth"). Copied rather than exported from there so this helper does not
// depend on a test file; the decoder in lib/multiparty/kaspaAddress.js is the round-trip
// check, and addressFor() below is only ever fed back into it.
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
  let buff = 0;
  let bits = 0;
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
export function encodeKaspaAddress(prefix, version, payloadBytes) {
  const data5 = conv8to5([version, ...payloadBytes]);
  const prefix5 = [...prefix].map((ch) => ch.charCodeAt(0) & 0x1f);
  const check = polymod([...prefix5, 0, ...data5, 0, 0, 0, 0, 0, 0, 0, 0]);
  const check5 = [];
  for (let i = 7n; i >= 0n; i--) check5.push(Number((check >> (5n * i)) & 0x1fn));
  return `${prefix}:${[...data5, ...check5].map((v) => CHARSET[v]).join('')}`;
}

/** The mainnet PubKey-version address that encodes a given x-only key. */
export function addressFor(xonlyHexStr) {
  return encodeKaspaAddress('kaspa', 0, hexToBytes(xonlyHexStr));
}

// ── The keys ─────────────────────────────────────────────────────────────────
export const DEPLOYER_PRIV = '11'.repeat(32);
export const DEPLOYER_XONLY = bytesToHex(schnorr.getPublicKey(DEPLOYER_PRIV));
export const DEPLOYER_ADDR = addressFor(DEPLOYER_XONLY);

// A DIFFERENT key, for the "signature from the wrong key" vectors.
export const OTHER_PRIV = '22'.repeat(31) + '09';
export const OTHER_XONLY = bytesToHex(schnorr.getPublicKey(OTHER_PRIV));

// A third key, used as an alternative covenant lock for the self-consistent-lie vector.
export const ALT_PRIV = '33'.repeat(31) + '05';
export const ALT_XONLY = bytesToHex(schnorr.getPublicKey(ALT_PRIV));

// ── The covenant ─────────────────────────────────────────────────────────────
// A singlesig redeem over the deployer's own key: <32-byte xonly> OpCheckSig.
export const REDEEM_HEX = `20${DEPLOYER_XONLY}ac`;
export const ALT_REDEEM_HEX = `20${ALT_XONLY}ac`;
export const DEPLOYER_SCRIPT_HEX = `20${DEPLOYER_XONLY}ac`;
export const DEPLOYER_SPK_HEX = `0000${DEPLOYER_SCRIPT_HEX}`;
export const COVENANT_SPK_HEX = `0000${expectedP2shScriptHex(hexToBytes(REDEEM_HEX))}`;

// ── The deploy funding transaction ───────────────────────────────────────────
// Two inputs with NON-PALINDROMIC, mutually distinct txids and different outpoint indices.
// That is deliberate: every sighash fixture in the repo before this used a repeated byte
// ('11' x 32, '77' x 32), so no test could tell a correctly ordered txid from a reversed one,
// nor a correctly ordered input list from a swapped one. These do.
export const INPUT_0_TXID = '0123456789abcdef1122334455667788990011223344556677889900aabbccdd';
export const INPUT_1_TXID = 'fedcba9876543210aabbccddeeff00112233445566778899aabbccddeeff0011';
export const STAKE_SOMPI = 500000000;
export const CHANGE_SOMPI = 149990000; // inputs 650000000 - stake 500000000 - fee 10000

/**
 * A well-formed deploy_plan in the EXACT shape prepare_deploy_handler emits.
 * @param {object} overrides - deep-ish overrides merged at the top level
 */
export function deployPlan(overrides = {}) {
  return {
    version: 0,
    lock_time: 0,
    gas: 0,
    subnetwork_id: '00'.repeat(20),
    payload_hex: bytesToHex(deployPayload(hexToBytes(REDEEM_HEX))),
    inputs: [
      {
        transaction_id: INPUT_0_TXID,
        index: 0,
        amount_sompi: 400000000,
        prev_script_public_key_hex: DEPLOYER_SPK_HEX,
        sig_op_count: 1,
      },
      {
        transaction_id: INPUT_1_TXID,
        index: 7,
        amount_sompi: 250000000,
        prev_script_public_key_hex: DEPLOYER_SPK_HEX,
        sig_op_count: 1,
      },
    ],
    outputs: [
      { value_sompi: STAKE_SOMPI, script_public_key_hex: COVENANT_SPK_HEX, script_public_key_version: 0 },
      { value_sompi: CHANGE_SOMPI, script_public_key_hex: DEPLOYER_SPK_HEX, script_public_key_version: 0 },
    ],
    redeem_hex: REDEEM_HEX,
    stake_sompi: STAKE_SOMPI,
    fee_sompi: 10000,
    ...overrides,
  };
}

/** A single-input variant, for the cases where two inputs only add noise. */
export function singleInputDeployPlan(overrides = {}) {
  const p = deployPlan();
  p.inputs = [p.inputs[0]];
  // inputs 400000000 - stake 500000000 would be underfunded, so shrink the lock instead.
  p.outputs = [
    { value_sompi: 300000000, script_public_key_hex: COVENANT_SPK_HEX, script_public_key_version: 0 },
    { value_sompi: 99990000, script_public_key_hex: DEPLOYER_SPK_HEX, script_public_key_version: 0 },
  ];
  p.stake_sompi = 300000000;
  return { ...p, ...overrides };
}

/**
 * The verification opts a deploy caller supplies alongside a plan. All four are REQUIRED by the
 * verifier: `intendedRedeemHex` is the lock the caller compiled on its own device, and without it
 * the whole rebuild would be rooted in the plan's own redeem_hex and would therefore be checking
 * the plan against itself.
 */
export function deployOpts(plan, overrides = {}) {
  return {
    signerXonly: DEPLOYER_XONLY,
    intendedRedeemHex: REDEEM_HEX,
    deployerAddress: DEPLOYER_ADDR,
    stakeSompi: plan.outputs[0].value_sompi,
    ...overrides,
  };
}

/** Real BIP340 signatures over the given digests, one per input, in the submit shape. */
export function signDigests(digests, priv = DEPLOYER_PRIV) {
  return digests.map((sighash, index) => ({
    index,
    signature_hex: bytesToHex(schnorr.sign(sighash, priv)),
  }));
}

/** The `inputs[]` block prepare-deploy returns beside deploy_plan, for the (c) comparison. */
export function serverSighashes(digests) {
  return digests.map((sighash, index) => ({ index, sighash }));
}

// ── The covenant spend ───────────────────────────────────────────────────────
export const SPEND_DEST_ADDR = addressFor(OTHER_XONLY);
// hex("covex-p2sh-spend"), the payload prepare_spend_handler commits and broadcasts.
export const SPEND_PAYLOAD_MARKER_HEX = bytesToHex(new TextEncoder().encode('covex-p2sh-spend'));

/**
 * A spend_plan in the shape prepare-spend returns. `payload_hex` defaults to the backend
 * marker, because a backend-prepared spend is the shape the wallet path actually meets.
 */
export function spendPlan(overrides = {}) {
  return {
    input: { transaction_id: INPUT_0_TXID, index: 0, amount_sompi: 100000000 },
    redeem_hex: REDEEM_HEX,
    destination_addr: SPEND_DEST_ADDR,
    output_amount_sompi: 99990000,
    fee_sompi: 10000,
    version: 0,
    payload_hex: SPEND_PAYLOAD_MARKER_HEX,
    lock_time: 0,
    sequence: 0,
    sig_op_count: 1,
    kind_base: 'singlesig',
    total: null,
    branch: null,
    ...overrides,
  };
}

export function spendOpts(overrides = {}) {
  return {
    intendedDest: SPEND_DEST_ADDR,
    networkId: 'mainnet',
    signerXonly: DEPLOYER_XONLY,
    ...overrides,
  };
}
