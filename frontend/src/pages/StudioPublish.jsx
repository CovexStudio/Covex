// StudioPublish.jsx: Deploy to Covex, the one way an event gets on Covex.
// One straight flow: start from code compiled in Build (or a covenant claimed there),
// fund or name its coins, attach its UI and site (the creator's own files), add the details, test, then a
// single Deploy to Covex signature that binds the covenant, the UI and site and the details.
// Covex assigns the event's address from its id and places it on Explore by tier and locked KAS;
// nothing here chooses a path, a slot or a position. Pure tools: no starting code, no presets.
import { useCallback, useEffect, useState, useMemo, useRef } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useWallet } from '../components/WalletContext';
import { ChainId } from '../components/ChainId.jsx';
import { apiUrl } from '../lib/apiBase.js';
import { listProjects, getProject, deployEvent, uiManifest, recordDigest, cardCodeUrl, coverUrl, coverVideoUrl } from '../lib/platform/api.js';
import StudioCardDesigner, { cardForRecord } from './StudioCardDesigner.jsx';
import { cardProblem, draftCard } from '../lib/platform/cardStyle.js';
import { checkBundle, readFolder, readFiles, readZipReport } from '../lib/platform/bundle.js';
import { sha256Hex } from '../lib/platform/codec.js';
import { kas } from '../lib/platform/txSign.js';
import { kindToJson, kindFromJson, slugProblem } from '../lib/platform/kindJson.js';
import { companionProblem } from '../lib/platform/companions.js';
import { compileFacts, kasToSompi, buildRecord, parseSteps, importContract, importRoot, eventToFlow, plainVaultName, argHex } from '../lib/platform/workbench.js';
import { eventPath } from '../lib/platform/creatorEvents.js';
import { feedsToAttesters, attestersToFeeds, feedsProblem } from '../lib/platform/oracleFeed.js';
import StudioOracleFeeds from './StudioOracleFeeds.jsx';
import { readBuildForDeploy, readDeployDraft, startBuildEdit, clearBuildEdit } from '../lib/claim/publishHandoff.js';
import { writeSandboxDraft } from '../lib/editorDraft';
import { getClaim } from '../lib/claim/claimApi.js';
import { xonlyOfAddress } from '../lib/claim/claimModel.js';
import { renderCover, renderCoverSvg, sampleCoverValues, svgCoverProblem, svgViewBox, loadSvgCover, isSvgCover, SVG_COVER_TYPE } from '../lib/platform/movingCover.js';
import VectorCover from '../lib/platform/VectorCover.jsx';
import { readMine, factsBody } from '../lib/platform/myCovenants.js';
import { explorerTxUrl } from '../lib/explorer.js';
import '../sites/projectSite.css';
import './studioPublish.css';
import ConnectedAccount from '../components/ConnectedAccount.jsx';
import { runOverlapCheck } from '../lib/platform/overlapCheck.js';
import { checkCoverText } from '../lib/platform/coverTextCheck.js';
import { loadCardCode } from '../lib/platform/cardFrame.js';
import AddContract from './AddContract.jsx';
import { fundRootCoin, placeholderRoot } from '../lib/platform/fundRoot.js';

/** The steps of the one flow, in order. Claiming a covenant made elsewhere happens in Build.
 *  Oracle feeds, the card image and the other extras sit in the Optional area, not in this list. */
export function flowSteps() {
  return [
    { id: 'covenant', label: 'Covenant' },
    { id: 'coins', label: 'Coins' },
    { id: 'ui', label: 'Interface' },
    { id: 'details', label: 'About' },
    { id: 'deploy', label: 'Deploy' },
  ];
}

/** Card image rules, the same ones the server applies: PNG, JPEG, WebP or GIF, at most 600 KB,
 *  480 by 240 to 4096 pixels, wider than tall and at most 3 to 1. */
export const COVER_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
/* * Every card shows its cover at 16 by 10. */
export const COVER_SHAPE = Object.freeze({ width: 1600, height: 1000 });
/** '' when the image fills the card exactly, else what the card does with it. */
export function coverShapeHint({ width, height } = {}) {
  if (!(width > 0 && height > 0)) return '';
  const r = width / height;
  if (Math.abs(r - 1.6) / 1.6 <= 0.02) return '';
  return `This image is ${width} by ${height}. Cards are 16 by 10, so it shows whole with a soft fill ${r > 1.6 ? 'above and below' : 'at the sides'}. ${COVER_SHAPE.width} by ${COVER_SHAPE.height} fills the card exactly.`;
}
export const COVER_MAX = 600 * 1024;
export function coverProblem({ type, size, width, height }) {
  if (!COVER_TYPES.includes(type)) return 'The card image is a PNG, JPEG, WebP or GIF.';
  if (!size || size > COVER_MAX) return 'The card image is at most 600 KB.';
  if (!(width >= 480 && height >= 240)) return 'The card image is at least 480 by 240 pixels.';
  if (width > 4096 || height > 4096) return 'The card image is at most 4096 pixels on each side.';
  if (width <= height) return 'The card image is wider than it is tall.';
  if (width > height * 3) return 'The card image is at most three times as wide as it is tall.';
  return '';
}

/** A short internal name for the event's instances. Never a URL. */
export function autoSlug(title, seed = Math.random().toString(16).slice(2, 8)) {
  const base = String(title || 'event').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'event';
  return `${base}-${String(seed).replace(/[^a-z0-9]/g, '').slice(0, 6) || '0'}`.slice(0, 40);
}

/* * The card image in the card's own 16 by 10 frame, with the safe area marked. */
function CoverFrame({ src, svgText = '' }) {
  return (
    <span className="sp-cover-frame" data-cover-guide="1">
      {svgText ? null : <img className="sp-cover-fill" src={src} alt="" aria-hidden="true" />}
      {svgText ? <VectorCover svg={svgText} className="sp-cover-vec" /> : <img className="sp-cover-prev" src={src} alt="Card image preview" />}
      <span className="sp-cover-safe" aria-hidden="true" />
    </span>
  );
}

const openWallet = () => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); };
const FORMATS = ['kas', 'int', 'daa', 'duration_daa', 'hex', 'text', 'enum'];
const blankContract = () => ({ name: '', source: '', values: {}, json: '', useJson: false, facts: null, error: '' });

async function openCoin(cid) {
  const r = await fetch(apiUrl(`/covenant-coin/${cid}`), { headers: { accept: 'application/json' } });
  const b = await r.json().catch(() => null);
  return b?.current_coin || null;
}

/** What to bring in: Build's handoff in this tab, or an older claimed site by its hash. */
async function importSource(params, wsKey = '') {
  if (wsKey) {
    const m = readMine(wsKey);
    if (!m) throw new Error('This covenant is not saved in this browser. Open it from My covenants, or claim it in Build.');
    return { source: m.source, constructor_args: m.constructor_args, contract: m.contract, artifact: m.artifact, covenant_id: m.covenant_id, fallback: m.txid ? { tx_id: m.txid, index: m.index || 0, redeem_hex: m.artifact?.script_hex || '' } : null };
  }
  if (params.get('from') === 'build') {
    if (params.get('update')) return null; // an edit from Build goes back into the stored event
    const h = readBuildForDeploy();
    if (!h) throw new Error('Nothing from Build in this tab. Open Build, compile the covenant, then Continue to deploy.');
    return { source: h.source, constructor_args: h.constructor_args, contract: h.contract, artifact: h.artifact || null, covenant_id: h.covenant_id, fallback: h.coin?.tx_id ? { tx_id: h.coin.tx_id, index: h.coin.index || 0, redeem_hex: h.coin.redeem_hex || h.redeem_hex } : h.genesis_tx_id ? { tx_id: h.genesis_tx_id, index: 0, redeem_hex: h.redeem_hex } : null };
  }
  const hash = String(params.get('claim') || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const b = await getClaim(hash);
  const c = b?.claim;
  if (!c) throw new Error('No claim has that hash.');
  return { source: c.source, constructor_args: c.constructor_args, contract: c.source_compile?.contract, covenant_id: b.covenant_id || c.covenant_id, name: c.site?.title, fallback: c.latest_coin ? { ...c.latest_coin, redeem_hex: b.latest_script_hex || c.redeem_hex, unspent: Array.isArray(b.coins) && b.coins.length ? true : undefined } : null };
}

async function postCompile(source, args) {
  const r = await fetch(apiUrl('/compile'), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ source, constructor_args: args }) });
  return r.json().catch(() => ({ success: false, error: `The compiler answered ${r.status}.` }));
}

/** The Instances settings as JSON, the same form the signed record stores. */
function KindJson({ kind, onApply }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  return (
    <details className="sp-help" data-testid="sp-kind-json">
      <summary>Write the instances as JSON</summary>
      <div className="sp-help-body">
        <textarea className="sp-input sp-json" rows={10} value={text} onChange={(e) => { setText(e.target.value); setErr(''); }} spellCheck={false} placeholder="slug, title, instance, action, fields, phases" aria-label="Instances as JSON" />
        <div className="sp-row sp-wrap-row">
          <button type="button" className="cs-btn cs-btn-sm" onClick={() => { try { onApply(kindFromJson(text)); setErr('Applied.'); } catch (e) { setErr(e.message); } }}>Apply</button>
          <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => { setText(kindToJson(kind)); setErr(''); }}>Show current values</button>
          <label className="cs-btn cs-btn-ghost cs-btn-sm">Load a JSON file<input type="file" accept=".json,application/json" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setText(await f.text()); }} /></label>
        </div>
        {err ? <p className="sp-hint" role="status">{err}</p> : null}
      </div>
    </details>
  );
}

/** A short, closed note. The long rules live here, out of the way. */
function Help({ children }) {
  return <details className="sp-help"><summary>Details</summary><div className="sp-help-body">{children}</div></details>;
}

function Step({ id, title, hint, help, children }) {
  return (
    <section className="sp-step" id={`sp-${id}`} aria-labelledby={`sp-step-${id}`} data-step={id}>
      <h2 id={`sp-step-${id}`} className="sp-step-title" data-title-plain>{title}</h2>
      {hint ? <p className="sp-hint">{hint}</p> : null}
      {help ? <Help>{help}</Help> : null}
      {children}
    </section>
  );
}

/** One optional part, closed until you want it (or until it has something to show). */
function Fold({ id, title, status, forceOpen, children }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (forceOpen) setOpen(true); }, [forceOpen]);
  return (
    <details className="sp-fold" id={id} data-fold={id} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary><span className="sp-fold-title">{title}</span><span className="sp-fold-status">{status}</span></summary>
      <div className="sp-fold-body">{children}</div>
    </details>
  );
}

function Stepper({ items }) {
  return (
    <ol className="sp-stepper" aria-label="Progress">
      {items.map((s) => (
        <li key={s.id} className={`sp-st is-${s.state}`}>
          <a href={`#sp-${s.id}`} aria-current={s.state === 'now' ? 'step' : undefined}>
            <span className="sp-st-label">{s.label}</span>
            {s.state === 'done' ? <span className="sp-sr">, done</span> : null}
          </a>
        </li>
      ))}
    </ol>
  );
}

/** A contract compiled in Build, shown read only in Deploy. */
function CompiledCard({ c, mains = [], onEdit, onRemove, onRole }) {
  const others = mains.filter((m) => m !== c.name);
  return (
    <div className="sp-card" data-contract={c.name}>
      <div className="sp-row">
        <span className="ps-item-name sp-grow">{c.name || 'Contract'}</span>
        <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={onEdit}>Edit in Build</button>
        <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={onRemove}>Remove</button>
      </div>
      <p className="ps-fine">{c.source.split('\n').length} lines of SilverScript, {(c.ctorArgs || []).length} constructor values.</p>
      {onRole && (others.length || c.companionOf) ? (
        <label className="sp-field"><span>Its coins</span>
          <select className="sp-input" data-testid="sp-companion-of" value={c.companionOf || ''} onChange={(e) => onRole(e.target.value)}>
            <option value="">Coins of its own, listed and joinable when you say so</option>
            {others.map((m) => <option key={m} value={m}>Made by {m}, never listed on their own (companion)</option>)}
          </select>
        </label>
      ) : null}
      {c.companionOf ? <p className="ps-fine">A companion of {c.companionOf}. Covex shows its code in the details and hands it to your interface, but never lists, follows or steps its coins.</p> : null}
      {c.error ? <span className="sp-err" role="alert">{c.error}</span> : null}
      {c.facts ? (
        <div className="sp-facts">
          <div className="sp-fact"><span>Size</span><b>{c.facts.size} bytes</b></div>
          <div className="sp-fact"><span>Entries</span><b>{c.facts.entries.join(', ') || 'None'}</b></div>
          <div className="sp-fact"><span>State</span><b>{c.facts.fields.map((f) => f.name).join(', ') || 'None'}</b></div>
          <ChainId value={c.facts.address} kind="address" label="Address" />
        </div>
      ) : c.error ? null : <p className="ps-fine">Compiling</p>}
    </div>
  );
}

/** The overlap warning under "Run the checks": plain lines, page and width, never a block. */
function OverlapWarning({ overlap }) {
  if (overlap.state === 'running') return <p className="ps-fine" role="status" data-overlap="running">Looking for overlapping or cut-off parts at seven screen widths.</p>;
  if (overlap.state === 'failed') return <p className="ps-fine" role="status" data-overlap="failed">The overlap check could not run. You can still deploy.</p>;
  const lines = overlap.lines || [];
  return (
    <div className="sp-warn" role="status" data-overlap={lines.length ? 'found' : 'clear'}>
      {lines.length ? (
        <>
          <p className="sp-warn-head">{lines.length === 1 ? '1 thing to look at before you deploy.' : `${lines.length} things to look at before you deploy.`} This is a warning. You can still deploy.</p>
          <ul className="sp-warn-list">{lines.map((l) => <li key={l}>{l}</li>)}</ul>
        </>
      ) : <p className="sp-warn-head">No overlapping, sideways overflow or cut-off text found at 320, 375, 390, 430, 440, 768 and 1280 px wide{overlap.pages?.length ? ` (${overlap.pages.length === 1 ? overlap.pages[0] : `${overlap.pages.length} pages`})` : ''}.</p>}
      {(overlap.notes || []).map((n) => <p key={n} className="ps-fine">{n}</p>)}
    </div>
  );
}

export default function StudioPublish() {
  const wallet = useWallet();
  const me = wallet.address || '';
  const meX = xonlyOfAddress(me);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { cid: wsParam = '' } = useParams();
  const wsKey = /^[0-9a-f]{64}$/.test(String(wsParam).toLowerCase()) ? String(wsParam).toLowerCase() : '';
  const workspace = !!wsKey;
  const [projectId, setProjectId] = useState('');
  const [contracts, setContracts] = useState([blankContract()]);
  const [roots, setRoots] = useState([]);
  const [planned, setPlanned] = useState([]);
  const [rootForm, setRootForm] = useState({ contract: '', kas: '', manual: false, txid: '', index: '0', covenant_id: '' });
  const [kind, setKind] = useState({ enabled: false, slug: '', title: '', instance: '', action: '', fields: [], phaseField: '', open: '', live: '', done: '' });
  const [meta, setMeta] = useState({ name: '', summary: '', feeVault: '', steps: '', attesters: [] });
  const [feeds, setFeeds] = useState([]);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [review, setReview] = useState(null);
  const [mine, setMine] = useState([]);
  const [site, setSite] = useState({ files: null, entry: 'index.html', problems: [], progress: '' });
  const [cover, setCover] = useState(null);
  // /t61u: the creator's card design (null: Covex draws the card) and custom card code.
  const [card, setCard] = useState(null);
  const [cardCode, setCardCode] = useState(null);
  // An update keeps what the event already has until the creator picks new files.
  const [kept, setKept] = useState(null);
  const [checks, setChecks] = useState(null);
  const [deployed, setDeployed] = useState(null);

  const refreshMine = useCallback(() => {
    if (!me) { setMine([]); return; }
    listProjects({ owner: me }).then(setMine).catch(() => setMine([]));
  }, [me]);
  useEffect(() => { refreshMine(); }, [refreshMine]);

  const compiled = contracts.filter((c) => c.facts && c.name);
  const names = compiled.map((c) => c.name);
  const followed = compiled.filter((c) => !c.companionOf).map((c) => c.name);
  const mains = contracts.filter((c) => c.name && !c.companionOf).map((c) => c.name);
  const companionIssue = companionProblem(contracts.filter((c) => c.name));
  const allCompiled = contracts.length > 0 && contracts.every((c) => c.facts && c.name);
  // contracts that can be a plain script fee vault: main contracts with no
  // covenant root and no coin planned at deploy.
  const plainVaults = compiled.filter((c) => !c.companionOf && !roots.some((r) => r.contract === c.name && r.covenant_id) && !planned.some((p) => p.contract === c.name));
  const plainVault = compiled.find((c) => c.name === plainVaultName(meta.feeVault)) || null;
  const plainVaultHash = String(plainVault?.facts?.spk || '').toLowerCase().slice(4, 68);
  const plainVaultPinnedBy = plainVault && plainVaultHash ? compiled.filter((c) => c !== plainVault && (c.ctorArgs || []).some((a) => argHex(a) === plainVaultHash)).map((c) => c.name) : [];

  /** Bring a covenant in (from Build, compiled or claimed there) as the first contract and its open coin as a root. */
  const bringIn = useCallback(async (src, live = () => true) => {
    const row = importContract(src);
    const facts = src.artifact?.script_hex ? compileFacts(factsBody(src.artifact)) : compileFacts(await postCompile(row.source, JSON.parse(row.json)));
    const name = (/^[A-Za-z0-9_]{1,48}$/.test(String(facts.contract || '')) ? facts.contract : '') || row.name;
    if (!live()) return '';
    setContracts([{ ...row, name, facts, ctorArgs: JSON.parse(row.json) }]);
    setRootForm((f) => ({ ...f, contract: name }));
    if (src.name) setMeta((m) => ({ ...m, name: m.name || String(src.name).slice(0, 80) }));
    let note = 'The source and constructor values are in. ';
    if (!src.covenant_id && !src.fallback) {
      if (typeof document !== 'undefined') setTimeout(() => document.getElementById('sp-coins')?.scrollIntoView({ block: 'start' }), 60);
      return 'Your compiled contract is in from Build. Fund its first coin below.';
    }
    try {
      const coin = src.covenant_id ? (await openCoin(src.covenant_id)) || src.fallback : src.fallback;
      setRoots([importRoot(facts, name, coin, src.covenant_id)]);
      note += src.covenant_id ? 'Its open coin is the first coin of the event.' : 'Its coin (a plain script, no covenant id) is the first coin of the event.';
    } catch (e) {
      note += String(e.message || e);
    }
    return note;
  }, []);

  /** One more contract in the event from its source and values. Its coin is optional. */
  const addContract = async ({ source, args, cid, companionOf }) => {
    const facts = compileFacts(await postCompile(source, args));
    const name = /^[A-Za-z0-9_]{1,48}$/.test(String(facts.contract || '')) ? facts.contract : '';
    if (!name) throw new Error('That contract has no usable name.');
    if (contracts.some((c) => c.name === name)) throw new Error(`${name} is already in this event.`);
    let root = null;
    if (companionOf && !contracts.some((c) => c.name === companionOf && !c.companionOf)) throw new Error(`${companionOf} is not a main contract of this event.`);
    if (cid && !companionOf) {
      const coin = await openCoin(cid);
      if (!coin) throw new Error('No open coin has that covenant id.');
      root = importRoot(facts, name, coin, cid);
    }
    setContracts((cs) => [...cs.filter((c) => c.source.trim() || c.facts), { name, source, values: {}, json: JSON.stringify(args), useJson: true, facts, ctorArgs: args, error: '', ...(companionOf ? { companionOf } : {}) }]);
    if (root) setRoots((rs) => [...rs, root]);
    setMsg(companionOf ? `${name} is in the event as a companion of ${companionOf}.` : `${name} is in the event${root ? ' with its coin' : ''}.`);
  };

  const [imported, setImported] = useState('');
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const src = await importSource(params, wsKey);
        if (!src || !live) return;
        const note = await bringIn(src, () => live);
        if (live) setImported(note);
      } catch (e) {
        if (live) setErr(String(e.message || e).slice(0, 400));
      }
    })();
    return () => { live = false; };
  }, [params, bringIn, wsKey]);

  /** Update an event you deployed. The owner list leaves sources out, so read the full stored
   *  event first, load every contract, coin and detail, then compile the loaded sources. */
  const loadEvent = async (p) => {
    setErr(''); setMsg(''); setChecks(null); setDeployed(null);
    try {
      setBusy('load');
      const full = await getProject(p.id);
      const flow = eventToFlow(full);
      const draft = params.get('from') === 'build' ? readDeployDraft() : null;
      let edited = '';
      if (draft?.edit?.eventId === flow.id && flow.contracts[draft.edit.index]) {
        const c = flow.contracts[draft.edit.index];
        const args = Array.isArray(draft.constructor_args) && draft.constructor_args.length ? draft.constructor_args : c.ctorArgs;
        flow.contracts[draft.edit.index] = { ...c, source: draft.source, ctorArgs: args, json: JSON.stringify(args, null, 2) };
        edited = ` ${c.name} has the source you edited in Build.`;
        clearBuildEdit();
      }
      setContracts(flow.contracts);
      setRoots(flow.roots);
      setMeta(flow.meta);
      setFeeds(attestersToFeeds(flow.meta.attesters));
      setKind(flow.kind || { enabled: false, slug: '', title: '', instance: '', action: '', fields: [], phaseField: '', open: '', live: '', done: '' });
      setRootForm((f) => ({ ...f, contract: flow.roots[0]?.contract || flow.contracts[0]?.name || '' }));
      setProjectId(flow.id);
      setKept({ ui: full.record?.ui?.files ? { entry: full.record.ui.entry || 'index.html', files: full.record.ui.files } : null, cover: full.record?.cover?.sha256 && full.cover?.review === 'passed' ? { sha256: full.record.cover.sha256, type: full.record.cover.type, size: full.record.cover.size } : null, coverSrc: coverUrl(full), video: full.record?.card?.video || '', videoSrc: coverVideoUrl(full), cardCode: full.record?.card?.code && full.card_code?.review === 'passed' ? { sha256: full.record.card.code.sha256, size: full.record.card.code.size, url: cardCodeUrl(full) } : null });
      setCover(null);
      setCard(full.record?.card ? draftCard(full.record) : null);
      setCardCode(null);
      setImported(`Updating ${flow.meta.name || 'your event'}. Its contracts, coins and details are loaded. Its interface and card image stay as they are unless you pick new ones. Test, then deploy again under the same event id.${edited}`);
      const compiledRows = await Promise.all(flow.contracts.map(async (c) => {
        try { return { ...c, facts: compileFacts(await postCompile(c.source, c.ctorArgs)) }; } catch (e) { return { ...c, error: String(e.message || e).slice(0, 400) }; }
      }));
      setContracts(compiledRows);
      if (typeof document !== 'undefined') document.getElementById('sp-ui')?.scrollIntoView({ block: 'start' });
    } catch (e) {
      setErr(String(e.message || e).slice(0, 400));
    } finally { setBusy(''); }
  };

  // ?update=<event id> opens the flow on that event (the Update button does the same). Reading is
  // public; deploying still needs the owner's signature.
  const updateParam = String(params.get('update') || '').toLowerCase();
  useEffect(() => {
    if (/^[0-9a-f]{64}$/.test(updateParam)) loadEvent({ id: updateParam });
  }, [updateParam]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Build is the one editor: send this contract there with its source, and say where it goes back. */
  const editInBuild = (i) => {
    const c = contracts[i];
    if (!c) return;
    writeSandboxDraft({ source: c.source });
    if (projectId) startBuildEdit({ eventId: projectId, index: i, contract: c.name }); else clearBuildEdit();
    navigate('/sandbox');
  };

  const ask = (summary) => new Promise((resolve) => setReview({ summary, project: meta.name || 'Your event', resolve }));

  const fundRoot = async () => {
    setErr(''); setMsg('');
    if (!me || !meX) { openWallet(); setErr('Connect your wallet first.'); return; }
    const idx = contracts.findIndex((c) => c.name === rootForm.contract);
    const c = contracts[idx];
    if (!c?.facts) { setErr('Pick a compiled contract.'); return; }
    try {
      setBusy('root');
      const root = await fundRootCoin({ facts: c.facts, contract: c.name, contractIndex: idx, sompi: kasToSompi(rootForm.kas), me, meX, wallet, ask, project: meta.name || c.name });
      setRoots((rs) => [...rs, root]);
      setMsg(`Coin funded. Transaction ${root.txid.slice(0, 12)}…`);
    } catch (e) {
      setErr(String(e.message || e).slice(0, 400));
    } finally { setBusy(''); }
  };

  // buildform G6: a coin can wait until Deploy to Covex. The site, card, steps and checks are all
  // done first; the deploy funds these coins from the wallet and then signs the publish.
  const planRoot = () => {
    setErr('');
    const c = contracts.find((x) => x.name === rootForm.contract);
    if (!c?.facts) { setErr('Pick a compiled contract.'); return; }
    try { if (kasToSompi(rootForm.kas) < 20000000n) throw new Error('A root coin holds at least 0.2 KAS.'); } catch (e) { setErr(String(e.message || e)); return; }
    setPlanned((ps) => [...ps.filter((p) => p.contract !== c.name), { contract: c.name, kas: String(rootForm.kas) }]);
    setChecks(null);
    setMsg(`${c.name} gets its first coin of ${rootForm.kas} KAS when you deploy.`);
  };

  const addManualRoot = () => {
    const cid = rootForm.covenant_id.trim();
    const ok = /^[0-9a-f]{64}$/.test(rootForm.txid.trim()) && (cid === '' || /^[0-9a-f]{64}$/.test(cid)) && /^[0-9]{1,5}$/.test(rootForm.index);
    if (!ok || !names.includes(rootForm.contract)) { setErr('A coin needs a compiled contract, a transaction id, an output index and, for a covenant coin, its covenant id.'); return; }
    setRoots((rs) => [...rs, { contract: rootForm.contract, txid: rootForm.txid.trim(), index: Number(rootForm.index), covenant_id: cid }]);
    setErr('');
  };

  const pickSite = async (fileList, how = 'folder') => {
    let files;
    let unpack = [];
    try {
      const list = Array.from(fileList || []);
      if (!list.length) return;
      if (how === 'zip') { const r = await readZipReport(list[0]); files = r.files; unpack = r.problems; } else files = how === 'files' ? await readFiles(list) : await readFolder(list);
    } catch (e) {
      setSite({ files: null, entry: 'index.html', problems: [String(e.message || e).slice(0, 300)], progress: '' });
      return;
    }
    const entry = files['index.html'] ? 'index.html' : (Object.keys(files).find((p) => p.endsWith('.html')) || 'index.html');
    // buildform G14: every problem at once, from unpacking and from the bundle rules.
    const all = [...unpack, ...checkBundle(files, entry)];
    setSite({ files, entry, problems: [...new Set(all)], progress: '' });
    setChecks(null);
  };

  const pickCover = async (file) => {
    setChecks(null);
    if (!file) { setCover(null); return; }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (file.type === SVG_COVER_TYPE || /\.svg$/i.test(file.name || '')) {
        const text = new TextDecoder().decode(bytes);
        const vb = svgViewBox(text);
        const problem = svgCoverProblem(text, bytes.length);
        const sample = { pot: '12.5 KAS', open: '2', live: '1', done: '7', coins: '3' };
        setCover({ type: SVG_COVER_TYPE, size: bytes.length, width: vb?.width || 0, height: vb?.height || 0, bytes, sha256: problem ? '' : sha256Hex(bytes), problem, preview: problem ? '' : renderCover(text, { ...sampleCoverValues(text), ...sample }), svgText: problem ? '' : renderCoverSvg(text, sample), moving: true });
        return;
      }
      let width = 0; let height = 0;
      try { const bmp = await createImageBitmap(file); width = bmp.width; height = bmp.height; bmp.close?.(); } catch { /* unreadable */ }
      const facts = { type: file.type, size: bytes.length, width, height };
      const problem = coverProblem(facts);
      setCover({ ...facts, bytes, sha256: problem ? '' : sha256Hex(bytes), problem, preview: problem ? '' : URL.createObjectURL(file) });
    } catch (e) {
      setCover({ problem: String(e.message || e).slice(0, 200) });
    }
  };

  const setK = (patch) => setKind((k) => ({ ...k, ...patch }));
  const instFields = (contracts.find((c) => c.name === kind.instance)?.facts?.fields || []).map((f) => f.name);

  const record = (extraRoots = []) => {
    const steps = parseSteps(meta.steps, compiled);
    const k = kind.enabled ? { ...kind, slug: kind.slug || autoSlug(kind.title || meta.name) } : kind;
    if (kind.enabled && !kind.slug) setKind(k);
    return buildRecord({ ...meta, attesters: feedsToAttesters(feeds), steps, contracts: compiled.map((c) => ({ name: c.name, source: c.source, ctorArgs: c.ctorArgs, companionOf: c.companionOf || '' })), roots: [...roots, ...extraRoots], kind: k, ui: site.files ? uiManifest(site.entry, site.files) : (kept?.ui || null), cover: cover && !cover.problem && cover.sha256 ? cover : (cover?.removed ? null : (kept?.cover || null)), card: cardForRecord(card, cardCode && !cardCode.problem && cardCode.sha256 ? cardCode : (cardCode ? null : kept?.cardCode || null)) });
  };

  const uiReady = site.files ? site.problems.length === 0 : !!kept?.ui;
  const coverOk = !cover || !cover.problem;
  const cardCodeNow = cardCode ? (cardCode.problem ? null : cardCode) : (kept?.cardCode || null);
  const cardOk = !card || (!cardProblem(cardForRecord(card, cardCodeNow || { sha256: '0'.repeat(64), size: 1 })) && (card.mode !== 'code' || !!cardCodeNow));
  const localChecks = [
    { ok: allCompiled, text: 'Every contract compiles on the pinned compiler.', short: 'a contract that compiles' },
    { ok: roots.length > 0 || planned.length > 0, text: planned.length && !roots.length ? 'The event gets its first coin when you deploy.' : 'The event has at least one coin.', short: 'a coin, now or when you deploy' },
    { ok: !companionIssue, text: companionIssue || 'Every companion contract belongs to a main contract, or there are none.', short: 'companions that belong to a main contract' },
    { ok: uiReady, text: 'The interface files pass the checks.', short: 'event files that pass the checks' },
    { ok: !!meta.name.trim(), text: 'The event has a name.', short: 'an event name' },
    { ok: !feedsProblem(feeds), text: feedsProblem(feeds) || 'Oracle feeds are complete, or there are none.', short: 'complete oracle feeds' },
    { ok: coverOk, text: 'The card image fits the rules, or there is none.', short: 'a card image that fits the rules' },
    { ok: cardOk, text: 'The card design fits the rules, or Covex draws the card.', short: 'a card design that fits the rules' },
  ];
  const allReady = localChecks.every((c) => c.ok);
  const missing = localChecks.filter((c) => !c.ok).map((c) => c.short);
  const reason = deployed?.id ? '' : missing.length ? `Still needed: ${missing.join(', ')}.` : !checks?.ok ? 'Run the checks, then publish.' : '';

  const overlapRun = useRef(0);
  const checkOverlap = async (mine) => {
    let overlap;
    try {
      let cardHtml = '';
      if (card?.mode === 'code') cardHtml = cardCode && !cardCode.problem ? String(cardCode.text || '') : (kept?.cardCode?.url ? await loadCardCode(kept.cardCode.url) : '');
      const out = await runOverlapCheck({ files: site.files, entry: site.entry, cardHtml });
      // the words inside a moving SVG card image, measured in the card's real crop at the same widths.
      let coverSvg = '';
      if (card?.mode !== 'code') {
        if (cover && !cover.removed && !cover.problem && cover.bytes && isSvgCover(cover)) coverSvg = new TextDecoder().decode(cover.bytes);
        else if (!cover && kept?.cover && isSvgCover(kept.cover) && kept.coverSrc) coverSvg = await loadSvgCover(kept.coverSrc);
      }
      const coverSlice = card?.mode === 'style' && card.fit === 'cover';
      const coverOut = coverSvg ? await checkCoverText({ svgText: coverSvg, slice: coverSlice }) : { lines: [], notes: [] };
      overlap = { state: 'done', lines: [...out.lines, ...coverOut.lines], notes: [...out.notes, ...coverOut.notes], pages: coverSvg ? [...out.pages, 'card image'] : out.pages };
    } catch { overlap = { state: 'failed' }; }
    if (overlapRun.current === mine) setChecks((c) => (c && c.overlap ? { ...c, overlap } : c));
  };

  // buildform G14: every check that needs no key runs without a wallet and before any coin exists.
  // The shape check uses a stand-in for coins that are funded at deploy; it is never published.
  const runChecks = async () => {
    setErr(''); setMsg('');
    const failed = localChecks.filter((c) => !c.ok);
    const list = localChecks.map((c) => ({ ok: c.ok, text: c.ok ? c.text : `Still needed: ${c.short}.` }));
    try {
      setBusy('test');
      const mine = (overlapRun.current += 1);
      let shape = { ok: false, text: '' };
      if (allCompiled && meta.name.trim() && (roots.length || planned.length)) {
        const stand = roots.length ? [] : planned.map((p) => placeholderRoot(p.contract));
        const d = await recordDigest(record(stand));
        shape = { ok: !!d?.digest, text: d?.digest ? 'Covex read everything and accepts its shape.' : 'Covex did not accept it.' };
      } else {
        shape = { ok: false, text: 'Covex checks the whole shape once the contracts compile, the event has a name and a coin is set.' };
      }
      const ok = failed.length === 0 && shape.ok;
      const text = ok ? shape.text : failed.length ? `${failed.length} ${failed.length === 1 ? 'thing is' : 'things are'} still needed. Each check is listed here.` : shape.text;
      setChecks({ ok, text, list: failed.length ? list : null, overlap: { state: 'running' } });
      checkOverlap(mine);
    } catch (e) {
      setChecks({ ok: false, text: String(e.message || e).slice(0, 300), list });
    } finally { setBusy(''); }
  };

  const deploy = async () => {
    setErr(''); setMsg('');
    if (!me) { openWallet(); setErr('Connect your wallet first.'); return; }
    try {
      setBusy('deploy');
      // buildform G6: coins planned for deploy are funded first, then the publish is signed.
      let fresh = [];
      for (const p of planned) {
        const idx = contracts.findIndex((c) => c.name === p.contract);
        const c = contracts[idx];
        if (!c?.facts) throw new Error(`${p.contract} is not compiled.`);
        setMsg(`Funding the first coin of ${p.contract}.`);
        const root = await fundRootCoin({ facts: c.facts, contract: c.name, contractIndex: idx, sompi: kasToSompi(p.kas), me, meX, wallet, ask, project: meta.name || c.name });
        fresh = [...fresh, root];
        setRoots((rs) => [...rs, root]);
        setPlanned((ps) => ps.filter((x) => x.contract !== p.contract));
      }
      if (fresh.length) setMsg('Coins funded. Now sign the publish in your wallet.');
      const rec = record(fresh);
      const out = await deployEvent({ record: rec, projectId: projectId || null, address: me, signMessage: wallet.signMessage, uiFiles: site.files, cover: cover && !cover.problem && cover.bytes ? { type: cover.type, bytes: cover.bytes } : null, cardCode: card?.mode === 'code' && cardCode && !cardCode.problem && cardCode.bytes ? { bytes: cardCode.bytes } : null, onProgress: (a, b) => setSite((s) => ({ ...s, progress: `${Math.round((100 * a) / Math.max(1, b))} percent sent` })) });
      setDeployed(out);
      setProjectId(out?.id || projectId);
      const ui = out?.ui?.review;
      setMsg(ui === 'passed' ? 'Published. It is live on Covex and joins Explore by tier and locked KAS.' : ui === 'flagged' ? `Published, but the interface review flagged it: ${(out.ui.flags || []).join('; ')}. It stays off Explore until a publish with an interface that passes.` : 'Published. The interface is still arriving.');
      refreshMine();
    } catch (e) {
      setErr(String(e.message || e).slice(0, 400));
    } finally { setBusy(''); }
  };

  const flow = workspace ? flowSteps().filter((x) => x.id !== 'covenant' && x.id !== 'coins').map((x) => (x.id === 'deploy' ? { ...x, label: 'Deploy' } : x)) : flowSteps();
  const doneMap = { covenant: allCompiled, coins: roots.length > 0, ui: uiReady, details: !!meta.name.trim(), deploy: !!deployed?.id };
  const firstOpen = flow.findIndex((s) => !doneMap[s.id]);
  const stepItems = flow.map((s, i) => ({ ...s, state: doneMap[s.id] ? 'done' : i === firstOpen ? 'now' : 'next' }));
  const firstCid = roots[0]?.covenant_id || '';
  const hasCover = !!(cover && !cover.removed) || (!cover && !!kept?.cover);
  // a cover video is one of the site's own.mp4 or.webm files.
  const siteVideos = useMemo(() => Object.keys(site.files || kept?.ui?.files || {}).filter((x) => /\.(mp4|webm)$/i.test(x)).sort(), [site.files, kept]);
  const videoUrls = useRef(new Map());
  useEffect(() => () => { for (const u of videoUrls.current.values()) URL.revokeObjectURL(u); videoUrls.current.clear(); }, [site.files]);
  const videoSrcFor = useCallback((path) => {
    if (!path) return '';
    const b = site.files?.[path];
    if (b) {
      if (!videoUrls.current.has(path)) videoUrls.current.set(path, URL.createObjectURL(new Blob([b], { type: /\.webm$/i.test(path) ? 'video/webm' : 'video/mp4' })));
      return videoUrls.current.get(path);
    }
    if (!site.files && path === kept?.video && kept.videoSrc) return kept.videoSrc;
    return '';
  }, [site.files, kept, projectId]);
  const coverStatus = cover?.problem ? 'Needs a fix' : cover?.preview ? 'Added' : !cover && kept?.cover ? 'Kept' : 'None';

  return (
    <main className="sp-page" data-flow-mode={workspace ? 'workspace' : projectId ? 'update' : 'new'} data-event-id={projectId || undefined}>
      <div className="sp-wrap">
        <h1 className="sp-h1" data-title-plain>{workspace ? 'Studio' : projectId ? 'Update your event' : 'Put your event on Covex'}</h1>
        <p className="sp-lead">{workspace ? `Build the interface for ${contracts[0]?.name || 'this covenant'}. Deploy it to Covex when it is ready.` : projectId ? 'Change its interface and details, then publish again under the same id.' : 'Add its interface, card and details and run the checks. Its first coin can be funded when you deploy, in the same publish.'}</p>
        {projectId ? <p className="sp-hint">Updating event {projectId.slice(0, 12)}…{!workspace && firstCid ? <> <Link className="dk-link" to={`/studio/w/${firstCid}`} data-testid="sp-open-ide">Edit its interface in the Studio editor</Link></> : null}</p> : null}
        <Stepper items={stepItems} />
        {!me ? <div className="sp-connect"><span>{workspace ? 'Connect your wallet to publish.' : 'Connect your wallet to fund coins and sign.'}</span><button type="button" className="cs-btn cs-btn-sm" onClick={openWallet}>Connect wallet</button></div> : null}
        {imported && !workspace ? <p className="sp-note">{imported}</p> : null}

        {workspace ? (
          <section className="sp-card sp-ws-head" aria-label="Covenant" data-testid="studio-covenant">
            <div className="sp-row sp-wrap-row">
              <span className="ps-item-name sp-grow">{contracts[0]?.name || 'Covenant'}</span>
              <Link className="cs-btn cs-btn-ghost cs-btn-sm" to="/studio/my-covenants">My covenants</Link>
              <Link className="cs-btn cs-btn-sm" to={`/studio/w/${wsKey}`} data-testid="sp-open-ide">Open the Studio editor</Link>
            </div>
            <div className="sp-facts">
              {contracts[0]?.facts ? <ChainId value={contracts[0].facts.address} kind="address" label="Address" /> : null}
              {roots[0]?.covenant_id ? <ChainId value={roots[0].covenant_id} label="Covenant id" /> : null}
              {roots[0]?.txid ? <div className="sp-fact"><span>Coin</span><b><a className="dk-link" href={explorerTxUrl(roots[0].txid)} target="_blank" rel="noreferrer">{roots[0].txid.slice(0, 10)}…{roots[0].txid.slice(-6)} output {roots[0].index}</a></b></div> : null}
            </div>
          </section>
        ) : null}
        <div className="sp-flow">
          {workspace ? (
            <Step id="contracts" title="More contracts" hint="Add the other contracts of this event from their source and constructor values.">
              {contracts.filter((c) => c.source.trim()).map((c, i) => (
                <div key={c.name || i} className="sp-card" data-contract={c.name}>
                  <div className="sp-row"><span className="ps-item-name sp-grow">{c.name || 'Contract'}</span>
                    {i > 0 ? <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => { setContracts((cs) => cs.filter((x) => x !== c)); setRoots((rs) => rs.filter((r) => r.contract !== c.name)); }}>Remove</button> : null}
                  </div>
                  <p className="ps-fine">{c.facts ? `${c.facts.entries.length} entries, ${c.facts.size} bytes.` : 'Compiling'}</p>
                </div>
              ))}
              <AddContract onAdd={addContract} mains={mains} />
            </Step>
          ) : null}
          {workspace ? null : (<>
          <Step id="covenant" title="Covenant" hint="Compiled in Build. To change it, edit it there.">
            {contracts.filter((c) => c.source.trim()).map((c, i) => (
              <CompiledCard key={i} c={c} mains={mains} onEdit={() => editInBuild(i)} onRemove={() => setContracts((cs) => cs.filter((_, k) => k !== i))} onRole={(to) => { setContracts((cs) => cs.map((x, k) => (k === i ? { ...x, companionOf: to } : x))); if (to) setRoots((rs) => rs.filter((r) => r.contract !== c.name)); }} />
            ))}
            <AddContract onAdd={addContract} mains={mains} />
            <div className="sp-row">
              <Link className="cs-btn cs-btn-sm" to="/sandbox" onClick={() => clearBuildEdit()}>{contracts.some((c) => c.source.trim()) ? 'Write another in Build' : 'Write it in Build'}</Link>
            </div>
          </Step>

          <Step id="coins" title="Coins" hint="Fund a coin now, add one you funded already, or fund it when you deploy." help="An event needs at least one coin of your contracts. A plain script coin needs your claim first, from Build.">
            {(
            <div className="sp-card">
              <div className="sp-row sp-wrap-row">
                <label className="sp-field"><span>Contract</span>
                  <select className="sp-input" value={rootForm.contract} onChange={(e) => setRootForm({ ...rootForm, contract: e.target.value })}>
                    <option value="">Pick one</option>
                    {followed.map((x) => <option key={x} value={x}>{x}</option>)}
                  </select>
                </label>
                <label className="sp-check"><input type="checkbox" checked={rootForm.manual} onChange={(e) => setRootForm({ ...rootForm, manual: e.target.checked })} /> I funded it already</label>
              </div>
              {rootForm.manual ? (
                <>
                  <label className="sp-field"><span>Transaction id</span><input className="sp-input" value={rootForm.txid} onChange={(e) => setRootForm({ ...rootForm, txid: e.target.value.toLowerCase() })} spellCheck={false} /></label>
                  <label className="sp-field"><span>Output index</span><input className="sp-input" value={rootForm.index} onChange={(e) => setRootForm({ ...rootForm, index: e.target.value })} inputMode="numeric" /></label>
                  <label className="sp-field"><span>Covenant id, empty for a plain script</span><input className="sp-input" value={rootForm.covenant_id} onChange={(e) => setRootForm({ ...rootForm, covenant_id: e.target.value.toLowerCase() })} spellCheck={false} /></label>
                  <button type="button" className="cs-btn cs-btn-sm" onClick={addManualRoot}>Add coin</button>
                </>
              ) : (
                <div className="sp-row sp-wrap-row">
                  <label className="sp-field"><span>Amount in KAS</span><input className="sp-input" value={rootForm.kas} onChange={(e) => setRootForm({ ...rootForm, kas: e.target.value })} inputMode="decimal" placeholder="0.2 or more" /></label>
                  <button type="button" className="cs-btn cs-btn-sm" disabled={busy === 'root' || !rootForm.contract} onClick={fundRoot}>{busy === 'root' ? 'Waiting for the wallet' : 'Fund with your wallet'}</button>
                  <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" data-testid="sp-plan-root" disabled={!rootForm.contract || !rootForm.kas} onClick={planRoot}>Fund it when I deploy</button>
                </div>
              )}
            </div>
          )}
          {planned.length ? (
            <ul className="ps-list" data-testid="sp-planned">
              {planned.map((p) => (
                <li key={p.contract} className="ps-item">
                  <div className="sp-row"><span className="ps-item-name">{p.contract}</span><button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => { setPlanned((ps) => ps.filter((x) => x.contract !== p.contract)); setChecks(null); }}>Remove</button></div>
                  <p className="ps-fine">Its first coin of {p.kas} KAS is funded from your wallet when you deploy, just before the publish signature.</p>
                </li>
              ))}
            </ul>
          ) : null}
          {roots.length ? (
            <ul className="ps-list">
              {roots.map((r, k) => (
                <li key={`${r.txid}:${r.index}`} className="ps-item">
                  <div className="sp-row"><span className="ps-item-name">{r.contract}</span><button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setRoots((rs) => rs.filter((_, j) => j !== k))}>Remove</button></div>
                  {r.covenant_id ? <ChainId value={r.covenant_id} label="Covenant id" /> : <ChainId value={r.txid} kind="tx" label="Plain script coin" />}
                  {r.state_hex ? <p className="ps-fine">This coin holds a later state than the compiled one.</p> : null}
                </li>
              ))}
            </ul>
          ) : null}
          </Step>
          </>)}

          <Step id="ui" title="Interface" hint="Your index.html with its scripts, styles and images." help="It is the event's interactive part, shown in a sealed frame on the event page. It talks to Kaspa only through the Covex toolkit at /site-sdk/v1.js, and it goes up with the deploy under the same signature. Pick the whole folder, all its files at once, or one .zip of the folder. A zip is unpacked in your browser.">
            <div className="sp-card">
            <div className="sp-row sp-wrap-row sp-pick">
              <label className="sp-file">
                <span className="cs-btn cs-btn-ghost cs-btn-sm">Choose a folder</span>
                <input type="file" multiple webkitdirectory="" directory="" aria-label="Choose a folder" onChange={(e) => pickSite(e.target.files, 'folder')} />
              </label>
              <label className="sp-file">
                <span className="cs-btn cs-btn-ghost cs-btn-sm">Choose files</span>
                <input type="file" multiple aria-label="Choose files" onChange={(e) => pickSite(e.target.files, 'files')} />
              </label>
              <label className="sp-file">
                <span className="cs-btn cs-btn-ghost cs-btn-sm">Upload a .zip</span>
                <input type="file" accept=".zip,application/zip" aria-label="Upload a .zip" onChange={(e) => pickSite(e.target.files, 'zip')} />
              </label>
            </div>
            {site.files ? <p className="ps-fine">{Object.keys(site.files).length} files, entry {site.entry}.</p> : null}
            {!site.files && kept?.ui ? <p className="ps-fine" data-kept="site">Keeping the interface this event has now ({Object.keys(kept.ui.files).length} files, entry {kept.ui.entry}). Pick files only to change it.</p> : null}
            {site.problems.length ? <ul className="sp-problems">{site.problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
          </div>
          </Step>

          <Step id="details" title="About" hint="What the Explore card and the event page show.">
            <div className="sp-card">
            <label className="sp-field"><span>Event name</span><input className="sp-input" value={meta.name} onChange={(e) => setMeta({ ...meta, name: e.target.value })} maxLength={80} /></label>
            <label className="sp-field"><span>One line about it</span><input className="sp-input" value={meta.summary} onChange={(e) => setMeta({ ...meta, summary: e.target.value })} maxLength={280} /></label>
            </div>
          </Step>

          <section className="sp-step sp-optional" id="sp-optional" aria-labelledby="sp-step-optional" data-step="optional">
            <h2 id="sp-step-optional" className="sp-step-title">Optional</h2>
            <p className="sp-hint">Nothing here is required.</p>
            <div className="sp-folds">
              <Fold id="sp-cover" title="Card image" status={coverStatus} forceOpen={hasCover || !!cover?.problem}>
                <div className="sp-field">
                  <label className="sp-file"><span className="cs-btn cs-btn-ghost cs-btn-sm">Choose a card image</span><input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg,.gif" aria-label="Choose a card image" onChange={(e) => pickCover(e.target.files?.[0])} /></label>
              {!cover && kept?.cover ? <span className="sp-hint" data-kept="cover">Keeping the card image this event has now. <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setCover({ removed: true })}>Remove it</button></span> : null}
              {cover?.problem ? <span className="sp-err" role="alert">{cover.problem}</span> : null}
              {cover?.preview ? <div className="sp-cover-row"><CoverFrame src={cover.preview} svgText={cover.svgText || ''} /><button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setCover(null)}>Remove the card image</button></div> : null}
              {cover?.preview && coverShapeHint(cover) ? <span className="sp-hint" data-cover-shape="other">{coverShapeHint(cover)}</span> : null}
              {!cover && kept?.coverSrc ? <div className="sp-cover-row"><CoverFrame src={kept.coverSrc} /></div> : null}
              <span className="sp-hint">For a cover video, add an .mp4 or .webm file to the event files and pick it under the card design below. For a cover drawn in code, choose Custom code there.</span>
                  <Help><p>Cards show the cover at 16 by 10 on phones, tablets and desktops alike, so 1600 by 1000 fills it exactly; another shape shows whole with a soft fill. PNG, JPEG, WebP or GIF, at most 600 KB, at least 480 by 240 pixels, wider than tall and at most 3 to 1. An animated WebP or GIF moves on the card. Or a moving SVG of at most 256 KB, animated with CSS or SMIL, drawn only from its own shapes. Text in it can show the live numbers {'{{pot}}'}, {'{{open}}'}, {'{{live}}'}, {'{{done}}'} and {'{{coins}}'}. It holds still for people who ask for less motion. Shown on the Explore card after an automated check.</p></Help>
                </div>
              </Fold>
              <Fold id="sp-card-design" title="Card design" status={!card ? 'Covex default' : !cardOk ? 'Needs a fix' : card.mode === 'code' ? 'Custom code' : 'Simple'} forceOpen={!!card}>
                <StudioCardDesigner card={card} setCard={(c) => { setCard(c); setChecks(null); }} code={cardCode} setCode={(c) => { setCardCode(c); setChecks(null); }} keptCode={kept?.cardCode || null} siteVideos={siteVideos} videoSrcFor={videoSrcFor} siteFiles={site.files || null} name={meta.name} summary={meta.summary} eventId={projectId || ''} kindAction={kind.enabled ? kind.action : ''} coverSrc={cover?.removed ? '' : (cover?.preview || (!cover ? kept?.coverSrc : '') || '')} />
              </Fold>
              <Fold id="sp-oracles" title="Oracle feeds" status={feeds.length ? `${feeds.length} added` : 'None'} forceOpen={feeds.length > 0}>
                <p className="sp-hint">Signed data your contracts and your interface read.</p>
                <Help><p>You choose the source, what is attested, the signer keys, how many must agree and how often it updates. Covex trusts no signer for you.</p></Help>
                <StudioOracleFeeds feeds={feeds} setFeeds={setFeeds} />
              </Fold>
              <Fold id="sp-steps" title="Steps anyone can run" status={meta.steps.trim() ? 'Set' : 'None'} forceOpen={!!meta.steps.trim()}>
                <p className="sp-hint">Let any visitor run a step from the event page.</p>
                <Help><p>A JSON list of rules, each with contract, entry, args, when (left, op, right), outputs (to, value, state), budget and fee. For entries that need no signature. When every condition holds, any visitor can run the step from the event page and the network fee comes out of the coin. Your contract still decides if the step is valid.</p></Help>
                <div className="sp-card">
            <label className="sp-field"><span>Rules, as a JSON list</span>
              <textarea className="sp-code" rows={5} value={meta.steps} onChange={(e) => setMeta({ ...meta, steps: e.target.value })} spellCheck={false} aria-label="Steps anyone can run, as a JSON list" />
                  </label>
                </div>
              </Fold>
              <Fold id="sp-kind" title="Instances people can join" status={kind.enabled ? 'On' : 'Off'} forceOpen={kind.enabled}>
                <div className="sp-card">
            <label className="sp-check"><input type="checkbox" checked={kind.enabled} onChange={(e) => setK({ enabled: e.target.checked })} /> Show its open coins as instances people can join</label>
            {kind.enabled ? (
              <>
                <div className="sp-row sp-wrap-row">
                  <label className="sp-field"><span>Instance title</span><input className="sp-input" value={kind.title} onChange={(e) => setK({ title: e.target.value })} maxLength={60} /></label>
                  <label className="sp-field"><span>Instances are coins of</span>
                    <select className="sp-input" value={kind.instance} onChange={(e) => setK({ instance: e.target.value })}>
                      <option value="">Pick one</option>
                      {followed.map((x) => <option key={x} value={x}>{x}</option>)}
                    </select>
                  </label>
                  <label className="sp-field"><span>Button label</span><input className="sp-input" value={kind.action} onChange={(e) => setK({ action: e.target.value })} maxLength={40} placeholder="What people do" /></label>
                  <label className="sp-field"><span>Slug</span><input className="sp-input" data-testid="sp-kind-slug" value={kind.slug} onChange={(e) => setK({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40) })} maxLength={40} placeholder="Made from the title if empty" spellCheck={false} autoComplete="off" />{slugProblem(kind.slug) ? <span className="sp-hint" role="alert">{slugProblem(kind.slug)}</span> : null}</label>
                </div>
                <KindJson kind={kind} onApply={(k) => setKind(k)} />
                <span className="sp-label">Values shown for each instance</span>
                {kind.fields.map((f, k) => (
                  <div key={k} className="sp-row sp-wrap-row sp-fieldrow">
                    <input className="sp-input" aria-label="Field key" value={f.key} onChange={(e) => setK({ fields: kind.fields.map((x, j) => (j === k ? { ...x, key: e.target.value.replace(/[^A-Za-z0-9_]/g, '') } : x)) })} placeholder="key" />
                    <input className="sp-input" aria-label="Field label" value={f.label} onChange={(e) => setK({ fields: kind.fields.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })} placeholder="Label" />
                    <select className="sp-input" aria-label="Field source" value={f.from} onChange={(e) => setK({ fields: kind.fields.map((x, j) => (j === k ? { ...x, from: e.target.value } : x)) })}>
                      <option value="value">Coin value</option>
                      <option value="age_daa">Coin age</option>
                      {instFields.map((x) => <option key={x} value={`state:${x}`}>State {x}</option>)}
                    </select>
                    <select className="sp-input" aria-label="Field format" value={f.format} onChange={(e) => setK({ fields: kind.fields.map((x, j) => (j === k ? { ...x, format: e.target.value } : x)) })}>
                      {FORMATS.map((x) => <option key={x} value={x}>{x}</option>)}
                    </select>
                    {f.format === 'enum' ? <input className="sp-input" aria-label="Enum labels" value={f.enumText || ''} onChange={(e) => setK({ fields: kind.fields.map((x, j) => (j === k ? { ...x, enumText: e.target.value } : x)) })} placeholder="0: Waiting, 1: Running" /> : null}
                    <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setK({ fields: kind.fields.filter((_, j) => j !== k) })}>Remove</button>
                  </div>
                ))}
                <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setK({ fields: [...kind.fields, { key: '', label: '', from: 'value', format: 'kas' }] })}>Add a value</button>
                <div className="sp-row sp-wrap-row">
                  <label className="sp-field"><span>State comes from</span>
                    <select className="sp-input" value={kind.phaseField} onChange={(e) => setK({ phaseField: e.target.value })}>
                      <option value="">No states</option>
                      {instFields.map((x) => <option key={x} value={`state:${x}`}>State {x}</option>)}
                    </select>
                  </label>
                  {kind.phaseField ? ['open', 'live', 'done'].map((ph) => (
                    <label key={ph} className="sp-field"><span>Values meaning {ph}</span><input className="sp-input" value={kind[ph]} onChange={(e) => setK({ [ph]: e.target.value })} placeholder="0, 1" /></label>
                  )) : null}
                </div>
              </>
            ) : null}
                </div>
              </Fold>
              {roots.some((r) => r.covenant_id) || plainVaults.length ? (
                <Fold id="sp-fee" title="Creator fee vault" status={meta.feeVault ? 'Set' : 'None'} forceOpen={!!meta.feeVault}>
              <label className="sp-field"><span>Vault</span>
                <select className="sp-input" data-testid="sp-fee-vault" value={meta.feeVault} onChange={(e) => setMeta({ ...meta, feeVault: e.target.value })}>
                  <option value="">None</option>
                  {roots.filter((r) => r.covenant_id).map((r) => <option key={r.covenant_id} value={r.covenant_id}>{r.contract} {r.covenant_id.slice(0, 10)}…</option>)}
                  {plainVaults.map((c) => <option key={'p-' + c.name} value={'contract:' + c.name}>{c.name}, plain script vault</option>)}
                </select>
              </label>
              {plainVault ? (
                <div data-testid="sp-fee-plain">
                  <p className="ps-fine">A plain script vault needs no coin and no covenant id. Fees go to its address, and its own rules decide who may take them.</p>
                  {plainVault.facts?.address ? <ChainId value={plainVault.facts.address} kind="address" label="Vault address" /> : null}
                  <p className="ps-fine" data-testid="sp-fee-pin">{plainVaultPinnedBy.length ? 'Its script hash is set in ' + plainVaultPinnedBy.join(' and ') + '.' : 'No contract of this event sets its script hash in its values yet. Make sure the fees really go here.'}</p>
                </div>
              ) : null}
                </Fold>
              ) : null}
            </div>
          </section>

          <Step id="deploy" title="Deploy to Covex" hint={planned.length ? 'Your wallet funds the planned coins, then one signature covers the covenant, the interface and the details.' : 'One wallet signature covers the covenant, the interface and the details.'} help="The event files and card image follow at once and must match what you signed.">
            <ConnectedAccount />
            {reason && !checks?.list ? <p className="sp-reason" id="sp-reason">{reason}</p> : null}
            {checks ? <p className={checks.ok ? 'sp-ok' : 'sp-err'} role="status">{checks.text}</p> : null}
            {checks?.list ? (
              <div className="sp-check-list" data-testid="sp-check-list">
                {checks.list.map((c) => <p key={c.text} className={`sp-check-row ${c.ok ? 'is-ok' : 'is-no'}`}>{c.text}</p>)}
              </div>
            ) : null}
            {planned.length ? <p className="ps-fine" data-testid="sp-fund-at-deploy">Deploy asks your wallet twice: first to fund {planned.map((p) => `${p.contract} with ${p.kas} KAS`).join(' and ')}, then to sign the publish.</p> : null}
            {checks?.overlap ? <OverlapWarning overlap={checks.overlap} /> : null}
            <div className="sp-actions">
              <button type="button" className="cs-btn cs-btn-ghost" data-testid="sp-run-checks" disabled={busy === 'test'} onClick={runChecks}>{busy === 'test' ? 'Checking' : 'Run the checks'}</button>
              <button type="button" className="cs-btn" aria-describedby={reason && !checks?.list ? 'sp-reason' : undefined} disabled={busy === 'deploy' || !allReady || !checks?.ok} onClick={deploy}>{busy === 'deploy' ? (site.progress || 'Waiting for the wallet') : 'Deploy to Covex'}</button>
            </div>
            {deployed?.id ? (
            <div className="sp-row sp-wrap-row">
              <Link className="cs-btn cs-btn-ghost cs-btn-sm" to={eventPath(deployed.id, firstCid)}>Open the event</Link>
              <ChainId value={deployed.id} label="Event id" />
            </div>
            ) : null}
          </Step>
        </div>

        {mine.length ? (
          <Fold id="sp-mine" title="Your events" status={String(mine.length)} forceOpen={false}>
            <ul className="ps-list">
              {mine.map((p) => (
                <li key={p.id} className="ps-item sp-proj">
                  <div className="ps-item-name">{p.record?.name}</div>
                  <div className="ps-fine">Revision {p.revision}. UI {p.ui?.review === 'passed' ? 'live' : p.ui?.review === 'flagged' ? 'flagged by review' : 'not attached yet'}.</div>
                  <div className="sp-row">
                    <Link className="cs-btn cs-btn-ghost cs-btn-sm" to={eventPath(p.id)}>Open</Link>
                    <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" disabled={busy === 'load'} onClick={() => loadEvent(p)}>{busy === 'load' ? 'Loading' : 'Update'}</button>
                  </div>
                </li>
              ))}
            </ul>
          </Fold>
        ) : null}

        {msg ? <p className="sp-ok" role="status">{msg}</p> : null}
        {err ? <p className="sp-err" role="alert">{err}</p> : null}
      </div>
      {review ? (
        <div className="ps-sheet-back" role="dialog" aria-modal="true" aria-labelledby="sp-review-title">
          <div className="ps-sheet">
            <h2 id="sp-review-title" className="ps-sheet-title">Fund a coin</h2>
            <ul className="ps-rows">{review.summary.rows.map((r) => <li key={r.n} className="ps-row"><span className="ps-row-amt">{kas(r.sompi)}</span><span className="ps-row-to">to {r.to}</span></li>)}</ul>
            <dl className="ps-totals"><div><dt>From your wallet</dt><dd>{kas(review.summary.fromWallet)}</dd></div><div><dt>Network fee</dt><dd>{kas(review.summary.networkFee)}</dd></div></dl>
            <div className="ps-sheet-actions">
              <button type="button" className="cs-btn cs-btn-ghost" onClick={() => { review.resolve(false); setReview(null); }}>Decline</button>
              <button type="button" className="cs-btn" onClick={() => { review.resolve(true); setReview(null); }}>Continue to your wallet</button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
