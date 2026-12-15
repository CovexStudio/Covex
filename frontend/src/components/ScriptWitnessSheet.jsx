import { useMemo } from 'react';
import { classifyRail, SITE_PROOF_SENTENCE, SITE_SPEND_SENTENCE } from '../lib/covenantRail.js';
import { disassembleOpcodes } from '../lib/studioOpcodeKit.js';
import WitnessPlanForm from './WitnessPlanForm.jsx';

/**
 * One witness for a redeem that has no pattern spend.
 * The visitor names the pushes and the outputs. Covex Wallet signs the
 * signature slots, and this sheet submits that transaction.
 */
export default function ScriptWitnessSheet({ redeemHex, onClose }) {
  const script = String(redeemHex || '').trim();
  const asksProof = useMemo(
    () => disassembleOpcodes(script).some((op) => op.name === 'OpZkPrecompile'),
    [script],
  );
  const rail = useMemo(() => {
    try { return classifyRail('', { script_hex: script }); }
    catch (error) { return { program: 'empty', address: '', lockScriptHex: '', sentence: error.message }; }
  }, [script]);

  return (
    <section
      className="site-spend-sheet mx-auto mb-28 w-full max-w-xl"
      data-testid="script-witness-sheet"
      aria-label="Witness for this script"
    >
      <div className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">Whole script</p>
            <p className="mt-1 text-[1.25rem] font-semibold tracking-tight text-[#f7f8fa]">Name the witness</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-sm font-semibold text-[#f7f8fa]"
          >
            Close
          </button>
        </div>
        <p className="text-[15px] leading-relaxed text-[#c8c8cc]">
          {SITE_SPEND_SENTENCE}
        </p>
        {asksProof ? (
          <p className="text-[15px] leading-relaxed text-[#c8c8cc]" data-testid="script-witness-proof">
            {SITE_PROOF_SENTENCE}
          </p>
        ) : null}
        <WitnessPlanForm
          redeemHex={script}
          address={rail.address}
          lockScriptHex={rail.lockScriptHex}
          showProof={false}
          planTestId="script-witness-plan"
          addressTestId="script-witness-address"
        />
      </div>
    </section>
  );
}
