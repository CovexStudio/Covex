import { useMemo } from 'react';
import { classifyRail, SITE_PROOF_SENTENCE, SITE_SPEND_SENTENCE } from '../lib/covenantRail.js';
import { compiledRedeemFundable } from '../lib/fundableSet.js';
import { scriptMassReading } from '../lib/scriptMass.js';
import { normalizeScriptHex } from '../lib/kaspaScript.js';
import { MAX_ELEMENT, isWinnerPayout } from '../lib/winnerPayout.js';
import RedeemTooLarge from './RedeemTooLarge.jsx';
import LiveCoinPanel from './LiveCoinPanel.jsx';
import StateFundingPanel from './StateFundingPanel.jsx';
import WinnerPayoutPanel from './WinnerPayoutPanel.jsx';
import WitnessPlanForm from './WitnessPlanForm.jsx';

function redeemByteLength(scriptHex) {
  const hex = normalizeScriptHex(scriptHex);
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return null;
  return hex.length / 2;
}

export default function CovenantSiteRail({ source, artifact, deploy = null }) {
  const scriptHex = artifact?.script_hex || '';
  const redeemBytes = redeemByteLength(scriptHex);
  const winner = Boolean(scriptHex) && isWinnerPayout(source);
  const tooLarge = redeemBytes !== null && redeemBytes > MAX_ELEMENT;
  const rail = useMemo(() => {
    if (!scriptHex || winner || tooLarge) return null;
    return classifyRail(source, artifact);
  }, [source, artifact, scriptHex, winner, tooLarge]);
  if (winner) return <WinnerPayoutPanel redeemHex={scriptHex} />;
  if (tooLarge) return <RedeemTooLarge bytes={redeemBytes} redeemHex={scriptHex} />;
  if (!artifact?.script_hex || !rail) return null;
  const proof = rail.program === 'p2sh' && /does not build that proof/.test(rail.sentence);
  const membership = compiledRedeemFundable(rail.scriptHex);
  const mass = scriptMassReading({ redeemHex: rail.scriptHex });

  return (
    <section className="mt-4 space-y-4 rounded-2xl border border-white/15 bg-[#12161e] p-4 sm:p-5" data-testid="covenant-site-rail">
      <div>
        <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">After compile</p>
        <h3 className="mt-2 text-[1.35rem] font-semibold tracking-tight text-[#f7f8fa]">{rail.program === 'p2sh' ? 'This lock' : 'This script'}</h3>
        <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa]">{rail.sentence}</p>
        {rail.program === 'template' && rail.stateScriptHex ? (
          <div className="mt-3">
            <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">State output script</p>
            <p className="mt-2 break-all font-mono text-[13px] leading-6 text-[#f7f8fa]" data-testid="covenant-state-script">{rail.stateScriptHex}</p>
            <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa]">This script is not a kaspa address. This page does not show a lock address and does not send KAS.</p>
            <StateFundingPanel redeemHex={rail.scriptHex} deploy={normalizeScriptHex(deploy?.deploy?.redeemHex) === normalizeScriptHex(rail.scriptHex) && deploy?.ok === true ? deploy : null} />
            <LiveCoinPanel />
          </div>
        ) : null}
        {rail.program === 'p2sh' ? (
          <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa]">
            For supported scripts, choose Review &amp; Fund to check the transaction before approving it in your wallet.
          </p>
        ) : null}
        {rail.program === 'p2sh' ? <p className="mt-2 text-[15px] leading-relaxed text-[#c8c8cc]">{SITE_SPEND_SENTENCE}</p> : null}
        {proof ? <p className="mt-2 text-[15px] leading-relaxed text-[#c8c8cc]">{SITE_PROOF_SENTENCE}</p> : null}
        <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa]" data-testid="script-mass" data-pays="0" data-sends-kas="0" data-fits={mass.fits ? '1' : '0'}>{mass.reason}</p>
        <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa]" data-testid="fundable-set" data-in-set={membership.inFundableSet ? '1' : '0'} data-sends-kas="0">{membership.reason}</p>
      </div>
      {rail.program === 'p2sh' ? (
        <WitnessPlanForm
          redeemHex={rail.scriptHex}
          address={rail.address}
          lockScriptHex={rail.lockScriptHex}
          showProof={proof}
          planTestId="covenant-site-plan"
          addressTestId="covenant-site-address"
        />
      ) : null}
    </section>
  );
}
