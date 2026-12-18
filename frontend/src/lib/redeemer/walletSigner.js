// walletSigner.js
//
// WALLET-EXTENSION covenant signing (the PRIMARY money path that replaces the raw
// private-key paste). Produces the SAME { index, signature_hex } shape that
// /covenant/p2sh/submit-deploy and /covenant/p2sh/submit-signed expect, but the
// 64-byte BIP340 Schnorr signatures come from a connected wallet popup (KasWare /
// Kastle / OKX) instead of an in-browser key.
//
// THREE strategies live behind one façade (see WalletContext.signCovenantSpend /
// signCovenantDeploy, which dispatch on the connected wallet id):
//
//   1. dev-key  -> the existing @noble schnorr / verifyAndSignSpend path (kept as a
//                  third strategy + the offline recovery fallback). NOT in this file;
//                  WalletContext keeps calling covenantRedeemer directly for it.
//   2. kasware  -> signWithKasware (also OKX, window.okxwallet.kaspa, KasWare-compatible)
//   3. kastle   -> signWithKastle
//
// FAIL-CLOSED DISCIPLINE (money path): every wallet path
//   (a) rebuilds the EXACT unsigned spend tx Covex already builds (buildUnsignedSpend),
//       so the output is the user's own destination paying input - fee BY CONSTRUCTION;
//   (b) hands the wallet that tx (KasWare signPskt with the covenant redeem script as the
//       input spk; Kastle signTx with the redeem script in `scripts`);
//   (c) EXTRACTS the per-input 64-byte BIP340 signature from what the wallet returns;
//   (d) re-VERIFIES (verifyWalletSignedSpend) that the signature validates against the
//       LOCAL output-checked tx's input-0 sighash before returning it. If the wallet
//       errored, returned an unparseable blob, or the signature does not verify, we throw
//       a clear honest error ("This wallet could not sign this covenant spend; use the
//       recovery key tool"). We NEVER blind-submit whatever the wallet returns, and we
//       NEVER silently fall back to something unsafe.
//
// HONESTY: whether a given wallet's signPskt / signTx accepts a CUSTOM P2SH covenant input
// (vs a standard address UTXO) is not proven on every wallet/version. That is exactly why
// step (d) exists: a wallet that cannot do it fails the verification and the user is steered
// to the recovery-key tool. The UI labels wallet covenant-signing as the PRIMARY path with
// the recovery-key tool as the backup, and does NOT claim it is proven.
//
// ── HOW STEP (d) VERIFIES, AND WHY IT CHANGED (2026-08-15) ───────────────────────────────
// Step (d) used to call kaspa-wasm's verifyInputSignature. That export DOES NOT EXIST in the
// installed @onekeyfe/kaspa-wasm build, so all three verification sites in this file (spend,
// wallet deploy, pre-submit deploy bind) hit their "unavailable in this build" branch and
// refused. A wallet-signed deploy could not complete, and the refusal named a build property
// the user cannot change. Verification now recomputes the sighash in pure JS
// (spendSighash.calcTxSighashHex / deployPlanSighashes, byte-matched to the vendored Rust and
// pinned by two committed goldens) and checks the signature with @noble BIP340
// (verifySchnorr.assertSchnorrVerifies). The security property is UNCHANGED and the check now
// actually runs: nothing is submitted that has not been cryptographically bound to a
// transaction rebuilt on this device from the user's own intent. As a side effect the bind no
// longer depends on the wasm binary loading at all.
//
// A DELIBERATE CONSEQUENCE, stated plainly: a wallet that signs a digest computed under the
// pre-activation payload rule (native subnetwork, non-empty payload -> ZERO_HASH) now gets a
// loud, specific refusal instead of a silent pass into a transaction the node would reject.
// That is the honest outcome, not a regression.

import { markP2shInputs } from '../p2shSignInputs.js';
import { spendFeeCeiling } from './spendFeeBound.js';
import {
  buildUnsignedSpend,
  sigOpCount,
  bytesToHex,
  hexToBytes,
  expectedP2shScriptHex,
} from './covenantRedeemer.js';
import {
  outputScriptForAddress,
  spendPlanSighashHex,
  deployPlanSighashes,
  deployPlanPreActivationSighashes,
  calcTxSighashHex,
} from './spendSighash.js';
import {
  normalizeSig64 as normalizeSig64Impl,
  assertSchnorrVerifies,
  schnorrVerifiesAgainst,
  sig64Hex,
  xonlyHex,
} from './verifySchnorr.js';
// ALL wasm access goes through the KAS signer bootstrap, which fetches + compiles +
// initSync-es the binary before handing the module back. A bare dynamic import of the wasm
// package here returned an UNINITIALIZED wasm-bindgen module, so a wallet-extension user who
// never opened the dev-wallet modal crashed on the first deploy click with
// "Cannot read properties of undefined (reading '__wbindgen_add_to_stack_pointer')"
// (2026-08-12 outage; pinned by walletSigner.wasmInit.fix.test.js). kasSigner is wasm-free
// until called, so this static import keeps the pure helpers below CI-runnable.
//
// The wasm is now needed for ONE thing only: serializing the unsigned transaction a wallet is
// handed (buildUnsignedSpend / buildUnsignedDeploy). Nothing in the VERIFICATION path touches
// it any more, so the fail-closed bind survives a wasm that will not load.
import { requireKaspaWasm } from '../kasSigner.js';

// ── Network mapping (Covex id -> wallet network string) ──────────────────────
// MAINNET ONLY: the app only ever ASKS a wallet for mainnet,
// so these maps carry the mainnet ids alone. Detecting that a wallet is currently ON some
// other network is a different job and stays in walletProviderCore's mismatch guard, which
// still recognizes foreign ids in order to say "switch to mainnet".
export {
  COVEX_TO_KASWARE_NETWORK,
  COVEX_TO_KASTLE_NETWORK,
  normalizeNetworkId,
} from '../kaspaNetworkIds.js';

// ── Pure helpers (unit-testable; no wasm, no wallet) ─────────────────────────

// Strip a 66-byte push-framed signature [0x41,...sig64, 0x01] or a 65-byte
// [...sig64, sighashtype] down to the bare 64-byte BIP340 signature. Mirrors the
// normalization in covenantRedeemer.signInput so an extracted wallet signature is in the
// SAME canonical form the dev-key path returns (the form push65() re-frames).
//
// The implementation now lives beside the verification boundary (verifySchnorr.js) so the
// verifier unwraps a wallet's framing itself instead of trusting each call site to do it:
// a push-framed 66-byte blob handed straight to @noble throws out of the library. Re-exported
// here unchanged, because this module's name is where callers and tests look for it.
export const normalizeSig64 = normalizeSig64Impl;

// Pull the leading data push out of an input's signatureScript and normalize it to the bare
// 64-byte BIP340 signature. For a covenant satisfier the FIRST push is always the signer's
// push65 ([0x41,...sig64, 0x01]); for a standard P2PK input the script is also a single
// push65 of the signature. We read the canonical push at offset 0 and unwrap it.
//
// @param {Uint8Array} sigScript - the input's signatureScript bytes
// @returns {Uint8Array} the bare 64-byte BIP340 signature
export function extractLeadingSig64(sigScript) {
  const s = sigScript instanceof Uint8Array ? sigScript : hexToBytes(sigScript);
  if (s.length === 0) throw new Error('input signatureScript is empty: the wallet did not sign this input');
  const op = s[0];
  let dataStart;
  let dataLen;
  if (op >= 0x01 && op <= 0x4b) {
    // OpData1..OpData75: opcode == length. push65 is 0x41 (65 bytes).
    dataLen = op;
    dataStart = 1;
  } else if (op === 0x4c) {
    // OpPushData1: 1-byte length prefix.
    dataLen = s[1];
    dataStart = 2;
  } else {
    throw new Error(`unexpected leading opcode 0x${op.toString(16)} in signatureScript (expected a canonical signature push)`);
  }
  if (dataStart + dataLen > s.length) {
    throw new Error('signatureScript push runs past the end of the script (malformed wallet output)');
  }
  const pushed = s.slice(dataStart, dataStart + dataLen);
  return normalizeSig64(pushed);
}

// Read a hex/array/Uint8Array signatureScript out of a parsed input object across the wallet
// JSON shapes we have seen: { signatureScript } (kaspa-wasm ITransactionInput), { signature_script }
// (snake), or a PSKT partial-sig field. Returns a Uint8Array, or null when none is present.
function inputSigScriptBytes(inp) {
  if (!inp || typeof inp !== 'object') return null;
  const raw =
    inp.signatureScript ??
    inp.signature_script ??
    inp.sigScript ??
    (inp.finalScriptSig || inp.final_script_sig) ??
    null;
  if (raw == null) return null;
  if (raw instanceof Uint8Array) return raw.length ? raw : null;
  if (Array.isArray(raw)) return raw.length ? Uint8Array.from(raw) : null;
  if (typeof raw === 'string') {
    const h = raw.replace(/^0x/i, '');
    if (!h) return null;
    return hexToBytes(h);
  }
  return null;
}

// Reduce any pubkey hex to its lowercase 32-byte (64-hex) x-only form for matching. A wallet may
// key a PSKT partialSigs map (or label a partial-sig entry) by EITHER the 33-byte compressed
// pubkey (02/03 || x, 66 hex) or the bare 32-byte x-only key (64 hex). We strip a 0x prefix, drop
// a leading 02/03 compression byte when present (66 -> 64 hex), and lowercase, so a 33-byte map key
// and the 32-byte signer_xonly from prepare-spend/-deploy compare equal. Returns null for anything
// that is not a 64- or 66-hex pubkey, so a malformed key never spuriously matches.
function normalizeXonlyHex(s) {
  if (typeof s !== 'string') return null;
  let h = s.trim().replace(/^0x/i, '').toLowerCase();
  if (h.length === 66 && (h.startsWith('02') || h.startsWith('03'))) h = h.slice(2);
  return h.length === 64 && /^[0-9a-f]{64}$/.test(h) ? h : null;
}

// Coerce a per-input partial signature value (the bytes a wallet recorded for one signer) to a
// Uint8Array, accepting the hex-string / array / Uint8Array shapes wallets use. Returns null when
// the value is absent or unparseable so the caller fails closed rather than guessing.
function partialSigBytes(val) {
  if (val == null) return null;
  if (val instanceof Uint8Array) return val.length ? val : null;
  if (Array.isArray(val)) return val.length ? Uint8Array.from(val) : null;
  if (typeof val === 'string') {
    const h = val.replace(/^0x/i, '');
    if (!h) return null;
    return hexToBytes(h);
  }
  // Some wallets nest the bytes under a field (e.g. { signature: '...' } / { sig: [...] }).
  if (typeof val === 'object') {
    return partialSigBytes(val.signature ?? val.sig ?? val.signatureHex ?? val.sig_hex ?? null);
  }
  return null;
}

// Pull the 64-byte BIP340 signature for a SPECIFIC signer out of a PSKT input's partial-signature
// container. This covers PSKT dialects that record signatures per-signer instead of finalizing the
// input (neither KasWare nor Kastle does today - see extractWalletSignatures - but an undocumented
// provider may). We handle BOTH shapes seen across wallets/versions:
// 1. an OBJECT map: { "<pubkeyHex>": "<sigHex>",... } (xonly OR 33-byte compressed key)
// 2. an ARRAY: [{ pubkey|pubKey|publicKey, signature|sig },...]
// We select the entry whose pubkey matches the EXPECTED signer x-only (normalized so a 33-byte
// compressed map key matches the 32-byte signer_xonly) and return its raw signature bytes. When no
// expected signer is supplied (e.g. a deploy that signs every input with the SAME deployer key) we
// accept the sole entry. Returns null when there is no partial-sig container or no matching entry,
// so extraction falls through to the finalized-sigScript path or fails closed.
//
// @param {object} inp                 - one parsed PSKT input
// @param {string|null} expectedXonly  - the signer's normalized x-only hex (or null to take the sole entry)
// @returns {Uint8Array|null} the raw signature bytes for that signer (pre-normalizeSig64), or null
function partialSigForSigner(inp, expectedXonly) {
  if (!inp || typeof inp !== 'object') return null;
  const container = inp.partialSigs ?? inp.partial_sigs ?? null;
  if (container == null) return null;
  const want = expectedXonly ? normalizeXonlyHex(expectedXonly) : null;

  // Shape 1: object map pubkeyHex -> sigHex.
  if (!Array.isArray(container) && typeof container === 'object' && !(container instanceof Uint8Array)) {
    const entries = Object.entries(container);
    if (entries.length === 0) return null;
    if (want) {
      for (const [k, v] of entries) {
        if (normalizeXonlyHex(k) === want) return partialSigBytes(v);
      }
      return null; // expected signer's partial sig absent -> fail closed upstream.
    }
    // No expected signer named: accept the single partial sig (multi-entry is ambiguous -> null).
    return entries.length === 1 ? partialSigBytes(entries[0][1]) : null;
  }

  // Shape 2: array of { pubkey, signature } records.
  if (Array.isArray(container)) {
    if (container.length === 0) return null;
    const keyOf = (e) => e && (e.pubkey ?? e.pubKey ?? e.publicKey ?? e.public_key ?? e.xonly ?? e.x_only ?? null);
    const sigOf = (e) => e && (e.signature ?? e.sig ?? e.signatureHex ?? e.sig_hex ?? null);
    if (want) {
      for (const e of container) {
        if (normalizeXonlyHex(keyOf(e)) === want) return partialSigBytes(sigOf(e));
      }
      return null;
    }
    return container.length === 1 ? partialSigBytes(sigOf(container[0])) : null;
  }
  return null;
}

// Parse the INPUTS array out of a wallet's signed result, which may be:
//   - a JSON string (KasWare signPskt returns a PSKT JSON string; Kastle signTx returns tx JSON)
// - an object with.inputs (a Transaction shape)
// - a PSKT object with.inputs (each carrying a partial/final sig)
// Returns the inputs array, or throws if the shape is unrecognizable.
export function parseSignedInputs(signed) {
  let obj = signed;
  if (typeof signed === 'string') {
    const t = signed.trim();
    try {
      obj = JSON.parse(t);
    } catch (e) {
      throw new Error('wallet returned a non-JSON signed transaction; cannot extract the signature', { cause: e });
    }
  }
  if (!obj || typeof obj !== 'object') {
    throw new Error('wallet returned an empty or non-object signed transaction');
  }
  // Common nestings: { transaction: {...} }, { tx: {...} }, { pskt: {...} }, raw tx.
  const tx = obj.transaction || obj.tx || obj.pskt || obj;
  const inputs = tx.inputs || tx.txInputs || obj.inputs;
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error('wallet signed transaction has no inputs array; cannot extract the signature');
  }
  return inputs;
}

// Extract the per-input 64-byte BIP340 signatures from a wallet's signed result, for the
// given input indices. Returns [{ index, signature_hex }] in the SAME shape /submit-deploy
// and /submit-signed expect. Throws (fail-closed) if any requested input is unsigned or its
// signature cannot be normalized to 64 bytes.
//
// TWO extraction paths, tried in order, so this works on REAL wallets (not only synthetic
// finalized fixtures):
// 1. partialSigs: a per-input map/array of {pubkey -> signature}. We select the entry matching
//      `expectedSignerXonly` (when given) and normalize it to 64 bytes.
// 2. finalized signatureScript: the input's script, whose leading data push is the signature.
//
// WHICH PATH THE REAL WALLETS TAKE (corrected against their own code - an earlier comment here
// claimed partialSigs was the KasWare path, and that was wrong):
// - KasWare / OKX: signPskt returns `signedTx.serializeToSafeJSON()` (kasware-wallet/extension
//     src/background/controller/wallet.ts). That is a plain Kaspa Transaction serialization,
//     which has NO partialSigs field at all - the signature arrives as a FINALIZED
//     signatureScript (`[0x41, sig64, sighashType]` written by kaspa-wasm's
//     signSchnorrTransaction). So KasWare takes path 2.
// - Kastle: signTx writes `scriptBuilder.encodePayToScriptHashSignatureScript(signature)` into
//     the input (forbole/kastle lib/wallet/account/hot-wallet-account.ts), i.e. `push(sig65)
//     push(redeemScript)`. The leading push is the signature, so Kastle also takes path 2.
// Path 1 is retained because it costs nothing and covers a genuine PSKT dialect (an
// undocumented provider, or a future KasWare version that returns a real PSKT) without a code
// change. Neither path is "primary" by assumption: whichever yields bytes is re-verified
// cryptographically before anything is submitted.
// If both are absent for a requested input the wallet did not sign it -> fail closed.
//
// @param {string|object} signed              - the wallet's signed tx / PSKT (JSON string or object)
// @param {number[]} indices                  - input indices to extract (e.g. [0] for a spend)
// @param {string} [expectedSignerXonly]      - the signer's x-only hex (prepare-spend/-deploy
//        signer_xonly); selects the right partialSigs entry. Omit it (or pass falsy) to accept a
//        sole partial-sig entry, the right behavior for a deploy where one key signs every input.
// @returns {{ index: number, signature_hex: string }[]}
export function extractWalletSignatures(signed, indices, expectedSignerXonly) {
  const inputs = parseSignedInputs(signed);
  const out = [];
  for (const index of indices) {
    const inp = inputs[index];
    if (!inp) throw new Error(`wallet signed transaction is missing input ${index}`);
    // (1) PRIMARY: the per-input partial signature for THIS signer (real signPskt output).
    let sig64;
    const partial = partialSigForSigner(inp, expectedSignerXonly);
    if (partial) {
      sig64 = normalizeSig64(partial);
    } else {
      // (2) FALLBACK: an already-finalized signatureScript (the leading push is the signature).
      const sigScript = inputSigScriptBytes(inp);
      if (!sigScript) {
        throw new Error(`wallet did not produce a signature for input ${index} (use the recovery key tool)`);
      }
      sig64 = extractLeadingSig64(sigScript);
    }
    out.push({ index, signature_hex: bytesToHex(sig64) });
  }
  return out;
}

// The ASCII marker the backend commits in the payload of every spend it prepares and
// broadcasts (covenant_builder.rs prepare_spend_handler: b"covex-p2sh-spend"). A spend_plan's
// payload_hex is a SERVER field, so it is checked against this constant before it is hashed:
// hashing arbitrary server bytes would let a plan move the digest to anything it liked.
// Written as the literal rather than encoded at module load, because this module is imported by
// pages whose suites partially mock covenantRedeemer; work at import time would break on them.
// walletSigner.test.js pins it against the actual encoding of the marker string.
const SPEND_PAYLOAD_MARKER_HEX = '636f7665782d703273682d7370656e64';

// The two-output spend shape prepare_spend_handler can emit. spend_plan carries only ONE
// output (output_amount_sompi + destination_addr), so a one-output digest would be computed
// for a two-output transaction and an HONEST payout would be refused with a misleading reason.
// The split case is fully derivable from the response's `split` block and is rebuilt properly.
// The one kind whose second output was baked into the redeem and absent from the plan was the
// proof-settled market escrow, refused here by name; that kind was deleted on 2026-09-07 and
// the named refusal went with it. No surviving kind emits an output the plan cannot describe,
// and a future one would still fail closed: its one-output digest would not verify.

// Recompute the digest of a two-output cooperative-close split, whose second destination the
// plan does not carry. Both halves are re-derived from the response's split block and their
// scripts from the ADDRESSES, so a server that moved either half moves the digest with it.
function splitSpendSighashHex(plan, split, ops, payloadHex, intendedDest) {
  const inAmt = BigInt(plan.input.amount_sompi);
  const amountA = BigInt(split.amount_a_sompi);
  const amountB = BigInt(split.amount_b_sompi);
  // BOTH halves come from the server, so without this the one thing that makes the single-output
  // path safe - the payout script is derived from the destination the USER chose, never echoed -
  // is absent here, and a split could send the whole amount to two addresses of the server's
  // choosing. destination_a IS the user's destination by construction on the backend
  // (prepare_spend_handler emits req.destination_addr), so requiring it costs an honest split
  // nothing and closes the only gap.
  if (!intendedDest || String(split.destination_a || '') !== String(intendedDest)) {
    throw new Error('Refusing to submit: the split payout does not pay the destination you chose. Use the recovery key tool.');
  }
  if (amountA <= 0n || amountB <= 0n) {
    throw new Error('Refusing to submit: a split payout half is not a positive amount.');
  }
  if (amountA + amountB !== inAmt - BigInt(plan.fee_sompi)) {
    throw new Error('Refusing to submit: the two split halves do not add up to the amount less the fee.');
  }
  const a = outputScriptForAddress(split.destination_a);
  const b = outputScriptForAddress(split.destination_b);
  return calcTxSighashHex({
    version: 0,
    inputs: [{
      transactionId: plan.input.transaction_id,
      index: Number(plan.input.index),
      amountSompi: inAmt,
      sequence: plan.sequence === undefined || plan.sequence === null ? 0 : plan.sequence,
      sigOpCount: ops,
      prevSpkVersion: 0,
      prevSpkHex: expectedP2shScriptHex(hexToBytes(plan.redeem_hex)),
    }],
    outputs: [
      { valueSompi: amountA, scriptVersion: a.version, scriptHex: a.scriptHex },
      { valueSompi: amountB, scriptVersion: b.version, scriptHex: b.scriptHex },
    ],
    lockTime: plan.lock_time === undefined || plan.lock_time === null ? 0 : plan.lock_time,
    gas: 0,
    payloadHex: payloadHex || '', // caller-selected: the checked marker, or '' for the diagnostic
    inputIndex: 0,
  });
}

// ── Fail-closed verification of a wallet-extracted spend signature ───────────
// Recompute input 0's sighash LOCALLY from the plan plus the destination the USER chose, then
// prove the wallet's extracted 64-byte signature is a valid BIP340 signature by the covenant
// signer key over exactly that digest. If the wallet signed a DIFFERENT transaction (other
// output, other fee, other payload rule) the signature does not verify and we refuse it.
//
// PURE JS, NO WASM. The digest comes from spendPlanSighashHex (byte-matched to the vendored
// Rust and pinned by two committed goldens) and the check from @noble BIP340. The wasm build
// exports no signature-verification function at all, which is why the previous implementation
// could only refuse.
//
// THE PAYLOAD TERM IS LOAD-BEARING. The digest to verify against is the one the transaction
// that will actually be BROADCAST commits. submit-signed broadcasts the backend's own stored
// transaction, which carries the non-empty b"covex-p2sh-spend" payload. Verifying against the
// empty-payload digest would have accepted a signature the node rejects, so the marker is
// REQUIRED here: a plan that simply omits payload_hex used to fall through to the empty-payload
// digest, which is the same defect arriving by omission instead of by substitution.
//
// @returns {Promise<boolean>} true, or THROWS a fail-closed refusal.
export async function verifyWalletSignedSpend(plan, signatureHex, opts = {}) {
  const { intendedDest, networkId } = opts;
  if (!plan || !plan.input) throw new Error('verifyWalletSignedSpend: a spend_plan with input is required');
  if (!intendedDest) throw new Error('verifyWalletSignedSpend: opts.intendedDest is required');
  if (!networkId) throw new Error('verifyWalletSignedSpend: opts.networkId is required');

  // The server must be paying the destination the USER chose. The digest below is computed from
  // intendedDest regardless, so this cannot redirect funds either way; it catches a quiet swap
  // with the honest reason instead of letting it surface as "the wallet could not sign".
  if (plan.destination_addr !== undefined && plan.destination_addr !== null
      && String(plan.destination_addr) !== String(intendedDest)) {
    throw new Error('Refusing to submit: the prepared spend pays a different destination than the one you entered.');
  }

  const inAmt = BigInt(plan.input.amount_sompi);
  const fee = BigInt(plan.fee_sompi);
  // THE FEE CEILING. `output == input - fee` holds for ANY fee, so on its own it bounds nothing:
  // a plan with a 99.9% fee produces a perfectly valid signature over a real transaction paying
  // the user's own address one sompi, and the rest goes to miners. The in-browser key path has
  // capped this since it was written (verifyAndSignSpend: "the server cannot siphon value as
  // 'fee'"); the wallet path is the same money and gets the same cap and the same override.
  const maxFee = BigInt(opts.maxFee !== undefined ? opts.maxFee : spendFeeCeiling(plan, sigOpCount(plan.kind_base, { total: plan.total })));
  if (fee <= 0n || fee > maxFee) {
    throw new Error(`Refusing to submit: this spend would pay ${fee} sompi in fees, outside the (0, ${maxFee}] range. Retry the redeem, and use the recovery key tool if it happens again.`);
  }
  // Reuse the same shape-asserts verifyAndSignSpend enforces (defense in depth; the recomputed
  // sighash re-derives the output anyway, so the wallet cannot redirect funds).
  if (BigInt(plan.output_amount_sompi) !== inAmt - fee) {
    throw new Error('verifyWalletSignedSpend: plan output is not input - fee; refusing to verify a redirected plan');
  }
  const localOps = sigOpCount(plan.kind_base, { total: plan.total });
  if (Number(plan.sig_op_count) !== Number(localOps)) {
    throw new Error(`verifyWalletSignedSpend: sig_op_count ${plan.sig_op_count} != local ${localOps} for ${plan.kind_base}`);
  }

  // signerXonly is the key the chain will OpCheckSig for input 0; the caller supplies it from
  // the prepare-spend signer_xonly so we verify against the named covenant key.
  const signerXonly = opts.signerXonly;
  if (!signerXonly) throw new Error('verifyWalletSignedSpend: opts.signerXonly is required to verify the signature');

  // The payload term. This function only ever grades a BACKEND-prepared spend, and the backend
  // commits the marker in every one of them, so the marker is REQUIRED rather than merely
  // permitted. An absent payload_hex is not a neutral default: it silently moves the verified
  // message to the empty-payload digest while submit-signed broadcasts the marker transaction,
  // which is the exact "verify one transaction, broadcast another" defect, arriving by omission.
  const payloadHex = String(plan.payload_hex || '').trim().toLowerCase();
  if (payloadHex !== SPEND_PAYLOAD_MARKER_HEX) {
    throw new Error('Refusing to submit: the prepared spend does not describe the payload it will be broadcast with, so the signature cannot be bound to it. Retry the redeem, and use the recovery key tool if it happens again.');
  }

  // The cooperative-close SPLIT is the other two-output shape, and unlike the one refused above
  // it is fully derivable: both halves and both destination addresses come from the response's
  // own split block, and their scripts are re-derived from the ADDRESSES. Never fall through to
  // the one-output digest here, which would refuse an honest payout for the wrong reason.
  const localSighash = opts.split
    ? splitSpendSighashHex(plan, opts.split, localOps, payloadHex, intendedDest)
    : spendPlanSighashHex(plan, { intendedDest, payloadHex });
  // The SAME transaction under the pre-activation payload rule. Diagnostic only (see below).
  const preActivationSighash = opts.split
    ? splitSpendSighashHex(plan, opts.split, localOps, '', intendedDest)
    : spendPlanSighashHex(plan, { intendedDest, payloadHex: '' });

  // Shape gates first, with their own honest messages (a 63-byte blob and a 33-byte compressed
  // key both throw out of @noble rather than returning false, so neither may reach it raw).
  const sig = sig64Hex(signatureHex);
  const key = xonlyHex(signerXonly);

  // DIAGNOSTIC, not a decision. A wallet still on the pre-activation payload rule signs the
  // empty-payload digest of a transaction whose payload is not empty. Naming that is far more
  // useful than "does not verify", but the pre-activation digest is NEVER accepted: this branch
  // can only throw, and the real gate is the assert below.
  //
  // THIS SENTENCE IS ONLY TRUE BECAUSE buildWalletSpendPayload NOW HANDS THE WALLET THE SAME
  // MARKER-PAYLOAD TRANSACTION. While it handed over an EMPTY-payload one, every wallet of every
  // generation produced the empty-payload digest (native + empty payload commits ZERO_HASH under
  // BOTH rules), so this branch fired for wallets that had done nothing wrong and accused them,
  // by name, of being out of date. A refusal on a trust surface must not invent a reason.
  if (payloadHex
      && !schnorrVerifiesAgainst(sig, localSighash, key)
      && schnorrVerifiesAgainst(sig, preActivationSighash, key)) {
    throw new Error(
      'This wallet signed the covenant spend under the older payload rule, which the network no longer accepts. '
      + 'Update the wallet extension, or use the recovery key tool.',
    );
  }

  // THE GATE. Nothing returns from this function without it.
  return assertSchnorrVerifies(
    sig, localSighash, key,
    'wallet signature does not verify against the covenant spend; the wallet could not sign this covenant input. Use the recovery key tool.',
  );
}

// ── Build the wallet-ready unsigned spend payload ────────────────────────────
// Both wallet wrappers need the SAME unsigned tx Covex builds, plus the redeem script so the
// wallet treats input 0 as a P2SH covenant input (KasWare: the input's prev spk; Kastle: the
// `scripts` array). We export the JSON the wallet consumes.
//
// THE TRANSACTION HANDED OVER IS THE TRANSACTION THAT GETS BROADCAST, payload included. It used
// to be built with an EMPTY payload while verification graded the signature against the digest of
// the backend's marker-payload transaction: two different messages, so an honest wallet signing
// exactly what it was given could never pass, and the refusal blamed the wallet. The payload comes
// from the plan and is checked against the known marker in verifyWalletSignedSpend before it is
// hashed there, so this cannot become a channel for arbitrary server bytes.
//
// @returns {Promise<{ tx: object, txJson: string, redeemHex: string }>}
export async function buildWalletSpendPayload(plan, opts = {}) {
  const { intendedDest, networkId } = opts;
  if (!plan || !plan.input) throw new Error('buildWalletSpendPayload: a spend_plan with input is required');
  if (!intendedDest) throw new Error('buildWalletSpendPayload: opts.intendedDest is required');
  if (!networkId) throw new Error('buildWalletSpendPayload: opts.networkId is required');
  const payloadHex = String(plan.payload_hex || '').trim().toLowerCase();
  if (payloadHex && payloadHex !== SPEND_PAYLOAD_MARKER_HEX) {
    throw new Error('Refusing to sign: the prepared spend carries an unexpected payload. Retry the redeem, and use the recovery key tool if it happens again.');
  }
  const inAmt = BigInt(plan.input.amount_sompi);
  const fee = BigInt(plan.fee_sompi);
  const tx = await buildUnsignedSpend({
    utxo: { transactionId: plan.input.transaction_id, index: Number(plan.input.index), amount: inAmt },
    redeemHex: plan.redeem_hex,
    destAddr: intendedDest,
    networkId,
    fee,
    kind: plan.kind_base,
    branch: plan.branch || undefined,
    lockTime: plan.lock_time,
    sequence: plan.sequence,
    total: plan.total,
    payloadHex,
  });
  let txJson;
  try {
    if (typeof tx.serializeToSafeJSON === 'function') txJson = tx.serializeToSafeJSON();
    else if (typeof tx.toJSON === 'function') txJson = JSON.stringify(tx.toJSON());
    else txJson = JSON.stringify(tx);
  } catch {
    txJson = JSON.stringify(tx);
  }
  return { tx, txJson, redeemHex: plan.redeem_hex };
}

// ── KasWare (and OKX, KasWare-compatible) ────────────────────────────────────
// KasWare exposes signPskt({ txJsonString, options:{ signInputs:[{index, sighashType}] } })
// returning a signed PSKT JSON string. We hand it the unsigned spend tx with the covenant
// redeem script as input 0's spk, ask it to sign input 0 with SIG_HASH_ALL, extract the
// 64-byte signature, and FAIL CLOSED unless it verifies against the local output-checked tx.
//
// @param {object} provider - window.kasware (or window.okxwallet.kaspa)
// @param {object} plan     - the spend_plan from prepare-spend
// @param {object} opts     - { intendedDest, networkId, signerXonly }
// @returns {Promise<{ signatures: [{index, signature_hex}] }>}
export async function signWithKasware(provider, plan, opts = {}) {
  if (!provider || typeof provider.signPskt !== 'function') {
    throw new Error('This wallet does not expose signPskt and cannot sign a covenant spend. Use the recovery key tool.');
  }
  // FAIL-CLOSED (redeem-path P1): the covenant signer key from the prepare-spend response
  // (signer_xonly) is REQUIRED up front. Without it the partialSigs extraction could only
  // guess at a sole entry and verifyWalletSignedSpend below would have no key to verify
  // against - so refuse BEFORE ever opening the wallet popup, not after.
  if (!opts.signerXonly) {
    throw new Error('signWithKasware: opts.signerXonly (the covenant signer key from prepare-spend) is required; refusing to request a wallet signature that could not be verified.');
  }
  const { txJson } = await buildWalletSpendPayload(plan, opts);
  const SIG_HASH_ALL_TYPE = 1; // SighashType::All
  let signed;
  try {
    signed = await provider.signPskt({
      txJsonString: txJson,
      // Audit W-05: Covex Wallet is told input 0 is a script hash coin when its lock is that lock.
      // Other wallets do not know the flag, so only Covex Wallet gets it.
      options: { signInputs: provider.isCovex === true ? markP2shInputs(txJson, [{ index: 0, sighashType: SIG_HASH_ALL_TYPE }]) : [{ index: 0, sighashType: SIG_HASH_ALL_TYPE }] },
    });
  } catch (e) {
    throw new Error(`The wallet could not sign this covenant spend (${e && e.message ? e.message : e}). This can happen when a wallet does not support custom P2SH covenant inputs. Use the recovery key tool.`, { cause: e });
  }
  // Pass the covenant signer's x-only so a real signPskt's partialSigs map is read for the RIGHT
  // key. verifyWalletSignedSpend below re-checks the extracted sig against that same key fail-closed.
  const extracted = extractWalletSignatures(signed, [0], opts.signerXonly);
  const { signature_hex } = extracted[0];
  await verifyWalletSignedSpend(plan, signature_hex, opts);
  return { signatures: extracted };
}

// ── Kastle ────────────────────────────────────────────────────────────────
// Kastle exposes signTx(networkId, txJson, scripts?) returning a signed tx JSON. `scripts` is
// the documented path for non-standard / P2SH inputs: we pass the covenant redeem script so
// Kastle treats input 0 as a P2SH input it must satisfy. Same extract + fail-closed verify.
//
// @param {object} provider - window.kastle
// @param {object} plan     - the spend_plan from prepare-spend
// @param {object} opts     - { intendedDest, networkId, walletNetworkId, signerXonly }
//        walletNetworkId is the Kastle NetworkId string (mainnet).
// @returns {Promise<{ signatures: [{index, signature_hex}] }>}
export async function signWithKastle(provider, plan, opts = {}) {
  if (!provider || typeof provider.signTx !== 'function') {
    throw new Error('This wallet does not expose signTx and cannot sign a covenant spend. Use the recovery key tool.');
  }
  // FAIL-CLOSED (redeem-path P1): same up-front signer_xonly requirement as signWithKasware,
  // so the fail-closed verifyWalletSignedSpend below always has the named covenant key.
  if (!opts.signerXonly) {
    throw new Error('signWithKastle: opts.signerXonly (the covenant signer key from prepare-spend) is required; refusing to request a wallet signature that could not be verified.');
  }
  const walletNet = opts.walletNetworkId;
  if (!walletNet) {
    throw new Error('Kastle cannot sign on this network. Switch the wallet to mainnet, or use the recovery key tool.');
  }
  const { txJson, redeemHex } = await buildWalletSpendPayload(plan, opts);
  let signed;
  try {
    // scripts = the custom redeem scripts for non-standard / P2SH inputs (Kastle's documented
    // path). The field names are NOT interchangeable, verified in forbole/kastle:
    // lib/wallet/wallet-interface.ts -> ScriptOption = { inputIndex: number; scriptHex?: string; signType?: SignType }
    // lib/kaspa.ts -> SignType = keyof SIGN_TYPE = 'All' | 'None' | 'Single' | 'AllAnyOneCanPay' |...
    //   lib/wallet/account/hot-wallet-account.ts signTxInputWithScript() reads script.inputIndex
    //   and then indexes `tx.inputs[script.inputIndex].signatureScript`.
    // We previously sent `{ index: 0, scriptHex }`. Kastle's zod schema is
    // `z.array(z.custom<ScriptOption>())`, which validates NOTHING, so the malformed entry sailed
    // through to the signer, where `script.inputIndex` was undefined: the range guard
    // `tx.inputs.length <= undefined` is false (NaN comparison) so it passed, and the next line
    // dereferenced `tx.inputs[undefined].signatureScript` and threw. Every Kastle covenant redeem
    // failed inside the wallet, every time. `signType: 'All'` is Kastle's own default
    // (`toSignType(script.signType ?? "All")`) but is stated explicitly here so the sighash the
    // wallet commits to can never drift from the SIG_HASH_ALL the covenant script expects.
    signed = await provider.signTx(walletNet, txJson, [
      { inputIndex: 0, scriptHex: redeemHex, signType: 'All' },
    ]);
  } catch (e) {
    // Only an explicit capability refusal permits another review. A rejection,
    // a timeout or an ambiguous failure must never trigger a second request.
    if (typeof provider.signPskt === 'function' &&
        ['UNSUPPORTED_SCRIPT', 'UNSUPPORTED_P2SH', 'UNSUPPORTED_SCRIPT_TYPE'].includes(e?.code) &&
        !e.cancelled && !e.outcomeUnknown) {
      return signWithKasware(provider, plan, opts);
    }
    throw new Error(`The wallet could not sign this covenant spend (${e && e.message ? e.message : e}). This can happen when a wallet does not support custom P2SH covenant inputs. Use the recovery key tool.`, { cause: e });
  }
  const extracted = extractWalletSignatures(signed, [0], opts.signerXonly);
  const { signature_hex } = extracted[0];
  await verifyWalletSignedSpend(plan, signature_hex, opts);
  return { signatures: extracted };
}

// ── Deploy (funding-tx) signing ──────────────────────────────────────────────
// The deploy funding tx spends the deployer's OWN standard-address UTXOs into the covenant P2SH
// output (plus an optional change output back to the deployer), carrying the aa20+blake2b(redeem)
// +redeem deploy payload. prepare-deploy now returns a `deploy_plan` with every byte the browser
// needs to rebuild THIS exact unsigned funding tx (the same tx the server computed the per-input
// sighashes over), so a wallet (KasWare signPskt / Kastle signTx) can sign each input and the
// extracted signatures match the server's sighashes byte for byte.
//
// THE BROWSER IS THE ONLY THING CHECKING THIS. An earlier version of this note claimed
// "submit-deploy re-verifies each signature against the SAME stored unsigned tx, so a wallet that
// signs the wrong tx fails closed at submit". That is FALSE: submit_deploy_handler parses the hex,
// writes push65(sig) into each input's signature_script and calls submit_transaction, and performs
// no signature check of any kind. The claim mattered because a caller cited it to license skipping
// the local bind entirely. There is no backstop behind this file.
//
// So we fail closed here, by re-deriving each input's sighash locally (in pure JS,
// deployPlanSighashes) and verifying the wallet's extracted signature against the deployer's own
// x-only key before returning. The local rebuild derives every hashed field from the user's own
// intent: the covenant lock from a redeem the CALLER compiled on this device (never the plan's
// own redeem_hex, which would be checking the plan against itself), the payload from that same
// local redeem, the funding and change scripts from the funding key, and the amount from what the
// UI showed. A plan that lies cannot move both sides at once.

// Turn a server `script_public_key_hex` (version_u16 big-endian || script) into a wasm
// ScriptPublicKey. The server serializes SPKs exactly as ScriptPublicKey::from_bytes parses them
// (u16 BE version prefix), so rebuilding here is byte-identical to the on-chain spk.
function spkFromHex(ScriptPublicKey, spkHex) {
  const bytes = hexToBytes(spkHex);
  if (bytes.length < 2) throw new Error('deploy_plan: scriptPublicKey hex is too short');
  const version = (bytes[0] << 8) | bytes[1]; // big-endian u16
  const script = bytes.slice(2);
  return new ScriptPublicKey(version, script);
}

// Rebuild the EXACT unsigned funding Transaction from a deploy_plan. Mirrors buildUnsignedSpend but
// for the multi-input + payload + change-output funding shape. Each input carries its prev utxo
// (amount + spk) so the WALLET can compute the per-input sighash it signs; the outputs + payload
// are taken verbatim from the plan so the tx the wallet sees is value-identical to the server's.
//
// This is the transaction HANDED TO THE WALLET, not the transaction verification runs against.
// Verification recomputes the digests independently from the plan through deployPlanSighashes,
// which re-derives every hashed field rather than reading it, so a plan the wallet was willing
// to sign still has to survive that rebuild before anything is submitted.
export async function buildUnsignedDeploy(plan) {
  if (!plan || !Array.isArray(plan.inputs) || plan.inputs.length === 0) {
    throw new Error('buildUnsignedDeploy: deploy_plan.inputs is required');
  }
  if (!Array.isArray(plan.outputs) || plan.outputs.length === 0) {
    throw new Error('buildUnsignedDeploy: deploy_plan.outputs is required');
  }
  const k = await loadWasmDeploy();
  const { Transaction, ScriptPublicKey } = k;
  const inputs = plan.inputs.map((inp) => {
    if (!inp || inp.transaction_id === undefined || inp.index === undefined || inp.amount_sompi === undefined) {
      throw new Error('buildUnsignedDeploy: each input needs {transaction_id, index, amount_sompi}');
    }
    const outpoint = { transactionId: inp.transaction_id, index: inp.index >>> 0 };
    return {
      previousOutpoint: outpoint,
      signatureScript: new Uint8Array(0),
      sequence: 0n,
      sigOpCount: Number(inp.sig_op_count ?? 1),
      utxo: {
        outpoint,
        address: undefined,
        amount: BigInt(inp.amount_sompi),
        scriptPublicKey: spkFromHex(ScriptPublicKey, inp.prev_script_public_key_hex),
        blockDaaScore: 0n,
        isCoinbase: false,
      },
    };
  });
  const outputs = plan.outputs.map((o) => ({
    value: BigInt(o.value_sompi),
    scriptPublicKey: spkFromHex(ScriptPublicKey, o.script_public_key_hex),
  }));
  const payload = plan.payload_hex ? hexToBytes(plan.payload_hex) : new Uint8Array(0);
  return new Transaction({
    version: Number(plan.version ?? 0),
    inputs,
    outputs,
    lockTime: BigInt(plan.lock_time ?? 0),
    subnetworkId: new Uint8Array(20),
    gas: BigInt(plan.gas ?? 0),
    payload,
  });
}

// Lazy wasm access via the KAS signer bootstrap (kept behind a function so the pure helpers
// above stay wasm-free for CI). requireKaspaWasm INITIALIZES the wasm before returning it;
// the old bare import here was the 2026-08-12 "__wbindgen_add_to_stack_pointer" deploy outage.
async function loadWasmDeploy() {
  return requireKaspaWasm();
}

// Verify the wallet's extracted signature for funding input `idx` against the LOCALLY recomputed
// sighash for that input and the deployer's own x-only key. Fail-closed: if the wallet signed a
// different tx (other outputs, other payload, other input set) the signature does not verify and
// we refuse it.
//
// The sighash is passed in rather than recomputed here, because it must come from
// deployPlanSighashes, which derives every hashed field from the user's own intent. Verifying
// against a digest the SERVER supplied would prove only that the wallet signed what the server
// asked for, which is the hole this function exists to close.
function verifyDeployInputSigAt(sighashHex, idx, signatureHex, signerXonlyHex, diagnostic) {
  const sig = sig64Hex(signatureHex);
  const key = xonlyHex(signerXonlyHex);
  // DIAGNOSTIC, not a decision: it can only pick a better refusal message. The pre-activation
  // digest is never accepted, and the assert below is the only thing that can return.
  if (diagnostic
      && !schnorrVerifiesAgainst(sig, sighashHex, key)
      && schnorrVerifiesAgainst(sig, diagnostic, key)) {
    throw new Error(
      `The signature for funding input ${idx} was made under the older payload rule, which the network no longer accepts. `
      + 'Update the wallet extension, or fund this deploy with the in-browser key path.',
    );
  }
  return assertSchnorrVerifies(
    sig, sighashHex, key,
    `wallet deploy signature for input ${idx} does not verify against the funding tx; the wallet could not sign this deploy. Use the in-browser key path.`,
  );
}

// Fail-closed coverage check over a signature list, independent of the cryptography: every
// funding input must be signed exactly once, and no signature may claim an input that does not
// exist. Without this a single valid signature "verifies" a three-input funding transaction,
// because the verification loop only ever iterated the signatures it was handed.
// Returns the signatures with their index COERCED ONCE, so the verify loop and this check read
// the same value. They used to disagree: coverage validated Number(entry.index) while the loop
// subscripted with the raw field, so `"00"` or `" 1"` passed coverage and then indexed to
// undefined, surfacing on a money path as "undefined is not iterable" instead of a sentence. No
// alias ever reached a DIFFERENT valid slot, so this was noise rather than a hole, but a refusal
// the user cannot read is still a refusal that teaches them nothing.
function assertSignatureCoverage(signatures, inputCount, refusePrefix) {
  if (!Array.isArray(signatures) || signatures.length === 0) {
    throw new Error(`${refusePrefix} there are no signatures to check. A deploy with no signature is not a deploy.`);
  }
  const seen = new Set();
  const normalized = [];
  for (const entry of signatures) {
    const i = Number(entry && entry.index);
    if (!Number.isInteger(i) || i < 0 || i >= inputCount) {
      throw new Error(`${refusePrefix} a signature claims funding input ${entry && entry.index}, which is outside the ${inputCount} inputs of this transaction.`);
    }
    if (seen.has(i)) throw new Error(`${refusePrefix} two signatures claim funding input ${i}.`);
    seen.add(i);
    normalized.push({ index: i, signature_hex: entry.signature_hex });
  }
  if (seen.size !== inputCount) {
    throw new Error(`${refusePrefix} ${seen.size} of ${inputCount} funding inputs are signed. Every input must be signed before this can be broadcast.`);
  }
  return normalized;
}

// Sign a covenant DEPLOY (funding tx) with a connected wallet. Rebuilds the funding tx from
// prep.deploy_plan, hands it to the wallet (signing ALL inputs, since every input is the deployer's
// own P2PK), extracts the per-input 64-byte signatures, re-verifies each against the deployer's
// x-only key, and returns the { signatures: [{index, signature_hex}] } shape /submit-deploy expects.
// Throws an honest error (steering to the in-browser key path) if deploy_plan is absent or the
// wallet cannot sign; never returns a partial/unsafe signature.
//
// @param {object} provider - the connected wallet provider (window.kasware / window.kastle / OKX)
// @param {object} prep     - the prepare-deploy response (must include deploy_plan, signer_xonly)
// @param {object} opts     - { networkId, walletNetworkId?, intendedRedeemHex, deployerAddress,
//        stakeSompi }. All three of the last are REQUIRED, and were briefly optional, which made
// this path strictly weaker than the in-browser key path that supplies them: the lock
//        script went unchecked (so the stake could be locked to a covenant the user cannot open),
//        the amount went unchecked (so it could be the whole balance rather than what the UI
//        showed), and the funding key was only ever "some key the server named" rather than the
//        key behind the connected address. No caller was passing them, so none of those checks
//        ran on a single real wallet deploy.
// @returns {Promise<{ signatures: {index:number, signature_hex:string}[] }>}
export async function signDeployWithWallet(provider, prep, opts = {}) {
  const plan = prep && prep.deploy_plan;
  if (!plan) {
    throw new Error(
      'Wallet-extension deploy signing is unavailable: the deploy prepare step did not return a wallet-signable funding transaction (deploy_plan). Fund this deploy with the in-browser key path. (Wallet-signed REDEEM is fully supported.)',
    );
  }
  const signerXonly = prep.signer_xonly;
  if (!signerXonly) throw new Error('prepare-deploy did not return signer_xonly; cannot verify the wallet deploy signature');
  // Capability check FIRST (before any wasm rebuild): fail fast + keep the no-wallet path wasm-free.
  // It also comes before the intent checks below, because "this wallet cannot sign covenant
  // deploys" is the more useful first sentence when both are true.
  const hasPskt = !!(provider && typeof provider.signPskt === 'function');
  const hasSignTx = !!(provider && typeof provider.signTx === 'function');
  if (!hasPskt && !hasSignTx) {
    throw new Error('This wallet does not expose signPskt or signTx and cannot sign a covenant deploy. Use the in-browser key path.');
  }
  // THE CALLER'S OWN INTENT, all three required. Without them this path could only ever check
  // that a key the RESPONSE named had signed a transaction the RESPONSE described, which is a
  // circle. They arrive from the deploy page: the lock compiled in the browser, the connected
  // address, and the amount typed into the box.
  if (!opts.intendedRedeemHex) {
    throw new Error('Refusing to open your wallet: there is no locally built covenant to check this funding transaction against. Start the deploy again.');
  }
  if (!opts.deployerAddress) {
    throw new Error('Refusing to open your wallet: no connected funding address to check the funding transaction against. Reconnect the wallet that owns the funds.');
  }
  if (opts.stakeSompi === undefined || opts.stakeSompi === null) {
    throw new Error('Refusing to open your wallet: no intended amount to check the covenant lock against. Start the deploy again.');
  }
  // Rebuild and check the funding transaction BEFORE the popup opens. A plan we would refuse to
  // verify against must never cost the user a wallet prompt, and a signature we could not check
  // must never exist in the first place. This is pure JS and needs no wasm.
  const verifyOpts = {
    signerXonly,
    intendedRedeemHex: opts.intendedRedeemHex,
    deployerAddress: opts.deployerAddress,
    stakeSompi: opts.stakeSompi,
  };
  const sighashes = deployPlanSighashes(plan, verifyOpts);
  const tx = await buildUnsignedDeploy(plan);
  const indices = plan.inputs.map((_, i) => i);

  let txJson;
  try {
    if (typeof tx.serializeToSafeJSON === 'function') txJson = tx.serializeToSafeJSON();
    else if (typeof tx.toJSON === 'function') txJson = JSON.stringify(tx.toJSON());
    else txJson = JSON.stringify(tx);
  } catch {
    txJson = JSON.stringify(tx);
  }

  const SIG_HASH_ALL_TYPE = 1; // SighashType::All
  let signed;
  if (hasPskt) {
    // KasWare family (also OKX): sign EVERY input with SIG_HASH_ALL.
    try {
      signed = await provider.signPskt({
        txJsonString: txJson,
        options: { signInputs: indices.map((index) => ({ index, sighashType: SIG_HASH_ALL_TYPE })) },
      });
    } catch (e) {
      throw new Error(`The wallet could not sign this covenant deploy (${e && e.message ? e.message : e}). Use the in-browser key path.`, { cause: e });
    }
  } else if (hasSignTx) {
    // Kastle: the deploy inputs are standard P2PK (the deployer's own address), so no custom
    // `scripts` entry is needed; Kastle signs them like an ordinary send.
    const walletNet = opts.walletNetworkId;
    if (!walletNet) {
      throw new Error('Kastle cannot sign a deploy on this network. Switch the wallet to mainnet, or use the in-browser key path.');
    }
    try {
      signed = await provider.signTx(walletNet, txJson);
    } catch (e) {
      throw new Error(`The wallet could not sign this covenant deploy (${e && e.message ? e.message : e}). Use the in-browser key path.`, { cause: e });
    }
  }

  // Every funding input is the deployer's OWN P2PK, signed by the SAME key, so pass signerXonly to
  // read the right partialSigs entry on a real signPskt (and fall back to a finalized sigScript).
  const extracted = extractWalletSignatures(signed, indices, signerXonly);
  // Fail-closed: every funding input, exactly once, verifying against the deployer's own key over
  // the LOCALLY recomputed digest for that input.
  const covered = assertSignatureCoverage(extracted, sighashes.length, 'Refusing to submit this deploy:');
  const diagnostics = deployPlanPreActivationSighashes(plan, verifyOpts);
  for (const { index, signature_hex } of covered) {
    verifyDeployInputSigAt(sighashes[index], index, signature_hex, signerXonly, diagnostics[index]);
  }
  return { signatures: covered };
}

// ── The digests the IN-BROWSER key should sign ────────────────────────────────────────────────
// VERIFY, THEN SIGN. The in-browser key path used to sign `prep.inputs[i].sighash` - 32 raw bytes
// the server chose - and only afterwards rebuild the transaction to check them. That ordering
// leaves a class of attack open no later check can close: a response that omits deploy_plan (or a
// caller that skips the check) has already produced a valid signature by the user's own funding
// key over a transaction the server authored, and the server can broadcast it itself. With the
// order reversed, the same attack ends as a failed deploy instead of a drained address, because
// the signature over the attacker's digest is never created.
//
// This returns the digests to sign: the LOCALLY rebuilt ones. It also runs check (c), so a server
// whose advertised sighashes disagree with the transaction it described is refused here, before a
// pen ever touches paper. verifyDeployBeforeSubmit still runs afterwards and is still the gate;
// this only makes sure the thing being signed was ours to begin with.
//
// @param {object} prep - the prepare-deploy response (deploy_plan + inputs[])
// @param {object} opts - { signerXonly, intendedRedeemHex, deployerAddress, stakeSompi }
// @returns {string[]} one lowercase 64-hex digest per funding input, in input order
export function deployLocalSighashes(prep, opts = {}) {
  const plan = prep && prep.deploy_plan;
  if (!plan) {
    throw new Error('Refusing to sign: the deploy prepare step did not return a funding transaction this browser can rebuild and check (deploy_plan). Start the deploy again.');
  }
  const localSighashes = deployPlanSighashes(plan, opts);
  const advertised = Array.isArray(prep.inputs) ? prep.inputs : null;
  if (advertised) {
    if (advertised.length !== localSighashes.length) {
      throw new Error(`Refusing to sign: the prepare step advertised ${advertised.length} sighashes for a ${localSighashes.length}-input funding transaction.`);
    }
    advertised.forEach((entry, position) => {
      const i = Number(entry && entry.index !== undefined ? entry.index : position);
      if (!Number.isInteger(i) || i < 0 || i >= localSighashes.length) {
        throw new Error(`Refusing to sign: the prepare step advertised a sighash for funding input ${entry && entry.index}, which this transaction does not have.`);
      }
      if (String((entry && entry.sighash) || '').trim().toLowerCase() !== localSighashes[i]) {
        throw new Error(
          `Refusing to sign: the prepare step asked you to sign a different transaction than the one it described (funding input ${i}). `
          + 'Start the deploy again.',
        );
      }
    });
  }
  return localSighashes;
}

// ── Defensive pre-submit verification for the IN-BROWSER dev-key deploy path ──────────────────────
// The wallet path (signDeployWithWallet, above) already rebuilds the funding tx and re-verifies every
// signature. The raw in-browser dev-key path historically signed the server's per-input sighashes
// directly. This gives that path the SAME fail-closed guarantee WITHOUT changing how it signs: given
// the signatures it is about to submit, it
//   (a) PURELY asserts every funding output pays either the covenant P2SH (blake2b(redeem)) or change
//       back to the deployer's OWN address - so a server cannot redirect the deployer's UTXOs to a
//       third party; and
//   (b) re-verifies each signature against the LOCALLY-rebuilt tx's per-input sighash, so a server
//       that advertised a sighash for a different tx is refused before broadcast.
// BOTH checks always run, and BOTH can only refuse. There is no build in which the cryptographic
// bind is skipped: it is pure JS now, so "this build cannot verify signatures" is not a state that
// exists any more, and the sentence that used to describe it here was the fail-open written down.
// The two checks are also not redundant. (a) catches an output paying a third party even when the
// digests agree; (b) catches a server that described one transaction and stored another.
//
// (c) is OPTIONAL and runs only when the caller passes the sighashes the server advertised: each
// one must equal the locally recomputed digest for its input. That is a DIFFERENT fact from (b).
// (b) says "the signature I hold is over MY transaction". (c) says "the transaction the server
// will broadcast is MY transaction" - which matters most on the in-browser key path, where the key
// signed the server's digest, so (c) is what makes (b) meaningful there.
//
// @param {object} deployPlan - prepare-deploy's `deploy_plan`
// @param {{index:number, signature_hex:string}[]} signatures - the sigs about to be submitted
// @param {{ signerXonly?:string, intendedRedeemHex:string, deployerAddress:string,
// stakeSompi:bigint|number|string,
// serverSighashes?:{index:number, sighash:string}[] }} opts
// @returns {Promise<true>} or THROWS a fail-closed error.
export async function verifyDeployBeforeSubmit(deployPlan, signatures, opts = {}) {
  const { signerXonly, intendedRedeemHex, deployerAddress, stakeSompi, serverSighashes } = opts;
  if (!deployPlan || typeof deployPlan !== 'object') {
    throw new Error('Refusing to submit: prepare-deploy did not return a verifiable deploy_plan.');
  }
  if (!deployerAddress) throw new Error('verifyDeployBeforeSubmit: deployerAddress is required.');
  // The covenant lock the CALLER built on this device. Everything below is checked against THIS,
  // never against deploy_plan.redeem_hex: deriving the expected lock from the same field that
  // supplies it makes the check a tautology that any self-consistent plan satisfies, including
  // one that locks the whole stake under a key the user has never seen.
  const localRedeemHex = String(intendedRedeemHex || '').trim().toLowerCase();
  if (!/^([0-9a-f]{2})+$/.test(localRedeemHex)) {
    throw new Error('Refusing to submit: there is no locally built covenant to check this funding transaction against. Start the deploy again.');
  }
  const planRedeemHex = String(deployPlan.redeem_hex || '').trim().toLowerCase();
  if (!planRedeemHex) throw new Error('Refusing to submit: deploy_plan has no redeem_hex to check the covenant lock against.');
  if (planRedeemHex !== localRedeemHex) {
    throw new Error('This funding would pay a different covenant than the one you built. Nothing was signed.');
  }

  // (1) PURE, fail-closed output check. A version-0 scriptPublicKey hex is the big-endian u16 version
  //     ('0000') followed by the script bytes, exactly how prepare_deploy_handler serializes each
  //     output. The covenant lock is P2SH(redeem); change (if any) returns to the deployer's script.
  const covenantSpk = ('0000' + expectedP2shScriptHex(hexToBytes(localRedeemHex))).toLowerCase();
  const deployerSpk = ('0000' + outputScriptForAddress(deployerAddress).scriptHex).toLowerCase();
  const outs = Array.isArray(deployPlan.outputs) ? deployPlan.outputs : [];
  if (outs.length === 0 || outs.length > 2) {
    throw new Error(`Refusing to submit: funding tx has ${outs.length} outputs (expected the covenant lock plus optional change).`);
  }
  let covenantValue = null;
  for (const o of outs) {
    const spk = String(o.script_public_key_hex || '').toLowerCase();
    if (spk === covenantSpk) { covenantValue = BigInt(o.value_sompi); continue; }
    if (spk === deployerSpk) continue;
    throw new Error('Refusing to submit: a funding output pays neither the covenant P2SH nor your own change address (a redirected deploy).');
  }
  if (covenantValue === null) {
    throw new Error('Refusing to submit: no funding output locks to the covenant P2SH (blake2b(redeem)).');
  }
  if (stakeSompi === undefined || stakeSompi === null) {
    throw new Error('Refusing to submit: no intended amount to check the covenant lock against. Start the deploy again.');
  }
  if (covenantValue !== BigInt(stakeSompi)) {
    throw new Error(`Refusing to submit: the covenant lock is ${covenantValue} sompi, not your ${stakeSompi}.`);
  }

  // (2) Cryptographic bind. This, not the output check in (1), is the money-critical step: the
  // signer signs the server-provided per-input sighash, which the server controls independently
  // of deploy_plan, so only re-verifying the submitted signatures against a LOCALLY rebuilt
  // transaction binds what was signed to an honest one.
  //
  // THIS USED TO FAIL OPEN. The single line
  //     if (!signerXonly || !Array.isArray(signatures) || signatures.length === 0) return true;
  // returned TRUE, meaning "verified", from inside the function whose entire job is the bind,
  // whenever the signer key was absent. Signatures with no key to check them against is the
  // exact state a refusal exists for. All three conditions are now refusals with their own
  // message, and none of them can reach the return.
  if (!Array.isArray(signatures) || signatures.length === 0) {
    throw new Error('Refusing to submit: there are no signatures to check. A deploy with no signature is not a deploy.');
  }
  if (!signerXonly) {
    throw new Error(
      'Refusing to submit: there is no signer key to check these signatures against, so nothing binds them to your funding transaction. '
      + 'Reconnect the wallet that owns the funding address and try the deploy again.',
    );
  }

  const planInputs = Array.isArray(deployPlan.inputs) ? deployPlan.inputs : [];
  if (planInputs.length === 0) {
    throw new Error('Refusing to submit: the deploy_plan carries no funding inputs to check the signatures against.');
  }
  // Every funding input signed exactly once. Without this a single valid signature passes local
  // verification for a multi-input funding transaction, because the loop below only iterates the
  // signatures it was handed.
  const covered = assertSignatureCoverage(signatures, planInputs.length, 'Refusing to submit:');

  const rebuildOpts = { signerXonly, intendedRedeemHex: localRedeemHex, deployerAddress, stakeSompi };
  const localSighashes = deployPlanSighashes(deployPlan, rebuildOpts);

  // (c) The server told the truth about what it stored. A mismatch means the digest it asked for
  // is not the digest of the transaction it described, so the signature binds to something we
  // cannot see. Only runs when the caller passes the advertised values.
  //
  // WHAT (c) IS NOT. It compares the server's advertised digest to the local one, and a server
  // that substitutes the covenant lock computes its digests over that same substituted
  // transaction, so both sides move together and (c) passes. Only the redeem comparison above
  // catches that. (c) catches a DIFFERENT liar: one that describes one transaction and stores
  // another. Do not let it stand in for the lock check.
  if (Array.isArray(serverSighashes)) {
    if (serverSighashes.length !== localSighashes.length) {
      throw new Error(`Refusing to submit: the prepare step advertised ${serverSighashes.length} sighashes for a ${localSighashes.length}-input funding transaction.`);
    }
    const seen = new Set();
    for (const entry of serverSighashes) {
      const i = Number(entry && entry.index);
      if (!Number.isInteger(i) || i < 0 || i >= localSighashes.length) {
        throw new Error(`Refusing to submit: the prepare step advertised a sighash for funding input ${entry && entry.index}, which this transaction does not have.`);
      }
      if (seen.has(i)) throw new Error(`Refusing to submit: the prepare step advertised two sighashes for funding input ${i}.`);
      seen.add(i);
      if (String(entry.sighash || '').trim().toLowerCase() !== localSighashes[i]) {
        throw new Error(
          `Refusing to submit: the prepare step asked you to sign a different transaction than the one it described (funding input ${i}). `
          + 'Start the deploy again.',
        );
      }
    }
  }

  const diagnostics = deployPlanPreActivationSighashes(deployPlan, rebuildOpts);
  for (const { index, signature_hex } of covered) {
    verifyDeployInputSigAt(localSighashes[index], index, signature_hex, signerXonly, diagnostics[index]);
  }
  return true;
}
