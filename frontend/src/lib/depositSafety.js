// depositSafety.js - owner rule t14u: the creator must never be able to close or take
// KAS that other wallets put into a covenant.
//
// Every payment to a covenant address is its own coin with that address's script. If the
// script has a path where one key moves the coin alone (key only, key plus time, key plus
// a secret, a refund key, a funder after a deadline, a named claim key), a visitor who adds
// KAS hands it to that key. So a page sends KAS to an existing covenant address only when:
//   - the kind is on SHARED_SAFE_KINDS (every path binds each payout to the participants and
//     each refund to the wallet that paid in), or
//   - the connected wallet is the creator's own key, adding to its own lock.
// SHARED_SAFE_KINDS is empty today: no kind Build can fund meets that bar
// (docs-drafts/NO_CREATOR_SABOTAGE.md, section 1.1). Pure functions, no network.
import { coinRuleAddAllowed, readCoinRule } from './coinRule.js';

/** Kinds that may take KAS from wallets other than the creator. Empty until a bound kind ships. */
export const SHARED_SAFE_KINDS = Object.freeze([]);

const KIND_ALIAS = Object.freeze({ rcsv: 'relative_timelock', conditional_outcome: 'binary_oracle_select' });

/** The base redeem kind of a record: lowercased, without the ':<param>' suffix. */
export function depositKind(covenant) {
  const raw = String(covenant?.redeem_kind || '').split(':')[0].trim().toLowerCase();
  return KIND_ALIAS[raw] || raw;
}

/** True when the kind may take KAS from other wallets. */
export function sharedSafeKind(kind) {
  const raw = String(kind || '').split(':')[0].trim().toLowerCase();
  return SHARED_SAFE_KINDS.includes(KIND_ALIAS[raw] || raw);
}

/** True when the connected wallet is the creator (deployer or recorded owner) of this lock.
 *  For the plain one-key rules the wallet must also be the key the script names. */
export function viewerIsCreator(covenant, viewer) {
  const v = String(viewer || '').trim();
  if (!covenant || !v) return false;
  const rule = readCoinRule(covenant.redeem_script_hex);
  if (rule.key) return coinRuleAddAllowed(rule, v);
  const creator = String(covenant.creator_addr || '').trim();
  const owner = String(covenant.owner_addr || '').trim();
  return (!!creator && v === creator) || (!!owner && v === owner);
}

/** t14u: may this wallet send KAS to this covenant's address from a Covex page? */
export function othersMayAdd(covenant, viewer) {
  if (!covenant) return false;
  if (sharedSafeKind(depositKind(covenant))) return true;
  return viewerIsCreator(covenant, viewer);
}

export const OTHERS_ADD_REFUSED = 'This page takes KAS only from the creator\'s own wallet here. The creator\'s key could move any KAS another wallet sends to this address.';

/** The sentence a page shows instead of sending, or '' when the send may go ahead. */
export function depositRefusal(covenant, viewer) {
  return othersMayAdd(covenant, viewer) ? '' : OTHERS_ADD_REFUSED;
}

export const TOPUPS_CLOSED_REASON = 'Other wallets cannot add KAS to this lock. Your key could move every coin at this address, so Covex keeps top-ups off.';

/** The Allow Top-ups switch is usable only on a kind that is safe for other wallets. */
export function topupsAllowedFor(covenant) {
  return sharedSafeKind(depositKind(covenant));
}

const MOVERS = Object.freeze({
  singlesig: 'Only the key that made this lock. It can move every coin at this address, to any address, at any time.',
  timelock: 'Only the key that made this lock, once the chain passes the block score in the script. It can then move every coin here to any address.',
  relative_timelock: 'Only the key that made this lock, once a coin has aged the number of blocks in the script. It can then move that coin to any address.',
  hashlock: 'Only the key that made this lock, together with its secret. It can move every coin here to any address.',
  binary_oracle_select: 'The first named key with the first secret, the second named key with the second secret, or the refund key after the waiting period. No path fixes where the coins go, and the refund key is the creator unless another key was named.',
  winner_bound: 'Only the named key, and only to that same key.',
  escrow_bound: 'Party A or party B, each only to their own key, at any time. After the waiting period the refund key can move a coin to any address.',
  htlc: 'The receiver with the secret, or the sender after the refund point. The sender\'s path does not fix where the coins go.',
  deadman: 'The owner at any time, or the heir after the block score in the script.',
  channel: 'Both keys together, or the funder alone after the refund point, to any address.',
  multisig: 'Any group of the listed keys that meets the number of signatures the script requires.',
  timedecay: 'Both listed keys together, or either one alone after the block score in the script.',
  parimutuel_bid: 'A settlement with the published secret that spends every listed coin together, or this coin\'s owner after the waiting period.',
  keep: 'Only the key that made this lock, and only back into this same lock.',
  whitelist: 'Only the key that made this lock, and only to one of the listed keys.',
});

const RULE_MOVERS = Object.freeze({
  key: MOVERS.singlesig,
  'after-score': MOVERS.timelock,
  'after-age': MOVERS.relative_timelock,
  'key-secret': MOVERS.hashlock,
});

export const MOVERS_UNKNOWN = 'This page cannot read that from the script. Treat these coins as movable by the creator alone.';

/** One plain sentence: who can move the coins at this covenant's address. */
export function whoCanMove(covenant) {
  const kind = depositKind(covenant);
  if (MOVERS[kind]) return MOVERS[kind];
  const rule = readCoinRule(covenant?.redeem_script_hex);
  return RULE_MOVERS[rule.shape] || MOVERS_UNKNOWN;
}

/** Every kind with a sentence, for tests and the Build picker. */
export const MOVER_KINDS = Object.freeze(Object.keys(MOVERS));
