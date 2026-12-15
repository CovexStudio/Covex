import { normalizeScriptHex } from '../lib/kaspaScript.js';
import {
  CLOSED_SENTENCE,
  MAX_ELEMENT,
  SITE_PROOF_SENTENCE,
  payTagHex,
  refundTagHex,
} from '../lib/winnerPayout.js';

function redeemBytes(redeemHex) {
  const hex = normalizeScriptHex(redeemHex);
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return null;
  return hex.length / 2;
}

export default function WinnerPayoutPanel({ redeemHex }) {
  const bytes = redeemBytes(redeemHex);
  const fits = bytes !== null && bytes <= MAX_ELEMENT;
  const pay = payTagHex();
  const refund = refundTagHex();

  return (
    <section className="mt-4 space-y-3 rounded-2xl border border-white/15 bg-[#12161e] p-4 sm:p-5" data-testid="winner-payout-panel">
      <div>
        <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">After compile</p>
        <h3 className="mt-2 text-[1.35rem] font-semibold tracking-tight text-[#f7f8fa]">Payout stays closed</h3>
        <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa]">{SITE_PROOF_SENTENCE}</p>
      </div>
      <p className="text-[15px] leading-relaxed text-[#c8c8cc]" data-testid="winner-payout-size">
        {bytes === null
          ? 'This compile did not return a redeem this page can measure.'
          : `This redeem is ${bytes} bytes. This page does not fund this redeem.`}
      </p>
      {fits ? (
        <>
          <p className="text-[15px] leading-relaxed text-[#c8c8cc]">
            The constructor holds a 32-byte hash of the verifying key. The key itself is a witness push, so the key does not have to sit inside the redeem.
          </p>
          <p className="text-[15px] leading-relaxed text-[#f7f8fa]" data-testid="winner-payout-pay">
            {`Pay order: proof, winner, statement, verifying key, then pay tag ${pay}.`}
          </p>
          <p className="text-[15px] leading-relaxed text-[#f7f8fa]" data-testid="winner-payout-refund">
            {`Refund order: a signature slot, then refund tag ${refund}. The wallet signs the refund only.`}
          </p>
        </>
      ) : (
        <p className="text-[15px] leading-relaxed text-[#f7f8fa]" data-testid="winner-payout-oversize">
          This page does not show a lock address and does not fund this redeem.
        </p>
      )}
      <p className="text-[15px] leading-relaxed text-[#f7f8fa]" data-testid="winner-payout-closed">{CLOSED_SENTENCE}</p>
    </section>
  );
}
