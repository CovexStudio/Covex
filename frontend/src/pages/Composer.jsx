import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { composerEnabled } from '../lib/composer/flag';
import ComposerWorkbench from '../components/composer/ComposerWorkbench';

// /composer route (composer plan; I3 mounts the real workbench, I4 adds the
// validation gate, I5 the gated script preview). Lazy-loaded in App.jsx so it
// never enters the eager entry bundle.
//
// HONESTY CONTRACT: composing, the locked refund backstop, the live
// plain-English readout (plan I3), the always-spendable check against the
// live network DAA score (plan I4, fail-closed when that reading is
// unavailable), and a display-only script preview that unlocks ONLY when that
// check passes (plan I5, byte-checked against golden fixtures for pinned
// shapes and labeled extrapolated otherwise) all work in the browser. NOTHING
// beyond that is wired: no deploy or spend path. The copy on this page must
// never claim otherwise, and nothing here can move funds.
// Composer.shell.test.jsx pins the fail-closed framing; Composer.i3.test.jsx
// pins the workbench; ComposerReadout.validation.ssr.test.jsx pins the
// verdict states; ComposerPreview.ssr.test.jsx pins the preview gating.
//
// Double fail-closed: App.jsx only registers this route when composerEnabled()
// is true, AND the component re-checks the flag so a stray direct mount still
// renders the honest not-enabled state instead of the composer.
export default function Composer() {
  if (!composerEnabled()) {
    return (
      <div className="golden-container golden-section">
        <div className="max-w-xl">
          <div className="kicker mb-2">Covenant Composer</div>
          <h1 className="h-page text-white light:text-slate-900">Not <span className="text-kaspa-green light:text-teal-700">enabled</span> in this build</h1>
          <div className="glass-panel rounded-2xl p-6 sm:p-8 mt-6">
            <p className="text-sm text-gray-400 light:text-slate-500">
              The visual covenant composer is switched off in this build. There is no hidden
              content behind this page; the feature is simply not turned on here.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button asChild variant="kaspa">
                <Link to="/">Back to Explorer</Link>
              </Button>
              <Button asChild variant="outline">
                <Link to="/sandbox">Open Build</Link>
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="golden-container golden-section">
      <div className="max-w-3xl">
        <div className="kicker mb-2">Covenant Composer</div>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="h-page text-white light:text-slate-900">Compose AND/OR <span className="text-kaspa-green light:text-teal-700">covenants</span></h1>
          {/* Status chip: decorative slate (NOT an enforcement hue; those come
              only from Badge/TrustBadge). Full honest phrase in the aria-label. */}
          <span
            className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/5 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-300 light:border-slate-300 light:bg-slate-100 light:text-slate-600"
            aria-label="Experimental preview: composing, the live reading, the always-spendable check, and the gated script preview run in your browser; deploy is not yet functional and nothing here can move funds"
          >
            
            Experimental
          </span>
        </div>
        <p className="mt-3 text-sm text-gray-400 light:text-slate-500">
          Combine signature, secret, and time blocks with AND / OR logic and read the result in
          plain English with an honest enforcement label. The always-spendable check runs against
          the live network DAA score and fails closed whenever that reading is unavailable.
          Until that check passes, script preview and deploy are not yet functional: a passing
          check unlocks a display-only preview of the composed script bytes, while deploy stays
          locked and nothing on this page can move funds.
        </p>
      </div>
      <ComposerWorkbench />
    </div>
  );
}
