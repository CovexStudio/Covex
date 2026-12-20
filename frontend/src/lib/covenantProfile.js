// covenantProfile.js - what does THIS covenant actually do?
//
// WHY THIS FILE EXISTS
// The Studio suggested a starter layout by calling matchTemplate(), which lowercased ONE
// string and asked whether it CONTAINED a keyword. Every Covex deploy writes
// covenant_type = "p2sh-<kind>", so:
//
//     p2sh-hashlock          -> "vesting-timelock"   (contains "lock")
//     p2sh-timelock          -> "vesting-timelock"   (right, by luck)
//     p2sh-relative_timelock -> "vesting-timelock"   (wrong period, same page)
//     p2sh-singlesig         -> "generic-covenant"
//     p2sh-multisig          -> "generic-covenant"
//     p2sh-htlc              -> "generic-covenant"
//
// Four of six wrong or unhelpful. A covenant that releases on a SECRET was being handed the
// page for a covenant that releases on a DATE, which is not a cosmetic mismatch: those two
// pages have to tell a visitor completely different things about how their money comes back.
//
// So this module reads the covenant itself. In priority order it uses:
//   1. the REDEEM SCRIPT BYTES, which are the only thing Kaspa consensus actually enforces;
//   2. the indexed redeem_kind / covenant_type, when the script is not on record;
//   3. nothing, in which case it says so.
//
// THE HONESTY RULE THIS MODULE EXISTS TO KEEP
// A covenant page is a money surface. This module may never state as fact something the
// chain does not prove. When the redeem script is absent (the dominant production row is an
// imported, crawled covenant with no script on record, ~78k of them) the profile says
// `confidence: 'record'` or `'none'` and moves the claim into `unknowns` rather than
// dressing a guess up as a reading. A caller that renders `unknowns` is telling the truth;
// a caller that hides them is not.
//
// EVERY LOCK COVEX DEPLOYS ALSO REQUIRES THE DEPLOYER'S KEY. A hashlock is "the secret AND
// your key", never "the secret instead of your key", so a leaked secret cannot move funds.
// The release sentences below say this because getting it backwards would be the single most
// dangerous copy on the page.

import { indexedLockOpensHolding } from './lockHash.js';
import { cltvScoresFromRedeem } from './liveTrackers.js';
import { OPCODES, expectedP2shScriptHex } from './redeemer/covenantRedeemer';
import { parseTimedecayRedeem } from './redeemer/timedecaySpend.js';
import { parseConditionalPool } from './redeemer/conditionalPoolSpend.js';
import { parseParimutuel } from './redeemer/parimutuelSpend.js';
import { parseBound } from './redeemer/boundSpend.js';

/** Normalized lowercase hex, or '' when there is nothing usable. */
const hex = (v) => String(v || '').toLowerCase().replace(/[^0-9a-f]/g, '');

/** Byte at hex position i (0-based BYTE index), or -1 past the end. */
const byteAt = (h, i) => {
  const p = i * 2;
  if (p + 2 > h.length) return -1;
  const v = parseInt(h.slice(p, p + 2), 16);
  return Number.isNaN(v) ? -1 : v;
};

const OP = OPCODES;

/**
 * Decode the minimal little-endian script number Kaspa pushes for a lock operand, the exact
 * inverse of composer/redeem.js scriptNumberLE. Returns null when the bytes are not a
 * plausible number push, which is a fact the caller reports rather than a zero it invents.
 */
export function readScriptNumberLE(hexBytes) {
  const h = hex(hexBytes);
  if (!h) return 0;
  if (h.length % 2) return null;
  let v = 0n;
  for (let i = h.length - 2; i >= 0; i -= 2) {
    v = (v << 8n) | BigInt(parseInt(h.slice(i, i + 2), 16));
  }
  // scriptNumberLE appends a 0x00 byte when the top bit would read as a sign bit; that is
  // already handled by reading the whole run unsigned.
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Walk one canonical data push at BYTE offset `i`.
 * Returns { data, next } or null when the opcode at i is not a data push this module reads.
 * Only the direct OpData1..OpData75 form is decoded, which is the only form
 * composer/redeem.js emits for the locks Covex deploys.
 */
function readPush(h, i) {
  const op = byteAt(h, i);
  // The EMPTY push. scriptNumberLE(0) returns zero bytes, so a lock operand of 0 is pushed
  // as OpFalse and carries no data at all. Rejecting it here made a timelock committed at
  // DAA 0 fall through to "undisclosed", which is the wrong answer for a script this module
  // can read perfectly well. A zero-length push decodes to the number 0.
  if (op === OP.OpFalse) return { data: '', next: i + 1 };
  if (op < OP.OpData1 || op > OP.OpData75) return null;
  const len = op;
  const start = (i + 1) * 2;
  const end = start + len * 2;
  if (end > h.length) return null;
  return { data: h.slice(start, end), next: i + 1 + len };
}

// ── The kinds this module distinguishes ──────────────────────────────────────────────────
// `title` names it for a person. `summary` says what it does in one sentence a
// non-technical visitor can act on. `release` says who can open it and exactly when, and is
// the most safety-critical string in the file.
export const KINDS = Object.freeze({
  singlesig: {
    title: 'Single-key lock',
    summary: 'Funds are locked to one key. Only the holder of that key can release them.',
    release: 'The holder of the committed key, at any time, by signing.',
  },
  timelock: {
    title: 'Timelock',
    summary: 'Funds are locked until the network reaches a committed DAA score, then the key holder can release them.',
    release: 'The key holder, and only once the DAA score has been reached. Before that, consensus refuses the spend.',
  },
  relative_timelock: {
    title: 'Relative timelock',
    summary: 'Funds are locked for a number of blocks counted from when they were funded, then the key holder can release them.',
    release: 'The key holder, once the funding output is old enough to satisfy the committed block count.',
  },
  hashlock: {
    title: 'Hashlock',
    summary: 'Funds are locked behind a secret. Releasing them needs both that secret and the key.',
    release: 'The key holder, and only by also revealing a secret whose blake2b hash equals the committed one. The secret alone cannot move the funds.',
  },
  htlc: {
    title: 'Hash timelock (two paths)',
    summary: 'Funds can be released down one of two paths: a secret path, or a timeout path.',
    release: 'Whichever branch is satisfied first: the secret path while the secret is held, or the timeout path once its lock has passed. Both still require a signature.',
  },
  multisig: {
    title: 'Multisig',
    summary: 'Funds are locked to several keys and need more than one of them to agree before they move.',
    release: 'Any group of signers meeting the committed threshold.',
  },
  oracle_bound: {
    title: 'Resolver-bound covenant',
    summary: 'The coin stays in the script. Which way it settles depends on a secret the outcome provider discloses.',
    release: 'Whichever branch the committed secret opens, plus the signature that branch requires. Confirm the provider identity, relationship, and current status from the record.',
  },
  conditional_outcome: {
    title: 'Conditional outcome',
    summary: 'Funds sit in on-chain legs and settle to one side once the committed condition is disclosed.',
    release: 'The side whose committed hash is opened by the disclosed secret, under the script that holds each leg.',
  },
  keep: {
    title: 'Refreshing lock',
    summary: 'The owner can move this coin only back into the same lock, and each move pays the fee baked into the script.',
    release: 'The owner key. One output, this same script, for the input amount minus the baked fee.',
  },
  whitelist: {
    title: 'Pay list',
    summary: 'The owner can pay the whole amount, minus the baked fee, only to an address the script already lists.',
    release: 'The owner key. One output to a listed key, for the input amount minus the baked fee.',
  },
  winner_bound: {
    title: 'Pay one key',
    summary: 'This coin can be spent only to one key, for the amount minus the fee written in the script.',
    release: 'The named key signs. The output is that key, for the coin minus the baked fee.',
  },
  escrow_bound: {
    title: 'Two-key escrow',
    summary: 'Party A or party B can take this coin only to their own key. The funder can sign a return after it ages. That return does not bind the output.',
    release: 'Pay party A or party B, and the output is that key. The funder can sign a return once the coin has aged. The return does not bind the output.',
  },
  parimutuel_bid: {
    title: 'Parimutuel ticket',
    summary: 'This ticket belongs to a frozen roster. Settlement spends every ticket and pays the baked amounts. The owner can take this ticket back after it ages.',
    release: 'Settle spends every ticket in roster order. The preimage chooses YES or NO. Refund returns this ticket to its owner once the coin has aged.',
  },
  conditional_pool: {
    title: 'Two-ticket pool',
    summary: 'This ticket settles together with its pair. The winner receives both coins minus the baked fee. The owner can take this coin back after it ages.',
    release: 'Claim spends both tickets and pays the winning owner. Concede is the losing ticket in that same transaction. Refund returns this ticket to its owner once the coin has aged.',
  },
  timedecay: {
    title: 'Time-decaying multisig',
    summary: 'Several keys hold this coin. More of them can move it now. Fewer of them can move it after a DAA score.',
    release: 'The now arm needs the higher signature count at any time. The after arm needs the lower count once the DAA score is reached.',
  },
  deadman: {
    title: 'Dead-man switch',
    summary: 'The owner can move this coin at any time. If they stay quiet past the DAA lock, the heir key can take it.',
    release: 'The owner key at any time. The heir key after the committed DAA score. Both still have to sign.',
  },
  channel: {
    title: 'Two-key channel',
    summary: 'Both keys can close this coin together. After the DAA lock, the first key can take it alone.',
    release: 'Both committed keys together at any time. Party 1 after the committed DAA score.',
  },
  raffle_ten: {
    title: 'Ten-seat ticket board',
    summary: 'Ten tickets of 10 KAS. The script pays 98 KAS to the winning key and 2 KAS of fee. The seed returns to the creator. A refund after the DAA score pays every sold ticket back.',
    release: 'Draw: the creator secret and every ticket secret name one seat, then 98 KAS goes to that key. Refund: after the committed DAA score, each sold ticket returns 10 KAS and the seed returns.',
  },
  raffle_lucky: {
    title: 'Fifty-seat ticket board',
    summary: 'Fifty tickets of 1 KAS. The script pays 49 KAS to the winning key and 1 KAS of fee. The seed returns to the creator. A refund after the DAA score pays every sold ticket back.',
    release: 'Draw: the creator secret and every ticket secret name one seat, then 49 KAS goes to that key. Refund: after the committed DAA score, each sold ticket returns 1 KAS and the seed returns.',
  },
  chess_clock: {
    title: 'Clocked table',
    summary: 'Two equal seats. Thirty minutes each. The waiting side receives 98 percent.',
    release: 'A legal ply hops the lock. After a clock or mate, the waiting seat claims 98 percent. Two percent is the house fee.',
  },
  tictactoe_grid: {
    title: 'Grid table',
    summary: 'Two seats, three in a row. The waiting side receives 98 percent.',
    release: 'A mark hops the lock. After a win or clock, the winner claims 98 percent. Two percent stays in the house.',
  },
  silverscript: {
    title: 'Compiled contract',
    summary: 'Funds are governed by a compiled SilverScript contract. Inspect its entries and opcodes to see every spend path.',
    release: 'Satisfying one of the compiled entry branches in this redeem script.',
  },
  undisclosed: {
    title: 'Script commitment',
    summary: 'A P2SH commitment observed on chain. The script behind it has not been disclosed, so what releases it is not knowable from here.',
    release: 'Not knowable without the redeem script. Only whoever holds that script can say.',
  },
});

/** The locks a Covex deploy can put on chain today (deployLocks.js / MAINNET_CAPABLE_KINDS). */
export const DEPLOYABLE_KINDS = Object.freeze(['singlesig', 'timelock', 'relative_timelock', 'hashlock', 'binary_oracle_select', 'conditional_outcome', 'parimutuel_bid']);

// ── Script reading ───────────────────────────────────────────────────────────────────────
// Each shape below is the exact output of composer/redeem.js redeemLeaf(), which is itself
// pinned byte-for-byte against the Rust ScriptBuilder in composer.redeem.test.js. Reading
// them here rather than trusting a label means a covenant is described by what consensus
// will actually enforce.
//
// singlesig : 20 <32B key> ac
// hashlock : aa 20 <32B hash> 88 20 <32B key> ac
// timelock : <push n> b0 20 <32B key> ac
// rcsv : <push n> b1 20 <32B key> ac
// OR ladder : 63 <branch> 67 <branch> 68
// binary_oracle_select : 63 <hashlock> 67 63 <hashlock> 67 <rcsv> 68 68
//
function parseHashlockLeaf(h, i) {
  if (byteAt(h, i) !== OP.OpBlake2b) return null;
  const hashPush = readPush(h, i + 1);
  if (!hashPush || hashPush.data.length !== 64) return null;
  if (byteAt(h, hashPush.next) !== OP.OpEqualVerify) return null;
  const keyPush = readPush(h, hashPush.next + 1);
  if (!keyPush || keyPush.data.length !== 64) return null;
  if (byteAt(h, keyPush.next) !== OP.OpCheckSig) return null;
  return { hash: hashPush.data, pubkey: keyPush.data, next: keyPush.next + 1 };
}

function parseSinglesigLeaf(h, i) {
  const keyPush = readPush(h, i);
  if (!keyPush || keyPush.data.length !== 64) return null;
  if (byteAt(h, keyPush.next) !== OP.OpCheckSig) return null;
  return { pubkey: keyPush.data, next: keyPush.next + 1 };
}

function parseTimelockLeaf(h, i) {
  const numPush = readPush(h, i);
  if (!numPush) return null;
  if (byteAt(h, numPush.next) !== OP.OpCheckLockTimeVerify) return null;
  const keyPush = readPush(h, numPush.next + 1);
  if (!keyPush || keyPush.data.length !== 64) return null;
  if (byteAt(h, keyPush.next) !== OP.OpCheckSig) return null;
  return {
    lockDaa: readScriptNumberLE(numPush.data),
    pubkey: keyPush.data,
    next: keyPush.next + 1,
  };
}

function parse2of2Leaf(h, i) {
  const a = readPush(h, i);
  if (!a || a.data.length !== 64) return null;
  if (byteAt(h, a.next) !== OP.OpCheckSigVerify) return null;
  const b = readPush(h, a.next + 1);
  if (!b || b.data.length !== 64) return null;
  if (byteAt(h, b.next) !== OP.OpCheckSig) return null;
  return { p1: a.data, p2: b.data, next: b.next + 1 };
}

function parseDeadman(h) {
  if (byteAt(h, 0) !== OP.OpIf) return null;
  const owner = parseSinglesigLeaf(h, 1);
  if (!owner) return null;
  if (byteAt(h, owner.next) !== OP.OpElse) return null;
  const heir = parseTimelockLeaf(h, owner.next + 1);
  if (!heir) return null;
  if (byteAt(h, heir.next) !== OP.OpEndIf) return null;
  if ((heir.next + 1) * 2 !== h.length) return null;
  return {
    kind: 'deadman',
    params: { owner: owner.pubkey, heir: heir.pubkey, lockDaa: heir.lockDaa },
    evidence: 'the redeem script is the owner key now, or the heir key after a DAA lock',
    branchy: true,
  };
}

// Read only the whole recognized program. No product label, displayed title or
// deployment metadata participates in the spending decision.
export function readRoomProgram(redeemHex) {
  if (typeof redeemHex !== 'string' || !/^(?:[0-9a-f]{2}){1,10000}$/.test(redeemHex)) return null;
  try {
    return parseHtlcExact(redeemHex) || parseChannel(redeemHex) || parseDeadman(redeemHex);
  } catch {
    return null;
  }
}

function parseHtlcExact(h) {
  if (byteAt(h, 0) !== OP.OpIf) return null;
  const claim = parseHashlockLeaf(h, 1);
  if (!claim) return null;
  if (byteAt(h, claim.next) !== OP.OpElse) return null;
  const refund = parseTimelockLeaf(h, claim.next + 1);
  if (!refund) return null;
  if (byteAt(h, refund.next) !== OP.OpEndIf) return null;
  if ((refund.next + 1) * 2 !== h.length) return null;
  return {
    kind: 'htlc',
    params: {
      secretHash: claim.hash,
      receiver: claim.pubkey,
      sender: refund.pubkey,
      lockDaa: refund.lockDaa,
    },
    evidence: 'the redeem script is a secret path for the receiver, or a DAA timeout path for the sender. Both still require a signature',
    branchy: true,
  };
}

function parseChannel(h) {
  if (byteAt(h, 0) !== OP.OpIf) return null;
  const both = parse2of2Leaf(h, 1);
  if (!both) return null;
  if (byteAt(h, both.next) !== OP.OpElse) return null;
  const timeout = parseTimelockLeaf(h, both.next + 1);
  if (!timeout || timeout.pubkey !== both.p1) return null;
  if (byteAt(h, timeout.next) !== OP.OpEndIf) return null;
  if ((timeout.next + 1) * 2 !== h.length) return null;
  return {
    kind: 'channel',
    params: { p1: both.p1, p2: both.p2, lockDaa: timeout.lockDaa },
    evidence: 'the redeem script is both keys together, or party 1 after a DAA lock',
    branchy: true,
  };
}

function parseRcsvLeaf(h, i) {
  const numPush = readPush(h, i);
  if (!numPush) return null;
  if (byteAt(h, numPush.next) !== OP.OpCheckSequenceVerify) return null;
  const keyPush = readPush(h, numPush.next + 1);
  if (!keyPush || keyPush.data.length !== 64) return null;
  if (byteAt(h, keyPush.next) !== OP.OpCheckSig) return null;
  return {
    minSequence: readScriptNumberLE(numPush.data),
    pubkey: keyPush.data,
    next: keyPush.next + 1,
  };
}

function parseBinaryOracleSelect(h) {
  if (byteAt(h, 0) !== OP.OpIf) return null;
  const yes = parseHashlockLeaf(h, 1);
  if (!yes) return null;
  if (byteAt(h, yes.next) !== OP.OpElse) return null;
  if (byteAt(h, yes.next + 1) !== OP.OpIf) return null;
  const no = parseHashlockLeaf(h, yes.next + 2);
  if (!no) return null;
  if (byteAt(h, no.next) !== OP.OpElse) return null;
  const refund = parseRcsvLeaf(h, no.next + 1);
  if (!refund) return null;
  if (byteAt(h, refund.next) !== OP.OpEndIf) return null;
  if (byteAt(h, refund.next + 1) !== OP.OpEndIf) return null;
  if ((refund.next + 2) * 2 !== h.length) return null;
  return {
    kind: 'conditional_outcome',
    params: {
      hashA: yes.hash,
      winnerA: yes.pubkey,
      hashB: no.hash,
      winnerB: no.pubkey,
      minSequence: refund.minSequence,
    },
    evidence: 'the redeem script is two hashlocks and a relative-lock refund: YES, NO, or the refund key after the delay',
    branchy: true,
  };
}

function parseRaffleTen(h) {
  // ticket10 / raffle.rs: OP_PUSHDATA2 of a 648-byte ten-seat board, then the rule body.
  if (byteAt(h, 0) !== 0x4d) return null;
  const stateLen = byteAt(h, 1) | (byteAt(h, 2) << 8);
  if (stateLen !== 648) return null;
  if (h.length < (3 + 648) * 2) return null;
  const rest = h.slice((3 + 648) * 2);
  if (!rest.includes('b0') || !rest.includes('aa') || !rest.includes('c3')) return null;
  return {
    kind: 'raffle_ten',
    params: {
      tickets: 10,
      ticketSompi: 1_000_000_000,
      prizeSompi: 9_800_000_000,
      feeSompi: 200_000_000,
      seedSompi: 200_000_000,
      stateBytes: 648,
    },
    evidence: 'the redeem pushes a 648-byte ten-seat board, then pays 98 KAS to one key, 2 KAS of fee, and returns the seed',
    branchy: true,
  };
}

function parseRaffleLucky(h) {
  if (byteAt(h, 0) !== 0x4d) return null;
  const stateLen = byteAt(h, 1) | (byteAt(h, 2) << 8);
  if (stateLen !== 3208) return null;
  if (h.length < (3 + 3208) * 2) return null;
  const rest = h.slice((3 + 3208) * 2);
  if (!rest.includes('b0') || !rest.includes('aa') || !rest.includes('c3')) return null;
  return {
    kind: 'raffle_lucky',
    params: {
      tickets: 50,
      ticketSompi: 100_000_000,
      prizeSompi: 4_900_000_000,
      feeSompi: 100_000_000,
      seedSompi: 200_000_000,
      stateBytes: 3208,
    },
    evidence: 'the redeem pushes a 3208-byte fifty-seat board, then pays 49 KAS to one key, 1 KAS of fee, and returns the seed',
    branchy: true,
  };
}

function scriptHasCheckMultiSig(h) {
  const end = Math.floor(h.length / 2);
  let i = 0;
  while (i < end) {
    const op = byteAt(h, i);
    if (op < 0) break;
    if (op >= OP.OpData1 && op <= OP.OpData75) {
      i += 1 + op;
      continue;
    }
    if (op === OP.OpPushData1) {
      const len = byteAt(h, i + 1);
      i += 2 + Math.max(0, len);
      continue;
    }
    if (op === OP.OpPushData2) {
      const lo = byteAt(h, i + 1);
      const hi = byteAt(h, i + 2);
      const len = lo >= 0 && hi >= 0 ? (lo + (hi << 8)) : 0;
      i += 3 + len;
      continue;
    }
    if (op === OP.OpPushData4) {
      const b0 = byteAt(h, i + 1), b1 = byteAt(h, i + 2), b2 = byteAt(h, i + 3), b3 = byteAt(h, i + 4);
      const len = b0 >= 0 && b1 >= 0 && b2 >= 0 && b3 >= 0 ? (b0 + (b1 << 8) + (b2 << 16) + (b3 << 24)) : 0;
      i += 5 + len;
      continue;
    }
    if (op === OP.OpCheckMultiSig || op === OP.OpCheckMultiSigVerify) return true;
    i += 1;
  }
  return false;
}

function readScript(h, options = {}) {
  if (!h || h.length < 4) return null;
  const raffle = parseRaffleTen(h);
  if (raffle) return raffle;
  const lucky = parseRaffleLucky(h);
  if (lucky) return lucky;
  try {
    const bound = parseBound(h);
    if (bound.kind === 'winner_bound') {
      return {
        kind: 'winner_bound',
        params: { feeSompi: bound.fee },
        evidence: 'the redeem script pays one named key, for the coin minus the baked fee',
        branchy: false,
      };
    }
    if (bound.kind === 'escrow_bound') {
      return {
        kind: 'escrow_bound',
        params: { feeSompi: bound.fee, minSequence: bound.minSequence },
        evidence: 'the redeem script pays party A, pays party B, or accepts the funder signature after the coin ages',
        branchy: true,
      };
    }
  } catch { /* not an output-bound lock */ }

  // An OR ladder is the two-path shape (a hash path and a timeout path is the classic one).
  // Detected before the leaves, because a leaf reader would otherwise match inside a branch
  // and report one path as though it were the whole covenant.
  if (byteAt(h, 0) === OP.OpIf) {
    try {
      const market = parseParimutuel(h);
      return {
        kind: 'parimutuel_bid',
        params: { tickets: market.yes.length + market.no.length, minSequence: market.minSequence },
        evidence: 'the redeem script is a shared-pool ticket: settlement spends the whole roster, and an aged refund returns this ticket',
        branchy: true,
      };
    } catch { /* a different IF shape */ }
    try {
      const pool = parseConditionalPool(h);
      return {
        kind: 'conditional_pool',
        params: { feeSompi: pool.feeSompi, minSequence: pool.minSequence },
        evidence: 'the redeem script is a two-ticket pool: claim and concede spend both coins, and an aged refund returns this one',
        branchy: true,
      };
    } catch { /* a different IF shape */ }
    try {
      const decay = parseTimedecayRedeem(h);
      return {
        kind: 'timedecay',
        params: {
          lockDaa: decay.lockDaa,
          members: decay.now.total,
          reqNow: decay.now.required,
          reqAfter: decay.after.required,
        },
        evidence: 'the redeem script is two multisigs: a higher count now, and a lower count after a DAA lock',
        branchy: true,
      };
    } catch { /* a different IF shape */ }
    const outcome = parseBinaryOracleSelect(h);
    if (outcome) return outcome;
    const channel = parseChannel(h);
    if (channel) return channel;
    const htlc = parseHtlcExact(h);
    if (htlc) return htlc;
    const deadman = parseDeadman(h);
    if (deadman) return deadman;
    const hasElse = h.includes(OP.OpElse.toString(16).padStart(2, '0'));
    if (options.isSilverscript) {
      return {
        kind: 'silverscript',
        params: {},
        evidence: 'the redeem script is a compiled SilverScript contract',
        branchy: !!hasElse,
      };
    }
    return {
      kind: 'htlc',
      params: {},
      evidence: 'the redeem script opens with OP_IF, so it offers more than one release path',
      branchy: !!hasElse,
    };
  }

  // Multisig is identified by an actual checkmultisig opcode outside push payloads,
  // and never forces a compiled silverscript contract into a generic multisig label.
  if (!options.isSilverscript && scriptHasCheckMultiSig(h)) {
    return {
      kind: 'multisig',
      params: {},
      evidence: 'the redeem script contains OP_CHECKMULTISIG',
    };
  }

  // hashlock: OP_BLAKE2B <32B hash> OP_EQUALVERIFY <32B key> OP_CHECKSIG
  if (byteAt(h, 0) === OP.OpBlake2b) {
    const hashPush = readPush(h, 1);
    if (hashPush && hashPush.data.length === 64 && byteAt(h, hashPush.next) === OP.OpEqualVerify) {
      const keyPush = readPush(h, hashPush.next + 1);
      if (keyPush && keyPush.data.length === 64) {
        return {
          kind: 'hashlock',
          params: { secretHash: hashPush.data, pubkey: keyPush.data },
          evidence: 'the redeem script commits a 32-byte blake2b hash and a key, and requires both',
        };
      }
    }
  }

  // Refreshing lock and pay list: <32B key> OP_CHECKSIGVERIFY, then the live
  // introspection bytes that force one input and one output. A pay list also
  // embeds each allowed output script. A refreshing lock compares the output
  // script with this input's script and embeds no recipient.
  {
    const keyPush = readPush(h, 0);
    if (keyPush && keyPush.data.length === 64 && byteAt(h, keyPush.next) === OP.OpCheckSigVerify) {
      const rest = h.slice((keyPush.next + 1) * 2);
      if (rest.includes('b3') && rest.includes('bf') && rest.includes('c3')) {
        const payList = rest.includes('24000020');
        return {
          kind: payList ? 'whitelist' : 'keep',
          params: { pubkey: keyPush.data },
          evidence: payList
            ? 'the redeem script checks the owner signature and allows only a listed output script'
            : 'the redeem script checks the owner signature and requires the output script to be this same lock',
        };
      }
    }
  }

  // singlesig: <32B key> OP_CHECKSIG
  {
    const keyPush = readPush(h, 0);
    if (keyPush && keyPush.data.length === 64 && byteAt(h, keyPush.next) === OP.OpCheckSig) {
      return {
        kind: 'singlesig',
        params: { pubkey: keyPush.data },
        evidence: 'the redeem script is a single committed key and a signature check',
      };
    }
  }

  // timelock / rcsv: <push n> OP_CLTV|OP_CSV <32B key> OP_CHECKSIG
  {
    const numPush = readPush(h, 0);
    if (numPush) {
      const gate = byteAt(h, numPush.next);
      if (gate === OP.OpCheckLockTimeVerify || gate === OP.OpCheckSequenceVerify) {
        const keyPush = readPush(h, numPush.next + 1);
        const n = readScriptNumberLE(numPush.data);
        const absolute = gate === OP.OpCheckLockTimeVerify;
        return {
          kind: absolute ? 'timelock' : 'relative_timelock',
          params: {
            ...(absolute ? { lockDaa: n } : { blocks: n }),
            ...(keyPush && keyPush.data.length === 64 ? { pubkey: keyPush.data } : {}),
          },
          evidence: absolute
            ? 'the redeem script commits a DAA score and checks it before the signature'
            : 'the redeem script commits a block count and checks the input age before the signature',
        };
      }
    }
  }

  if (options.isSilverscript) {
    return {
      kind: 'silverscript',
      params: {},
      evidence: 'the redeem script is a compiled SilverScript contract',
      branchy: h.includes(OP.OpIf.toString(16).padStart(2, '0')),
    };
  }

  return null;
}

// A deploy stores covenant_type as "p2sh-<kind_base>"; the crawler and the archival import
// use other spellings. This maps a LABEL to a kind, and is only consulted when the script
// itself is not on record.
const KIND_BY_LABEL = [
  [/relative[_-]?timelock|rcsv|csv\b/, 'relative_timelock'],
  [/hashlock|preimage|hash[_-]?preimage/, 'hashlock'],
  [/htlc|atomic[_-]?swap/, 'htlc'],
  [/deadman|dead[_-]?man/, 'deadman'],
  [/channel|2[_-]?of[_-]?2/, 'channel'],
  [/timelock|cltv|vesting/, 'timelock'],
  [/multisig|checkmultisig/, 'multisig'],
  [/binary[_-]?oracle[_-]?select|conditional[_-]?outcome/, 'conditional_outcome'],
  [/oracle/, 'oracle_bound'],
  [/singlesig|p2pk\b|single[_-]?key/, 'singlesig'],
  [/raffle[_-]?ten|ticket[_-]?board/, 'raffle_ten'],
  [/chess[_-]?clock/, 'chess_clock'],
  [/tictactoe[_-]?grid|tic[_-]?tac[_-]?toe/, 'tictactoe_grid'],
  [/silverscript/, 'silverscript'],
];

function kindFromLabels(cov) {
  const base = String(cov?.redeem_kind || '').split(':')[0].toLowerCase();
  if (base === 'silverscript' || base === 'keep' || base === 'whitelist' || base === 'timedecay' || base === 'conditional_pool' || base === 'parimutuel_bid' || base === 'winner_bound' || base === 'escrow_bound' || base === 'deadman' || base === 'channel' || base === 'raffle_ten' || base === 'raffle_lucky' || base === 'chess_clock' || base === 'tictactoe_grid') return base;
  const hay = [cov?.redeem_kind, cov?.covenant_type, cov?.category]
    .map((v) => String(v || '').toLowerCase())
    .join(' ');
  if (!hay.trim()) return null;
  for (const [re, kind] of KIND_BY_LABEL) {
    if (re.test(hay)) return kind;
  }
  return null;
}

/**
 * DOES THIS REDEEM SCRIPT ACTUALLY OPEN THIS COVENANT?
 *
 * Parsing redeem_script_hex proves the shape of a STORED STRING. It does not prove those bytes
 * govern this covenant's money. The binding fact is the P2SH commitment: the covenant's own
 * lock script is aa20<blake2b256(redeem)>87, so recomputing that wrapper and comparing it to
 * script_hex is what turns "a script is on file" into "this script opens these funds".
 *
 * This is not hypothetical. db::p2sh_key_for STRIPS the ":N" outpoint suffix, so covenant rows
 * <txid>:0 and <txid>:3 join to the SAME p2sh_covenants row and are served the SAME
 * redeem_script_hex, and at most one of them can be that output's real script. The detail
 * endpoint never re-verifies the commitment before serving it. Reading the bytes and calling
 * the result "read from the redeem script" would therefore state, on a money surface, a fact
 * nobody checked.
 *
 * @returns true (commitment matches), false (a script is on record and does NOT open this
 *          covenant, which is a red flag), or null (no lock script to check against, which is
 * the NORM: script_hex is empty across the whole imported population).
 */
export function commitmentVerified(cov) {
  const redeem = hex(cov?.redeem_script_hex);
  const lock = hex(cov?.script_hex);
  if (!redeem || !lock) return null;
  try {
    return expectedP2shScriptHex(hexToBytesLocal(redeem)) === lock;
  } catch {
    return null;
  }
}

/** hex -> bytes, local so this module pulls in no extra dependency. */
function hexToBytesLocal(h) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Lifecycle from the chain, keeping "nobody has looked" distinct from "it is empty". */
function lifecycleOf(cov) {
  if (cov?.spent_tx_id) return 'spent';
  if (cov?.spendable === false) return 'spent';
  const f = String(cov?.funding_state || '').toLowerCase();
  if (f === 'funded') return 'funded';
  if (f === 'empty') return 'empty';
  return 'unverified';
}

/**
 * THE profile. Every Studio surface that wants to say what a covenant does calls this.
 *
 * @param {object} cov covenant record from GET /api/covenants/:id
 * @returns {{
 * kind: string, title: string, summary: string, releaseCondition: string,
 * confidence: 'script'|'record'|'none', evidence: string,
 * params: object, unknowns: string[], lifecycle: string,
 * deployable: boolean, enforcement: string,
 * }}
 */
export function covenantProfile(cov) {
  const script = hex(cov?.redeem_script_hex);
  const labelKind = kindFromLabels(cov);
  const fromScript = script ? readScript(script, { isSilverscript: labelKind === 'silverscript' }) : null;

  let kind;
  let confidence;
  let evidence;
  let params = {};

  const bound = commitmentVerified(cov);

  if (fromScript) {
    kind = fromScript.kind;
    // 'verified' is the ONLY tier that proves these bytes open these funds. A parsed script
    // whose commitment could not be checked, or which does not match, is a weaker claim and
    // is named as one.
    confidence = bound === true ? 'verified' : 'script';
    evidence = fromScript.evidence;
    params = fromScript.params || {};
  } else if (labelKind) {
    kind = labelKind;
    confidence = 'record';
    // Deliberately hedged. The index recorded a type; nobody here read a script to confirm it.
    evidence = script
      ? 'the indexed record names this kind, and the redeem script on record is not a shape this reader knows'
      : 'the indexed record names this kind, but its redeem script is not on record here';
  } else {
    kind = 'undisclosed';
    confidence = script ? 'record' : 'none';
    evidence = script
      ? 'a redeem script is on record but its shape is not one this reader recognises'
      : 'no redeem script is on record and the indexed type says nothing specific';
  }

  const meta = KINDS[kind] || KINDS.undisclosed;

  // WHAT IS NOT KNOWN, stated rather than omitted. A page that renders this list is being
  // honest with a visitor; one that drops it is quietly presenting a partial reading as a
  // complete one.
  const unknowns = [];
  if (confidence === 'record' || confidence === 'none') {
    unknowns.push('The redeem script has not been read here, so the release condition below comes from the index rather than from the bytes consensus enforces.');
  }
  if (confidence === 'script' && bound === null) {
    unknowns.push('The script on record was read, but this covenant publishes no lock script to check it against, so nothing proves the script shown here is the one that opens these funds.');
  }
  if (bound === false) {
    // The loudest thing this module can say. A stored script that does not hash to this
    // covenant's lock does not open it, whatever it looks like.
    unknowns.push('WARNING: the redeem script on record does not match the lock this covenant publishes. It does not open these funds. Treat any release condition derived from it as unproven.');
  }
  if (kind === 'timelock' && params.lockDaa == null) {
    unknowns.push('The exact DAA score this unlocks at is not readable from what is on record.');
  }
  if (kind === 'relative_timelock' && params.blocks == null) {
    unknowns.push('The exact number of blocks it waits is not readable from what is on record.');
  }
  if (kind === 'hashlock' && !params.secretHash) {
    unknowns.push('The committed hash is not readable from what is on record.');
  }
  if (kind === 'htlc' && !params.secretHash) {
    unknowns.push('This covenant offers more than one release path. Which path applies to a given visitor is not something the script alone can say.');
  }
  if (kind === 'multisig' && params.threshold == null) {
    unknowns.push('How many signers are required is not readable from what is on record.');
  }
  if (kind === 'undisclosed') {
    unknowns.push('What releases these funds cannot be determined from public data alone.');
  }

  // A known timelock, deadman, or hash timelock already names its one score.
  // This only adds scores the shape reader did not surface, and only when the
  // redeem is the lock that opens the indexed coin.
  if (bound === true && script && params.lockDaa == null) {
    const scores = cltvScoresFromRedeem(script);
    if (scores.length) params = { ...params, cltvScores: scores };
  }

  return {
    kind,
    title: meta.title,
    summary: meta.summary,
    releaseCondition: meta.release,
    confidence,
    evidence,
    params,
    unknowns,
    lifecycle: lifecycleOf(cov),
    // true / false / null, never collapsed to a boolean: "we checked and it matches",
    // "we checked and it does NOT", and "there was nothing to check against" are three
    // different facts and only the first is reassuring.
    commitmentVerified: bound,
    deployable: DEPLOYABLE_KINDS.includes(kind),
    // The server-derived honesty label, passed through untouched. The page may never
    // override it with something friendlier.
    enforcement: String(cov?.enforcement_reality || '').toLowerCase() || 'unknown',
  };
}

const CONTINUATION_LOCK_NOTE = 'The coin at the lock address is a continuation. The script on the indexed record does not open that coin.';

/**
 * The indexed profile, unless the displayed coin sits at a different lock.
 * A blank holding address, or a hash this reader cannot read, leaves the profile as it is.
 * This only weakens a verified claim. It does not describe a redeem that is not on record.
 */
export function releaseProfileForHolding(covenant, holdingAddress) {
  const profile = covenantProfile(covenant);
  if (!profile || indexedLockOpensHolding(covenant, holdingAddress)) return profile;
  const unknowns = Array.isArray(profile.unknowns) ? profile.unknowns.slice() : [];
  if (!unknowns.includes(CONTINUATION_LOCK_NOTE)) unknowns.unshift(CONTINUATION_LOCK_NOTE);
  const params = { ...(profile.params || {}) };
  delete params.cltvScores;
  return {
    ...profile,
    confidence: profile.confidence === 'verified' ? 'script' : profile.confidence,
    unknowns,
    params,
  };
}

/**
 * How far away a timelock still is, in blocks, or null when that cannot be computed.
 * Kaspa targets 10 blocks per second, so a caller can turn this into a duration; this
 * function deliberately returns the BLOCK distance and lets the caller phrase the estimate,
 * because a wall-clock promise is a stronger claim than the chain makes.
 */
export function blocksRemaining(profile, currentDaa) {
  const target = Number(profile?.params?.lockDaa ?? profile?.params?.refundAfter);
  const now = Number(currentDaa);
  if (!Number.isFinite(target) || !Number.isFinite(now) || target <= 0) return null;
  return Math.max(0, target - now);
}
