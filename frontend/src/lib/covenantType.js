// covenantType - the one place a machine covenant_type id becomes a human label.
//
// The backend serves three id families:
//   - deploy-record kinds from covenant_builder.rs kind_str(): bare stems
//     (singlesig, hashlock) or stem:parameter forms (timelock:110524301,
//     multisig:3, htlc:86400, winner_bound:1). The parameter is deploy data
//     (a DAA score, a key count, a sequence), never part of the type name.
//     The deploy insert path prefixes the stem as 'p2sh-<stem>' on covenants
//     rows; humanize strips that prefix and resolves the stem, so both
//     spellings of one deploy kind land on the same label.
//   - archival classification types written by deploy/reclassify-covenants.sh
//     from the public index's revealed-inscription data: per-template ids
//     (krc-20-transfer, kns-create, ...), protocol-only fallbacks (krc-20,
//     krc-721, kns) and bare 'inscription'.
//   - the honest opaque ids (p2sh-commitment, unknown, '').
//
// A "p2sh-commitment" is a hashed script whose contents stay undisclosed until
// the covenant is spent, so it reads as "Script Commitment" (never "Verified
// ..." or a type we cannot see). Anything unmapped falls back to Title Case of
// the hyphen/underscore id, exactly as the Explorer always did.

export const COVENANT_TYPE_LABEL = {
  'p2sh-commitment': 'Script Commitment',
  'p2sh': 'Script Commitment',
  'unknown': 'Script Commitment',
  '': 'Script Commitment',
  'multi-sig-covenant': 'Multi-Sig Covenant',
  'multisig': 'Several keys',
  'single-sig-covenant': 'Your key',
  'singlesig': 'Your key',
  'hashlock': 'Hashlock',
  'timelock': 'Time lock',
  'relative_timelock': 'Output age',
  'rcsv': 'Output age',
  'htlc': 'Secret or refund',
  'channel': 'Both keys',
  'deadman': 'Owner or heir',
  'timedecay': 'Time decay',
  'oracle': 'Resolver 2-of-2',
  'oracle_enforced': 'Resolver-Enforced 2-of-2',
  'oracle_enforced_refundable': 'Resolver Lock + Refund',
  'oracle_escrow': 'Resolver Escrow',
  'oracle_escrow_refundable': 'Resolver Escrow + Refund',
  'binary_oracle_select': 'Conditional outcome',
  'conditional_pool': 'Conditional Pool',
  'parimutuel_bid': 'Ticket refund',
  'winner_bound': 'Pay one key',
  'escrow_bound': 'Two-key escrow',
  'whitelist': 'Pay list',
  'keep': 'Refreshing lock',
  'krc-20': 'KRC-20 Token',
  'krc-721': 'KRC-721 Collectible',
  'kns': 'KNS Name',
  'inscription': 'Inscription',
  // Per-template archival ids: what the revealed inscription actually DID.
  // Lowercased index template names, one label each (no Title Case fallbacks:
  // 'Krc 20 Transfer' is exactly the sloppiness this map exists to prevent).
  'krc-20-deploy': 'KRC-20 Deploy',
  'krc-20-mint': 'KRC-20 Mint',
  'krc-20-transfer': 'KRC-20 Transfer',
  'krc-721-deploy': 'KRC-721 Deploy',
  'krc-721-mint': 'KRC-721 Mint',
  'krc-721-transfer': 'KRC-721 Transfer',
  'krc-721-list': 'KRC-721 Listing',
  'krc-721-send': 'KRC-721 Send',
  'krc-721-discount': 'KRC-721 Discount',
  'kns-create': 'KNS Registration',
  'kns-list': 'KNS Listing',
  'kns-transfer': 'KNS Transfer',
  'kns-send': 'KNS Send',
  'raw-covenant': 'Raw Covenant',
  'generic-covenant': 'Generic Covenant',
  'silverscript': 'Compiled Contract',
};

// Types that reveal nothing about the locked script until it is spent.
export const OPAQUE_TYPES = new Set(['p2sh-commitment', 'p2sh', 'unknown', '']);

// The archival import writes ONE sentence into every row it creates, byte identical
// across thousands of them (deploy/import-archival-covenants.sh; the leading word was
// dropped on 2026-08-08, so both wordings are live in the database at once). A sentence
// that is identical on 27 of 30 cards carries zero bits, so no surface may render it as
// if it were per-covenant content. It is not deleted from the record: the covenant page
// still states the provenance in its own words.
export const IMPORT_BOILERPLATE = new Set([
  'Covenant imported from a public archival covenant index; not yet independently re-observed by the Covex crawler. Balance is verifiable live on-chain.',
  'Pre-launch covenant imported from a public archival covenant index; not yet independently re-observed by the Covex crawler. Balance is verifiable live on-chain.',
]);

/** True only when a covenant carries a description a person actually wrote for it. */
export function hasRealDescription(c) {
  const d = typeof c?.description === 'string' ? c.description.trim() : '';
  if (!d) return false;
  if (IMPORT_BOILERPLATE.has(d)) return false;
  return c?.source !== 'import';
}

export function humanizeCovenantType(t) {
  const key = String(t || '').toLowerCase();
  if (COVENANT_TYPE_LABEL[key] !== undefined) return COVENANT_TYPE_LABEL[key];
  // stem:parameter deploy kinds. The multisig parameter is the key count, which
  // is worth surfacing; every other parameter (DAA scores, sequence numbers) is
  // deploy data, not a type distinction, so those collapse to the stem label.
  const idx = key.indexOf(':');
  if (idx > 0) {
    const stem = key.slice(0, idx);
    const param = key.slice(idx + 1);
    if (stem === 'multisig' && /^\d+$/.test(param)) return `${param}-Key Multisig`;
    if (COVENANT_TYPE_LABEL[stem] !== undefined) return COVENANT_TYPE_LABEL[stem];
  }
  // 'p2sh-<stem>': the deploy insert path's spelling of a deploy-record kind
  // (covenant_builder writes p2sh-singlesig, p2sh-rcsv, ...). Resolve the stem so
  // both spellings share one label. 'p2sh-commitment' never reaches here: it is
  // in the map above, and its 'commitment' stem is deliberately NOT a map key.
  if (key.startsWith('p2sh-')) {
    const stem = key.slice('p2sh-'.length);
    if (COVENANT_TYPE_LABEL[stem] !== undefined) return COVENANT_TYPE_LABEL[stem];
  }
  const titled = key.split(/[-_:]/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  return titled || 'Covenant';
}
