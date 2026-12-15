// Which compiled redeems may be funded from Build.
//
// grokbot3 CC-29 (owner pt150u): any well formed compiled redeem can be funded. The Fund step
// builds the genesis transaction (lib/claim/genesisPlan.js), the connected wallet signs it, the
// server engine replays it with check_only, and only an accepted check sends it.
// `inFundableSet` stays the older, narrower fact: these exact bytes have a tested spend (the probe
// redeem) so the spend path is known to work end to end.

import { TESTED_STATE_REDEEM_HEX } from './genesisCovenant.js';
import { normalizeScriptHex } from './kaspaScript.js';

// The probe redeem. Witness 0481876f37 plus the redeem push. The replay is a
// local engine accept. It is not a transaction id.
const TESTED_SPENDS = Object.freeze([
  Object.freeze({
    redeemHex: TESTED_STATE_REDEEM_HEX,
    witnessHex: '0481876f37',
  }),
]);

const FUNDABLE = 'These bytes can be funded with Deploy on Kaspa. Your wallet signs, the server engine checks the signed transaction, and it goes to Kaspa only if the engine accepts it.';
const FUNDABLE_TESTED = 'These exact bytes also have a tested spend, so the spend path is known to work end to end. They can be funded with Deploy on Kaspa.';
const NOT_FUNDABLE = 'There is no compiled script here to fund. Compile a SilverScript contract first.';
// A redeem script is one script element on Kaspa, 520 bytes at most for a plain push; the genesis
// payload carries it whole, so the limit here is the standard transaction payload.
const MAX_REDEEM_BYTES = 10_000;

export function testedCompiledSpends() {
  return TESTED_SPENDS.map((row) => ({ redeemHex: row.redeemHex, witnessHex: row.witnessHex }));
}

/** Whether these redeem bytes can be funded, and whether they also have a tested spend. */
export function compiledRedeemFundable(redeemHex) {
  const hex = normalizeScriptHex(redeemHex);
  const row = TESTED_SPENDS.find((item) => item.redeemHex === hex);
  const inFundableSet = Boolean(row);
  const wellFormed = typeof hex === 'string' && hex.length > 0 && hex.length % 2 === 0 && /^[0-9a-f]+$/.test(hex) && hex.length / 2 <= MAX_REDEEM_BYTES;
  return {
    inFundableSet,
    fundable: wellFormed,
    submit: false,
    sendsKas: false,
    transactionId: '',
    testedSpend: inFundableSet,
    witnessHex: row ? row.witnessHex : '',
    reason: !wellFormed ? NOT_FUNDABLE : inFundableSet ? FUNDABLE_TESTED : FUNDABLE,
  };
}
