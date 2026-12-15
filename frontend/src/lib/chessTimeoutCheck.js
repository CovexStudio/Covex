// The checked-in ChessTimeout claim. The witness is the sample the local
// engine already accepted. This module does not hold a key, rewrite
// ChessMatch.sil, build a game, or broadcast.

export const CLAIM_COVENANT_ID = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
export const CLAIM_PUBKEY = '4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa';
export const CLAIM_WITNESS = '41db6001a1d0d94ff753b72d23e5fc85f534d255c1c32da46a6dc54ba6d306e8636a92b3552667a41818b26e21abdb02eaa71dfe71b1b55a746be8f1779e2021c40104dd9ab092';

function bytesOf(hex) {
  const value = String(hex).match(/../g).map((part) => Number.parseInt(part, 16));
  return { kind: 'bytes', value, data: value };
}

const int = (value) => ({ kind: 'int', value, data: value });

/** Claim request for the indexed covenant id. Any other id sends no witness. */
export function claimEngineBody(source, covenantId) {
  const id = String(covenantId || '').trim().toLowerCase();
  const body = {
    source: String(source || ''),
    entry: 'claim',
    constructor_args: [
      bytesOf(CLAIM_PUBKEY),
      int(100),
      int(900),
      int(100),
      bytesOf('22'.repeat(32)),
    ],
    tx_version: 0,
    lock_time: 474165565,
    input_amount: 1000,
    outputs: [
      { amount: 900 },
      { amount: 100, redeem_hex: '51' },
    ],
  };
  if (id === CLAIM_COVENANT_ID) {
    body.covenant_id = id;
    body.witness_hex = CLAIM_WITNESS;
  }
  return body;
}
