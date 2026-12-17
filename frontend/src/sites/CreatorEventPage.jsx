import { resultStepText } from '../lib/resolutionStep.js';
import { walletSignEntries } from '../lib/p2shSignInputs.js';
import CoinNote from '../components/CoinNote.jsx';
// CreatorEventPage.jsx. The page of an event deployed from Studio, at
// /studio/c/<event id> (and /studio/c/<event id>/<covenant id>), the same URL pattern as every other
// event. Covex assigns the id; the creator chooses no path. Covex keeps its header and this bar
// visible, and the creator's UI and site runs below in a sealed frame: the files are served with a
// CSP sandbox (opaque origin, no network, no cookies or storage of covex.studio), HTML only as a
// frame load, and the only way out is the bridge here. Every payment opens a review here and then
// Covex Wallet's own review; the event's code never sees a key. Nothing here knows any game.
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useWallet } from '../components/WalletContext';
const NotFound = lazy(() => import('../pages/NotFound.jsx')); // the branded Page not found, as for removed event ids
import { ChainId } from '../components/ChainId.jsx';
import { apiUrl, wsUrl } from '../lib/apiBase.js';
import { getProject, getInstances, getInstancesFull, getCoin, postHint, postHintSoon, getAttestations, readTx, coverUrl, coverVideoUrl } from '../lib/platform/api.js';
import { lockedSompi, eventPath, creatorEventRow } from '../lib/platform/creatorEvents.js';
import { childSompi, childRows, withChildSompi } from '../lib/platform/childCoins.js';
import { coverTokenValues, coverUsesData, isSvgCover, loadSvgCover, peekSvgCover, prefersReducedMotion, renderCoverSvg, svgViewBox } from '../lib/platform/movingCover.js';
import { useEventData } from '../lib/platform/useEventData.js';
import VectorCover from '../lib/platform/VectorCover.jsx';
import { kasText } from '../lib/platform/kindView.js';
import { attestOk, checkedItems } from '../lib/platform/attest.js';
import { startBridge } from '../lib/platform/bridge.js';
import { keepScrollOnNextNavigation } from '../lib/scrollToTop.js';
import { historyHandlers } from '../lib/platform/siteHistory.js';
import { paramsFromSearch, withParams, frameQuery, sameParams, shareLink, shareImageUrl } from '../lib/platform/siteRoute.js';
import { pageFromParam, paramFromPage, readPagesJson, PAGES_FILE, isUnknownSitePage } from '../lib/platform/sitePages.js';
import { readTheme, themeVars, layoutOf, DETAIL_PARTS } from '../lib/platform/eventTheme.js';
import { detailsHref } from '../components/details/DetailsSheet.jsx';
import { cleanPlan, chooseFunding, summarize, walletRequest, broadcastBody, kas, isSessionOnlyPlan } from '../lib/platform/txSign.js';
import { fetchWalletCoins } from '../lib/gamePlay.js';
import { xonlyOfAddress } from '../lib/claim/claimModel.js';
import { walletHandlers, walletChange } from '../lib/platform/walletBridge.js';
import { netHandlers } from '../lib/platform/netBridge.js';
import { storeHandlers } from '../lib/platform/viewerStore.js';
import { decodeCvx1, p2pkSpkHex } from '../lib/platform/codec.js';
import { dueSteps, runStep } from '../lib/platform/keeper.js';
import { idbStore, sessionKey, forgetKey, projectKeys, sessionSignatures, sessionSecret, revealSecret } from '../lib/platform/session.js';
import { cosignHandlers, messageHandlers } from '../lib/platform/cosign.js';
import { addSignatures } from '../lib/platform/partialSpend.js';
import { spendStory } from '../lib/platform/spendStory.js';
import { setPageTitleOverride, clearPageTitleOverride } from '../lib/pageTitle.js';
import EventDetails from '../components/details/EventDetails.jsx';
import SiteBackBar from './SiteBackBar.jsx';
import { lookupCreatorPlacements } from '../lib/eventOrder.js'; // MAX tier events drop "by its creator"
import { pacedFetch } from '../lib/edgeReadPace.js';
import LeaveSheet, { openOutside, AskSheet } from './LeaveSheet.jsx';
import SheetClose from './SheetClose.jsx';
import { createDataHub, dataHandlers } from '../lib/platform/siteData.js';
import { qrSvg } from '../lib/platform/qrSvg.jsx';
import { siteStorageHandlers } from '../lib/platform/siteStorage.js';
import { startLive } from '../lib/platform/siteLive.js';
import { outsideUrl, FRAME_ALLOW } from '../lib/platform/bridge.js';
import { companionsOf } from '../lib/platform/companions.js';
import { chatHandlers } from '../lib/platform/chat/bridge.js';
import { chatIdbStore } from '../lib/platform/chat/keys.js';
import { chatApi, chatAddress } from '../lib/platform/chat/net.js';
import { ChatSheet, ChatKeys } from './ChatSheet.jsx';
import './projectSite.css';
import './eventShell.css';

/**
 * True when the visitor just tapped or typed inside the event frame: the frame has focus and the
 * page has a fresh user activation. A site that asks for the wallet while it loads gets an answer
 * but opens nothing, so no sheet or wallet pops up before the visitor does anything.
 */
export function visitorTapped(frame, doc = typeof document !== 'undefined' ? document : null, nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!frame || !doc || doc.activeElement !== frame) return false;
  const ua = nav?.userActivation;
  return ua ? !!ua.isActive : true;
}

const openWallet = () => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); };
const SANDBOX = 'allow-scripts allow-forms allow-pointer-lock';
// Runtime stream G3: what the frame may use (bridge.js FRAME_ALLOW). The sandbox above still
// gives the site an opaque origin.
export { FRAME_ALLOW };
const MIN_H = 360;
const MAX_H = 20000;

async function readJson(path) {
  const r = await fetch(apiUrl(path), { headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!r.ok) throw new Error(`The index answered ${r.status}.`);
  return r.json();
}

async function readTip() {
  const s = await readJson('/status');
  return { daa: String(s?.node_sync?.mainnet?.tip_daa ?? '0'), at: Date.now() };
}

async function postBroadcast(body) {
  const r = await fetch(apiUrl('/covenant/broadcast'), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  return { ok: r.ok, status: r.status, reply: await r.json().catch(() => null) };
}

/** Every coin of the contracts named by the project's steps, with each coin's DAA from the node. */
async function stepCoins(project) {
  const names = [...new Set((project?.record?.steps || []).map((s) => s.contract))];
  const rows = (await Promise.all(names.map((n) => getInstances(project.id, undefined, n)))).flat().filter((c) => c.unspent !== false);
  const daa = new Map();
  for (const addr of [...new Set(rows.map((c) => c.address).filter(Boolean))].slice(0, 20)) {
    const utxos = await readJson(`/address/${encodeURIComponent(addr)}/utxos`).catch(() => []);
    for (const u of Array.isArray(utxos) ? utxos : []) {
      const hit = rows.find((c) => c.txid === u?.outpoint?.transactionId && Number(c.index) === Number(u?.outpoint?.index));
      if (hit) daa.set(hit.covenant_id, String(u?.utxoEntry?.blockDaaScore ?? '0'));
    }
  }
  return { rows, daa };
}

async function findDue(project) {
  if (!(project?.record?.steps || []).length) return [];
  const [tip, { rows, daa }] = await Promise.all([readTip(), stepCoins(project)]);
  return dueSteps(project, rows, tip, daa).map((d) => ({ ...d, tip }));
}

async function runAndHint(project, d) {
  const out = await runStep(project, d.rule, d.inst, d.tip, postBroadcast);
  if (out.payload_hex) postHintSoon({ project_id: project.id, txid: out.txid, payload_hex: out.payload_hex }).catch(() => {});
  return out.txid;
}

/** Steps the creator declared that anyone may run, shown when they are due. */
function OpenSteps({ project }) {
  const [due, setDue] = useState(null);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const load = useCallback(() => { findDue(project).then(setDue).catch(() => setDue([])); }, [project]);
  useEffect(() => { load(); }, [load]);
  if (!(project?.record?.steps || []).length) return null;
  const run = async (d) => {
    const id = `${d.rule.label}:${d.inst.covenant_id}`;
    setBusy(id); setNote('');
    try { const txid = await runAndHint(project, d); setNote(`Sent. Transaction ${txid.slice(0, 12)}`); load(); } catch (e) { setNote(String(e.message || e).slice(0, 240)); } finally { setBusy(''); }
  };
  return (
    <>
      <h5 className="ps-h3">Due now</h5>
      <p className="ps-fine">The network fee comes out of the coin and the contract decides if the step is valid. No wallet is needed.</p>
      {due === null ? <p className="ps-fine">Checking the coins.</p> : !due.length ? <p className="ps-fine">Nothing is due right now.</p> : (
        <ul className="ps-list">
          {due.map((d) => {
            const id = `${d.rule.label}:${d.inst.covenant_id}`;
            return (
              <li key={id} className="ps-item">
                <div className="ps-item-name">{d.rule.label}</div>
                <ChainId value={d.inst.covenant_id} label="Covenant id" />
                <button type="button" className="cs-btn cs-btn-sm" disabled={!!busy} onClick={() => run(d)}>{busy === id ? 'Sending' : 'Run'}</button>
              </li>
            );
          })}
        </ul>
      )}
      {note ? <p className="ps-fine" role="status">{note}</p> : null}
    </>
  );
}

/** The review the person reads before Covex Wallet opens. */
function ReviewSheet({ review, onAnswer }) {
  const { summary, project } = review;
  return (
    <div className="ps-sheet-back" role="dialog" aria-modal="true" aria-labelledby="ps-sheet-title">
      <div className={`ps-sheet${summary.movesFunds ? ' ps-sheet-moves' : ''}`}>
        <SheetClose onClose={() => onAnswer(false)} label="Close and decline" />
        <h2 id="ps-sheet-title" className="ps-sheet-title">{summary.cosign ? 'A spend more than one person signs' : summary.movesFunds ? 'This step moves funds' : 'The event asks for a payment'}</h2>
        {summary.cosign ? <p className="ps-fine">It needs {summary.cosign.needed} signatures and has {summary.cosign.signed}. You add yours in Covex Wallet, then pass the link or file on. Nobody else can change it after you sign.</p> : null}
        {summary.movesFunds ? <p className="ps-moves" role="note"><strong>{kas(summary.outToWallets)}</strong> leaves the event's coins and goes to wallets. None of it comes from your wallet.</p> : null}
        {summary.resultStep ? <p className="ps-moves ps-result-step" role="note">{summary.resultStep}</p> : null}
        {summary.story?.length ? (
          <div className="ps-story" aria-label="What this spend does">
            {summary.story.map((line, i) => <p key={i} className="ps-story-line">{line}</p>)}
          </div>
        ) : null}
        <p className="ps-fine">{project} wrote this step. Check where every amount goes. Covex Wallet shows the same transaction next and only signs if you approve there too.</p>
        <ul className="ps-rows">
          {summary.rows.map((r) => (
            <li key={r.n} className="ps-row">
              <span className="ps-row-amt">{kas(r.sompi)}</span>
              <span className="ps-row-to">to {r.to}</span>
            </li>
          ))}
        </ul>
        <dl className="ps-totals">
          <div><dt>From your wallet</dt><dd>{kas(summary.fromWallet)}</dd></div>
          <div><dt>Network fee</dt><dd>{kas(summary.networkFee)}</dd></div>
          {summary.toOthers > 0n ? <div><dt>To other wallets</dt><dd>{kas(summary.toOthers)}</dd></div> : null}
          {summary.coinsSpent ? <div><dt>Covenant coins spent</dt><dd>{summary.coinsSpent}</dd></div> : null}
        </dl>
        <div className="ps-sheet-actions">
          <button type="button" className="cs-btn cs-btn-ghost" onClick={() => onAnswer(false)}>Decline</button>
          <button type="button" className="cs-btn" onClick={() => onAnswer(true)}>Continue to Covex Wallet</button>
        </div>
      </div>
    </div>
  );
}

function KeySheet({ ask, onAnswer }) {
  return (
    <div className="ps-sheet-back" role="dialog" aria-modal="true" aria-labelledby="ps-key-title">
      <div className="ps-sheet">
        <SheetClose onClose={() => onAnswer(false)} label="Close and decline" />
        <h2 id="ps-key-title" className="ps-sheet-title">Keep a move key on this device</h2>
        <p className="ps-fine">{ask.project} asks for a key named {ask.label}. With it the event's UI can sign steps of this event's own coins without opening your wallet each time. It cannot sign your wallet coins or any other covenant. The key stays in this browser and you can remove it under Details, in Coins and state.</p>
        <div className="ps-sheet-actions">
          <button type="button" className="cs-btn cs-btn-ghost" onClick={() => onAnswer(false)}>Decline</button>
          <button type="button" className="cs-btn" onClick={() => onAnswer(true)}>Allow</button>
        </div>
      </div>
    </div>
  );
}

function DeviceKeys({ projectId }) {
  const [keys, setKeys] = useState([]);
  const store = useMemo(() => idbStore(), []);
  const load = useCallback(() => { projectKeys(store, projectId).then((m) => setKeys([...m.entries()])).catch(() => setKeys([])); }, [store, projectId]);
  useEffect(() => { load(); }, [load]);
  if (!keys.length) return null;
  return (
    <article className="ed-card">
      <h4 className="ed-h4">Move keys on this device</h4>
      <ul className="ps-list">
        {keys.map(([x, v]) => (
          <li key={x} className="ps-item">
            <div className="ps-item-name">{v.label}</div>
            <ChainId value={x} label="Key" />
            <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => forgetKey(store, projectId, v.label).then(load)}>Remove</button>
          </li>
        ))}
      </ul>
    </article>
  );
}

// The event's own view starts at the top (owner 2026-12-09 08:50). The frame is as tall as the
// site, so the outer page is what scrolls. When the site changes page or tab it asks for the top
// through the bridge, and the Covex page scrolls so the Covex row above the event (Back and
// Details) sits just under the site header.
function showEventTop() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const anchor = document.querySelector('.ps-page .cs-backbar') || document.querySelector('iframe.ps-frame');
  if (!anchor) return;
  const header = document.querySelector('.site-header');
  let offset = 0;
  if (header) {
    const cs = getComputedStyle(header);
    if (cs.position === 'fixed' || cs.position === 'sticky') offset = Math.max(0, header.getBoundingClientRect().bottom);
  }
  const top = Math.max(0, Math.round(anchor.getBoundingClientRect().top + window.scrollY - offset));
  // Only ever scroll up to the event top. When the event top is already in view (a fresh load at
  // the top of the page), the page stays put, so no event opens part way down.
  if (window.scrollY <= top) return;
  try { window.scrollTo(0, top); } catch { /* ignore */ }
}

export default function CreatorEventPage() {
  const { kind: key, covenantId = '' } = useParams();
  const wallet = useWallet();
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const [project, setProject] = useState(null);
  // events whose creator holds a live MAX tier do not show "by its creator" in the
  // back bar. The tier is the same live paid window Explore stamps on the card (paid-status of the
  // event's owner address). Until that read answers, or if it fails, the phrase stays as it is.
  const [creatorTier, setCreatorTier] = useState('');
  const [error, setError] = useState('');
  const [height, setHeight] = useState(720);
  const [review, setReview] = useState(null);
  const [keyAsk, setKeyAsk] = useState(null);
  const [chatAsk, setChatAsk] = useState(null);
  const chatStore = useMemo(() => chatIdbStore(), []);
  const [leaveAsk, setLeaveAsk] = useState(null);
  const liveState = useRef('closed');
  const [modalAsk, setModalAsk] = useState(null);
  const hubRef = useRef(null);
  const store = useMemo(() => idbStore(), []);
  const [toast, setToast] = useState('');
  const [left, setLeft] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const frameRef = useRef(null);
  const loads = useRef(0);
  const [search, setSearch] = useSearchParams();
  const page = pageFromParam(search.get('page'));
  const openPageRef = useRef(null);
  // Route values (increment 2): the p.<name> entries of this address. They ride in the frame address
  // only when a page opens, so changing a value alone never reloads the site; the site hears 'route'.
  const searchRef = useRef(search);
  const frameQRef = useRef({ k: '', q: '' });
  searchRef.current = search;
  const routeNow = paramsFromSearch(search);
  openPageRef.current = (p, params = {}) => {
    const v = paramFromPage(p);
    const next = withParams(search, params);
    if (v === (search.get('page') || '').replace(/\.html$/, '') && sameParams(params, routeNow)) { showEventTop(); return; }
    if (v) next.set('page', v); else next.delete('page');
    setSearch(next);
    if (v === (search.get('page') || '').replace(/\.html$/, '')) showEventTop();
  };

  useEffect(() => {
    let alive = true;
    setProject(null); setError('');
    getProject(key).then((p) => { if (alive) setProject(p); }).catch((e) => { if (alive) setError(e.status === 404 ? 'No event has this id.' : e.message); });
    return () => { alive = false; };
  }, [key]);

  useEffect(() => {
    if (project?.record?.name) setPageTitleOverride([project.record.name]);
    return () => clearPageTitleOverride();
  }, [project?.record?.name]);

  // The UI of the event's latest deploy, once it arrived and passed the automated review.
  const live = useMemo(() => {
    const u = project?.ui;
    if (!u || u.review !== 'passed' || u.version === null || u.version === undefined) return null;
    return { version: u.version, entry: u.entry || 'index.html', review: u.review };
  }, [project]);
  const [locked, setLocked] = useState(null);
  const [coverRow, setCoverRow] = useState(null);
  const [copied, setCopied] = useState(false);
  const [count, setCount] = useState(null);
  // integrated shell: a site that asks for it gets one Covex row in its own colours and type.
  const [layout, setLayout] = useState('plain');
  const [theme, setTheme] = useState(null);
  // Until the site says which layout it wants, Covex draws neither the plain strip nor the cover,
  // so an integrated site never flashes the plain look. A site that says nothing is plain.
  const [layoutKnown, setLayoutKnown] = useState(false);
  const bridgeRef = useRef(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (project?.id) getInstancesFull(project.id).then((r) => { const list = r.instances; const extra = childSompi(r); if (alive) { setLocked(lockedSompi(list) + extra); setCount(list.length); setCoverRow(withChildSompi(creatorEventRow(project, list), extra)); } }).catch(() => {});
    };
    load();
    const t = window.setInterval(load, 60000);
    return () => { alive = false; window.clearInterval(t); };
  }, [project?.id]);
  const shareUrl = () => shareLink(window.location.origin, project.id, covenantId, pageFromParam(searchRef.current.get('page')), paramsFromSearch(searchRef.current));
  const share = () => {
    const url = shareUrl();
    navigator.clipboard?.writeText(url).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1400); }).catch(() => {});
    return url;
  };
  const pageInfo = useCallback(() => {
    if (!project) return null;
    const c = coverUrl(project);
    return {
      id: project.id,
      name: project.record?.name || '',
      url: `${window.location.origin}${eventPath(project.id, covenantId)}`,
      locked_sompi: locked === null ? null : String(locked),
      instances: count,
      creator_address: project.owner_address || '',
      cover_url: c ? new URL(c, window.location.origin).href : '',
      cover_video_url: coverVideoUrl(project) ? new URL(coverVideoUrl(project), window.location.origin).href : '',
      layout,
    };
  }, [project, covenantId, locked, count, layout]);
  const infoRef = useRef(pageInfo);
  infoRef.current = pageInfo;
  useEffect(() => { bridgeRef.current?.emit('info', pageInfo()); }, [pageInfo]);
  // Covex sheets (Details, payment review, key) take the event's theme while it is integrated.
  useEffect(() => {
    if (layout !== 'integrated' || !theme) return undefined;
    const vars = themeVars(theme);
    const b = document.body;
    b.setAttribute('data-ev-theme', '1');
    Object.entries(vars).forEach(([k, v]) => b.style.setProperty(k, v));
    return () => { b.removeAttribute('data-ev-theme'); Object.keys(vars).forEach((k) => b.style.removeProperty(k)); };
  }, [layout, theme]);
  useEffect(() => {
    if (layoutKnown) return undefined;
    const t = window.setTimeout(() => setLayoutKnown(true), 1500);
    return () => window.clearTimeout(t);
  }, [layoutKnown, frameKey]);
  const openDetails = (part) => {
    try { window.history.replaceState(window.history.state, '', detailsHref(window.location.href, true)); } catch { /* ignore */ }
    window.dispatchEvent(new PopStateEvent('popstate'));
    if (part && DETAIL_PARTS[part]) window.setTimeout(() => window.dispatchEvent(new CustomEvent('covex:details-part', { detail: DETAIL_PARTS[part] })), 30);
  };

  const ask = useCallback((summary) => new Promise((resolve) => {
    setReview({ summary, project: project?.record?.name || 'This event', resolve });
  }), [project]);

  const askKey = useCallback((label) => new Promise((resolve) => {
    setKeyAsk({ label, project: project?.record?.name || 'This event', resolve });
  }), [project]);

  const askChat = useCallback((kind, info) => new Promise((resolve) => {
    setChatAsk({ kind, info, project: project?.record?.name || 'This event', resolve });
  }), [project]);

  const say = useCallback((text) => { setToast(text); window.setTimeout(() => setToast(''), 3200); }, []);

  const askLeave = useCallback((url) => new Promise((resolve) => {
    setLeaveAsk({ url, project: project?.record?.name || 'This event', resolve });
  }), [project]);

  useEffect(() => {
    if (!project || !live || !frameRef.current || left) return undefined;
    const pid = project.id;
    const me = () => {
      const w = walletRef.current;
      if (!w?.address) {
        // Open the wallet only for a tap in the event itself, never while the site is loading.
        if (!visitorTapped(frameRef.current)) throw new Error('Connect a wallet first.');
        openWallet();
        throw new Error('Connect a wallet first. The Covex page opened the wallet panel.');
      }
      const x = xonlyOfAddress(w.address);
      if (!x) throw new Error('This wallet has no schnorr key. Use Covex Wallet.');
      return { address: w.address, xonly: x };
    };
    const handlers = {
      ...walletHandlers({ getWallet: () => walletRef.current, openWallet, xonlyOf: xonlyOfAddress }),
      // wallet.connect waits for the person to connect; without a tap in the event it answers at once.
      'wallet.connect': async () => {
        if (!walletRef.current?.address && !visitorTapped(frameRef.current)) throw new Error('Connect a wallet first.');
        return walletHandlers({ getWallet: () => walletRef.current, openWallet, xonlyOf: xonlyOfAddress })['wallet.connect']();
      },
      ...netHandlers({ apiUrl }),
      ...storeHandlers({ projectId: pid, getViewer: () => walletRef.current?.address || '' }),
      'chain.tip': async () => readTip(),
      'chain.utxos': async ({ address }) => {
        const rows = await readJson(`/address/${encodeURIComponent(address)}/utxos`);
        return (Array.isArray(rows) ? rows : []).slice(0, 500).map((r) => ({
          txid: String(r?.outpoint?.transactionId || ''), index: Number(r?.outpoint?.index ?? 0),
          amount: String(r?.utxoEntry?.amount ?? '0'), daa: String(r?.utxoEntry?.blockDaaScore ?? '0'),
          script: String(r?.utxoEntry?.scriptPublicKey?.scriptPublicKey ?? ''), covenant_id: r?.utxoEntry?.covenantId || null,
        }));
      },
      'chain.coin': async ({ covenant_id: cid }) => getCoin(cid),
      'chain.tx': async ({ txid }) => readTx(txid),
      'registry.project': async () => project,
      'registry.companions': async () => companionsOf(project),
      'registry.instances': async (p) => {
        if (p?.contract) {
          const all = await getInstances(pid, undefined, p.contract);
          return all.filter((i) => i.contract === p.contract);
        }
        // An unfiltered read also lists the event's unspent child coins (rows with
        // child: true and no contract), so a site that sums every coin (Snake Pot value locked) shows
        // the same total as the card. Reads filtered by contract, which sites use for gameplay, are unchanged.
        const r = await getInstancesFull(pid);
        return [...r.instances, ...childRows(r)];
      },
      'wallet.address': async () => me(),
      'session.key': async ({ label, create = true }) => {
        const have = await sessionKey(store, pid, label);
        if (have || !create) return have ? { xonly: have.xonly, label } : null;
        if (!(await askKey(label))) throw new Error('Declined on the Covex page.');
        const k = await sessionKey(store, pid, label, { create: true });
        return { xonly: k.xonly, label };
      },
      'session.secret': async ({ label, create = true }) => sessionSecret(store, pid, label, { create }),
      'session.reveal': async ({ label }) => revealSecret(store, pid, label),
      'session.forget': async ({ label }) => { await forgetKey(store, pid, label); return true; },
      'tx.sign': async ({ plan: raw }) => {
        const sessionKeys = new Set((await projectKeys(store, pid)).keys());
        const sessionPlan = isSessionOnlyPlan(raw, sessionKeys) ? cleanPlan(raw, '00'.repeat(32), { sessionKeys }) : null;
        let sessionFunding = null;
        if (sessionPlan) { try { sessionFunding = chooseFunding(sessionPlan, []); } catch { sessionFunding = null; } }
        if (sessionPlan && sessionFunding) {
          // Move key steps: no wallet coins, no wallet signature, only this project's coins.
          // A session plan that cannot pay its own fee goes on to the wallet path below.
          const plan = sessionPlan;
          const funding = sessionFunding;
          const req = walletRequest(plan, funding, '00'.repeat(32), { project: project.record.name });
          if (req.needsWallet) throw new Error('This step needs your wallet.');
          const sessionSigs = await sessionSignatures(store, project, plan, req);
          return { body: broadcastBody(plan, req, null, { sessionSigs }), genesis_covenant_id: req.genesisId, signed_by: 'session' };
        }
        const { address, xonly } = me();
        const plan = cleanPlan(raw, xonly, { sessionKeys });
        const totalIn = plan.inputs.reduce((s, i) => s + BigInt(i.value_sompi), 0n);
        const totalOut = plan.outputs.reduce((s, o) => s + BigInt(o.value_sompi), 0n);
        const coins = plan.genesis || totalOut >= totalIn ? await fetchWalletCoins(address, xonly) : [];
        const funding = chooseFunding(plan, coins);
        const summary = summarize(plan, funding, xonly);
        // a result step (post, challenge, backup decision, refund) says what it does.
        let resultStep = '';
        try { resultStep = resultStepText(plan, project); } catch { resultStep = ''; }
        summary.resultStep = resultStep;
        const req = walletRequest(plan, funding, xonly, { project: project.record.name, ...(resultStep ? { note: resultStep } : {}) });
        // Wallet stream: the same plain-words story the wallet shows, from the transaction itself.
        try {
          const tx = JSON.parse(req.txJsonString);
          const slots = plan.inputs.flatMap((inp, i) => inp.sig_slots.map((x) => ({ input: i, signer: x.signer, sighash: x.sighash || 1, signed: false })));
          summary.story = spendStory({ tx, planInputs: plan.inputs.length, slots, project, walletXonly: xonly, entry: plan.entry }).lines;
        } catch { summary.story = []; }
        const yes = await ask(summary);
        if (!yes) throw new Error('Declined on the Covex page.');
        if (summary.story.length) req.options.covexReview = { ...req.options.covexReview, story: summary.story };
        const sessionSigs = await sessionSignatures(store, project, plan, req);
        // Each entry carries its own signature type (G10), not only the index.
        const signed = req.needsWallet ? await walletRef.current.signTransactionInputs(req.txJsonString, req.options.signInputs, { covexReview: req.options.covexReview }) : null;
        const body = broadcastBody(plan, req, signed, { walletAddress: address, sessionSigs });
        return { body, genesis_covenant_id: req.genesisId, signed_by: req.needsWallet ? 'wallet' : 'session' };
      },
      'tx.send': async ({ body, check_only: checkOnly }) => {
        const payload = { ...body, ...(checkOnly ? { check_only: true } : {}) };
        if (!checkOnly) delete payload.check_only;
        const r = await fetch(apiUrl('/covenant/broadcast'), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(payload) });
        const out = await r.json().catch(() => null);
        const txid = out?.tx_id || out?.transactionId || null;
        // Latest coin tracking for every project: a CVX1 payload names the new coins, so the
        // page reports them as soon as Kaspa accepts the transaction. The server checks each one.
        const ph = String(body?.transaction?.payload || '');
        if (!checkOnly && r.ok && txid && decodeCvx1(ph)) {
          postHintSoon({ project_id: pid, txid, payload_hex: ph }).catch(() => {});
        }
        return { ok: r.ok, status: r.status, reply: out, txid };
      },
      'tx.hint': async (h) => postHint({ ...h, project_id: pid }),
      // On-chain chat (chat stream): the chat key stays on this page; the site gets text.
      ...chatHandlers({
        projectId: pid,
        store: chatStore,
        api: chatApi(pid),
        utxos: (x) => chatApi(pid).utxos(x),
        addressOf: chatAddress,
        me,
        confirm: askChat,
        signText: async (text) => {
          const w = walletRef.current;
          if (typeof w?.signClaimMessage !== 'function') throw new Error('Chat needs Covex Wallet.');
          return w.signClaimMessage(text);
        },
        fund: async ({ chatXonly, sompi, payloadHex }) => {
          const { address, xonly } = me();
          const plan = cleanPlan({ entry: 'chat key', inputs: [], outputs: [{ script_public_key_hex: p2pkSpkHex(chatXonly), value_sompi: String(sompi) }], payload_hex: payloadHex || '' }, xonly);
          const coins = await fetchWalletCoins(address, xonly);
          const funding = chooseFunding(plan, coins);
          const req = walletRequest(plan, funding, xonly, { project: project.record.name, note: 'Chat key for this event. It only pays chat message fees.' });
          const signed = await walletRef.current.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview });
          return broadcastBody(plan, req, signed, { walletAddress: address });
        },
      }),
      // Wallet stream G2: spends that need more than one person's signature.
      ...cosignHandlers({
        me,
        ask,
        getWallet: () => walletRef.current,
        getProject: () => project,
        sessionKeys: async () => new Set((await projectKeys(store, pid)).keys()),
        sessionSigner: async (r, plan) => {
          const sigs = await sessionSignatures(store, project, plan, { txJsonString: JSON.stringify(r.u.tx) });
          let next = r;
          for (const [xonly, byIndex] of Object.entries(sigs)) {
            next = addSignatures(next, [...byIndex].map(([index, signatureHex]) => ({ index, signatureHex, pubkeyHex: xonly })), xonly);
          }
          return next;
        },
        fetchCoins: fetchWalletCoins,
        origin: window.location.origin,
        stepNote: (plan, p) => { try { return resultStepText(plan, p); } catch { return ''; } },
      }),
      ...messageHandlers({ me, getWallet: () => walletRef.current, store, pid }),
      'attest.list': async ({ label, prefix }) => {
        const a = (project.record.attesters || []).find((x) => x.label === label);
        if (!a) throw new Error('This event declares no attester with that label.');
        if (!a.source_url) throw new Error('This attester has no source. The event UI brings its own signed data.');
        const r = await getAttestations(pid, label, undefined, prefix);
        return { label, pubkey: a.pubkey, hash: a.hash || 'blake2b256', items: checkedItems(r.items, a) };
      },
      'attest.verify': async ({ label, message, signature }) => {
        const a = (project.record.attesters || []).find((x) => x.label === label);
        if (!a) throw new Error('This event declares no attester with that label.');
        const ok = attestOk(message, signature, a.pubkey, a.hash || 'blake2b256');
        return ok ? { ok, ...checkedItems([{ message, signature }], { ...a, prefix: '' })[0] } : { ok };
      },
      'steps.due': async () => (await findDue(project)).map((d) => ({ label: d.rule.label, contract: d.rule.contract, covenant_id: d.inst.covenant_id })),
      'steps.run': async ({ label, covenant_id: cid }) => {
        const d = (await findDue(project)).find((x) => x.rule.label === label && x.inst.covenant_id === String(cid || '').toLowerCase());
        if (!d) throw new Error('That step is not due for that coin.');
        return { txid: await runAndHint(project, d) };
      },
      'ui.toast': async ({ text }) => { say(text); return true; },
      'ui.copy': async ({ text }) => { await navigator.clipboard.writeText(text); return true; },
      'ui.download': async ({ name, mime, base64 }) => {
        const bin = atob(base64);
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
        const a = document.createElement('a');
        a.href = url; a.download = name; a.rel = 'noopener';
        document.body.appendChild(a); a.click(); a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        return true;
      },
      'ui.resize': async ({ height: h }) => { setHeight(Math.max(MIN_H, Math.min(MAX_H, h))); return true; },
      // A link out: only from a tap in the event, only after the visitor agrees on the Covex page.
      'ui.open': async ({ url }) => {
        const href = outsideUrl(url);
        if (!href) throw new Error('A link out is an http, https or mailto address.');
        if (!visitorTapped(frameRef.current)) throw new Error('A link opens only from a tap in the event.');
        return { opened: await askLeave(href) };
      },
      ...siteStorageHandlers({ projectId: pid, scope: 'live' }),
      'live.state': async () => ({ state: liveState.current }),
      // live data. Values from APIs are information only; the covenant settles itself.
      ...Object.fromEntries(Object.entries(dataHandlers({
        get: (n) => hubRef.current.get(n), watch: (n) => hubRef.current.watch(n), unwatch: (n) => hubRef.current.unwatch(n), list: () => hubRef.current.list(),
      })).map(([k, fn]) => [k, async (p) => { if (!hubRef.current) throw new Error('Live data is starting. Try again in a moment.'); return fn(p); }])),
      'ui.qr': async ({ text, size }) => ({ svg: qrSvg(text, size) }),
      'ui.modal': async ({ title, text, ok, cancel }) => ({ ok: await new Promise((resolve) => setModalAsk({ title, text, ok, cancel, project: project?.record?.name || 'This event', resolve })) }),
      'ui.haptic': async ({ pattern }) => { try { return !!navigator.vibrate?.(pattern); } catch { return false; } },
      'page.info': async () => infoRef.current(),
      'page.share': async () => ({ url: share(), image: shareImageUrl(window.location.origin, apiUrl(`/og-event/${project.id}/card.png`)) }),
      ...historyHandlers({ eventId: project.id }),
      'page.params': async ({ params, push, top }) => {
        const next = withParams(searchRef.current, params);
        // A value change is not a page change: the Covex page keeps its scroll unless the site asks for the top.
        keepScrollOnNextNavigation();
        setSearch(next, { replace: !push });
        if (top) showEventTop();
        return { params };
      },
      'page.route': async () => ({ page: pageFromParam(searchRef.current.get('page')) || 'index.html', params: paramsFromSearch(searchRef.current) }),
      'page.link': async ({ page: pg, params }) => ({ url: shareLink(window.location.origin, project.id, covenantId, pg === undefined || pg === null ? pageFromParam(searchRef.current.get('page')) : pageFromParam(pg), params) }),
      'page.back': async () => { window.history.back(); return true; },
      'page.details': async (p) => { openDetails(p?.part); return true; },
      'page.layout': async ({ layout: l, theme: t }) => {
        const r = readTheme(t || '');
        setLayout(layoutOf(l));
        setLayoutKnown(true);
        setTheme(r.theme);
        return { layout: layoutOf(l), theme: r.theme, fell_back: r.fellBack, problems: r.problems };
      },
      'page.theme': async (vars) => {
        const r = readTheme(vars);
        if (!r.fellBack) setTheme(r.theme);
        return { theme: r.theme, fell_back: r.fellBack, problems: r.problems };
      },
    };
    // Multi-page sites (owner 2026-12-09): the site's own page list for its nav, from its pages.json.
    handlers['pages.list'] = async () => {
      try {
        const r = await fetch(apiUrl(`/site-bundle/${project.id}/${live.version}/${PAGES_FILE}`), { headers: { accept: 'application/json' } });
        const list = r.ok ? readPagesJson(await r.text()) : [];
        if (list.length) return list;
      } catch { /* no pages.json: one page */ }
      return [{ path: live.entry || 'index.html', title: project.record?.name || '' }];
    };
    const stop = startBridge({ frame: frameRef.current, handlers, onViewTop: showEventTop, onPage: (p, params) => openPageRef.current?.(p, params) });
    bridgeRef.current = stop;
    // Tell the site when the person connects, switches or disconnects a wallet.
    let last = walletRef.current;
    const timer = window.setInterval(() => {
      const now = walletRef.current;
      const change = walletChange(last, now, xonlyOfAddress);
      last = now;
      if (change) stop.emit('wallet', change);
    }, 1000);
    return () => { window.clearInterval(timer); stop(); bridgeRef.current = null; };
  }, [project, live, left, frameKey, page, ask, askKey, askLeave, askChat, say, store, chatStore]);

  // The site hears every change of its route values (back button, a shared link, its own set call).
  const routeKey = `${page}|${JSON.stringify(routeNow)}`;
  const routeSeen = useRef(routeKey);
  useEffect(() => {
    if (routeSeen.current === routeKey) return;
    routeSeen.current = routeKey;
    bridgeRef.current?.emit('route', { page: page || 'index.html', params: paramsFromSearch(searchRef.current) });
  }, [routeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Runtime stream G11: live updates pushed into the site (tip, coin and any later type), from
  // one WebSocket of this page, with the page's own reads while the socket is down.
  useEffect(() => {
    if (!project?.id || !live || left) return undefined;
    let refresh = null;
    const hub = createDataHub({ eventId: project.id, emit: (name, value) => bridgeRef.current?.emit('data', { name, value }), readCoins: () => getInstancesFull(project.id).then((r) => [...r.instances, ...childRows(r)]), readTip }); // chain.locked and chain.coins count child coins
    hubRef.current = hub;
    const stop = startLive({
      url: wsUrl(`/ws/site/${project.id}`),
      send: (type, data) => {
        if (type === 'live') liveState.current = data?.state || 'closed';
        if (type === 'tip') hub.onTip(data);
        if (type === 'coin') hub.onCoin(data);
        bridgeRef.current?.emit(type, data);
        if (type === 'coin' && !refresh) {
          refresh = window.setTimeout(() => {
            refresh = null;
            getInstancesFull(project.id).then((r) => { const list = r.instances; const extra = childSompi(r); setLocked(lockedSompi(list) + extra); setCount(list.length); setCoverRow(withChildSompi(creatorEventRow(project, list), extra)); }).catch(() => {});
          }, 400);
        }
      },
      readTip,
      readCoins: () => getInstances(project.id),
    });
    return () => { stop(); hub.stop(); if (hubRef.current === hub) hubRef.current = null; if (refresh) window.clearTimeout(refresh); };
  }, [project, live, left, frameKey]);

  // A page change asked by the site (a link to another of its pages, or Covex.pages.go) becomes a
  // Covex address with ?page=, so it can be shared, the back button returns, and it opens at the top.
  useEffect(() => { loads.current = 0; setLeft(false); }, [page]);
  // Anything else the frame loads after its first page stops the bridge, because the page no longer
  // knows what is inside the frame.
  const onFrameLoad = () => {
    loads.current += 1;
    if (loads.current > 1) setLeft(true);
  };
  const reload = () => { loads.current = 0; setLeft(false); setFrameKey((k) => k + 1); };

  const answer = (yes) => { review?.resolve(yes); setReview(null); };

  const ownerAddress = String(project?.owner_address || '');
  useEffect(() => {
    setCreatorTier('');
    if (!ownerAddress) return undefined;
    const controller = new AbortController();
    let stopped = false;
    lookupCreatorPlacements([ownerAddress], (addr) => pacedFetch(
      apiUrl(`/paid-status?address=${encodeURIComponent(addr)}&network=mainnet`),
      { signal: controller.signal },
      { priority: 1, timeoutMs: 4000 },
    ).then((paid) => (paid && paid.ok ? paid.json() : null)).catch((e) => {
      if (controller.signal.aborted || e?.name === 'AbortError') throw e;
      return null;
    }))
      .then((found) => { if (!stopped) setCreatorTier(String(found[ownerAddress]?.creator_tier || 'FREE')); })
      .catch(() => {});
    return () => { stopped = true; controller.abort(); };
  }, [ownerAddress]);
  const maxTier = creatorTier === 'MAX';

  if (error) return <main className="ps-page"><div className="ps-wrap"><h1 className="ps-h1">Event not found</h1><p className="ps-fine">{error}</p><Link to="/" className="cs-btn">Back to Explore</Link></div></main>;
  if (!project) return <main className="ps-page"><div className="ps-wrap"><p className="ps-fine">Loading the event.</p></div></main>;

  // An event link with a ?page= value that is not one of the site's pages: only the branded
  // "Page not found" page, with no event strip, cover or frame around it (owner 2026-12-09).
  if (live && isUnknownSitePage(project, page)) return <Suspense fallback={null}><NotFound /></Suspense>;

  // The frame address changes only when the page, version or event does: route values are read once here.
  const frameKeyNow = `${project.id}|${live?.version}|${page}|${frameKey}`;
  if (frameQRef.current.k !== frameKeyNow) frameQRef.current = { k: frameKeyNow, q: frameQuery(paramsFromSearch(searchRef.current)) };
  const frameQ = frameQRef.current.q;
  const src = live ? `${apiUrl(`/site-bundle/${project.id}/${live.version}/${page || live.entry}`)}${frameQ}${covenantId ? `#covenant=${covenantId}` : ''}` : '';
  const uiState = project.ui?.review;
  // the creator's card image, only once the review passed. Without one nothing is drawn.
  const cover = coverUrl(project);
  const integrated = live && !left && layout === 'integrated';
  const vars = integrated ? themeVars(theme) : null;
  const style = vars ? { ...vars, '--cs-bg': vars['--ev-bg'], '--cs-text': vars['--ev-text'], '--cs-accent': vars['--ev-accent'] } : undefined;
  return (
    <main className="ps-page" data-event-id={project.id} data-layout={integrated ? 'integrated' : 'plain'} style={style}>
      {/* Covex writes Details from the stored deploy and the chain, outside the creator's frame, and
          always draws its control at the top right of the back row . */}
      <SiteBackBar details={<EventDetails project={project} embedded runSteps={<OpenSteps project={project} />} deviceKeys={<><DeviceKeys projectId={project.id} /><ChatKeys projectId={project.id} /></>} />} label={integrated ? <span className="ps-int-by"><span className="ps-int-name">{project.record.name}</span> {maxTier ? null : <span className="ps-int-who">by its creator</span>}</span> : null} />
      {integrated || (live && !left && !layoutKnown) ? null : <div className="ps-trust" role="note">
        <div className="ps-trust-main">
          <span className="ps-trust-name">{project.record.name}</span>
          <span className="ps-trust-by">{maxTier ? 'Written and deployed on Kaspa, listed on Covex.' : 'Written and deployed by its creator, not by Covex.'}</span>
        </div>
        <div className="ps-trust-meta">
          {locked !== null ? <span className="ps-trust-tvl">{kasText(locked)} locked</span> : null}
          <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={share}>{copied ? 'Copied' : 'Copy link'}</button>
        </div>
      </div>}
      <CoinNote ids={[key, ...(project?.record?.roots || []).map((r) => r?.covenant_id)]} />
      {cover && !integrated && (layoutKnown || !live || left) ? <EventCover url={cover} svg={isSvgCover(project.cover)} row={coverRow || creatorEventRow(project, [])} /> : null}
      {!live ? (
        <div className="ps-wrap">
          <p className="ps-flag" role="note">{uiState === 'flagged' ? "The automated review flagged this event's UI, so it is not shown and the event is not on Explore. Read the creator's code before you pay anything." : uiState === 'pending' ? "This event's UI has not arrived yet. Its creator finishes the deploy from Studio." : 'This event has no UI on Covex.'}</p>
        </div>
      ) : null}
      {live ? (
        left ? (
          <div className="ps-wrap ps-left">
            <p className="ps-fine">The event's UI opened another page inside its frame, so the Covex page stopped answering it. Reload it to keep going.</p>
            <button type="button" className="cs-btn" onClick={reload}>Reload the event</button>
          </div>
        ) : (
          <iframe
            key={`${frameKey}:${page}`}
            ref={frameRef}
            className="ps-frame"
            title={`${project.record.name}, the event`}
            src={src}
            sandbox={SANDBOX}
            referrerPolicy="no-referrer"
            allow={FRAME_ALLOW}
            allowFullScreen
            style={{ height }}
            onLoad={onFrameLoad}
          />
        )
      ) : null}
      {toast ? <div className="ps-toast" role="status"><span className="ps-toast-from">From the event:</span> {toast}</div> : null}
      {review ? createPortal(<ReviewSheet review={review} onAnswer={answer} />, document.body) : null}
      {chatAsk ? createPortal(<ChatSheet ask={chatAsk} onAnswer={(yes) => { chatAsk.resolve(yes); setChatAsk(null); }} />, document.body) : null}
      {keyAsk ? createPortal(<KeySheet ask={keyAsk} onAnswer={(yes) => { keyAsk.resolve(yes); setKeyAsk(null); }} />, document.body) : null}
      {modalAsk ? createPortal(<AskSheet ask={modalAsk} onAnswer={(yes) => { modalAsk.resolve(yes); setModalAsk(null); }} />, document.body) : null}
      {leaveAsk ? createPortal(<LeaveSheet ask={leaveAsk} onAnswer={(yes) => { leaveAsk.resolve(yes ? openOutside(leaveAsk.url) : false); setLeaveAsk(null); }} />, document.body) : null}
    </main>
  );
}

function EventCover({ url, svg, row }) {
  const [text, setText] = useState(() => (svg ? peekSvgCover(url) : ''));
  useEffect(() => {
    let alive = true;
    if (!svg) { setText(''); return undefined; }
    const hit = peekSvgCover(url);
    if (hit) { setText(hit); return undefined; }
    loadSvgCover(url).then((t) => { if (alive) setText(t); });
    return () => { alive = false; };
  }, [url, svg]);
  const data = useEventData(row?.project?.id, !!text && coverUsesData(text));
  const key = JSON.stringify(coverTokenValues(data ? { ...row, data } : row, text));
  const reduced = prefersReducedMotion();
  const src = useMemo(() => (svg ? (text ? renderCoverSvg(text, JSON.parse(key), { reduced }) : '') : url), [svg, text, key, url, reduced]);
  if (!src) return <figure className="ps-cover ps-cover-wait" aria-hidden="true" />;
  // a vector cover is drawn inline at the device's full resolution, not as a bitmap.
  if (svg) {
    const vb = svgViewBox(src) || { width: 16, height: 10 };
    return <figure className="ps-cover"><VectorCover svg={src} still={reduced} className="ps-cover-vec" style={{ aspectRatio: `${vb.width} / ${vb.height}` }} /></figure>;
  }
  return <figure className="ps-cover"><img className="ps-cover-img" src={src} alt="" decoding="async" /></figure>;
}
