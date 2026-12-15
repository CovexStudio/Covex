// ComposerPalette.jsx - the block palette for the /composer page (plan I3).
//
// HONESTY CONTRACT: every leaf kind the engine models is VISIBLE here; what is
// ADDABLE is decided ONLY by the capability facade (composerSupport.js), never
// by a hand-rolled list (ComposerPalette.ssr.test.jsx pins both properties).
// Kinds the composer cannot deploy end-to-end today (multisig: spend bytes
// only; oracle: model only) render disabled with the honest reason - roadmap
// visibility without capability theater. Tier chips come from the shared Badge
// primitive so the enforcement-reality palette stays canonical.

import { LEAF_KINDS } from '../../lib/composer/tree';
import { composerSupport, SUPPORT } from '../../lib/composer/composerSupport';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { badgeTextFor, badgeVariantFor } from '../../lib/enforcement-palette.js';

// The composer's own tier keys, mapped onto the four canonical badge words in
// lib/enforcement-palette.js. The chip used to say "Oracle", a fifth word for the
// class every other surface calls resolver-attested.
const TIER_BADGE_VARIANT = { on_chain: badgeVariantFor('on-chain'), oracle_gated: badgeVariantFor('oracle-attested') };
const TIER_CHIP_TEXT = { on_chain: badgeTextFor('on-chain'), oracle_gated: badgeTextFor('oracle-attested') };
const TIER_HONEST_PHRASE = {
  on_chain: 'On-chain: Kaspa consensus enforces this condition once deployed.',
  oracle_gated:
    'Resolver-attested: an off-chain outcome input determines release. Inspect the exact emitted script to see whether it binds a configured signature, committed secret hash, or neither; the DAG does not decide the outcome.',
};

// Honest per-support-level reasons, keyed by the facade's own vocabulary.
const UNSUPPORTED_REASON = {
  [SUPPORT.SATISFIER_ONLY]:
    'Spend-side support only today. The composer cannot emit the lock-side script for this block, so it cannot be added or deployed yet.',
  [SUPPORT.MODEL_ONLY]:
    'Model only today. This block emits no script bytes, so it cannot be added or deployed yet.',
};
const UNKNOWN_REASON =
  'Capability unknown for this block, so it cannot be added (the palette fails closed).';

export default function ComposerPalette({ onAdd, support = composerSupport() }) {
  return (
    <section aria-label="Block palette" className="glass-panel rounded-2xl p-5 sm:p-6">
      <h2 className="h-section text-white light:text-slate-900">Blocks</h2>
      <p className="mt-2 body-sm text-slate-400 light:text-slate-500">
        Every block the engine models is listed. Blocks the composer cannot deploy today stay
        visible with the honest reason instead of disappearing.
      </p>
      <ul className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 list-none p-0 m-0">
        {Object.keys(LEAF_KINDS).map((kind) => {
          const meta = LEAF_KINDS[kind];
          const record = support.kinds?.[kind] ?? null;
          const addable = record?.support === SUPPORT.DEPLOY_EMITTABLE;
          const reason = addable ? null : (record && UNSUPPORTED_REASON[record.support]) || UNKNOWN_REASON;
          return (
            <li
              key={kind}
              data-kind={kind}
              className="rounded-xl border border-white/10 bg-white/[0.02] p-4 light:border-slate-200 light:bg-white"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm font-semibold text-white light:text-slate-900">{meta.label}</span>
                <Badge
                  variant={TIER_BADGE_VARIANT[meta.tier] ?? 'metadata'}
                  dot
                  className="shrink-0 text-[10px] uppercase tracking-wider"
                  aria-label={TIER_HONEST_PHRASE[meta.tier] ?? 'Metadata only: no enforcement.'}
                >
                  {TIER_CHIP_TEXT[meta.tier] ?? 'Metadata'}
                </Badge>
              </div>
              <p className="mt-1.5 label-xs text-slate-400 light:text-slate-500">
                needs: {meta.params.join(', ')}
              </p>
              {meta.tier === 'oracle_gated' && (
                <p className="mt-2 body-xs text-amber-200/80 light:text-amber-800">
                  Off-chain outcome input. Inspect the exact emitted script for the bound key,
                  committed hashes, and timeout path.
                </p>
              )}
              {addable ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-3 w-full"
                  aria-label={`Add ${meta.label}`}
                  onClick={() => onAdd?.(kind)}
                >
                  Add {meta.label}
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-3 w-full"
                    disabled
                    aria-disabled="true"
                    aria-label={`Cannot add ${meta.label}: ${reason}`}
                  >
                    Add {meta.label}
                  </Button>
                  <p className="mt-2 body-xs text-slate-400 light:text-slate-500">{reason}</p>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
