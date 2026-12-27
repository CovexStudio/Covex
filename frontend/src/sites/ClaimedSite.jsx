// ClaimedSite.jsx (, 2026-11-26). The site of a claimed covenant at
// /studio/s/:hash. Built from the covenant's own code: each entry is an action, each value in
// the script is a readout, and the Details panel shows the proof. The claimer edits the page
// with a signed message. Covex does not build or decide the covenant.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useWallet } from '../components/WalletContext';
import { extractSpec, summarize } from '../lib/covenantSpec/extract.js';
import { challenge, eventRecord, getClaim, saveSite, siteDigest } from '../lib/claim/claimApi.js';
import { controlOf, daaFromUtc, daaLine, kasLine, readoutFace, utcOfDaa } from '../lib/claim/callForm.js';
import { claimEvidence, claimRouteMatches, EVIDENCE_LIFETIME, previewScript } from '../lib/designEvidence.js';
import { liveRedeemFor } from '../lib/claim/liveRedeem.js';
import { addressOfXonly, bytesToHex, decodeState, fieldLabel, plainText, readableText, siteModel, typeLabel } from '../lib/claim/claimModel.js';
import ClaimCallPanel from './ClaimCallPanel.jsx';
import { ChainId } from '../components/ChainId.jsx';
import SiteBackBar from './SiteBackBar.jsx';
import DesignedSite from './DesignedSite.jsx';
import { CLAIM_THEMES as THEMES, claimSitePayload, hasDesign, normalizeDesign, parseSiteConfig, siteConfigOf, studioDesignFor } from '../lib/siteDesign.js';
import { clearPageTitleOverride, setPageTitleOverride } from '../lib/pageTitle.js';
import './covenantSite.css';
import '../pages/claimCovenant.css';
import '../pages/claimStudio.css';
import './claimedCraft.css';

const ACCENTS = ['#49EACB', '#7AA2FF', '#F2B84B', '#FF7A90', '#B58CFF', '#5EE07A'];
export { THEMES };
const themeAccent = (id) => (THEMES.find((t) => t.id === id) || THEMES[0]).accent;

function Copy({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="cs-copy" onClick={() => navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1400); }).catch(() => {})}>{done ? 'Copied' : label}</button>;
}

const ctorValue = (a) => {
  if (!a) return undefined;
  if (a.kind === 'int') return String(a.value ?? a.data);
  if (a.kind === 'bool') return String(a.value ?? a.data);
  const v = Array.isArray(a.value) ? a.value : Array.isArray(a.data) ? a.data : null;
  return v ? bytesToHex(v) : String(a.value ?? '');
};

function Readout({ r, keys }) {
  const isKey = /^[0-9a-f]{64}$/.test(String(r.value)) && keys.has(r.value);
  const shown = isKey ? addressOfXonly(r.value) : r.value;
  const face = readoutFace(r.name, r.type, r.value);
  const label = r.custom ? r.label : (face.label || r.label);
  return (
    <div className="cx-read" title={r.note || undefined}>
      <span className="cx-read-k">{label}</span>
      <span className="cx-read-v">{face.display ? face.display : /^[0-9a-f]{16,}$/.test(String(r.value)) || isKey ? <ChainId value={String(shown)} kind={isKey ? 'address' : 'id'} /> : r.type === 'int' ? Number(r.value).toLocaleString('en-US') : r.type === 'bool' ? (String(r.value) === 'true' ? 'Yes' : 'No') : String(r.value)}</span>
      {isKey ? <span className="cs-fine">A key this script names</span> : null}
    </div>
  );
}

export function ArgInput({ p, vals, setVals, me, hint = null }) {
  const c = controlOf(p);
  const v = vals[p.name] ?? '';
  const set = (x) => setVals((o) => ({ ...o, [p.name]: x }));
  // UI Studio copy for this field (label, placeholder, help). Plain text only.
  const ph = (d) => hint?.placeholder || d;
  const label = <span className="cl-field-label">{hint?.label || fieldLabel(p.name)} <span className="cl-type">{typeLabel(p.type)}</span>{hint?.help ? <span className="cs-fine ds-field-help">{hint.help}</span> : null}</span>;
  if (c.control === 'bool') return <label className="cl-field">{label}<select data-testid={`call-arg-${p.name}`} className="cl-input" value={v} onChange={(e) => set(e.target.value)}><option value="">Choose</option><option value="true">Yes</option><option value="false">No</option></select></label>;
  if (c.control === 'kas') return <label className="cl-field">{label}<input data-testid={`call-arg-${p.name}`} className="cl-input cs-mono" inputMode="decimal" placeholder={ph("Amount in KAS, such as 1.5")} value={v} onChange={(e) => set(e.target.value)} autoComplete="off" spellCheck={false} /><span className="cs-fine">{kasLine(v) || 'Typed in KAS. The script takes it in sompi.'}</span></label>;
  if (c.control === 'daa') {
    return (
      <div className="cl-field">{label}
        <input data-testid={`call-arg-${p.name}`} className="cl-input cs-mono" inputMode="numeric" aria-label={`${fieldLabel(p.name)} as a DAA score`} placeholder={ph("DAA score")} value={v} onChange={(e) => set(e.target.value)} autoComplete="off" spellCheck={false} />
        <input data-testid={`call-arg-${p.name}-utc`} className="cl-input cs-mono" aria-label={`${fieldLabel(p.name)} as a UTC date and time`} placeholder="or a UTC moment, 2027-03-01 12:00" defaultValue={utcOfDaa(String(v).replace(/[,\s]/g, ''))} onChange={(e) => { const d = daaFromUtc(e.target.value); if (d) set(String(d)); }} autoComplete="off" spellCheck={false} />
        <span className="cs-fine">{daaLine(v) || 'A DAA score is the network clock. Pick a UTC moment to fill it in.'}</span>
      </div>
    );
  }
  if (c.control === 'key') return <div className="cl-field">{label}<div className="cl-row"><input data-testid={`call-arg-${p.name}`} className="cl-input cs-mono" style={{ flex: '1 1 220px' }} placeholder={ph("kaspa:q... or 64 hex")} value={v} onChange={(e) => set(e.target.value)} autoComplete="off" spellCheck={false} />{me ? <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => set(me)}>My wallet</button> : null}</div></div>;
  if (c.control === 'list') return <label className="cl-field">{label}<input data-testid={`call-arg-${p.name}`} className="cl-input cs-mono" placeholder={ph("Whole numbers separated by commas, such as 1, 2, 3")} value={v} onChange={(e) => set(e.target.value)} autoComplete="off" spellCheck={false} /></label>;
  if (c.control === 'string') return <label className="cl-field">{label}<input data-testid={`call-arg-${p.name}`} className="cl-input" placeholder={ph("Text")} value={v} onChange={(e) => set(e.target.value)} autoComplete="off" /></label>;
  return <label className="cl-field">{label}<input data-testid={`call-arg-${p.name}`} className="cl-input cs-mono" inputMode={c.control === 'int' ? 'numeric' : 'text'} value={v} onChange={(e) => set(e.target.value)} placeholder={ph(c.control === 'int' ? '0' : `${c.bytes ? `${c.bytes * 2} ` : ''}hex characters`)} autoComplete="off" spellCheck={false} /></label>;
}

function ActionBody({ a, d = null, address, claim, fields, state, coinValue, wallet, onSent, live, constants }) {
  const [vals, setVals] = useState({});
  const hints = d?.fields || {};
  return (
    <>
      {a.when.length ? <ul className="cl-list">{a.when.map((w) => <li key={w}>{w}</li>)}</ul> : null}
      {a.effect.length ? <p className="cs-fine">{a.effect.join(' ')}</p> : null}
      {a.args.filter((p) => p.control !== 'sig').map((p) => <ArgInput key={p.name} p={p} vals={vals} setVals={setVals} me={address} hint={hints[p.name] || null} />)}
      {a.args.some((p) => p.control === 'sig') ? <p className="cs-fine">Signed by your wallet when you tap Sign and check.</p> : null}
      <ClaimCallPanel a={a} vals={vals} claim={claim} fields={fields} state={state} coinValue={coinValue} wallet={wallet} onSent={onSent} live={live} constants={constants} />
    </>
  );
}

function Action({ a, address, claim, fields, state, coinValue, wallet, onSent, live, constants }) {
  const youSign = a.signerKeys.length && a.signerKeys.some((k) => k.xonly && addressOfXonly(k.xonly) === address);
  return (
    <details className="cx-act" data-testid={`call-${a.name}`} data-entry={a.name}>
      <summary data-testid={`call-open-${a.name}`} aria-label={`Open ${a.label}`}>
        <span className="cx-act-name">{a.label}</span>
        <span className="cx-act-go">Open</span>
        <span className="cx-act-who">{a.keyless ? 'Anyone can call this when its rules hold.' : a.who || 'Needs a signature'}{youSign ? ' Your wallet holds that key.' : ''}</span>
      </summary>
      <div className="cx-act-body">
        <ActionBody a={a} address={address} claim={claim} fields={fields} state={state} coinValue={coinValue} wallet={wallet} onSent={onSent} live={live} constants={constants} />
      </div>
    </details>
  );
}

function downloadSource(claim, name) {
  try {
    const blob = new Blob([claim.source], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const el = document.createElement('a');
    el.href = url; el.download = `${String(name || 'covenant').replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()}.sil`;
    document.body.appendChild(el); el.click(); el.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch { /* nothing to do */ }
}

function Details({ claim, spec, evidence, liveAddress }) {
  const compile = claim.source_compile || {};
  const summary = useMemo(() => {
    if (!spec) return [];
    try { return summarize(spec).slice(1).map((l) => String(l).replace(/\s*[\u2013\u2014]\s*/g, ', ')).filter((l) => !/template/i.test(l)).map((l) => readableText(l, (spec.constants || []).map((c) => c.name))); } catch { return []; }
  }, [spec]);
  return (
    <section className="cs-panel" aria-label="Details">
      <p className="cs-label">Details</p>
      {summary.length ? <ul className="cl-list">{summary.map((l) => <li key={l}>{l}</li>)}</ul> : null}
      <dl className="cl-kv">
        <div><dt>Address</dt><dd><ChainId value={liveAddress || claim.address} kind="address" /></dd></div>
        {claim.covenant_id ? <div><dt>Covenant id</dt><dd><ChainId value={claim.covenant_id} kind="id" /></dd></div> : null}
        <div><dt>Script hash</dt><dd><ChainId value={claim.script_hash} kind="script" /></dd></div>
        <div><dt>Claimed by</dt><dd><ChainId value={claim.claimer_address} kind="address" /></dd></div>
        <div><dt>Proof</dt><dd>{claim.proof === 'key' ? 'Signed by a key the script names' : `Its source recompiles to this exact script${claim.source_matches === 'code' ? ' (same code, state values from the chain)' : ''}`}{claim.provisional ? '. A key holder named in the script can take it over.' : ''}</dd></div>
        {compile.contract ? <div><dt>Compiled</dt><dd>{compile.contract} on silverc {compile.compiler_version || ''}</dd></div> : null}
        <div><dt>Claimed</dt><dd>{claim.claimed_at ? `${new Date(claim.claimed_at < 1e12 ? claim.claimed_at * 1000 : claim.claimed_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })} UTC` : 'Unknown'}</dd></div>
        <div><dt>Coins now</dt><dd>{evidence.rows ? evidence.amount + ' in ' + evidence.rows.length : evidence.issue}</dd></div>
      </dl>
      {spec?.constants?.length ? (<><p className="cs-label cs-label-gap">Constants in the code</p><ul className="cl-list">{spec.constants.map((c) => <li key={c.name}>{fieldLabel(c.name)} = {plainText(String(c.value))}{c.meaning && c.meaning !== c.value ? `, ${plainText(c.meaning)}` : ''}</li>)}</ul></>) : null}
      {claim.source ? (
        <div className="cl-row"><span className="cs-fine">Source, {claim.source.length.toLocaleString('en-US')} characters, recompiles to this script</span><button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => downloadSource(claim, spec?.contract)}>Download source</button></div>
      ) : null}
      <details><summary className="cs-fine" style={{ cursor: 'pointer', minHeight: 40, display: 'flex', alignItems: 'center' }}>Script, {(claim.redeem_hex.length / 2).toLocaleString('en-US')} bytes</summary><pre className="cx-pre">{claim.redeem_hex}</pre><Copy text={claim.redeem_hex} label="Copy script" /></details>
      <p className="cs-fine">Read from Kaspa and checked against the submitted source. Every rule comes from the covenant's own code.</p>
    </section>
  );
}

function EditPanel({ claim, model, address, signMessage, onSaved }) {
  const s0 = useMemo(() => claim.site || {}, [claim.site]);
  const [site, setSite] = useState({ name: s0.name || '', subtitle: s0.subtitle || '', description: s0.description || '', theme: s0.theme || '', accent: s0.accent || themeAccent(s0.theme || ''), listed: !!s0.listed, entry_labels: { ...(s0.entry_labels || {}) }, readout_labels: { ...(s0.readout_labels || {}) }, hidden_entries: [...(s0.hidden_entries || [])] });
  // A design made in UI Studio on this device for this exact covenant, or the one already published.
  const fromStudio = useMemo(() => (hasDesign(s0) ? null : studioDesignFor(claim)), [claim, s0]);
  const [design, setDesign] = useState(() => (hasDesign(s0) ? normalizeDesign(s0.design) : null));
  const [specText, setSpecText] = useState('');
  const [st, setSt] = useState({ busy: '', error: '', ok: '' });
  const isClaimer = address && address === claim.claimer_address;
  const loadStudio = (cfg) => {
    const c = siteConfigOf(cfg);
    setDesign(c.design);
    setSite((x) => ({ ...x, name: c.name || x.name, subtitle: c.subtitle, description: c.description, listed: c.listed || x.listed, readout_labels: { ...x.readout_labels, ...c.readout_labels } }));
    setSt({ busy: '', error: '', ok: 'Your UI Studio design is loaded. Sign and publish to put it live.' });
  };
  const applySpec = () => {
    try { loadStudio(parseSiteConfig(specText)); setSpecText(''); } catch (e) { setSt({ busy: '', error: String(e.message || e), ok: '' }); }
  };
  const save = async () => {
    setSt({ busy: 'Checking the settings', error: '', ok: '' });
    try {
      if (!isClaimer) throw new Error('Only the wallet that claimed this covenant can edit its interface.');
      const body = design ? claimSitePayload({ ...site, design }, site) : site;
      const d = await siteDigest(body);
      setSt({ busy: 'Waiting for your wallet to sign', error: '', ok: '' });
      const ch = await challenge(claim.script_hash, 'site', d.digest);
      const sig = await signMessage(ch.message);
      const r = await saveSite(claim.script_hash, { site: d.site, signer_address: address, signature: typeof sig === 'string' ? sig : sig?.signature || '', nonce: ch.nonce });
      if (!r.ok) throw new Error(r.error || 'The save was refused.');
      setSt({ busy: '', error: '', ok: 'Published.' });
      onSaved(r.claim);
    } catch (e) {
      const m = String(e.message || e);
      setSt({ busy: '', error: /reject|denied|cancel/i.test(m) ? 'You cancelled the signature. Nothing changed.' : m, ok: '' });
    }
  };
  if (!isClaimer) {
    return (
      <section className="cs-panel cx-edit" aria-label="Studio">
        <p className="cs-label">Studio</p>
        <p className="cs-fine">{address ? 'The connected wallet did not claim this covenant, so editing is closed.' : 'Connect the wallet that claimed this covenant, using the button in the header, to edit this page.'}</p>
      </section>
    );
  }
  return (
    <section className="cs-panel cx-edit" aria-label="Studio" id="edit">
      <p className="cs-label">Studio</p>
      <p className="cs-fine">Edit the public page: name, text, colour and which actions show. Actions and values always come from the covenant's code.</p>
      {fromStudio && !design ? (
        <div className="cx-studio-ready" data-testid="site-studio-design-ready">
          <p className="cs-fine">You designed this interface in UI Studio on Build. Load that design, then sign and publish.</p>
          <button type="button" className="cs-btn cs-btn-solid cs-btn-sm" data-testid="site-use-studio-design" onClick={() => loadStudio(fromStudio)}>Use my UI Studio design</button>
        </div>
      ) : null}
      {design ? <p className="cs-fine" data-testid="site-design-on">This page uses a UI Studio design: {design.sections.filter((x) => x.on).length} sections, {design.style.layout} layout. <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setDesign(null)}>Use the simple page</button></p> : null}
      <details className="cx-spec"><summary className="cs-fine" style={{ cursor: 'pointer', minHeight: 40, display: 'flex', alignItems: 'center' }}>Paste an interface spec (JSON)</summary>
        <textarea className="cl-input cs-mono" data-testid="site-spec-json" rows={6} value={specText} placeholder='{"name": "...", "design": {...}}' onChange={(e) => setSpecText(e.target.value)} spellCheck={false} />
        <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" data-testid="site-spec-apply" onClick={applySpec} disabled={!specText.trim()}>Apply spec</button>
      </details>
      <label className="cl-field"><span className="cl-field-label">Name</span><input className="cl-input" data-testid="site-name" maxLength={80} value={site.name} onChange={(e) => setSite((s) => ({ ...s, name: e.target.value }))} /></label>
      <label className="cl-field"><span className="cl-field-label">Subtitle</span><input className="cl-input" data-testid="site-subtitle" maxLength={180} value={site.subtitle} placeholder="One line under the name" onChange={(e) => setSite((x) => ({ ...x, subtitle: e.target.value.replace(/[\u2013\u2014]/g, ',') }))} /></label>
      <label className="cl-field"><span className="cl-field-label">Description</span><textarea className="cl-input" data-testid="site-description" rows={4} maxLength={600} value={site.description} onChange={(e) => setSite((s) => ({ ...s, description: e.target.value }))} /></label>
      <div className="cl-field"><span className="cl-field-label">Accent</span><div className="cx-swatches">{ACCENTS.map((c) => <button key={c} type="button" className="cx-swatch" style={{ background: c }} aria-pressed={site.accent === c} aria-label={`Accent ${c}`} onClick={() => setSite((s) => ({ ...s, accent: c, theme: '' }))} />)}</div></div>
      {model.actions.length ? (
        <fieldset className="cl-ctor"><legend className="cl-field-label">Action names</legend>
          {model.actions.map((a) => (
            <div key={a.name} className="cl-row">
              <input className="cl-input" style={{ flex: '1 1 160px' }} maxLength={120} value={site.entry_labels[a.name] ?? ''} placeholder={fieldLabel(a.name)} aria-label={`Label for ${fieldLabel(a.name)}`} onChange={(e) => setSite((s) => ({ ...s, entry_labels: { ...s.entry_labels, [a.name]: e.target.value } }))} />
              <label className="cl-check"><input type="checkbox" checked={!site.hidden_entries.includes(a.name)} onChange={(e) => setSite((s) => ({ ...s, hidden_entries: e.target.checked ? s.hidden_entries.filter((x) => x !== a.name) : [...s.hidden_entries, a.name] }))} /> Show</label>
            </div>
          ))}
        </fieldset>
      ) : null}
      {model.readouts.length ? (
        <fieldset className="cl-ctor"><legend className="cl-field-label">Readout names</legend>
          {model.readouts.map((r) => (
            <div key={r.name} className="cl-row">
              <input className="cl-input" style={{ flex: '1 1 160px' }} maxLength={120} value={site.readout_labels[r.name] ?? ''} placeholder={r.label} aria-label={`Label for ${r.label}`} onChange={(e) => setSite((x) => ({ ...x, readout_labels: { ...x.readout_labels, [r.name]: e.target.value } }))} />
            </div>
          ))}
        </fieldset>
      ) : null}
      <label className="cl-check"><input type="checkbox" checked={site.listed} onChange={(e) => setSite((s) => ({ ...s, listed: e.target.checked }))} /> Show it in Explore</label>
      <button type="button" className="cs-btn cs-btn-solid" data-testid="site-publish" aria-label="Sign with your wallet and publish this interface" onClick={save} disabled={!!st.busy}>{st.busy || 'Sign and publish'}</button>
      {st.error ? <p className="cs-error" role="alert">{st.error}</p> : null}
      {st.ok ? <p className="cs-fine" role="status">{st.ok}</p> : null}
      <p className="cs-fine">Saving signs a message with your wallet. It changes only this page, never the covenant.</p>
    </section>
  );
}

// The page and the Details sheet read the same claim. Neither can infer
// anything about the underlying covenant from a missing or failed API read.
function ClaimNotice({ error, retry, sheet = false }) {
  const absent = error === 'not_claimed';
  const action = sheet ? 'ed-btn' : 'cs-btn ' + (absent ? 'cs-btn-solid' : 'cs-btn-ghost cs-btn-sm');
  return (
    <section className={sheet ? 'ed ed-group' : 'cs-panel'} role={error && !absent ? 'alert' : 'status'}>
      {error ? <>
        <p className={sheet ? 'ed-h4' : 'cs-label'}>{absent ? 'Not claimed' : 'Claim unavailable'}</p>
        <p className={sheet ? 'ed-lede' : 'cs-panel-lede'}>{absent
          ? 'No claim was found for this covenant on Covex. If it is yours, you can prove it and publish an interface.'
          : error}</p>
        <div className={sheet ? 'ed-head-act' : 'cl-row'}>
          {absent
            ? <Link className={action} style={{ minHeight: 44 }} to="/claim">Claim a covenant</Link>
            : <button type="button" className={action} style={{ minHeight: 44 }} onClick={retry}>Try again</button>}
        </div>
      </> : <p className={sheet ? 'ed-lede' : 'cl-pending'}>
        {!sheet && <span className="cl-spin" aria-hidden="true" />}Reading the claim and its coin
      </p>}
    </section>
  );
}

export default function ClaimedSite() {
  const { hash } = useParams();
  // Navigation must detach the old claim, including any late network result.
  return <ClaimView key={hash} hash={String(hash || '').toLowerCase()}/>;
}

function ClaimView({ hash }) {
  const [params] = useSearchParams();
  const wallet = useWallet();
  const { address, signMessage } = wallet;
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const reading = useRef(null);
  const refresh = useRef(null);
  const [stamp, setStamp] = useState(null);
  const load = useCallback(() => {
    reading.current?.abort();
    const job = new AbortController();
    reading.current = job;
    const timeout = setTimeout(() => {
      job.abort();
      setError('The claim took too long to load. Its status is unknown.');
    }, 20000);
    job.signal.addEventListener('abort', () => clearTimeout(timeout), { once:true });
    getClaim(hash, {signal:job.signal}).then(d => {
      if (job.signal.aborted) return;
      if (d.notFound) setError('not_claimed');
      else if (!claimRouteMatches(hash,d) || previewScript(d.claim.redeem_hex)?.hash !== d.claim.script_hash) {
        setError('Covex could not match this page to a claim.');
      } else {
        const now = Date.now();
        setStamp({receivedAt:now, now});
        setData(d);
        setError('');
      }
    }).catch(() => {
      if (!job.signal.aborted) setError('The claim could not be loaded. Its status is unknown.');
    }).finally(() => clearTimeout(timeout));
  }, [hash]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 30000);
    return () => {
      clearInterval(timer);
      clearTimeout(refresh.current);
      reading.current?.abort();
    };
  }, [load]);
  function retry(event) {
    // Removing the retry control must not return focus to the covered page
    // or briefly expose a previously loaded claim while checking again.
    event.currentTarget.closest('[role="dialog"]')?.focus({ preventScroll: true });
    setData(null);
    setStamp(null);
    setError('');
    load();
  }
  function afterSend() {
    clearTimeout(refresh.current);
    refresh.current = setTimeout(load, 5000);
  }
  useEffect(() => {
    if (!stamp) return;
    const check = () => {
      const now = Date.now();
      if (now < stamp.receivedAt || now - stamp.receivedAt >= EVIDENCE_LIFETIME) {
        setStamp(current => current === stamp ? {receivedAt:0, now} : current);
      }
    };
    if (!stamp.receivedAt) return;
    const timer = setTimeout(check, EVIDENCE_LIFETIME);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    };
  }, [stamp]);
  const claim = data?.claim;
  const liveHash = data?.latest_script_hash || claim?.script_hash || '';
  const liveAddress = data?.latest_address || claim?.address || '';
  const [evRedeem, setEvRedeem] = useState('');
  useEffect(() => {
    if (!claim?.covenant_id || !liveHash || liveHash === claim.script_hash) return;
    eventRecord(claim.covenant_id).then((r) => setEvRedeem(r?.current_coin?.redeem_hex || '')).catch(() => {});
  }, [claim?.covenant_id, claim?.script_hash, liveHash]);
  const liveRedeem = useMemo(() => liveRedeemFor({ claim, liveHash, eventRedeem: evRedeem, apiRedeem: data?.latest_script_hex || '' }), [claim, liveHash, evRedeem, data?.latest_script_hex]);
  const evidence = useMemo(() => claimEvidence({route:hash, data, redeem:liveRedeem, ...stamp}),
    [hash, data, liveRedeem, stamp]);
  const live = useMemo(() => ({ address: liveAddress, hash: liveHash, redeemHex: liveRedeem }), [liveAddress, liveHash, liveRedeem]);
  const source = claim?.source;
  const spec = useMemo(() => { try { return source ? extractSpec(source) : null; } catch { return null; } }, [source]);
  const constants = useMemo(() => Object.fromEntries((spec?.constants || []).map(c => [c.name, String(c.value)])), [spec]);
  const model = useMemo(() => {
    if (!claim) return { readouts: [], actions: [], fields: [], state: {} };
    const fields = spec?.fields || [];
    const state = decodeState(liveRedeem || claim.redeem_hex, claim.source_compile?.state_span, fields);
    const ctor = {};
    (spec?.params || []).forEach((p, i) => { const v = ctorValue((claim.constructor_args || [])[i]); if (v !== undefined) ctor[p.name] = v; });
    const extra = (spec?.params || []).filter((p) => !fields.some((f) => f.name === p.name || f.name === p.name.replace(/^init_/, '')) && ctor[p.name] !== undefined);
    return { ...siteModel({ spec: spec ? { ...spec, fields: [...fields, ...extra] } : null, claim, state: { ...ctor, ...state } }), fields, state };
  }, [claim, spec, liveRedeem]);
  const keys = useMemo(() => new Set((claim?.named_keys || []).map((k) => k.xonly_hex)), [claim]);
  useEffect(() => {
    setPageTitleOverride([claim?.site?.name || spec?.contract || 'Claimed covenant']);
    return () => clearPageTitleOverride();
  }, [claim?.site?.name, spec?.contract]);
  // An unlisted claim never asks to be indexed: no search engine lists it (owner, 13:08 follow up).
  const unlisted = !!claim && !claim.site?.listed;
  useEffect(() => {
    if (!unlisted || typeof document === 'undefined') return undefined;
    const m = document.createElement('meta'); m.name = 'robots'; m.content = 'noindex, nofollow'; m.setAttribute('data-claim', '1');
    document.head.appendChild(m);
    return () => m.remove();
  }, [unlisted]);
  useEffect(() => { if (params.get('edit') === '1' && claim) setTimeout(() => document.getElementById('edit')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 200); }, [params, claim]);

  const accent = claim?.site?.accent || themeAccent(claim?.site?.theme || '');
  const theme = claim?.site?.theme || '';
  const top = (
    <>
      <SiteBackBar details={!error && data && claim ? <Details claim={claim} spec={spec} evidence={evidence} liveAddress={liveAddress} /> : <ClaimNotice error={error} retry={retry} sheet />} />
      {/* The header already holds the one Connect wallet button. */}
    </>
  );
  if (error || !data) {
    return (
      <div className="cs-site cx-site" data-theme={theme || undefined} style={{ '--cs-accent': accent }}>
        {top}
        <main className="cl-wrap"><ClaimNotice error={error} retry={retry} /></main>
      </div>
    );
  }
  const shown = model.actions.filter((a) => !a.hidden);
  const balance = evidence.amount ?? 'Unavailable';
  const count = evidence.rows ? String(evidence.rows.length) : 'Unavailable';
  const outputNotice = evidence.issue || (!evidence.rows?.length ? 'No unspent outputs were returned at this address.' : '');
  if (hasDesign(claim.site)) {
    // A site made in UI Studio: the same renderer Build previews with, filled with live chain data.
    const actionProps = { address, claim, fields: model.fields, state: model.state, coinValue: data.balance_sompi, wallet, live, constants, onSent: afterSend };
    return (
      <DesignedSite
        site={claim.site}
        evidence={evidence}
        design={claim.site.design}
        kicker={`${spec?.contract || 'Covenant'} on Kaspa`}
        top={top}
        chips={[{ label: 'Locked', value: balance }, { label: 'Coins', value: count }, { label: 'Proof', value: claim.proof === 'key' ? 'Key signature' : 'Source match' }]}
        statsNode={(
          <>
            {evidence.rows?.length && model.readouts.length ? <div className="cx-reads">{model.readouts.map((r) => <Readout key={r.name} r={r} keys={keys} />)}</div> : null}
            {outputNotice ? <p className="cs-error" role="status">{outputNotice}</p> : null}
          </>
        )}
        actions={spec ? model.actions : []}
        emptyActions={spec ? 'The claimer hid every action on this page.' : 'Its spend paths show here once the claimer adds the source that recompiles to this script.'}
        renderActionBody={(a, d) => <ActionBody a={a} d={d} {...actionProps} />}
        below={<div className="ds-edit-slot"><EditPanel claim={claim} model={model} address={address} signMessage={signMessage} onSaved={(c) => setData((d) => ({ ...d, claim: { ...d.claim, ...c } }))} /></div>}
      />
    );
  }
  return (
    <div className="cs-site cx-site" data-theme={theme || undefined} style={{ '--cs-accent': accent }}>
      {top}
      <header className="cx-hero"><div className="cl-wrap">
        <p className="cs-label">{spec?.contract || 'Covenant'} on Kaspa</p>
        <h1 className="cx-title">{claim.site?.name || spec?.contract || 'Claimed covenant'}</h1>
        {claim.site?.subtitle ? <p className="cx-sub">{claim.site.subtitle}</p> : null}
        {claim.site?.description ? <p className="cx-lede">{claim.site.description}</p> : null}
        <div className="cx-chips">
          <span className={evidence.rows?'cs-chip cs-chip-live':'cs-chip'}>{evidence.rows&&<span className="cs-live-dot" aria-hidden="true" />}<span className="cs-chip-label">Locked</span> <strong>{balance}</strong></span>
          <span className="cs-chip"><span className="cs-chip-label">Coins</span> <strong>{count}</strong></span>
          <span className="cs-chip"><span className="cs-chip-label">Proof</span> <strong>{claim.proof === 'key' ? 'Key signature' : 'Source match'}</strong></span>
        </div>
        {outputNotice ? <p className="cs-error" role="status">{outputNotice}</p> : null}
      </div></header>
      <main className="cl-wrap cx-body">
        <div className="cx-main">
          <section className="cs-panel" aria-label="Live readouts">
            <p className="cs-label">Balance</p>
            <div className="cx-reads">
              <div className="cx-read"><span className="cx-read-k">Balance</span><span className="cx-read-v">{balance}</span></div>
              <div className="cx-read"><span className="cx-read-k">Coins</span><span className="cx-read-v">{count}</span></div>
              {!!evidence.rows?.length && model.readouts.map((r) => <Readout key={r.name} r={r} keys={keys} />)}
            </div>
            {!spec ? <p className="cs-fine">The values in this script show here once its source is added. Claimed with a key from the script bytes only.</p> : null}
          </section>
          <section className="cs-panel" aria-label="Actions">
            <p className="cs-label">What this covenant can do</p>
            {spec ? (shown.length ? <div className="cx-acts">{shown.map((a) => <Action key={a.name} a={a} address={address} claim={claim} fields={model.fields} state={model.state} coinValue={data.balance_sompi} wallet={wallet} live={live} constants={constants} onSent={afterSend} />)}</div> : <p className="cs-empty">The claimer hid every action on this page.</p>)
              : <p className="cs-empty">Its spend paths show here once the claimer adds the source that recompiles to this script.{address === claim.claimer_address ? <> <Link to={`/claim?q=${encodeURIComponent(claim.address)}`} style={{ color: 'var(--cs-accent)' }}>Add the source</Link></> : null}</p>}
          </section>
        </div>
        <div className="cx-side">
          <EditPanel claim={claim} model={model} address={address} signMessage={signMessage} onSaved={(c) => setData((d) => ({ ...d, claim: { ...d.claim, ...c } }))} />
        </div>
      </main>
    </div>
  );
}
