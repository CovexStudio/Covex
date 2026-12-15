// ComposerReadout.jsx - the live plain-English readout for the composer
// (plan I3; I4 adds the always-spendable verdict panel).
//
// Renders the record produced by readComposition() (composerTreeState.js): the
// engine's own describe()/summarize() text plus the enforcement reality via the
// canonical TrustBadge, never a locally invented tier. The reading is derived
// fresh from the tree on every render, so when the engine cannot describe a
// malformed intermediate state the panel shows the honest invalid state - a
// stale description is impossible by construction.
//
// I4: the `validation` prop carries the readValidation() verdict (derived in
// the workbench from the tree AND the live nowDaa reading). Valid renders the
// nowDaa it was checked at; invalid renders the engine's errors VERBATIM;
// a missing/failed/stale network reading renders the degraded state and can
// never read as valid. A missing prop fails closed to degraded (defense in
// depth for direct mounts). The next-step CTA is a real button, disabled in
// EVERY state while deploy (I6) remains unwired; only its honest reason
// changes. I5 put a gated, display-only script preview in the panel below
// this one; the closing note keeps the page honest about what still does not
// exist: no deploy path, and nothing here can move funds.

import TrustBadge from '../TrustBadge';
import { Button } from '../ui/Button';
import { ctaGate, CTA_LABEL, DAA_UNAVAILABLE_FALLBACK_REASON } from './composerValidation';

const TIER_REALITY = { on_chain: 'on-chain', oracle_gated: 'oracle-attested' };

const FAIL_CLOSED_VALIDATION = { state: 'unavailable', reason: DAA_UNAVAILABLE_FALLBACK_REASON };

export default function ComposerReadout({ reading, validation = null }) {
  const verdict = validation ?? FAIL_CLOSED_VALIDATION;
  const cta = ctaGate(verdict);
  return (
    <section
      aria-label="Live readout"
      data-reading-state={reading.state}
      className="glass-panel rounded-2xl p-5 sm:p-6"
    >
      <h2 className="h-section text-white light:text-slate-900">Live readout</h2>

      {reading.state === 'empty' && (
        <p className="mt-3 text-sm text-gray-400 light:text-slate-500">
          Nothing to describe yet. As you build, the plain-English reading of your covenant and
          its honest enforcement label appear here.
        </p>
      )}

      {reading.state === 'invalid' && (
        <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4">
          <p className="text-sm font-semibold text-red-300 light:text-red-700">
            This composition cannot be described right now.
          </p>
          <p className="mt-1 body-xs font-mono text-red-300/80 light:text-red-700">{reading.error}</p>
          <p className="mt-2 body-xs text-slate-400 light:text-slate-500">
            The readout never keeps a stale description: repair or remove the broken condition
            and the reading returns.
          </p>
        </div>
      )}

      {reading.state === 'ok' && (
        <div className="mt-3 space-y-4">
          <p className="text-base text-white light:text-slate-900">{reading.description}</p>
          <div className="flex flex-wrap items-center gap-2">
            <TrustBadge reality={TIER_REALITY[reading.tier] ?? 'decorative'} inspect={false} />
          </div>
          <p className="body-sm text-slate-400 light:text-slate-500">{reading.summary}</p>
        </div>
      )}

      <div
        data-validation-state={verdict.state}
        className="mt-5 border-t border-white/10 pt-4 light:border-slate-200"
      >
        <h3 className="label-xs text-slate-400 light:text-slate-500">Always-spendable check</h3>

        {verdict.state === 'empty' && (
          <p className="mt-2 body-sm text-slate-400 light:text-slate-500">
            Runs automatically once you add a condition, against the live network clock (the
            current DAA score). It confirms a refund path you alone control always remains.
          </p>
        )}

        {verdict.state === 'unavailable' && (
          <div className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
            <p className="text-sm font-semibold text-amber-300 light:text-amber-700">
              Cannot check right now: no trusted live network reading.
            </p>
            <p className="mt-1 body-xs font-mono text-amber-300/80 light:text-amber-700">
              {verdict.reason}
            </p>
            <p className="mt-2 body-xs text-slate-400 light:text-slate-500">
              The check needs the current network DAA score and fails closed without it: nothing
              reads as valid while the network clock is unknown, and the next step stays locked.
            </p>
          </div>
        )}

        {verdict.state === 'invalid' && (
          <div className="mt-2 rounded-xl border border-red-500/30 bg-red-500/10 p-4">
            <p className="text-sm font-semibold text-red-300 light:text-red-700">
              Not always spendable as composed.
            </p>
            <ul className="mt-2 space-y-1 list-none p-0 m-0">
              {verdict.errors.map((err, i) => (
                <li key={i} className="body-xs text-red-300/90 light:text-red-700">
                  {err}
                </li>
              ))}
            </ul>
            <p className="mt-2 body-xs text-slate-400 light:text-slate-500">
              Checked at network DAA <span className="num font-mono">{verdict.nowDaa}</span>. The
              check re-runs on every edit and on every fresh network reading.
            </p>
          </div>
        )}

        {verdict.state === 'valid' && (
          <div className="mt-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
            <p className="text-sm font-semibold text-emerald-300 light:text-emerald-700">
              Passes the always-spendable check.
            </p>
            <p className="mt-1 body-xs text-slate-400 light:text-slate-500">
              Every condition is complete and a refund path you alone control remains, checked at
              network DAA <span className="num font-mono">{verdict.nowDaa}</span>. This is the
              in-browser pre-flight check; it re-runs on every edit and on every fresh network
              reading.
            </p>
          </div>
        )}

        <Button
          size="sm"
          variant="outline"
          className="mt-4"
          data-cta="composer-next"
          data-cta-state={cta.state}
          disabled
          aria-disabled="true"
          aria-label={`${CTA_LABEL}. ${cta.reason}`}
        >
          {CTA_LABEL}
        </Button>
        <p className="mt-2 body-xs text-slate-500 light:text-slate-500">{cta.reason}</p>
      </div>

      <p className="mt-5 border-t border-white/10 pt-4 body-xs text-slate-500 light:border-slate-200 light:text-slate-500">
        You cannot deploy from this page yet. The script preview below is display-only; deploy
        wiring for composed covenants arrives in a later update, and nothing on this page can
        move funds.
      </p>
    </section>
  );
}
