// Local notes for the two amount-state continuations the engine accepted.
// No compile, no network, no signer, and no broadcast.

export const CONTINUATION_CASES = Object.freeze([
  Object.freeze({ fromAmount: 1000, toAmount: 1000 }),
  Object.freeze({ fromAmount: 1000, toAmount: 900 }),
]);

const WITNESS = 'The witness is the amounts as 8-byte little-endian integers, then tag 249d2ebf, then the redeem.';
const COVENANT_ID_NOTE = 'The local run used 32 bytes of 0x07 as the covenant id on the input and the next output. That id is not a live UTXO.';
const ACCEPTED_REASON = 'The next output carries the same program with the new amount. The run is not a broadcast. Keep 1000 and lower 1000 to 900 have an unsigned transaction on this page. This page does not submit it.';
const ABOVE_REASON = 'The local engine rejected an amount above the input state. The output amount is above the input state.';
const MISMATCH_REASON = 'The local engine rejected a next script whose stored amount does not match the named amount. The output script state does not match the named amount.';

function wholeAmount(value) {
  const n = Number(value);
  return Number.isInteger(n) ? n : NaN;
}

/** Describe one continuation. Funding and broadcast stay closed on every row. */
export function describeContinuation({ fromAmount, toAmount } = {}) {
  const from = wholeAmount(fromAmount);
  const to = wholeAmount(toAmount);
  const accepted = (from === 1000 && to === 1000) || (from === 1000 && to === 900);
  return {
    redeemBytes: 710,
    dispatchTag: '249d2ebf',
    stateOffset: 1,
    stateLength: 9,
    fundable: false,
    broadcast: false,
    accepted,
    reason: accepted ? ACCEPTED_REASON : (to > from ? ABOVE_REASON : MISMATCH_REASON),
    witness: WITNESS,
    covenantIdNote: COVENANT_ID_NOTE,
  };
}
