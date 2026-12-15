import { AlertTriangle } from '../lib/routeIcons.js';

/**
 * HonestLimits - the always-visible "What this does NOT prove" block, shown on EVERY
 * covenant kind's detail page (primitive or oracle). No click, no modal: the honest limits
 * are right on the page body, matching the covenant's true enforcement_reality.
 *
 * This is the discoverable, page-level twin of the "What this does not prove" Section that
 * lives inside TransparencyModal (only reachable via a TrustBadge click). The audit (CP-5)
 * found that some covenant kinds never rendered those limits discoverably - this fixes that.
 *
 * The honesty rules (Covex constitution):
 *   - oracle-attested : an off-chain provider supplies the outcome; the label alone does
 *                       not prove the redeem script checks that input.
 *   - on-chain        : a structural P2SH check here; the full redeem-script-hashes-to-
 *                       commitment rule is enforced by any Kaspa node at spend.
 *   - hybrid          : the redeem script gates release on an externally supplied input,
 *                       such as a committed secret reveal or configured attestor signature.
 *   - decorative      : not consensus-enforced at all; a metadata marker only.
 *
 * The reality is always read from the covenant record itself; there is no per-kind override.
 */

function realityFromCovenant(covenant) {
  const r = covenant?.enforcement_reality;
  if (r) return r;
  const cfg = covenant?.custom_ui_config;
  const circuit = (typeof cfg === 'object' && cfg?.circuit) || null;
  const cat = `${covenant?.category || ''} ${covenant?.covenant_type || ''}`.toLowerCase();
  if ((circuit && circuit !== 'none') || /oracle|turn_timer|range|merkle|predict/.test(cat)) return 'oracle-attested';
  return 'decorative';
}

// Build the honest bullet list for a covenant. Every line is a thing this page does NOT
// guarantee - the opposite of marketing copy, by design.
function limitsFor({ reality }) {
  const lines = [];

  // Primitive / oracle covenant - reality-driven copy.
  if (reality === 'hybrid') lines.push('A reachable provider now does not prove a future outcome will be correct. Release depends on the externally supplied input encoded by this covenant, which may be a committed secret reveal or a configured attestor signature. Inspect the exact script, bound hashes or keys, disclosed provider, and timeout path. The outcome input is not trustless.');
  if (reality === 'oracle-attested') lines.push('A reachable provider now does not prove a future outcome will be correct. This label reports an off-chain assertion but does not prove the redeem script checks it, so the assertion is not necessarily script-gated. Inspect the exact record for the provider, key or committed hashes, integration status, and recovery path.');
  if (reality === 'on-chain') lines.push('The check shown on this page is structural (the P2SH lock pattern). The full redeem-script-hashes-to-commitment rule is enforced by any Kaspa node at spend, not by this page.');
  if (reality === 'decorative') lines.push('This covenant is NOT enforced by Kaspa consensus. It is a metadata marker only - do not rely on it for locked KAS.');

  // True for every kind: the label is computed by Covex; the chain itself is final authority.
  lines.push('The enforcement label is computed by Covex from the on-chain script. The Kaspa BlockDAG itself is the final authority - always verify the addresses, amounts, and script on the block explorer.');
  return lines;
}

export default function HonestLimits({ covenant, className = 'mb-6' }) {
  const reality = realityFromCovenant(covenant);
  const lines = limitsFor({ reality });

  return (
    <details open className={className}>
      <summary className="cursor-pointer list-none flex items-center gap-2 text-[13px] font-semibold text-[#f7f8fa]">
        <AlertTriangle size={14} className="text-[#e8af34]" />
        What this does NOT prove
      </summary>
      <div className="mt-3 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4">
        <div className="border-t border-white/10 text-[13px] leading-relaxed text-[#c8c8cc]">
          {lines.map((line, i) => (
            <p key={i} className="border-b border-white/10 py-2">{line}</p>
          ))}
        </div>
      </div>
    </details>
  );
}
