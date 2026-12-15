import { ShieldCheck, AlertTriangle, KeyRound, Radio } from '../lib/routeIcons.js';
import { REALITY_HEADLINE, KNOWN_REALITIES } from '../lib/enforcement-copy';

// In-flow, per-deploy honesty disclosure shown AT THE MOMENT OF DEPLOY (not only later
// on the covenant page). It states the true enforcement reality + the non-custodial,
// no-recovery facts plainly - the concrete shield against misrepresentation and the
// honest framing the trustless story depends on.
//
// reality keys are the app-wide canonical vocabulary from lib/enforcement-copy.js:
//   'on-chain'        - Kaspa consensus enforces the redeem script (trustless)
//   'hybrid'          - on-chain custody/payout, but a external resolver gates which
//                       branch releases (markets, oracle covenants) - NOT trustless
//   'oracle-attested' - a external resolver co-signs the outcome - NOT trustless
//
// Hybrid / oracle-attested MUST NEVER render the old "metadata / not enforced"
// copy: that scary line was a fall-through bug that contradicted the on-chain hero copy
// directly above it at the moment of committing funds.
export default function DeployDisclosure({ reality = 'on-chain', className = '' }) {
  const key = KNOWN_REALITIES.has(reality) ? reality : 'on-chain';
  const isOnChain = key === 'on-chain';
  const isOracle = key === 'oracle-attested';
  const isHybrid = key === 'hybrid';
  const trustless = isOnChain; // only pure consensus-enforced is trustless

  // Tones MUST match the canonical enforcement-reality palette in TransparencyModal
  // (the surface a deployer clicks into): on-chain = emerald, oracle-attested / hybrid =
  // AMBER + Radio. Rendering two different enforcement realities in the same sky here was
  // a palette drift that made them look identical at the moment of committing funds.
  const tone = isOnChain
    ? { wrap: 'border-emerald-500/25 bg-emerald-500/[0.04]', head: 'text-emerald-300 light:text-emerald-700', Icon: ShieldCheck }
    : { wrap: 'border-amber-500/25 bg-amber-500/[0.04]', head: 'text-amber-300 light:text-amber-700', Icon: Radio };

  const headline = REALITY_HEADLINE[key];

  return (
    <div className={`rounded-xl border p-4 ${tone.wrap} ${className}`}>
      <div className={`flex items-center gap-2 text-sm font-semibold mb-2 ${tone.head}`}>
        <tone.Icon size={16} /> {headline}
      </div>
      <div className="border-t border-white/10 text-[11px] text-gray-300 light:text-slate-600 leading-relaxed">
        <p className="border-b border-white/10 py-2">Enforced by code. A bug in the script can lose funds, and there is no undo.</p>
        <p className="border-b border-white/10 py-2">Covex is non-custodial: it cannot recover, freeze, reverse, or move your funds.</p>
        <p className="flex gap-2 border-b border-white/10 py-2"><KeyRound size={13} className="text-kaspa-green/80 mt-px shrink-0" /> You hold your keys. You sign in your browser; the key never reaches our server.</p>
        {isOnChain && <p className="border-b border-white/10 py-2">The DAG enforces the rules - no oracle, no trust in Covex. Save your redeem script to spend even if Covex is gone.</p>}
        {isHybrid && <p className="border-b border-white/10 py-2">Custody is script-locked, but release depends on an off-chain input such as a committed secret or configured signature. Inspect the exact script. This is NOT trustless.</p>}
        {isOracle && <p className="border-b border-white/10 py-2">The record reports an off-chain outcome assertion; this label alone does not prove the script checks that assertion. This is NOT trustless.</p>}
        {!trustless && <p className="flex gap-2 border-b border-white/10 py-2"><AlertTriangle size={13} className="text-amber-400/80 light:text-amber-600 mt-px shrink-0" /> A required provider can withhold its secret or signature. Confirm its identity, relationship, status, and any separately encoded refund path.</p>}
      </div>
    </div>
  );
}
