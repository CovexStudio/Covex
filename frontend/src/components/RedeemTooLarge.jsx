import { scriptMassReading } from '../lib/scriptMass.js';
import { MAX_ELEMENT } from '../lib/winnerPayout.js';

export default function RedeemTooLarge({ bytes, redeemHex = '' }) {
  const mass = redeemHex ? scriptMassReading({ redeemHex }) : null;
  return (
    <section className="mt-4 space-y-3 rounded-2xl border border-white/15 bg-[#12161e] p-4 sm:p-5" data-testid="redeem-too-large">
      <div>
        <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">After compile</p>
        <h3 className="mt-2 text-[1.35rem] font-semibold tracking-tight text-[#f7f8fa]">This page does not fund this redeem</h3>
      </div>
      <p className="text-[15px] leading-relaxed text-[#f7f8fa]">
        {`This redeem is ${bytes} bytes. This page does not show a lock address and does not fund this redeem.`}
      </p>
      {mass ? (
        <p className="text-[15px] leading-relaxed text-[#f7f8fa]" data-testid="script-mass" data-pays="0" data-sends-kas="0" data-fits={mass.fits ? '1' : '0'}>{mass.reason}</p>
      ) : null}
    </section>
  );
}
