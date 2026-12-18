// BuildReviewPanel.jsx (UI Studio t165u). The compact compiled summary under the
// editor: Details read from the code and the actions visitors get, then the way on to step 2,
// UI Studio, where the site itself is designed and previewed. Nothing here is typed by hand: it is the same extractor and site model the claimed
// site uses. Covex lists what the code says. It does not write or decide the covenant.
import { useMemo } from 'react';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { newDraftId, saveDraftCovenant } from '../lib/platform/studioDrafts.js';
import { artifactFrom } from '../lib/platform/myCovenants.js';
import { previewModel } from '../lib/claim/previewModel.js';
import { ChainId } from './ChainId.jsx';
import '../pages/claimStudio.css';

function DesignFirst({ onGo }) {
  const navigate = useNavigate();
  return <button type="button" className="bld-go bld-go-quiet" data-testid="build-review-design" onClick={() => onGo(navigate)}>Design the interface first</button>;
}

export default function BuildReviewPanel({ compiled, source = '', onFund, onDesign }) {
  const result = compiled?.result?.success && !compiled?.stale ? compiled.result : null;
  const inRouter = useInRouterContext();
  // buildform G6: design the site, card and cover before paying. The editor opens a draft with a
  // simulated coin; Deploy to Covex funds the first coin and signs the publish.
  const designFirst = (navigate) => {
    const id = newDraftId();
    const contract = result.contract_name || view?.name || '';
    if (!saveDraftCovenant({ id, contract, source, constructor_args: result.constructor_args || [], artifact: artifactFrom(result, contract) })) return;
    navigate(`/studio/w/${id}`);
  };
  const view = useMemo(() => (result ? previewModel({ source, result }) : null), [result, source]);
  if (!result || !view) return null;
  if (!view.ok) {
    return (
      <section id="build-review" className="bld-card" data-testid="build-review-panel" aria-label="Review and preview">
        <p className="bld-kicker">Review and preview</p>
        <p className="bld-note">{view.error}</p>
      </section>
    );
  }
  const { model, lines, facts, spec } = view;
  const shown = model.actions.filter((a) => !a.hidden);
  const bytes = facts ? Math.floor(facts.redeemHex.length / 2) : 0;
  return (
    <section id="build-review" className="bld-card" data-testid="build-review-panel" aria-label="Compiled summary">
      <p className="bld-kicker">Compiled</p>
      <h2 className="bld-h">{view.name}</h2>
      <div className="bld-grid bld-grid-summary">
        <div className="bld-panel" aria-label="Details" data-testid="build-details">
          <p className="bld-label">Details</p>
          {lines.length ? <ul className="bld-list">{lines.slice(0, 6).map((l) => <li key={l}>{l}</li>)}</ul> : <p className="bld-note">No plain summary could be read from this source.</p>}
          <dl className="bld-kv">
            {facts ? <div><dt>Script hash</dt><dd><ChainId value={facts.p2shHex.slice(4, 68)} kind="script" /></dd></div> : null}
            {facts ? <div><dt>Size</dt><dd>{bytes.toLocaleString('en-US')} {bytes === 1 ? 'byte' : 'bytes'}{facts.stateful ? ', keeps state' : ', no state'}</dd></div> : null}
            <div><dt>Ways to spend</dt><dd>{spec.entries.length === 1 ? '1 way to spend' : `${spec.entries.length} ways to spend`}</dd></div>
            {spec.params?.length ? <div><dt>Constructor values</dt><dd>{spec.params.length}</dd></div> : null}
            {model.readouts.length ? <div><dt>State values</dt><dd>{model.readouts.map((r) => r.label).join(', ')}</dd></div> : null}
          </dl>
          {view.missingValues.length ? <p className="bld-warn" role="status">Values not set: {view.missingValues.join(', ')}. Set them under the editor and compile again.</p> : null}
        </div>
        <div className="bld-panel" aria-label="Actions" data-testid="build-actions">
          <p className="bld-label">Actions visitors get</p>
          <div className="bld-acts">
            {shown.length ? shown.map((a) => (
              <div key={a.name} className="bld-act"><span className="bld-act-name">{a.label}</span><span className="bld-act-who">{a.keyless ? 'Anyone can call this when its rules hold.' : a.who || 'Needs a signature'}</span></div>
            )) : <p className="bld-note">No spend paths.</p>}
          </div>
        </div>
      </div>
      <div className="bld-row">
        <button type="button" className="covex-btn-mint bld-go" data-testid="build-review-continue" aria-label="Go to the Deploy step" onClick={onFund}>Deploy on Kaspa</button>
        {inRouter ? <DesignFirst onGo={designFirst} /> : <button type="button" className="bld-go bld-go-quiet" data-testid="build-review-design" onClick={() => designFirst((to) => window.location.assign(to))}>Design the interface first</button>}
      </div>
    </section>
  );
}
