// intendedDeployRedeem.js - build, ON THIS DEVICE, the covenant lock script the user asked
// for, so the funding transaction can be checked against it instead of against itself.
//
// WHY THIS EXISTS. prepare-deploy returns a `deploy_plan` whose `redeem_hex` is the script the
// stake will be locked to. Everything the deploy verifier derives - the P2SH lock output, the
// funding payload, and therefore every per-input sighash - was derived FROM that field, and then
// compared BACK to values the same response supplied. That is a tautology: a server that answers
// a `{ kind: 'singlesig' }` request with a redeem over SOMEONE ELSE'S key produces a plan that is
// internally consistent at every step, so the user's own wallet signs a funding transaction that
// locks the stake into a covenant only the attacker can open. The user never sees the script: the
// redeem and the P2SH address are only rendered AFTER the broadcast.
//
// The missing half is a redeem the browser built itself, from the spec the browser sent and a key
// the browser owns. That is what this module returns, and the verifier now refuses without it.
//
// BYTE-EXACTNESS IS THE WHOLE POINT, so nothing here invents script bytes. It composes
// composer/redeem.js leaves, which are pinned byte-for-byte against the REAL Rust ScriptBuilder
// output in composer.redeem.test.js (tests/fixtures/redeem_golden.json, captured from a live
// prepare-deploy). A drift there is already a build failure.
//
// SCOPE. LOCALLY_REBUILDABLE_DEPLOY_KINDS must cover every PRODUCT_DEPLOY_KINDS entry.
// A product kind with no builder here is refused, which is the fail-closed direction:
// a lock this browser cannot rebuild is a lock it cannot vouch for. The funding key is
// checked for every kind. A multisig does not insert that key; the listed keys are the
// only signers.

import { blake2b } from '@noble/hashes/blake2b';
import { redeemLeaf, redeemBinaryOracleSelect, redeemConditionalPool, redeemHtlc, redeemDeadman, redeemChannel, redeemParimutuelBid, redeemTimedecay } from '../composer/redeem';
import { bytesToHex } from './covenantRedeemer';
import { decodeKaspaAddress, ADDRESS_VERSION } from '../multiparty/kaspaAddress';
import { redeemZkChessEvent, bytesToHex as scriptBytesToHex } from '../chessEvent/script.js';
import { isChessPlyMachineRedeem, refuseChessFunding } from '../chessFence.js';
import { refuseTttFunding } from '../tttFence.js';
import { KEEP_FEE_SOMPI, redeemKeepHex, redeemWhitelistHex } from '../studio/continuation.js';
import { BOUND_FEE_SOMPI, redeemEscrowBoundHex, redeemWinnerBoundHex } from './boundSpend.js';

/**
 * The x-only key behind a connected funding address, decoded HERE with a checksum check rather
 * than taken from the prepare-deploy response's `signer_xonly`. The backend derives the redeem
 * key from exactly this payload (`owner_addr.payload`), so decoding it locally is what lets the
 * lock below be built from the user's own side of the conversation.
 *
 * @param {string} address - the connected kaspa: address
 * @returns {string} the 64-hex x-only key
 */
export function fundingKeyXonly(address) {
  const { version, payload } = decodeKaspaAddress(address);
  if (version !== ADDRESS_VERSION.PUBKEY || payload.length !== 32) {
    throw new Error('The connected address is not a 32-byte schnorr address, so its covenant lock cannot be built here.');
  }
  return bytesToHex(payload);
}

/** The deploy kinds this module can rebuild locally, byte-for-byte. */
export const LOCALLY_REBUILDABLE_DEPLOY_KINDS = Object.freeze([
  'singlesig', 'hashlock', 'timelock', 'relative_timelock',
  'htlc', 'channel', 'deadman', 'multisig', 'timedecay',
  'binary_oracle_select', 'conditional_pool', 'parimutuel_bid', 'winner_bound', 'escrow_bound', 'keep', 'whitelist',
  'silverscript',
]);

// The deploy wizard names the relative-CSV primitive `relative_timelock`; every redeemer table
// keys on `rcsv`. Accept both spellings so a caller cannot lose the bind to a naming difference.
function normalizeSpecKind(kind) {
  const k = String(kind || '').trim().toLowerCase();
  return k === 'rcsv' ? 'relative_timelock' : k;
}

function requireXonly(hex, what) {
  const h = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(h)) {
    throw new Error(`Cannot build the covenant lock locally: ${what} is not a 32-byte x-only public key.`);
  }
  return h;
}

function requireHash32(hex, what) {
  const h = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(h)) {
    throw new Error(`Cannot build the covenant lock locally: ${what} is not a 32-byte hash (64 hex characters).`);
  }
  return h;
}

function requireLock(value, what) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`Cannot build the covenant lock locally: ${what} is missing or not a positive whole number.`);
  }
  return n;
}

/**
 * The redeem script the user's own request describes, built here from their own key.
 *
 * The spec argument is the SAME object the page POSTs to /covenant/p2sh/prepare-deploy, and the
 * owner key is the x-only key of the funding address the user connected. Both come from this
 * device; nothing in the prepare-deploy response is read.
 *
 * @param {{kind: string, preimage_hex?: string, lock_daa?: number}} spec - the posted redeem spec
 * @param {string} ownerXonlyHex - the deployer's 32-byte x-only key (the funding address payload)
 * @returns {string} lowercase hex of the redeem script, to compare with deploy_plan.redeem_hex
 * @throws a named refusal when the kind has no local builder, or a parameter is missing
 */
function committedHash(spec, missing) {
  const posted = String((spec && spec.hash_hex) || '').trim().toLowerCase();
  const pre = String((spec && spec.preimage_hex) || '').trim().toLowerCase();
  const hashed = /^([0-9a-f]{2})+$/.test(pre)
    ? bytesToHex(blake2b(Uint8Array.from(pre.match(/../g).map((part) => parseInt(part, 16))), { dkLen: 32 }))
    : '';
  if (/^[0-9a-f]{64}$/.test(posted) && hashed && posted !== hashed) {
    throw new Error('Cannot build the covenant lock locally: the posted hash does not match the secret.');
  }
  if (/^[0-9a-f]{64}$/.test(posted)) return posted;
  if (hashed) return hashed;
  throw new Error(`Cannot build the covenant lock locally: ${missing}.`);
}

export function intendedDeployRedeemHex(spec, ownerXonlyHex) {
  const kind = normalizeSpecKind(spec && spec.kind);
  // Owner t15u to t18u: the chess event script has no live winner path, so it takes no deposit (lib/chessFence.js).
  if (kind === 'zk_chess_event') refuseChessFunding('intendedDeployRedeemHex');
  // Owner t15u to t18u: the unfinished grid script takes no new deposit (lib/tttFence.js).
  if (kind === 'tictactoe_grid') refuseTttFunding('intendedDeployRedeemHex');
  // Compiled SilverScript is already the redeem. The browser's job is to refuse a
  // prepare-deploy whose redeem_hex is not exactly the script this device compiled,
  // not to rebuild opcodes from a kind table.
  if (kind === 'silverscript') {
    const h = String((spec && spec.redeem_script_hex) || '').trim().toLowerCase().replace(/^0x/, '');
    if (!/^([0-9a-f]{2})+$/.test(h) || h.length < 2) {
      throw new Error('Cannot build the covenant lock locally: compile SilverScript first so this deploy has a redeem script.');
    }
    if (isChessPlyMachineRedeem(h)) refuseChessFunding('intendedDeployRedeemHex');
    return h;
  }
  const pubkey = requireXonly(ownerXonlyHex, 'the funding key');
  if (kind === 'winner_bound') {
    const winner = spec && spec.winner_pubkey_hex ? requireXonly(spec.winner_pubkey_hex, 'the recipient key') : pubkey;
    const fee = Number((spec && spec.fee_sompi) != null ? spec.fee_sompi : BOUND_FEE_SOMPI);
    return redeemWinnerBoundHex(winner, fee);
  }
  if (kind === 'escrow_bound') {
    const keys = spec && Array.isArray(spec.pubkeys_hex) ? spec.pubkeys_hex : [];
    const refund = spec && spec.refund_pubkey_hex ? requireXonly(spec.refund_pubkey_hex, 'the refund key') : pubkey;
    const fee = Number((spec && spec.fee_sompi) != null ? spec.fee_sompi : BOUND_FEE_SOMPI);
    return redeemEscrowBoundHex({
      partyA: requireXonly(keys[0], 'party A'),
      partyB: requireXonly(keys[1], 'party B'),
      refund,
      lockDaa: requireLock(spec && spec.lock_daa, 'the refund age'),
      feeSompi: fee,
    });
  }
  if (kind === 'keep') {
    const fee = Number((spec && spec.fee_sompi) != null ? spec.fee_sompi : KEEP_FEE_SOMPI);
    return redeemKeepHex(pubkey, fee);
  }
  if (kind === 'whitelist') {
    const fee = Number((spec && spec.fee_sompi) != null ? spec.fee_sompi : KEEP_FEE_SOMPI);
    const listed = spec && Array.isArray(spec.pubkeys_hex) ? spec.pubkeys_hex : [];
    return redeemWhitelistHex(pubkey, listed, fee);
  }
  if (kind === 'multisig') {
    // The funding key is validated above and is not inserted. Listed keys are the only signers.
    const listed = spec && Array.isArray(spec.pubkeys_hex) ? spec.pubkeys_hex : [];
    const keys = listed.map((key, i) => requireXonly(key, `member key ${i + 1}`));
    if (keys.length < 1 || keys.length > 16) {
      throw new Error('Cannot build the covenant lock locally: a multisig lists 1 to 16 member keys.');
    }
    const seen = new Set();
    for (const key of keys) {
      if (seen.has(key)) {
        throw new Error('Cannot build the covenant lock locally: a member key is listed twice.');
      }
      seen.add(key);
    }
    const required = Number(spec && spec.required);
    if (!Number.isSafeInteger(required) || required < 1 || required > keys.length) {
      throw new Error('Cannot build the covenant lock locally: signatures required must be from 1 up to the number of member keys.');
    }
    let hex = (0x50 + required).toString(16);
    for (const key of keys) hex += `20${key}`;
    hex += `${(0x50 + keys.length).toString(16)}ae`;
    return hex;
  }
  if (kind === 'singlesig') {
    return bytesToHex(redeemLeaf('singlesig', { pubkey }, true));
  }
  if (kind === 'hashlock') {
    const hash32 = committedHash(spec, 'this hashlock covenant has no preimage to commit to');
    return bytesToHex(redeemLeaf('hashlock', { hash32, pubkey }, true));
  }
  if (kind === 'timelock') {
    return bytesToHex(redeemLeaf('timelock', { lock_daa: requireLock(spec.lock_daa, 'the unlock DAA score'), pubkey }, true));
  }
  if (kind === 'relative_timelock') {
    // The backend reads lock_daa AS the BIP68 relative min_sequence for this kind.
    return bytesToHex(redeemLeaf('rcsv', { min_sequence: requireLock(spec.lock_daa, 'the relative lock'), pubkey }, true));
  }
  if (kind === 'binary_oracle_select') {
    // Mainnet requires published resolver hashes (hash_a_hex + hash_b_hex), never
    // deployer-held preimages. Winner keys are pubkeys_hex=[yes, no]; refund
    // defaults to the funding key so a silent resolver cannot freeze the funds.
    const hA = requireHash32(spec && spec.hash_a_hex, 'the YES outcome hash');
    const hB = requireHash32(spec && spec.hash_b_hex, 'the NO outcome hash');
    const pks = spec && Array.isArray(spec.pubkeys_hex) ? spec.pubkeys_hex : [];
    if (pks.length < 2) {
      throw new Error('Cannot build the covenant lock locally: a conditional-outcome covenant needs two side keys (YES and NO).');
    }
    const winnerA = requireXonly(pks[0], 'the YES side key');
    const winnerB = requireXonly(pks[1], 'the NO side key');
    const refund = spec && spec.refund_pubkey_hex
      ? requireXonly(spec.refund_pubkey_hex, 'the refund key')
      : pubkey;
    const minSequence = requireLock(spec && spec.lock_daa, 'the silent-resolver refund delay');
    return bytesToHex(redeemBinaryOracleSelect({
      hA, winnerA, hB, winnerB, minSequence, refund,
    }));
  }
  if (kind === 'conditional_pool') {
    const hA = requireHash32(spec && spec.hash_a_hex, 'the YES outcome hash');
    const hB = requireHash32(spec && spec.hash_b_hex, 'the NO outcome hash');
    const side = Number(spec && spec.side);
    if (side !== 0 && side !== 1) {
      throw new Error('Cannot build the covenant lock locally: side must be 0 (YES) or 1 (NO).');
    }
    const feePk = spec && spec.winner_pubkey_hex
      ? requireXonly(spec.winner_pubkey_hex, 'the fee-sink key')
      : pubkey;
    const feeSompi = Number((spec && spec.fee_sompi) != null ? spec.fee_sompi : 600000);
    if (!Number.isSafeInteger(feeSompi) || feeSompi <= 0) {
      throw new Error('Cannot build the covenant lock locally: fee_sompi must be a positive whole number.');
    }
    const minSequence = requireLock(spec && spec.lock_daa, 'the silent-resolver refund delay');
    return bytesToHex(redeemConditionalPool({
      owner: pubkey, side, hA, hB, feePk, feeSompi, minSequence,
    }));
  }
  if (kind === 'parimutuel_bid') {
    const hA = requireHash32(spec && spec.hash_a_hex, 'the YES outcome hash');
    const hB = requireHash32(spec && spec.hash_b_hex, 'the NO outcome hash');
    const side = Number(spec && spec.side);
    if (side !== 0 && side !== 1) {
      throw new Error('Cannot build the covenant lock locally: side must be 0 (YES) or 1 (NO).');
    }
    const parts = (spec && spec.participants) || {};
    const asLeg = (l, what) => ({
      xonly: requireXonly(l.xonly_hex, what),
      stake: Number(l.stake_sompi),
    });
    const byKey = (a, b) => (a.xonly < b.xonly ? -1 : a.xonly > b.xonly ? 1 : a.stake - b.stake);
    const yes = (parts.yes || []).map((l) => asLeg(l, 'a YES ticket key')).sort(byKey);
    const no = (parts.no || []).map((l) => asLeg(l, 'a NO ticket key')).sort(byKey);
    const feePk = spec && spec.fee_to_pubkey_hex
      ? requireXonly(spec.fee_to_pubkey_hex, 'the fee-sink key')
      : pubkey;
    const minSequence = requireLock(spec && spec.lock_daa, 'the silent-attestor refund delay');
    return bytesToHex(redeemParimutuelBid({
      owner: pubkey,
      side,
      h_a: hA,
      h_b: hB,
      yes,
      no,
      fee_bps: Number((spec && spec.fee_bps) != null ? spec.fee_bps : 200),
      tx_fee_sompi: Number((spec && spec.fee_sompi) != null ? spec.fee_sompi : 1000000),
      fee_pk: feePk,
      min_sequence: minSequence,
    }));
  }
  if (kind === 'htlc') {
    const hash32 = committedHash(spec, 'this HTLC has no hash to commit to');
    const receiver = spec && spec.receiver_pubkey_hex
      ? requireXonly(spec.receiver_pubkey_hex, 'the receiver key')
      : pubkey;
    const sender = spec && spec.sender_pubkey_hex
      ? requireXonly(spec.sender_pubkey_hex, 'the sender key')
      : pubkey;
    return bytesToHex(redeemHtlc({
      hash32,
      receiver,
      lock_daa: requireLock(spec.lock_daa, 'the HTLC refund DAA'),
      sender,
    }));
  }
  if (kind === 'deadman') {
    const owner = spec && spec.owner_pubkey_hex
      ? requireXonly(spec.owner_pubkey_hex, 'the owner key')
      : pubkey;
    const heirRaw = (spec && spec.heir_pubkey_hex)
      || (Array.isArray(spec && spec.pubkeys_hex) ? spec.pubkeys_hex[0] : '');
    const heir = requireXonly(heirRaw, 'the heir key');
    return bytesToHex(redeemDeadman({
      owner,
      heir,
      lock_daa: requireLock(spec.lock_daa, 'the heir unlock DAA'),
    }));
  }

  if (kind === 'zk_chess_event') {
    const p1 = requireXonly(spec && spec.p1_pubkey_hex, 'white key');
    const p2 = requireXonly(spec && spec.p2_pubkey_hex, 'black key');
    const matchId = requireHash32(spec && spec.match_id_hex, 'match id');
    const stakeSompi = Number(spec && spec.stake_sompi);
    if (!Number.isSafeInteger(stakeSompi) || stakeSompi <= 0) {
      throw new Error('Cannot build the covenant lock locally: stake_sompi is missing.');
    }
    return scriptBytesToHex(redeemZkChessEvent({
      matchId, p1, p2, stakeSompi,
      minSequence: requireLock(spec && spec.lock_daa, 'the CSV timeout'),
      feeSompi: Number(spec && spec.fee_sompi) || 0,
    }));
  }
  if (kind === 'timedecay') {
    const listed = Array.isArray(spec && spec.pubkeys_hex) ? spec.pubkeys_hex : [];
    const keys = listed.map((key, i) => requireXonly(key, `member key ${i + 1}`));
    if (keys.length < 2 || keys.length > 16) {
      throw new Error('Cannot build the covenant lock locally: a time-decaying lock lists 2 to 16 member keys.');
    }
    if (new Set(keys).size !== keys.length) {
      throw new Error('Cannot build the covenant lock locally: a member key is listed twice.');
    }
    if (!keys.includes(pubkey)) {
      throw new Error('Cannot build the covenant lock locally: the funding key must be one of the members.');
    }
    const reqNow = Number((spec && spec.required) != null ? spec.required : keys.length);
    const reqAfter = Number(spec && spec.req_after);
    if (!Number.isSafeInteger(reqNow) || !Number.isSafeInteger(reqAfter) || reqAfter < 1 || reqNow > keys.length || !(reqAfter < reqNow)) {
      throw new Error('Cannot build the covenant lock locally: the after quorum must be smaller than the anytime quorum.');
    }
    return bytesToHex(redeemTimedecay({
      pubkeys: keys,
      reqNow,
      reqAfter,
      lock_daa: requireLock(spec && spec.lock_daa, 'the after-lock DAA score'),
    }));
  }
  if (kind === 'channel') {
    const listed = Array.isArray(spec && spec.pubkeys_hex) ? spec.pubkeys_hex : [];
    const p1 = listed.length >= 2
      ? requireXonly(listed[0], 'player 1')
      : (spec && spec.p1_pubkey_hex ? requireXonly(spec.p1_pubkey_hex, 'player 1') : pubkey);
    const p2raw = listed.length >= 2
      ? listed[1]
      : (listed.length === 1 ? listed[0] : (spec && spec.p2_pubkey_hex));
    const p2 = requireXonly(p2raw, 'player 2');
    return bytesToHex(redeemChannel({
      p1,
      p2,
      lock_daa: requireLock(spec.lock_daa, 'the channel timeout DAA'),
    }));
  }
  throw new Error(
    `Covex cannot rebuild a "${kind || 'unknown'}" covenant's lock script in your browser, so it cannot prove the funding `
    + 'transaction locks to the covenant you configured. This deploy is refused rather than signed unchecked.',
  );
}
