import { safeUint } from './exactUint.js';
import { blake2b } from '@noble/hashes/blake2b';

// deployLocks.js - the covenant locks a Covex deploy can actually put on the chain.
//
// WHY THIS EXISTS. The Build page's deploy button used to post a hardcoded `{ kind: 'singlesig' }`
// for every deploy, so whatever the builder configured, the bytes that reached Kaspa were always
// `20<their key>ac`: a plain single-key lock wearing a covenant's name. This module is the list of
// locks that can genuinely be deployed today, with the parameters each one needs, so the deploy
// posts the covenant the builder chose.
//
// THE MEMBERSHIP RULE, and why it is this short. A lock belongs here only when ALL FOUR of these
// are true, because failing any one of them puts real KAS behind a door nobody can open:
//
//   1. Kaspa consensus enforces it. Every leaf below compiles through composer/redeem.js, whose
//      output is pinned byte-for-byte against the Rust ScriptBuilder in composer.redeem.test.js.
//   2. The browser can rebuild it locally, so the funding transaction is checked against a lock
//      this device built rather than against the one the response happens to describe
//      (LOCALLY_REBUILDABLE_DEPLOY_KINDS in redeemer/intendedDeployRedeem.js).
//   3. The backend allows it on mainnet (MAINNET_CAPABLE_KINDS in multiparty/deployGating.js).
//   4. A spend path exists that can redeem it afterwards. This is the one that is easy to forget
// and the only one that strands funds: the backend keeps NONCUSTODIAL_WALLET_KINDS
//      (covenant_builder.rs) and refuses a prepare-spend for anything outside it, which is exactly
// why pay-list and refreshing lock stay deploy-frozen: prepare-spend still
//      names them unknown, so a funded coin could not be opened.
//
// Product offers are asserted to be a subset of construction and capability in the tests, so adding a lock here
// without its local builder, or without its mainnet permission, is a red test rather than a
// runtime refusal in front of a user who has already typed an amount.
//
// Most locks still bind the deployer's key, and a hashlock is "the secret AND your key",
// never "the secret instead of your key". A multisig does not insert that key. The keys
// listed on the form are the only signers, so include this wallet when it should sign.

import { isProductDeployAvailable } from './productDeployAvailability.js';
import { LOCALLY_REBUILDABLE_DEPLOY_KINDS } from './redeemer/intendedDeployRedeem';

/** Kaspa's block rate, used only to render a human estimate beside a DAA distance. */
export const BLOCKS_PER_SECOND = 10;

/**
 * The locks the deploy button can offer, in the order they are shown.
 *
 * `spec(params)` returns the EXACT object posted to /covenant/p2sh/prepare-deploy AND handed to
 * intendedDeployRedeemHex. One function builds both so the two can never describe different locks,
 * which was the shape of the hole this whole verification chain exists to close.
 */
export const DEPLOY_LOCKS = Object.freeze([
  {
    id: 'singlesig',
    label: 'Your key only',
    summary: 'Only your wallet key can open it. The simplest covenant, and the default.',
    condition: 'Your signature.',
    params: [],
    spec: () => ({ kind: 'singlesig' }),
  },
  {
    id: 'timelock',
    label: 'Not before a DAA score',
    summary: 'Your key, but consensus refuses the spend until the BlockDAG passes a score you pick.',
    condition: 'Your signature, and a DAA score at or above the one committed here.',
    params: [
      {
        name: 'lock_daa',
        label: 'Unlock at DAA score',
        kind: 'daa',
        placeholder: 'e.g. 520000000',
        // The unit, not a position. This said "the DAA calculator above", and that tool is
        // in the OTHER column and starts collapsed, so the sentence was false as written.
        // buildDeploySpec only refuses a score in the PAST, so a pasted millisecond timestamp
        // deploys cleanly and locks the funds for millennia: lead with the warning the guard
        // does not catch. BuildDeploy renders a button beside this that opens the tool.
        help: 'A DAA score, not a date and not a timestamp in milliseconds.',
      },
    ],
    spec: ({ lock_daa: lockDaa }) => ({ kind: 'timelock', lock_daa: Number(lockDaa) }),
  },
  {
    id: 'relative_timelock',
    label: 'Not for N blocks after funding',
    summary: 'Your key, but only after the covenant output has aged a number of blocks.',
    condition: 'Your signature, and an input old enough to satisfy the relative lock.',
    params: [
      {
        name: 'lock_daa',
        label: 'Blocks to wait',
        kind: 'count',
        placeholder: 'e.g. 86400',
        help: 'Counted from the block that funds this covenant, not from now.',
      },
    ],
    spec: ({ lock_daa: blocks }) => ({ kind: 'relative_timelock', lock_daa: Number(blocks) }),
  },
  {
    id: 'hashlock',
    label: 'Your key plus a secret',
    summary: 'Your key AND a secret only you hold. Both are required, so a leaked secret alone moves nothing.',
    condition: 'Your signature, and the preimage of the committed hash.',
    // The secret is generated on this device. The prepare request sends blake2b256
    // of that secret. The script stores the hash. The secret stays here for the
    // spend and the local recovery file. Losing the secret strands the funds,
    // which is why the deploy UI requires an explicit acknowledgement.
    params: [
      {
        name: 'preimage_hex',
        label: 'Secret (keep this)',
        kind: 'secret',
        placeholder: '32 random bytes, generated for you',
        help: 'This device hashes the secret. The prepare request sends the hash. The script stores that hash. Without this secret the coin cannot be opened.',
      },
    ],
    spec: ({ preimage_hex: preimage }) => ({ kind: 'hashlock', hash_hex: commitmentHex(preimage) }),
    stranding: true,
  },
  {
    id: 'binary_oracle_select',
    label: 'Conditional outcome',
    summary: 'Two pools, YES and NO. A named resolver publishes two hashes at open and reveals one after the event. Winners claim; a silent resolver refunds after a delay.',
    condition: 'The winning preimage plus that side\'s key, or the refund key after the relative delay.',
    params: [
      {
        name: 'hash_a_hex',
        label: 'YES hash (from the resolver)',
        kind: 'hex',
        placeholder: '64 hex chars, blake2b of the YES secret',
        help: 'Paste the resolver\'s published YES hash. On mainnet the deployer cannot supply both secrets.',
      },
      {
        name: 'hash_b_hex',
        label: 'NO hash (from the resolver)',
        kind: 'hex',
        placeholder: '64 hex chars, blake2b of the NO secret',
        help: 'Paste the resolver\'s published NO hash.',
      },
      {
        name: 'winner_a_hex',
        label: 'YES side key',
        kind: 'hex',
        placeholder: '32-byte x-only pubkey, 64 hex chars',
        help: 'The key that can claim if YES wins.',
      },
      {
        name: 'winner_b_hex',
        label: 'NO side key',
        kind: 'hex',
        placeholder: '32-byte x-only pubkey, 64 hex chars',
        help: 'The key that can claim if NO wins.',
      },
      {
        name: 'lock_daa',
        label: 'Silent-resolver refund (blocks)',
        kind: 'count',
        placeholder: 'e.g. 864000',
        help: 'Relative age after funding. If the resolver never reveals, the refund key can reclaim. About 10 blocks per second.',
      },
    ],
    spec: ({ hash_a_hex: ha, hash_b_hex: hb, winner_a_hex: wa, winner_b_hex: wb, lock_daa: seq }) => ({
      kind: 'binary_oracle_select',
      hash_a_hex: String(ha || '').trim().toLowerCase(),
      hash_b_hex: String(hb || '').trim().toLowerCase(),
      pubkeys_hex: [String(wa || '').trim().toLowerCase(), String(wb || '').trim().toLowerCase()],
      lock_daa: Number(seq),
    }),
  },
  {
    id: 'parimutuel_bid',
    label: 'Parimutuel ticket',
    summary: 'One ticket in a frozen roster. Settlement spends every ticket and pays the amounts written in the script. The owner can take this ticket back after it ages.',
    condition: 'The winning preimage, with every ticket spent together, or this owner after the relative refund delay.',
    params: [
      {
        name: 'hash_a_hex',
        label: 'YES hash (from the attestor)',
        kind: 'hex',
        placeholder: '64 hex chars, blake2b of the YES secret',
        help: 'Paste the attestor\'s published YES hash.',
      },
      {
        name: 'hash_b_hex',
        label: 'NO hash (from the attestor)',
        kind: 'hex',
        placeholder: '64 hex chars, blake2b of the NO secret',
        help: 'Paste the attestor\'s published NO hash.',
      },
      {
        name: 'side',
        label: 'This ticket\'s side',
        kind: 'count',
        placeholder: '0 = YES, 1 = NO',
        help: '0 if this ticket is the YES side. 1 if it is the NO side.',
      },
      {
        name: 'roster',
        label: 'Frozen roster',
        kind: 'roster',
        placeholder: 'yes <64 hex key> <amount sompi>\nno <64 hex key> <amount sompi>',
        help: 'One line per ticket. Start with yes or no, then the 32-byte key, then the amount in sompi. Your locked amount has to match your own key on the side you choose. The script keeps two percent of the combined amounts and 0.01 KAS for the settlement transaction.',
      },
      {
        name: 'lock_daa',
        label: 'Silent-attestor refund (blocks)',
        kind: 'count',
        placeholder: 'e.g. 864000',
        help: 'Relative age after funding. If the attestor never reveals, the owner can reclaim. About 10 blocks per second.',
      },
    ],
    spec: ({ hash_a_hex: ha, hash_b_hex: hb, side, lock_daa: seq, participants }) => ({
      kind: 'parimutuel_bid',
      hash_a_hex: String(ha || '').trim().toLowerCase(),
      hash_b_hex: String(hb || '').trim().toLowerCase(),
      side: Number(side),
      lock_daa: Number(seq),
      fee_bps: 200,
      fee_sompi: 1000000,
      participants,
    }),
  },
  {
    id: 'winner_bound',
    label: 'Pay one key',
    summary: 'The coin can be spent only to one key, for the amount minus the fee written in the script. That key must sign.',
    condition: 'The named key, and exactly one output to that key.',
    params: [
      {
        name: 'winner_pubkey_hex',
        label: 'Recipient key',
        kind: 'hex',
        placeholder: '64 hex chars, or leave blank to use this wallet',
        help: 'Leave this blank to pay the wallet you connect. The script keeps 0.0001 KAS as the baked fee.',
      },
    ],
    spec: ({ winner_pubkey_hex: winner }) => ({
      kind: 'winner_bound',
      winner_pubkey_hex: String(winner || '').trim().toLowerCase(),
      fee_sompi: 10000,
      require_sig: true,
    }),
  },
  {
    id: 'escrow_bound',
    label: 'Two-key escrow',
    summary: 'Party A or party B can take the coin to their own key. If neither does, the funder can sign a return after it ages. That return does not bind the output.',
    condition: 'Party A, party B, or the funder signature after the relative delay. The return does not bind the output.',
    params: [
      {
        name: 'party_a',
        label: 'Party A key',
        kind: 'hex',
        placeholder: '64 hex chars',
        help: 'The first key that can claim the coin.',
      },
      {
        name: 'party_b',
        label: 'Party B key',
        kind: 'hex',
        placeholder: '64 hex chars',
        help: 'The second key that can claim the coin.',
      },
      {
        name: 'lock_daa',
        label: 'Refund age (blocks)',
        kind: 'count',
        placeholder: 'e.g. 864000',
        help: 'If neither party claims, the funding wallet can take the coin back after this many blocks. About 10 blocks per second.',
      },
    ],
    spec: ({ party_a: a, party_b: b, lock_daa: seq }) => ({
      kind: 'escrow_bound',
      pubkeys_hex: [String(a || '').trim().toLowerCase(), String(b || '').trim().toLowerCase()],
      lock_daa: Number(seq),
      fee_sompi: 10000,
    }),
  },
  {
    id: 'htlc',
    label: 'HTLC (claim or DAA refund)',
    summary: 'Receiver reveals a secret to claim. Sender refunds after a DAA score. Atomic-swap primitive.',
    condition: 'Receiver signature plus preimage, or sender signature after the DAA lock.',
    params: [
      { name: 'preimage_hex', label: 'Secret (keep this)', kind: 'secret', placeholder: '32 random bytes', help: 'This device hashes the secret. The prepare request sends the hash. The script stores that hash. The receiver must learn the secret to claim.' },
      { name: 'receiver_pubkey_hex', label: 'Receiver x-only key', kind: 'hex', placeholder: '64 hex chars', help: 'The key that claims with the secret.' },
      { name: 'lock_daa', label: 'Refund at DAA score', kind: 'daa', placeholder: 'e.g. 520000000', help: 'Sender can refund at or after this DAA.' },
    ],
    spec: ({ preimage_hex: pre, receiver_pubkey_hex: recv, sender_pubkey_hex: sender, lock_daa: daa }) => {
      const body = {
        kind: 'htlc',
        hash_hex: commitmentHex(pre),
        receiver_pubkey_hex: String(recv || '').trim().toLowerCase(),
        lock_daa: Number(daa),
      };
      const funder = String(sender || '').trim().toLowerCase();
      if (/^[0-9a-f]{64}$/.test(funder)) body.sender_pubkey_hex = funder;
      return body;
    },
    stranding: true,
  },
  {
    id: 'deadman',
    label: "Dead-man's switch (DAA clock)",
    summary: 'Owner spends any time. Heir claims only after a DAA score. Chess clocks and inheritance use this.',
    condition: 'Owner signature now, or heir signature after the DAA lock.',
    params: [
      { name: 'heir_pubkey_hex', label: 'Heir x-only key', kind: 'hex', placeholder: '64 hex chars', help: 'Claims if the owner is silent past the DAA.' },
      { name: 'lock_daa', label: 'Heir unlock DAA', kind: 'daa', placeholder: 'e.g. 520000000', help: 'A DAA score, not a calendar date. About 10 blocks per second.' },
    ],
    spec: ({ heir_pubkey_hex: heir, lock_daa: daa }) => {
      const key = String(heir || '').trim().toLowerCase();
      return {
        kind: 'deadman',
        pubkeys_hex: key ? [key] : [],
        lock_daa: Number(daa),
      };
    },
  },
  {
    id: 'whitelist',
    label: 'Pay list',
    summary: 'Your key can pay the whole amount, minus a fixed 0.001 KAS fee, only to the keys you list.',
    condition: 'Your signature, one output, and that output is one of the listed keys.',
    params: [
      {
        name: 'pubkeys_hex',
        label: 'Allowed keys',
        kind: 'keys',
        placeholder: '64 hex chars, comma separated',
        help: '1 to 8 x-only keys. The spend can pay only one of them.',
      },
    ],
    spec: ({ pubkeys_hex: raw }) => ({
      kind: 'whitelist',
      fee_sompi: 100000,
      pubkeys_hex: String(raw || '').split(/[\s,]+/).map((part) => part.trim().toLowerCase()).filter(Boolean),
    }),
  },
  {
    id: 'keep',
    label: 'Refreshing lock',
    summary: 'Your key can move it only back into this same lock. Each refresh pays a fixed 0.001 KAS network fee baked into the script.',
    condition: 'Your signature, one output, and that output is this same lock minus the baked fee.',
    params: [],
    spec: () => ({ kind: 'keep', fee_sompi: 100000 }),
  },
  {
    id: 'channel',
    label: '2-of-2 channel + DAA refund',
    summary: 'Both keys close cooperatively. Funder refunds after a DAA score if the other party vanishes.',
    condition: 'Both signatures, or funder signature after the DAA lock.',
    params: [
      { name: 'p2_pubkey_hex', label: 'Counterparty x-only key', kind: 'hex', placeholder: '64 hex chars', help: 'The other player in the 2-of-2.' },
      { name: 'lock_daa', label: 'Timeout DAA', kind: 'daa', placeholder: 'e.g. 520000000', help: 'Funder refunds at or after this DAA.' },
    ],
    spec: ({ p2_pubkey_hex: p2, lock_daa: daa, owner_xonly: owner }) => {
      const counterparty = String(p2 || '').trim().toLowerCase();
      const funder = String(owner || '').trim().toLowerCase();
      return {
        kind: 'channel',
        pubkeys_hex: funder ? [funder, counterparty] : [counterparty],
        lock_daa: Number(daa),
      };
    },
  },
  {
    id: 'multisig',
    label: 'M of N signatures',
    summary: 'Any M of the keys you list can open it. This wallet is a signer only if you list it.',
    condition: 'M signatures from the listed keys, in the order they appear in the script.',
    params: [
      {
        name: 'pubkeys_hex',
        label: 'Member keys',
        kind: 'keys',
        placeholder: '64 hex chars, comma separated',
        help: '1 to 16 x-only keys. These are the only signers. Include this wallet if it should sign.',
      },
      {
        name: 'required',
        label: 'Signatures required',
        kind: 'count',
        placeholder: 'e.g. 2',
        help: 'A whole number from 1 up to the number of keys.',
      },
    ],
    spec: ({ pubkeys_hex: raw, required }) => ({
      kind: 'multisig',
      required: Number(required),
      pubkeys_hex: String(raw || '').split(/[\s,]+/).map((part) => part.trim().toLowerCase().replace(/^0x/, '')).filter(Boolean),
    }),
  },
  {
    id: 'timedecay',
    label: 'Time decay',
    summary: '2 of 2 named keys can spend now. After the DAA score, 1 of 2 can spend.',
    condition: '2 of 2 now, or 1 of 2 after the DAA score. Spend on Recover.',
    params: [
      {
        name: 'other_pubkey_hex',
        label: 'Second member key',
        kind: 'hex',
        placeholder: '64 hex chars',
        help: 'This wallet is the first member. The second key makes the anytime arm 2 of 2 and the after arm 1 of 2.',
      },
      {
        name: 'lock_daa',
        label: 'After-lock DAA score',
        kind: 'daa',
        placeholder: 'e.g. 520000000',
        help: 'A DAA score, not a date. After this score the smaller quorum can spend. About 10 blocks per second.',
      },
    ],
    spec: ({ owner_xonly: owner, other_pubkey_hex: other, lock_daa: daa }) => ({
      kind: 'timedecay',
      pubkeys_hex: [String(owner || '').trim().toLowerCase(), String(other || '').trim().toLowerCase()],
      required: 2,
      req_after: 1,
      lock_daa: Number(daa),
    }),
  },
].filter((lock) => isProductDeployAvailable(lock.id)));

/** Look a lock up by id. Returns undefined for an unknown id; callers must fail closed. */
export function lockById(id) {
  return DEPLOY_LOCKS.find((l) => l.id === id);
}

// Older links and the Atlas roster say rcsv for the relative timelock.
const LOCK_QUERY_ALIAS = Object.freeze({ rcsv: 'relative_timelock' });

/** A `?kind=` token this page can fund. Unknown tokens return '' so the caller
 *  can say so, instead of funding a different lock. */
// Retired kinds (R4-G4): no Atlas deploy link and no ?kind= preset opens them.
export const RETIRED_DEPLOY_KINDS = Object.freeze(['binary_oracle_select', 'conditional_pool', 'deadman']);

export function isRetiredDeployKind(kind) {
  const raw = String(kind || '').trim().toLowerCase().split(':')[0];
  return RETIRED_DEPLOY_KINDS.includes(LOCK_QUERY_ALIAS[raw] || raw);
}

export function deployLockIdFromQuery(kind) {
  const raw = String(kind || '').trim().toLowerCase().split(':')[0];
  if (!/^[a-z0-9_]{1,64}$/.test(raw)) return '';
  const id = LOCK_QUERY_ALIAS[raw] || raw;
  if (RETIRED_DEPLOY_KINDS.includes(id)) return '';
  return lockById(id) ? id : '';
}

/** The default lock: the one that needs no parameters and no warnings. */
export const DEFAULT_LOCK_ID = 'singlesig';

// These two stay on the product list so the picker and the local rebuilder still agree.
// The fund action stays closed until output binding is enabled. buildDeploySpec still
// returns a spec. It does not throw for these ids.
// Kaspa already runs the output opcodes. A user may fund these two templates.
// Pay list, a refreshing lock, and a ticket draw stay closed because those scripts
// are not prepared.
export const OUTPUT_BINDING_CLOSED = Object.freeze({});

export function outputBindingClosed(id) {
  return OUTPUT_BINDING_CLOSED[id] || '';
}

// The picker still lists these. The running API returns unknown redeem kind for both,
// and output binding is off, so the fund action stays closed. buildDeploySpec still
// returns a spec. It does not throw for these ids.
export const PREPARED_KIND_CLOSED = Object.freeze({
  whitelist: 'Pay list stays closed on mainnet until this lock is prepared and output binding is enabled.',
  keep: 'Refreshing lock stays closed on mainnet until this lock is prepared and output binding is enabled.',
});

export function preparedKindClosed(id) {
  return PREPARED_KIND_CLOSED[id] || '';
}

// The kind stays on the product list. The fund action stays closed because settlement
// does not bind every roster input to a funded ticket. buildDeploySpec still returns a spec.
export const ROSTER_FUND_CLOSED = Object.freeze({
  parimutuel_bid: 'This kind is recovery-only. New locks, joins and settlement broadcasts are disabled. Locked holders keep the CSV refund path.',
});

export function rosterFundClosed(id) {
  return ROSTER_FUND_CLOSED[id] || '';
}

// The kind stays on the product list. The fund action stays closed because this
// page will not open a new YES or NO covenant or broadcast a settlement.
// Owner rule t14u: Conditional outcome stays closed. Its claim keys and its refund key
// (the deployer by default) each move a whole coin to any address, so KAS from other
// wallets would not be safe. Locked coins keep Recover. docs-drafts/NO_CREATOR_SABOTAGE.md.
export const OUTCOME_FUND_CLOSED = Object.freeze({
  binary_oracle_select: 'Conditional outcome stays closed. Its claim keys and its refund key can each move a whole coin to any address, so KAS from other wallets would not be safe. Locked coins keep Recover.',
});

export function outcomeFundClosed(id) {
  return OUTCOME_FUND_CLOSED[id] || '';
}

/**
 * 32 bytes of CSPRNG output as lowercase hex, for the hashlock secret.
 *
 * Refuses rather than degrades when the platform has no crypto.getRandomValues: a secret from
 * Math.random is a secret an attacker can re-derive, and silently producing one would be worse
 * than not offering the lock at all.
 */
export function generateSecretHex() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new Error('This browser has no secure random source, so Covex will not invent a covenant secret for you.');
  }
  const bytes = new Uint8Array(32);
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Values for a lock that keeps a device-generated secret. Other locks return null. */
export function generatedSecretValues(lockId) {
  const lock = lockById(lockId);
  if (!lock?.params?.some((param) => param.kind === 'secret')) return null;
  return { preimage_hex: generateSecretHex() };
}

/**
 * Validate a lock's parameters and return its redeem spec, or throw a message written for the
 * person about to spend money.
 *
 * @param {string} lockId - one of DEPLOY_LOCKS[].id
 * @param {object} values - the raw form values, as strings
 * @param {{currentDaa?: number|null}} [ctx] - live chain context, used for the future-DAA check
 * @returns {object} the redeem spec to post AND to rebuild locally
 */
/** blake2b256 of a hex secret. The prepare request sends this, not the secret. */
export function commitmentHex(preimageHex) {
  const pre = String(preimageHex || '').trim().toLowerCase();
  if (!/^([0-9a-f]{2})+$/.test(pre)) {
    throw new Error('The secret is not hex.');
  }
  const bytes = Uint8Array.from(pre.match(/../g).map((part) => Number.parseInt(part, 16)));
  return Array.from(blake2b(bytes, { dkLen: 32 }), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function buildDeploySpec(lockId, values = {}, ctx = {}) {
  const lock = lockById(lockId);
  if (!lock) {
    throw new Error(`"${lockId}" is not a lock Covex can deploy, so this deploy is refused rather than sent.`);
  }
  if (lock.id === 'timelock') {
    const n = safeUint(values.lock_daa);
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new Error('Enter the DAA score this covenant unlocks at, as a whole number.');
    }
    // A score already behind the chain tip is spendable the moment it is funded. That is a legal
    // covenant, but it is not the one the wording promises, so refuse instead of quietly
    // deploying a lock that is open on arrival.
    const now = safeUint(ctx.currentDaa);
    if (Number.isFinite(now) && now > 0 && n <= now) {
      throw new Error(`DAA score ${n} is already behind the chain (currently about ${Math.round(now)}), so this covenant would be spendable the moment it is funded. Pick a later score.`);
    }
    return lock.spec({ lock_daa: n });
  }
  if (lock.id === 'relative_timelock') {
    const n = safeUint(values.lock_daa);
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new Error('Enter how many blocks the covenant must age before it can be spent.');
    }
    return lock.spec({ lock_daa: n });
  }
  if (lock.id === 'hashlock') {
    const pre = String(values.preimage_hex || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(pre)) {
      throw new Error('The covenant secret must be 32 bytes of hex. Use the generated one rather than typing your own.');
    }
    return lock.spec({ preimage_hex: pre });
  }
  if (lock.id === 'binary_oracle_select') {
    const hex32 = (v, what) => {
      const h = String(v || '').trim().toLowerCase().replace(/^0x/, '');
      if (!/^[0-9a-f]{64}$/.test(h)) {
        throw new Error(`${what} must be 32 bytes (64 hex characters).`);
      }
      return h;
    };
    const n = safeUint(values.lock_daa);
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new Error('Enter how many blocks the covenant must age before a silent-resolver refund is valid.');
    }
    return lock.spec({
      hash_a_hex: hex32(values.hash_a_hex, 'The YES hash'),
      hash_b_hex: hex32(values.hash_b_hex, 'The NO hash'),
      winner_a_hex: hex32(values.winner_a_hex, 'The YES side key'),
      winner_b_hex: hex32(values.winner_b_hex, 'The NO side key'),
      lock_daa: n,
    });
  }
  if (lock.id === 'parimutuel_bid') {
    const hex32 = (v, what) => {
      const h = String(v || '').trim().toLowerCase().replace(/^0x/, '');
      if (!/^[0-9a-f]{64}$/.test(h)) {
        throw new Error(`${what} must be 32 bytes (64 hex characters).`);
      }
      return h;
    };
    const n = safeUint(values.lock_daa);
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new Error('Enter how many blocks the covenant must age before a silent-attestor refund is valid.');
    }
    const side = safeUint(values.side);
    if (side !== 0 && side !== 1) {
      throw new Error('Side must be 0 (YES) or 1 (NO).');
    }
    const yes = [];
    const no = [];
    for (const line of String(values.roster || '').split(/\n+/)) {
      const parts = line.trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
      if (!parts.length) continue;
      let which;
      if (parts[0] === 'yes' || parts[0] === '0') which = 'yes';
      else if (parts[0] === 'no' || parts[0] === '1') which = 'no';
      else throw new Error('Each roster line starts with yes or no, then the key, then the deposit in sompi.');
      const stake = safeUint(parts[2]);
      if (parts.length !== 3 || !Number.isSafeInteger(stake) || stake <= 0) {
        throw new Error('Each roster deposit must be a positive whole number of sompi.');
      }
      const leg = { xonly_hex: hex32(parts[1], 'A roster key'), stake_sompi: stake };
      if (which === 'yes') yes.push(leg);
      else no.push(leg);
    }
    if (!yes.length || !no.length) {
      throw new Error('The roster needs at least one YES ticket and one NO ticket.');
    }
    if (yes.length + no.length > 8) {
      throw new Error('One market can hold at most 8 tickets.');
    }
    const byKey = (a, b) => (a.xonly_hex < b.xonly_hex ? -1 : a.xonly_hex > b.xonly_hex ? 1 : a.stake_sompi - b.stake_sompi);
    yes.sort(byKey);
    no.sort(byKey);
    return lock.spec({
      hash_a_hex: hex32(values.hash_a_hex, 'The YES hash'),
      hash_b_hex: hex32(values.hash_b_hex, 'The NO hash'),
      side,
      lock_daa: n,
      participants: { yes, no },
    });
  }
  if (lock.id === 'winner_bound') {
    const winner = String(values.winner_pubkey_hex || '').trim().toLowerCase();
    if (winner && !/^[0-9a-f]{64}$/.test(winner)) {
      throw new Error('The recipient key must be 32 bytes, or left blank to use this wallet.');
    }
    return lock.spec({ winner_pubkey_hex: winner });
  }
  if (lock.id === 'escrow_bound') {
    const hex32 = (v, what) => {
      const h = String(v || '').trim().toLowerCase().replace(/^0x/, '');
      if (!/^[0-9a-f]{64}$/.test(h)) throw new Error(`${what} must be 32 bytes (64 hex characters).`);
      return h;
    };
    const n = safeUint(values.lock_daa);
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Enter how many blocks the coin must age before the funder can take it back.');
    return lock.spec({
      party_a: hex32(values.party_a, 'Party A'),
      party_b: hex32(values.party_b, 'Party B'),
      lock_daa: n,
    });
  }
  if (lock.id === 'htlc') {
    const pre = String(values.preimage_hex || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(pre)) {
      throw new Error('The HTLC secret must be 32 bytes of hex.');
    }
    const recv = String(values.receiver_pubkey_hex || '').trim().toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{64}$/.test(recv)) {
      throw new Error('The receiver key must be 32 bytes (64 hex characters).');
    }
    const n = safeUint(values.lock_daa);
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new Error('Enter the DAA score the sender may refund at.');
    }
    const body = { kind: 'htlc', hash_hex: commitmentHex(pre), receiver_pubkey_hex: recv, lock_daa: n };
    const sender = String(ctx.ownerXonly || '').trim().toLowerCase().replace(/^0x/, '');
    if (/^[0-9a-f]{64}$/.test(sender)) body.sender_pubkey_hex = sender;
    return body;
  }
  if (lock.id === 'deadman') {
    const heir = String(values.heir_pubkey_hex || '').trim().toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{64}$/.test(heir)) {
      throw new Error('The heir key must be 32 bytes (64 hex characters).');
    }
    const n = safeUint(values.lock_daa);
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new Error('Enter the DAA score the heir may claim at.');
    }
    return lock.spec({ heir_pubkey_hex: heir, lock_daa: n });
  }
  if (lock.id === 'whitelist') {
    const keys = String(values.pubkeys_hex || '').split(/[\s,]+/).map((part) => part.trim().toLowerCase().replace(/^0x/, '')).filter(Boolean);
    if (keys.length < 1 || keys.length > 8 || keys.some((key) => !/^[0-9a-f]{64}$/.test(key))) {
      throw new Error('Enter 1 to 8 allowed keys, each 32 bytes of hex.');
    }
    if (new Set(keys).size !== keys.length) throw new Error('A pay list key is repeated.');
    return lock.spec({ pubkeys_hex: keys.join(',') });
  }
  if (lock.id === 'channel') {
    const p2 = String(values.p2_pubkey_hex || '').trim().toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{64}$/.test(p2)) {
      throw new Error('The counterparty key must be 32 bytes (64 hex characters).');
    }
    const n = safeUint(values.lock_daa);
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new Error('Enter the DAA score the funder may refund at.');
    }
    const funder = String(ctx.ownerXonly || '').trim().toLowerCase().replace(/^0x/, '');
    return lock.spec({
      p2_pubkey_hex: p2,
      lock_daa: n,
      owner_xonly: /^[0-9a-f]{64}$/.test(funder) ? funder : '',
    });
  }
  if (lock.id === 'multisig') {
    const keys = String(values.pubkeys_hex || '').split(/[\s,]+/).map((part) => part.trim().toLowerCase().replace(/^0x/, '')).filter(Boolean);
    if (keys.length < 1 || keys.length > 16 || keys.some((key) => !/^[0-9a-f]{64}$/.test(key))) {
      throw new Error('Enter 1 to 16 member keys, each 32 bytes of hex.');
    }
    if (new Set(keys).size !== keys.length) throw new Error('A member key is repeated.');
    const required = safeUint(values.required);
    if (!Number.isSafeInteger(required) || required < 1 || required > keys.length) {
      throw new Error('Signatures required must be a whole number from 1 up to the number of member keys.');
    }
    return lock.spec({ pubkeys_hex: keys.join(','), required });
  }
  if (lock.id === 'timedecay') {
    const other = String(values.other_pubkey_hex || '').trim().toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{64}$/.test(other)) {
      throw new Error('The second member key must be 32 bytes (64 hex characters).');
    }
    const owner = String(ctx.ownerXonly || values.owner_pubkey_hex || '').trim().toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{64}$/.test(owner)) {
      throw new Error('Connect Covex Wallet so this lock lists your key as the first member.');
    }
    if (other === owner) {
      throw new Error('The second member key must differ from this wallet, so the after arm can use a smaller quorum.');
    }
    const n = safeUint(values.lock_daa);
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new Error('Enter the DAA score the smaller quorum may spend at.');
    }
    const now = safeUint(ctx.currentDaa);
    if (Number.isFinite(now) && now > 0 && n <= now) {
      throw new Error(`DAA score ${n} is already behind the chain (currently about ${Math.round(now)}), so the smaller quorum would be live the moment this is funded. Pick a later score.`);
    }
    return lock.spec({ owner_xonly: owner, other_pubkey_hex: other, lock_daa: n });
  }
  return lock.spec(values);
}

/**
 * The consistency assertion this module exists to keep, exposed so tests and callers read the same
 * fact: every offered lock must have a local rebuilder, or the deploy verifier would refuse it
 * AFTER the user configured it.
 */
export function offeredLocksAreLocallyRebuildable() {
  const rebuildable = new Set(LOCALLY_REBUILDABLE_DEPLOY_KINDS);
  return DEPLOY_LOCKS.every((l) => rebuildable.has(l.id));
}
