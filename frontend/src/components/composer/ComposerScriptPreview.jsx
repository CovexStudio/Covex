// ComposerScriptPreview.jsx - the script-preview panel for the composer
// (plan I5). Named ComposerScriptPreview, not ComposerPreview, so the file
// can never case-collide with the pure derivation module composerPreview.js
// on a case-insensitive filesystem.
//
// Renders the record produced by readPreview() (composerPreview.js), which the
// workbench derives via useMemo from the tree AND the always-spendable
// verdict, so the panel is a pure function of its prop: no artifact state, no
// effects, nothing cached that could go stale. A missing prop fails closed to
// the locked state (defense in depth for direct mounts), exactly like the
// readout's validation prop.
//
// HONESTY RULES OF THIS PANEL:
//   - Artifacts (redeem hex, P2SH lock script, funding payload, canonical
//     form) appear ONLY in the 'ok' state, which readPreview only ever
//     produces for a live valid verdict. Locked and error states render zero
//     artifacts and zero clipboard affordances.
//   - Every 'ok' render carries the persistent banner "Preview only. Deploy
//     is not yet wired for composed covenants." so the preview can never be
//     mistaken for a deploy path.
//   - Golden coverage is labeled both ways: shapes pinned to the captured
//     Rust ground truth say byte-checked; every other shape says NOT
//     golden-verified, never silence (plan section 1: extrapolated shapes).
//   - Emitter refusals render the designed error state with the engine's
//     message verbatim.

import { useState } from 'react';
import { Button } from '../ui/Button';
import { copyToClipboard, COPY_DWELL_MS } from '../../lib/copy';
import { PREVIEW_LOCK_REASONS } from './composerPreview';

const FAIL_CLOSED_PREVIEW = { state: 'locked', reason: PREVIEW_LOCK_REASONS.unavailable };

function CopyButton({ value, ariaName }) {
  const [copied, setCopied] = useState(false);
  const onCopy = async () => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), COPY_DWELL_MS.inline);
    }
  };
  return (
    <Button size="sm" variant="outline" aria-label={`Copy the ${ariaName}`} onClick={onCopy}>
      {copied ? 'Copied' : 'Copy'}
    </Button>
  );
}

function ArtifactRow({ heading, ariaName, value, detail }) {
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 light:border-slate-200 light:bg-white">
      <div className="flex items-center justify-between gap-2">
        <span className="label-xs text-slate-400 light:text-slate-500">
          {heading}
          {detail}
        </span>
        <CopyButton value={value} ariaName={ariaName} />
      </div>
      <p className="mt-2 body-xs font-mono break-all text-slate-200 light:text-slate-700">{value}</p>
    </div>
  );
}

export default function ComposerScriptPreview({ preview = null }) {
  const view = preview ?? FAIL_CLOSED_PREVIEW;
  return (
    <section
      aria-label="Script preview"
      data-preview-state={view.state}
      className="glass-panel rounded-2xl p-5 sm:p-6"
    >
      <h2 className="h-section text-white light:text-slate-900">Script preview</h2>

      {view.state === 'locked' && (
        <p className="mt-3 body-sm text-slate-400 light:text-slate-500">{view.reason}</p>
      )}

      {view.state === 'error' && (
        <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4">
          <p className="text-sm font-semibold text-red-300 light:text-red-700">
            Cannot preview this composition.
          </p>
          <p className="mt-1 body-xs font-mono text-red-300/80 light:text-red-700">{view.error}</p>
          <p className="mt-2 body-xs text-slate-400 light:text-slate-500">
            The engine refused to emit script bytes, so nothing is shown; a partial preview would
            be worse than none. Remove or replace the condition it named and the preview returns.
          </p>
        </div>
      )}

      {view.state === 'ok' && (
        <div className="mt-3 space-y-3">
          <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm font-semibold text-amber-300 light:text-amber-700">
            Preview only. Deploy is not yet wired for composed covenants.
          </p>

          {view.goldenPinned ? (
            <p data-golden="pinned" className="body-xs text-slate-400 light:text-slate-500">
              Byte-checked shape: tests pin this exact composition shape, byte for byte, to ground
              truth captured from the live Rust script builder.
            </p>
          ) : (
            <p data-golden="extrapolated" className="body-xs text-slate-400 light:text-slate-500">
              Not golden-verified: no captured ground-truth fixture covers this exact shape yet.
              These bytes are extrapolated from verified fragments and combinators and have not
              been byte-checked end to end.
            </p>
          )}

          <ArtifactRow
            heading="Redeem script hex"
            ariaName="redeem script hex"
            value={view.redeemHex}
            detail={
              <>
                {' ('}
                <span className="num font-mono">{view.byteLength}</span> bytes)
              </>
            }
          />
          <ArtifactRow
            heading="P2SH lock script hex"
            ariaName="P2SH lock script hex"
            value={view.p2shScriptHex}
          />
          <ArtifactRow heading="Funding payload hex" ariaName="funding payload hex" value={view.payloadHex} />
          <ArtifactRow heading="Canonical form" ariaName="canonical form" value={view.canonicalForm} />
        </div>
      )}
    </section>
  );
}
