// signingRequest.js - the I8 portable signing-request container (multi-party plan
// I8: kill co-signer blind-signing).
//
// WHY: before I8, a remote multisig co-signer received a bare 64-hex sighash and
// signed it on faith - they could not see, let alone verify, WHAT the signature
// spends, where it pays, or how much. This module defines a portable,
// self-contained JSON container the coordinator hands each co-signer, carrying
// everything the co-signer's browser needs to independently RECONSTRUCT and
// VERIFY the spend before signing: the redeem script (the quorum's single source
// of truth), the exact tx parameters (outpoint, amount, destination, fee,
// lockTime, sequence, sig-op count), the claimed sighash, and the member set.
// Transport stays plain copy-paste/file - no server, no session (durability is
// plan I9) - but every seat now verifies before it signs.
//
// FAIL-CLOSED DISCIPLINE (money path - same bar as multisigSpend.js):
//   - parseSigningRequest verifies in layers, and NOTHING from the container may
//     be rendered or signed until every layer passes:
//       0. real JSON, a plain object            (truncation/paste damage)
//       1. exact version match                  (unknown formats are refused,
//                                                never guessed at)
//       2. content hash: blake2b-256 over the canonical field string - catches
//          truncation and naive tampering BEFORE any value is surfaced
//       3. semantic cross-checks: the quorum MUST equal what the redeem script
//          itself says (parseMultisigRedeem), the destination prefix MUST match
//          the network, output MUST equal amount - fee, sig_op_count MUST equal
//          the member total
//       4. the claimed sighash MUST equal calcSpendSighashHex recomputed HERE
//          from the container's own tx parameters. A container that is
//          internally consistent (rehashed) but lies about destination, amount,
//          fee, lockTime or sequence dies on this check, because the sighash
//          commits all of them.
//   - The residual risk is honest: a middleman who rewrites EVERYTHING
//     consistently produces a container that verifies - for a DIFFERENT spend.
//     The defense is that the co-signer now SEES who-pays-what-where in plain
//     language and can compare the sighash with the coordinator over a second
//     channel. That is the difference between blind signing and informed signing;
//     the UI copy carries this truth.
//   - The signed response binds the signature to the request (sighash + content
//     hash), and normalizeCosigEntries surfaces a response signed over different
//     parameters as an error entry - which POISONS collectQuorum (I2 semantics:
//     nothing is silently dropped).
//
// Gates: __tests__/signingRequest.test.js (round-trip, the full tamper matrix,
// response binding, collectQuorum round-trip - red-first).

import { blake2b } from '@noble/hashes/blake2b';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '../redeemer/covenantRedeemer';
import { calcSpendSighashHex } from '../redeemer/spendSighash';
import { parseMultisigRedeem, parseCosigLines } from './multisigSpend';
import { decodeKaspaAddress, expectedPrefixForNetwork } from './kaspaAddress';

export const SIGNING_REQUEST_VERSION = 1;
export const SIGNED_RESPONSE_VERSION = 1;

const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

// ---- field coercion (same discipline as spendSighash's toBig: a u64 that
// crossed JSON as an unsafe number has already lost precision - refuse it) ----
function asU64String(v, field) {
  if (typeof v === 'bigint') {
    if (v < 0n) throw new Error(`${field} must be non-negative.`);
    return v.toString(10);
  }
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v) || v < 0) throw new Error(`${field} must be a non-negative safe integer (or a decimal string / bigint).`);
    return String(v);
  }
  if (typeof v === 'string') {
    const s = v.trim();
    if (!/^[0-9]+$/.test(s)) throw new Error(`${field} is not a non-negative integer string.`);
    return BigInt(s).toString(10); // canonical: no leading zeros
  }
  throw new Error(`${field} is required (got ${typeof v}).`);
}

function asHex(v, field, re, what) {
  const s = String(v ?? '').trim().replace(/^0x/i, '').toLowerCase();
  if (!re.test(s)) throw new Error(`${field} must be ${what}.`);
  return s;
}

// ---- canonical serialization + content hash (v1) ----
// The hash covers EVERY field the co-signer acts on, in a fixed order, joined by
// newlines under a version tag. Canonical-string-over-fields (not raw JSON text)
// so an innocent re-serialization does not break the hash while any change to a
// covered VALUE does.
const CANON_TAG = 'covex-signing-request-v1';

function canonicalFields(t) {
  return [
    CANON_TAG,
    String(t.network ?? ''),
    String(t.kind ?? ''),
    String(t.redeem_script_hex ?? ''),
    String(t.transaction_id ?? ''),
    String(t.index ?? ''),
    String(t.amount_sompi ?? ''),
    String(t.destination ?? ''),
    String(t.fee_sompi ?? ''),
    String(t.output_amount_sompi ?? ''),
    String(t.lock_time ?? ''),
    String(t.sequence ?? ''),
    String(t.sig_op_count ?? ''),
    String(t.sighash_hex ?? ''),
    String(t.quorum?.required ?? ''),
    String(t.quorum?.total ?? ''),
    Array.isArray(t.quorum?.members) ? t.quorum.members.join(',') : '',
  ].join('\n');
}

/**
 * blake2b-256 over the canonical field string. Exported so tests can prove the
 * verifier catches a rehash-style tamper (and so any drift in the canonical
 * layout goes red in the gate).
 */
export function requestContentHash(container) {
  return bytesToHex(blake2b(new TextEncoder().encode(canonicalFields(container)), { dkLen: 32 }));
}

/**
 * Build a verified v1 signing-request container. The quorum is READ FROM the
 * redeem script (never caller-asserted), the sighash is computed HERE by the
 * proven calcSpendSighashHex, and the finished container is run back through
 * parseSigningRequest before it is returned - the generator and the verifier
 * can never disagree without this function throwing.
 *
 * @param {object} p
 * @param {string} p.network        - app network id ('testnet-10', 'mainnet', ...)
 * @param {string} p.transactionId  - 64-hex funding outpoint txid
 * @param {number} p.index          - outpoint index
 * @param {bigint|number|string} p.amountSompi - the spent UTXO's value
 * @param {string} p.redeemHex      - the multisig redeem script (quorum truth)
 * @param {string} p.destination    - payout address (prefix must match network)
 * @param {bigint|number|string} p.feeSompi
 * @param {bigint|number|string} [p.lockTime=0]
 * @param {bigint|number|string} [p.sequence=0]
 * @returns {object} the verified container (JSON-safe plain object)
 */
export function buildSigningRequest(p) {
  if (!p || typeof p !== 'object') throw new Error('buildSigningRequest: params object required.');
  const network = String(p.network ?? '').trim();
  expectedPrefixForNetwork(network); // throws on unsupported ids
  const redeemHex = asHex(p.redeemHex, 'redeemHex', /^[0-9a-f]+$/, 'the redeem script hex');
  const { required, total, members } = parseMultisigRedeem(redeemHex); // multisig-only, strict
  const transactionId = asHex(p.transactionId, 'transactionId', HEX64, 'a 64-hex txid');
  const index = Number(p.index);
  if (!Number.isInteger(index) || index < 0) throw new Error('buildSigningRequest: index must be a non-negative integer.');
  const amount = asU64String(p.amountSompi, 'amountSompi');
  const fee = asU64String(p.feeSompi, 'feeSompi');
  if (BigInt(fee) >= BigInt(amount)) {
    throw new Error(`buildSigningRequest: the fee (${fee} sompi) consumes the whole input (${amount} sompi) - the output would be zero or negative.`);
  }
  const output = (BigInt(amount) - BigInt(fee)).toString(10);
  const lockTime = asU64String(p.lockTime === undefined ? 0 : p.lockTime, 'lockTime');
  const sequence = asU64String(p.sequence === undefined ? 0 : p.sequence, 'sequence');
  const destination = String(p.destination ?? '').trim();

  const container = {
    covex_signing_request: SIGNING_REQUEST_VERSION,
    network,
    kind: 'multisig',
    redeem_script_hex: redeemHex,
    transaction_id: transactionId,
    index,
    amount_sompi: amount,
    destination,
    fee_sompi: fee,
    output_amount_sompi: output,
    lock_time: lockTime,
    sequence: sequence,
    sig_op_count: total,
    sighash_hex: calcSpendSighashHex({
      transactionId,
      index,
      amountSompi: BigInt(amount),
      redeemHex,
      destAddr: destination, // decoded locally; throws on a malformed/foreign address
      outputValueSompi: BigInt(output),
      lockTime: BigInt(lockTime),
      sequence: BigInt(sequence),
      sigOpCount: total,
    }),
    quorum: { required, total, members },
  };
  container.content_hash = requestContentHash(container);
  // Self-check: the generator's output MUST satisfy its own verifier (this also
  // enforces the destination-prefix-vs-network rule on the build side).
  return parseSigningRequest(JSON.stringify(container));
}

/** Pretty JSON for the copy-paste/file transport. */
export function encodeSigningRequest(container) {
  return JSON.stringify(container, null, 2);
}

/**
 * Parse AND fully verify a pasted signing-request container. Throws with the
 * failing layer's reason; returns the normalized container only when EVERY
 * check passes. Callers must render nothing from a container that threw.
 */
export function parseSigningRequest(text) {
  // Layer 0: real JSON, plain object.
  let raw;
  try {
    raw = JSON.parse(String(text ?? ''));
  } catch {
    throw new Error('This is not valid JSON - the signing request may have been truncated or damaged in transport. Ask the coordinator to resend it.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('This is not a signing request (expected a JSON object).');
  }
  // Layer 1: exact version, fail-closed.
  if (raw.covex_signing_request === undefined) {
    throw new Error('This JSON is not a Covex signing request (no covex_signing_request version marker).');
  }
  if (raw.covex_signing_request !== SIGNING_REQUEST_VERSION) {
    throw new Error(`Unsupported signing-request version ${String(raw.covex_signing_request)}: this app understands version ${SIGNING_REQUEST_VERSION} only. Refusing to display or sign it.`);
  }
  if (raw.kind !== 'multisig') {
    throw new Error(`Unsupported signing-request kind "${String(raw.kind)}": version ${SIGNING_REQUEST_VERSION} covers the multisig container only.`);
  }
  // Shape checks (enough to canonicalize; still nothing rendered).
  const network = String(raw.network ?? '').trim();
  expectedPrefixForNetwork(network);
  const redeemHex = asHex(raw.redeem_script_hex, 'redeem_script_hex', /^[0-9a-f]+$/, 'the redeem script hex');
  const transactionId = asHex(raw.transaction_id, 'transaction_id', HEX64, 'a 64-hex txid');
  const index = Number(raw.index);
  if (!Number.isInteger(index) || index < 0) throw new Error('Malformed signing request: index must be a non-negative integer.');
  const amount = asU64String(raw.amount_sompi, 'amount_sompi');
  const fee = asU64String(raw.fee_sompi, 'fee_sompi');
  const output = asU64String(raw.output_amount_sompi, 'output_amount_sompi');
  const lockTime = asU64String(raw.lock_time, 'lock_time');
  const sequence = asU64String(raw.sequence, 'sequence');
  const sigOpCount = Number(raw.sig_op_count);
  if (!Number.isInteger(sigOpCount) || sigOpCount < 1 || sigOpCount > 255) {
    throw new Error('Malformed signing request: sig_op_count must be an integer in [1, 255].');
  }
  const sighash = asHex(raw.sighash_hex, 'sighash_hex', HEX64, 'the 64-hex spend sighash');
  const destination = String(raw.destination ?? '').trim();
  if (!destination) throw new Error('Malformed signing request: destination is missing.');
  const q = raw.quorum;
  if (!q || typeof q !== 'object' || !Array.isArray(q.members)) {
    throw new Error('Malformed signing request: quorum { required, total, members } is missing.');
  }
  const qRequired = Number(q.required);
  const qTotal = Number(q.total);
  const qMembers = q.members.map((m, i) => asHex(m, `quorum.members[${i}]`, HEX64, 'a 64-hex x-only member key'));
  const contentHash = asHex(raw.content_hash, 'content_hash', HEX64, 'the 64-hex content hash');

  const container = {
    covex_signing_request: SIGNING_REQUEST_VERSION,
    network,
    kind: 'multisig',
    redeem_script_hex: redeemHex,
    transaction_id: transactionId,
    index,
    amount_sompi: amount,
    destination,
    fee_sompi: fee,
    output_amount_sompi: output,
    lock_time: lockTime,
    sequence: sequence,
    sig_op_count: sigOpCount,
    sighash_hex: sighash,
    quorum: { required: qRequired, total: qTotal, members: qMembers },
  };

  // Layer 2: content hash BEFORE any semantic use of the values.
  if (requestContentHash(container) !== contentHash) {
    throw new Error('Content hash mismatch: this signing request was truncated or tampered with in transport. Refusing to display any of its values - ask the coordinator to resend it.');
  }
  container.content_hash = contentHash;

  // Layer 3: the redeem script is the quorum's single source of truth.
  const ms = parseMultisigRedeem(redeemHex);
  if (ms.required !== qRequired || ms.total !== qTotal
      || ms.members.length !== qMembers.length
      || ms.members.some((m, i) => m !== qMembers[i])) {
    throw new Error(`This request's quorum does not match its own redeem script (script says ${ms.required}-of-${ms.total}). Refusing - the redeem script is the only quorum that the DAG enforces.`);
  }
  if (sigOpCount !== ms.total) {
    throw new Error(`This request's sig_op_count (${sigOpCount}) does not match the multisig member total (${ms.total}). Refusing.`);
  }
  const destPrefix = decodeKaspaAddress(destination).prefix; // checksum-verified locally
  if (destPrefix !== expectedPrefixForNetwork(network)) {
    throw new Error(`This request's destination is a ${destPrefix}: address but its network is ${network}. Refusing a cross-network payout.`);
  }
  if (BigInt(output) !== BigInt(amount) - BigInt(fee)) {
    throw new Error(`This request's output (${output}) is not amount - fee (${amount} - ${fee}). Refusing.`);
  }
  if (BigInt(output) <= 0n) {
    throw new Error('This request pays a zero or negative output. Refusing.');
  }

  // Layer 4: the claimed sighash MUST be the one these exact parameters produce.
  const recomputed = calcSpendSighashHex({
    transactionId,
    index,
    amountSompi: BigInt(amount),
    redeemHex,
    destAddr: destination,
    outputValueSompi: BigInt(output),
    lockTime: BigInt(lockTime),
    sequence: BigInt(sequence),
    sigOpCount,
  });
  if (recomputed !== sighash) {
    throw new Error('REFUSED: the claimed sighash does not match the sighash this browser recomputed from the request\'s own transaction parameters. Someone altered the destination, amount, fee, lockTime, sequence or the sighash itself. Do not sign; tell the coordinator.');
  }

  return container;
}

/**
 * Coordinator-side mapping: a backend `spend_plan` (from prepare-spend) + the
 * USER-chosen destination -> a verified signing-request container. Cross-checks
 * the plan's own claims (output = amount - fee, sig_op_count = member total)
 * the same way spendPlanSighashHex does, then builds through the verified path.
 */
export function signingRequestFromSpendPlan(plan, opts = {}) {
  if (!plan || typeof plan !== 'object' || !plan.input) {
    throw new Error('signingRequestFromSpendPlan: not a verifiable spend_plan.');
  }
  const { network, destination } = opts;
  if (!network || !destination) throw new Error('signingRequestFromSpendPlan: opts.network and opts.destination are required.');
  if (String(plan.kind_base) !== 'multisig') {
    throw new Error(`signingRequestFromSpendPlan: the v1 container covers multisig only (got ${String(plan.kind_base)}).`);
  }
  const req = buildSigningRequest({
    network,
    transactionId: plan.input.transaction_id,
    index: Number(plan.input.index),
    amountSompi: plan.input.amount_sompi,
    redeemHex: plan.redeem_hex,
    destination,
    feeSompi: plan.fee_sompi,
    lockTime: plan.lock_time === undefined || plan.lock_time === null ? 0 : plan.lock_time,
    sequence: plan.sequence === undefined || plan.sequence === null ? 0 : plan.sequence,
  });
  // The plan's own claims must agree with the redeem-derived truth - a plan that
  // lies about either is refused, not papered over (mirrors spendPlanSighashHex).
  if (plan.sig_op_count !== undefined && Number(plan.sig_op_count) !== req.sig_op_count) {
    throw new Error(`signingRequestFromSpendPlan: plan sig_op_count ${plan.sig_op_count} != member total ${req.sig_op_count}. Refusing.`);
  }
  if (plan.output_amount_sompi !== undefined && BigInt(asU64String(plan.output_amount_sompi, 'plan.output_amount_sompi')) !== BigInt(req.output_amount_sompi)) {
    throw new Error(`signingRequestFromSpendPlan: plan output ${plan.output_amount_sompi} != amount - fee (${req.output_amount_sompi}). Refusing.`);
  }
  return req;
}

// sompi -> KAS decimal string (exact, BigInt; no float rounding on money).
function kasString(sompiStr) {
  const v = BigInt(sompiStr);
  const whole = v / 100000000n;
  const frac = (v % 100000000n).toString(10).padStart(8, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString(10);
}

/**
 * Plain-language display fields for a VERIFIED container (call only on
 * parseSigningRequest output): who pays what, where, under which quorum.
 */
export function describeSigningRequest(req) {
  return {
    network: req.network,
    destination: req.destination,
    amountKas: kasString(req.amount_sompi),
    outputKas: kasString(req.output_amount_sompi),
    feeSompi: req.fee_sompi,
    feeKas: kasString(req.fee_sompi),
    quorumText: `${req.quorum.required} of ${req.quorum.total}`,
    outpointText: `${req.transaction_id}:${req.index}`,
    lockTime: req.lock_time,
    sequence: req.sequence,
    sighashHex: req.sighash_hex,
    members: req.quorum.members,
    required: req.quorum.required,
    total: req.quorum.total,
  };
}

/**
 * Emit the co-signer's signed response - a single JSON line bound to the request
 * (sighash + content hash). Fail-closed: refuses a non-member key and a
 * signature that does not verify over the request's sighash, so a useless or
 * wrong response can never be produced by this path.
 */
export function buildSignedResponse({ request, xonly, sigHex }) {
  if (!request || !HEX64.test(String(request.sighash_hex ?? '')) || !HEX64.test(String(request.content_hash ?? ''))) {
    throw new Error('buildSignedResponse: a verified signing request is required.');
  }
  const x = asHex(xonly, 'xonly', HEX64, 'the 64-hex x-only public key');
  const sig = asHex(sigHex, 'sigHex', HEX128, 'the 128-hex BIP340 signature');
  const members = (request.quorum && request.quorum.members) || [];
  if (!members.includes(x)) {
    throw new Error(`This key (${x.slice(0, 12)}…) is not one of the ${members.length} committed member keys of this multisig - a signature from it cannot fill any seat. Check you are using the member key this covenant was built with.`);
  }
  let ok;
  try { ok = schnorr.verify(sig, request.sighash_hex, x) === true; } catch { ok = false; }
  if (!ok) {
    throw new Error('The signature does not verify over this request\'s sighash - refusing to emit a response that could never count toward the quorum.');
  }
  return JSON.stringify({
    covex_signed_response: SIGNED_RESPONSE_VERSION,
    request_hash: request.content_hash,
    sighash_hex: request.sighash_hex,
    signer_xonly: x,
    signature_hex: sig,
  });
}

/**
 * Coordinator-side paste normalization: each non-empty line is EITHER a signed
 * response (JSON, from the co-signer surface) OR a plain <xonly>:<sig> line
 * (the I2 format, still accepted). Returns collectQuorum-shaped entries; every
 * problem becomes an error entry with its line number (never silently dropped -
 * error entries poison collectQuorum by design).
 *
 * @param {string} text
 * @param {{ sighashHex?: string, requestHash?: string }} [opts] binding checks:
 *        a response signed over a different sighash / different request is an
 *        error entry even before signature verification.
 * @returns {Array<{ line:number, raw:string, xonly?:string, sig?:string, error?:string }>}
 */
export function normalizeCosigEntries(text, opts = {}) {
  const expectSighash = opts.sighashHex ? String(opts.sighashHex).trim().toLowerCase() : null;
  const expectRequestHash = opts.requestHash ? String(opts.requestHash).trim().toLowerCase() : null;
  const out = [];
  const lines = String(text ?? '').split('\n');
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n].trim();
    if (!raw) continue;
    const line = n + 1;
    if (raw.startsWith('{')) {
      let resp;
      try {
        resp = JSON.parse(raw);
      } catch {
        out.push({ line, raw, error: `line ${line}: unreadable signed-response JSON (truncated or damaged in transport?).` });
        continue;
      }
      if (!resp || typeof resp !== 'object' || Array.isArray(resp)) {
        out.push({ line, raw, error: `line ${line}: this JSON is not a signed response.` });
        continue;
      }
      if (resp.covex_signed_response !== SIGNED_RESPONSE_VERSION) {
        out.push({ line, raw, error: `line ${line}: unsupported signed-response version ${String(resp.covex_signed_response)} (this app understands version ${SIGNED_RESPONSE_VERSION}).` });
        continue;
      }
      const xonly = String(resp.signer_xonly ?? '').replace(/^0x/i, '').toLowerCase();
      const sig = String(resp.signature_hex ?? '').replace(/^0x/i, '').toLowerCase();
      const respSighash = String(resp.sighash_hex ?? '').replace(/^0x/i, '').toLowerCase();
      if (!HEX64.test(xonly) || !HEX128.test(sig) || !HEX64.test(respSighash)) {
        out.push({ line, raw, error: `line ${line}: malformed signed response (need signer_xonly, signature_hex and sighash_hex).` });
        continue;
      }
      if (expectSighash && respSighash !== expectSighash) {
        out.push({ line, raw, error: `line ${line}: this response was signed over a DIFFERENT sighash than this spend's - the co-signer verified different parameters (or a different attempt). Regenerate the signing request and ask them to sign again.` });
        continue;
      }
      if (expectRequestHash && resp.request_hash !== undefined && String(resp.request_hash).toLowerCase() !== expectRequestHash) {
        out.push({ line, raw, error: `line ${line}: this response is bound to a DIFFERENT signing request than the one currently open. Regenerate the signing request and ask the co-signer to sign again.` });
        continue;
      }
      out.push({ line, raw, xonly, sig });
      continue;
    }
    // Plain I2 line: reuse the proven parser on the single line, remap the number.
    const sub = parseCosigLines(raw);
    if (sub.length === 0) continue;
    const e = sub[0];
    out.push({
      ...e,
      line,
      raw,
      ...(e.error ? { error: e.error.split('line 1').join(`line ${line}`) } : {}),
    });
  }
  return out;
}
