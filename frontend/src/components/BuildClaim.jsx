// BuildClaim.jsx. Build's one small section for a covenant made
// somewhere else: "Made a covenant elsewhere? Claim it". The lookup and proof are ClaimForm, the
// same proof the retired Claim page used. Once claimed, Build holds the covenant exactly as if it
// had just been compiled here and its coin funded: the source and constructor values go into the
// editor and compile, the same publish handoff (with the coin) is saved in this tab, and the same
// Continue to deploy path opens Deploy at /studio/publish?from=build with that coin.
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ChevronDown } from '../lib/routeIcons.js';
import { ChainId } from './ChainId.jsx';
import { getClaim } from '../lib/claim/claimApi.js';
import { buildStateFromClaim } from '../lib/claim/claimToBuild.js';
import { readHandoff, saveHandoff, clearBuildEdit } from '../lib/claim/publishHandoff.js';
import { rememberClaimedInBuild } from '../lib/claim/claimedWorkspace.js';
import './buildClaim.css';

const ClaimForm = lazy(() => import('./ClaimForm.jsx'));

/** The address or id a link asked Build to look up (?claim=), if any. */
export function claimQueryOf(search = '') {
  try { return String(new URLSearchParams(search).get('claim') || '').trim().slice(0, 2000); } catch { return ''; }
}

export default function BuildClaim({ compiled = null, source = '', onLoad, first = false }) {
  const location = useLocation();
  const query = claimQueryOf(location.search);
  const asked = !!query || location.hash === '#claim';
  const [open, setOpen] = useState(asked);
  const [formKey, setFormKey] = useState(0);
  const [state, setState] = useState({ stage: 'idle', error: '', handoff: null, contract: '', retryQuery: '' });
  const ref = useRef(null);

  // A link to /sandbox?claim=... or /sandbox#claim opens the section. Build renders it first, at the top.
  useEffect(() => {
    if (!asked) return undefined;
    setOpen(true);
    setFormKey((k) => k + 1);
    // The section sits right under the page title when asked for, so the page stays at the top.
    const t = setTimeout(() => { if (typeof window !== 'undefined' && window.scrollY > 0) window.scrollTo(0, 0); }, 120);
    return () => clearTimeout(t);
  }, [query, asked]);

  const onClaimed = async (claim) => {
    setState((s) => ({ ...s, stage: 'loading', error: '' }));
    try {
      const key = String(claim?.covenant_id || claim?.script_hash || '').toLowerCase();
      const body = await getClaim(key);
      const got = buildStateFromClaim(body?.ok === false ? null : body, claim);
      if (!got.ok) {
        if (got.needSource) {
          setState({ stage: 'source', error: '', handoff: null, contract: '', retryQuery: String(got.claim?.address || claim?.address || '') });
          setFormKey((k) => k + 1);
          return;
        }
        throw new Error(got.error);
      }
      // The handoff names the wallet that claimed it, so Studio opens it only for that wallet.
      const claimer = String(body?.claim?.claimer_address || claim?.claimer_address || '').trim();
      const handoff = got.handoff.claimed && claimer ? { ...got.handoff, claimer_address: claimer } : got.handoff;
      saveHandoff(handoff);
      // Keep the claimed, funded covenant on this device, so Open Studio finds its workspace.
      rememberClaimedInBuild(body?.ok === false ? { claim } : body, claim);
      clearBuildEdit();
      onLoad?.({ source: got.source, values: got.values });
      setState({ stage: 'done', error: '', handoff, contract: got.contract, retryQuery: '' });
    } catch (e) {
      setState((s) => ({ ...s, stage: 'error', error: String(e?.message || e).slice(0, 400) }));
    }
  };

  // Build compiles the claimed source in the editor. When it gives the claimed script, the handoff
  // takes the values in the editor's own encoding, so Continue to deploy keeps this coin.
  const h = state.handoff;
  const result = compiled?.result?.success && !compiled?.stale ? compiled.result : null;
  const sameSource = !!(h && String(source) === String(h.source));
  const compiledHex = String(result?.script_hex || '').toLowerCase();
  const match = !!(h && sameSource && compiledHex && compiledHex === h.redeem_hex);
  const mismatch = !!(h && sameSource && compiledHex && compiledHex !== h.redeem_hex && !h.coin?.redeem_hex);
  useEffect(() => {
    if (!match || !Array.isArray(result?.constructor_args)) return;
    const saved = readHandoff();
    if (saved && saved.script_hash === h.script_hash && JSON.stringify(saved.constructor_args) !== JSON.stringify(result.constructor_args)) {
      saveHandoff({ ...saved, constructor_args: result.constructor_args });
    }
  }, [match, result, h]);

  const again = () => { setState({ stage: 'idle', error: '', handoff: null, contract: '', retryQuery: '' }); setFormKey((k) => k + 1); setOpen(true); };
  const done = state.stage === 'done' && h;

  return (
    <section ref={ref} id={first ? undefined : 'claim'} className="bclaim scroll-mt-28" aria-labelledby="bclaim-q" data-testid="build-claim" data-claim-stage={state.stage}>
      <div className="bclaim-row">
        <p id="bclaim-q" className="bclaim-q">{done ? 'Claimed by your wallet.' : 'Made a covenant elsewhere?'}</p>
        {done ? (
          <button type="button" className="bclaim-link" onClick={again}>Claim another</button>
        ) : (
          <button type="button" className="bclaim-link" aria-expanded={open} aria-controls="bclaim-body" onClick={() => setOpen((v) => !v)} data-testid="build-claim-toggle">
            Claim it <ChevronDown size={15} aria-hidden="true" className={`bclaim-chev${open ? ' is-open' : ''}`} />
          </button>
        )}
      </div>

      {done ? (
        <div className="bclaim-done" role="status" data-testid="build-claim-done">
          <p className="bclaim-line">{state.contract || 'Your covenant'} is in the editor, compiled, and already on Kaspa.</p>
          <div className="bclaim-ids"><a className="covex-btn-mint bld-go" href="/sandbox?step=fund" onClick={(e) => { e.preventDefault(); window.history.pushState(window.history.state, '', '/sandbox?step=fund'); window.dispatchEvent(new PopStateEvent('popstate')); }} data-testid="build-claim-open">Open it</a></div>
          <div className="bclaim-ids">
            <ChainId value={h.address} kind="address" label="Address" />
            {h.covenant_id ? <ChainId value={h.covenant_id} label="Covenant id" /> : <ChainId value={h.script_hash} kind="script" label="Script hash" />}
          </div>
          {mismatch ? <p className="bclaim-warn" role="alert">The editor compiles to a different script than the one you claimed. Check the constructor values, then compile again.</p> : null}
        </div>
      ) : open ? (
        <div id="bclaim-body" className="bclaim-body">
          <p className="bclaim-note">{state.stage === 'source'
            ? 'Claimed with your key. Build needs its source to compile it, so add the source that recompiles to this script.'
            : 'Paste its address, transaction id, covenant id or script, then prove it is yours with a key the script names or with its source. Nothing moves on Kaspa. Build then holds it compiled, with its coin, ready to deploy.'}</p>
          <Suspense fallback={<p className="bclaim-note">Loading</p>}>
            <ClaimForm key={formKey} initialQuery={state.retryQuery || query} handoff={readHandoff()} onClaimed={onClaimed} />
          </Suspense>
          {state.stage === 'loading' ? <p className="bclaim-note" role="status">Bringing it into Build</p> : null}
          {state.error ? <p className="bclaim-warn" role="alert">{state.error}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
