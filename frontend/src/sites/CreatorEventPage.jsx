import { readEventHoldings, addressOutputs, registryInstances } from '../lib/platform/eventCoins.js';
import { descendantInstances, withDescendantObservations } from '../lib/platform/descendantCoins.js';
import { submitCovenantSpend } from '../lib/submitCovenantSpend.js';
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
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useWallet } from '../components/WalletContext';
const NotFound = lazy(() => import('../pages/NotFound.jsx')); // the branded Page not found, as for removed event ids
import { ChainId } from '../components/ChainId.jsx';
import { apiUrl, wsUrl } from '../lib/apiBase.js';
import { getProject, getInstancesFull, getCoin, postHint, postHintSoon, getAttestations, readTx, coverUrl, coverVideoUrl } from '../lib/platform/api.js';
import { eventPath, creatorEventRow } from '../lib/platform/creatorEvents.js';
import { childSompi, withChildSompi } from '../lib/platform/childCoins.js';
import { coverTokenValues, coverUsesData, isSvgCover, loadSvgCover, peekSvgCover, prefersReducedMotion, renderCoverSvg, svgViewBox } from '../lib/platform/movingCover.js';
import { useEventData } from '../lib/platform/useEventData.js';
import VectorCover from '../lib/platform/VectorCover.jsx';
import { attestOk, checkedItems } from '../lib/platform/attest.js';
import { startBridge } from '../lib/platform/bridge.js';
import { keepScrollOnNextNavigation } from '../lib/scrollToTop.js';
import { historyHandlers } from '../lib/platform/siteHistory.js';
import { paramsFromSearch, withParams, frameQuery, sameParams, shareLink, shareImageUrl, shareEventCard } from '../lib/platform/siteRoute.js';
import { pageFromParam, paramFromPage, readPagesJson, PAGES_FILE, isUnknownSitePage } from '../lib/platform/sitePages.js';
import { readTheme, themeVars, layoutOf, DETAIL_PARTS } from '../lib/platform/eventTheme.js';

import { createEventDispatch, prepareKeylessSpend } from '../lib/platform/eventDispatch.js';
import { planFunding, reviewSpend } from '../lib/platform/spendIntent.js';
import { partialSummary } from '../lib/platform/cosign.js';
import { cleanPlan, chooseFunding, summarize, walletRequest, kas, isSessionOnlyPlan } from '../lib/platform/txSign.js';
import { fetchWalletCoins } from '../lib/gamePlay.js';
import { xonlyOfAddress } from '../lib/claim/claimModel.js';
import { walletHandlers, walletChange } from '../lib/platform/walletBridge.js';
import { netHandlers } from '../lib/platform/netBridge.js';
import { storeHandlers } from '../lib/platform/viewerStore.js';
import { decodeCvx1, p2pkSpkHex } from '../lib/platform/codec.js';
import { runStep } from '../lib/platform/keeper.js';
import { readChainTip } from '../lib/composer/nowDaa.js';
import { findDue, matchDue } from '../lib/platform/stepReadings.js';
import { createEventReviews } from '../lib/platform/eventReviews.js';
import { useObservedRead } from '../components/useObservedRead.js';
import { useDialog } from '../lib/useDialog.js';
import { inRequestWindow } from '../lib/approvalWindow.js';
import { idbStore, sessionKey, forgetKey, projectKeys, sessionSignatures, sessionSecret, revealSecret } from '../lib/platform/session.js';
import { cosignHandlers, messageHandlers } from '../lib/platform/cosign.js';
import { addSignatures } from '../lib/platform/partialSpend.js';
import { spendStory } from '../lib/platform/spendStory.js';
import { setPageTitleOverride, clearPageTitleOverride } from '../lib/pageTitle.js';
import EventDetails from '../components/details/EventDetails.jsx';
import EventReviewFacts from '../components/details/EventReviewFacts.jsx';
import DetailsSheet from '../components/details/DetailsSheet.jsx';
import { detailsHref } from '../components/details/detailsState.js';
import LeaveSheet, { openOutside, AskSheet } from './LeaveSheet.jsx';
import SheetClose from './SheetClose.jsx';
import { createDataHub, dataHandlers } from '../lib/platform/siteData.js';
import { qrSvg } from '../lib/platform/qrSvg.jsx';
import { siteStorageHandlers } from '../lib/platform/siteStorage.js';
import { startLive } from '../lib/platform/siteLive.js';
import { outsideUrl, FRAME_ALLOW } from '../lib/platform/bridge.js';
import { companionsOf } from '../lib/platform/companions.js';
import { chatHandlers, returnStoredChat, checkStoredReturn } from '../lib/platform/chat/bridge.js';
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

function readJson(path, signal) {
  return inRequestWindow(async current => {
    const r = await fetch(apiUrl(path), { signal: current, headers: { accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) throw new Error('The index answered ' + r.status + '.');
    return r.json();
  }, 15000, 'The index did not respond. Refresh to try again.', signal);
}

const readTip = () => readChainTip('mainnet');

async function reviewAndRun(project, d, reviews, signal) {
  const summary = summarize(d.plan, { fee: BigInt(d.rule.fee), fromWallet: 0n, change: 0n }, '');
  summary.publicStep = { label: d.rule.label, outpoint: d.inst.txid + ':' + d.inst.index, value: d.inst.value };
  const yes = await reviews.ask('spend', { summary, project: project.record.name }, signal);
  if (!yes) throw new Error('Step cancelled. No transaction sent.');
  const current = matchDue(await findDue(project, signal), d);
  const post = async body => {
    signal.throwIfAborted();
    const reply = await submitCovenantSpend(body, { signal });
    return { ok: true, status: 200, reply };
  };
  const out = await runStep(project, current.rule, current.inst, current.tip, post);
  if (out.payload_hex) postHintSoon({ project_id: project.id, txid: out.txid, payload_hex: out.payload_hex }).catch(() => {});
  return out.txid;
}

function OpenSteps({ project, reviews }) {
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [version, setVersion] = useState(0);
  const retry = () => setVersion(n => n + 1);
  const enabled = !!project?.record?.steps?.length;
  const read = useCallback(signal => findDue(project, signal), [project]);
  const status = useObservedRead(read, enabled ? version + 1 : false, 30000, 18000);
  const due = status?.value;
  if (!enabled) return null;
  const run = async (item, id) => {
    setBusy(id);
    setNote('');
    try {
      const txid = await reviews.run(signal => reviewAndRun(project, item, reviews, signal));
      setNote('Node accepted transaction ' + txid + '. Awaiting confirmation.');
      retry();
    } catch (err) {
      setNote(String(err.message || err).slice(0, 320));
    } finally { setBusy(''); }
  };
  return (
    <>
      <h5 className="ps-h3">Public actions</h5>
      {!status ? <p role="status" className="ps-fine">Checking event outputs</p> :
        status.status !== 'ok' ? <p className="ps-fine" role="status">Current outputs or timing unavailable. <button type="button" className="ed-link" onClick={retry}>Check again</button></p> :
        !due.length ? <p className="ps-fine">No action is due right now.</p> : (
          <ul className="ps-list">
            {due.map((item, index) => {
              const id = [item.rule.label, item.inst.txid, item.inst.index, index].join(':');
              return (
                <li key={id} className="ps-item">
                  <div className="ps-item-name">{item.rule.label}</div>
                  <ChainId value={item.inst.covenant_id} label="Covenant id" />
                  <button type="button" className="cs-btn cs-btn-sm" disabled={!!busy} onClick={() => run(item, id)}>{busy === id ? 'Review in progress' : 'Review step'}</button>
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
function ReviewSheet({ review, onAnswer, event }) {
  const { summary, project } = review;
  const step = summary.publicStep;
  const dialog = useDialog({ open: true, onClose: () => onAnswer(false) });
  return (
    <div ref={dialog} className="ps-sheet-back" role="dialog" aria-modal="true" aria-labelledby="ps-sheet-title">
      <div className={`ps-sheet${summary.movesFunds ? ' ps-sheet-moves' : ''}`}>
        <SheetClose onClose={() => onAnswer(false)} label="Close and decline" />
        <p className="ps-context">Covex on Kaspa mainnet</p>
        <h2 id="ps-sheet-title" className="ps-sheet-title">{step ? 'Review a public step' : summary.moveKey ? 'Approve a move key transaction' : summary.completed ? 'Review signed transaction' : summary.cosign ? 'A spend more than one person signs' : summary.movesFunds ? 'This step moves funds' : summary.keyless ? 'Review a covenant transaction' : 'The event asks for a payment'}</h2>
        {summary.cosign ? <p className="ps-fine">It needs {summary.cosign.needed} signatures and has {summary.cosign.signed}. You add yours in Covex Wallet, then pass the link or file on. Nobody else can change it after you sign.</p> : null}
        {summary.movesFunds ? <p className="ps-moves" role="note"><strong>{kas(summary.outToWallets)}</strong> leaves the event's coins and goes to wallets. None of it comes from your wallet.</p> : null}
        {summary.resultStep ? <p className="ps-moves ps-result-step" role="note">{summary.resultStep}</p> : null}
        {summary.story?.length ? (
          <div className="ps-story" aria-label="What this spend does">
            {summary.story.map((line, i) => <p key={i} className="ps-story-line">{line}</p>)}
          </div>
        ) : null}
        {step ? <>
          <p className="ps-fine"><bdi>{project}</bdi>, <bdi>{step.label}</bdi></p>
          <p className="ps-fine">Anyone can submit this step. It spends {kas(step.value)} from the contract, including the fee. No wallet signature is required.</p>
          <div className="ps-proof"><span>Previous output</span><code>{step.outpoint}</code></div>
        </> : summary.moveKey || summary.completed || summary.keyless ? (
          <p className="ps-fine"><bdi>{project}</bdi> {summary.completed ? 'has assembled the signatures. Allow it to submit this transaction once?' : summary.keyless ? 'asks to submit a keyless covenant transaction using only the event’s coins and no wallet signature. Allow it to submit this transaction once?' : 'requests a signature from its key on this device. Approving allows this transaction to be submitted once.'}</p>
        ) : <>
          <p className="ps-fine">The creator of <bdi>{project}</bdi> requests this transaction. Check each amount and destination before continuing to your wallet.</p>
          {review.address ? <div className="ps-proof"><span>Signing account</span><code>{review.address}</code></div> : null}
        </>}
        {summary.sources?.length ? <details className="ps-proof"><summary>Inputs ({summary.sources.length})</summary>
          {summary.sources.map(c => <div key={c.point}>{kas(c.amount)}<code>{c.point}</code>{c.covenant && <><span>Covenant ID</span><code>{c.covenant}</code></>}</div>)}
        </details> : null}
        {summary.coverage?.map(text => <p key={text} className="ps-fine">{text}</p>)}
        <ul className="ps-rows">
          {summary.rows.map((r) => (
            <li key={r.n} className="ps-row">
              <span className="ps-row-amt">{kas(r.sompi)}</span>
              <span className="ps-row-to">to {r.to}</span>
              {r.address && <div className="ps-proof"><code>{r.address}</code></div>}
              {r.spk ? <details className="ps-proof"><summary>Output {r.n}, locking script</summary><code>{r.spk}</code></details> : null}
            </li>
          ))}
        </ul>
        <dl className="ps-totals">
          <div><dt>From your wallet</dt><dd>{kas(summary.fromWallet)}</dd></div>
          <div><dt>Network fee</dt><dd>{kas(summary.networkFee)}</dd></div>
          {summary.toOthers > 0n ? <div><dt>To other wallets</dt><dd>{kas(summary.toOthers)}</dd></div> : null}
          {summary.coinsSpent ? <div><dt>Covenant coins spent</dt><dd>{summary.coinsSpent}</dd></div> : null}
        </dl>
        <EventReviewFacts project={event} summary={summary} />
        <div className="ps-sheet-actions">
          <button type="button" className="cs-btn cs-btn-ghost" onClick={() => onAnswer(false)}>Decline</button>
          <button type="button" className="cs-btn" onClick={() => onAnswer(true)}>{step ? 'Submit step' : summary.moveKey ? 'Approve move' : summary.completed || summary.keyless ? 'Allow submission' : 'Continue to Covex Wallet'}</button>
        </div>
      </div>
    </div>
  );
}

function KeySheet({ ask, onAnswer }) {
  const dialog = useDialog({ open: true, onClose: () => onAnswer(false) });
  return (
    <div ref={dialog} className="ps-sheet-back" role="dialog" aria-modal="true" aria-labelledby="ps-key-title">
      <div className="ps-sheet">
        <SheetClose onClose={() => onAnswer(false)} label="Close and decline" />
        <h2 id="ps-key-title" className="ps-sheet-title">Keep a move key on this device</h2>
        <p className="ps-fine">{ask.project} asks for a key named {ask.label}. Review each transaction here before the move key signs for this event’s coins. It cannot sign your wallet coins or any other covenant. The key stays in this browser and you can remove it under Details, in Coins and state.</p>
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
  const anchor = document.querySelector('.ps-page .ps-event-stage') || document.querySelector('iframe.ps-frame');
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

// A missing event cannot supply an inspection sheet. Keep device recovery
// reachable without reading the local key store until the visitor requests it.
function MissingEventRecovery({ id, children }) {
  const [requested, setRequested] = useState(false);
  return <details onToggle={event => { if (event.currentTarget.open) setRequested(true); }}>
    <summary className="ps-fine cursor-pointer min-h-11 py-3">Recover chat keys on this device</summary>
    <p className="ps-fine">Check the event ID against your records before reviewing a return.</p>
    <ChainId value={id} label="Event ID from link" />
    {requested && children}
  </details>;
}

export default function CreatorEventPage() {
  const { kind: key, covenantId = '' } = useParams();
  const wallet = useWallet();
  const walletRef = useRef(wallet);
  useLayoutEffect(() => { walletRef.current = wallet; }, [wallet]);
  const [project, setProject] = useState(null);
  const [error, setError] = useState('');
  const [height, setHeight] = useState(720);
  const [sheet, setSheet] = useState(null);
  const reviews = useMemo(() => createEventReviews(setSheet), []);
  const dispatch = useMemo(() => createEventDispatch(), []);
  const review = sheet?.type === 'spend' && sheet;
  const chatAsk = sheet?.type === 'chat' && sheet;
  const keyAsk = sheet?.type === 'key' && sheet;
  const modalAsk = sheet?.type === 'prompt' && sheet;
  const leaveAsk = sheet?.type === 'link' && sheet;
  const chatStore = useMemo(() => chatIdbStore(), []);
  const liveState = useRef('closed');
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
  // Keep the frame connected while the router changes its search setter.
  const setSearchRef = useRef(setSearch);
  useLayoutEffect(() => { setSearchRef.current = setSearch; }, [setSearch]);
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
    getProject(key).then((p) => {
      if (!alive) return;
      if (p) setProject(p);
      else setError('unavailable');
    }).catch((e) => {
      if (alive) setError(e.status === 404 ? 'missing' : 'unavailable');
    });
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
  const [refreshId, refreshHoldings] = useState(0);
  const readHoldings = useCallback(async signal => {
    const data = await getInstancesFull(project.id, { signal });
    return { data, refreshId, holdings: readEventHoldings(data, Date.now(), project) };
  }, [project, refreshId]);
  const observed = useObservedRead(readHoldings, Boolean(project?.id), 20000, 12000);
  const snapshot = observed?.value;
  const valid = snapshot?.holdings.complete;
  const locked = valid ? snapshot.holdings.value : null;
  const count = valid ? snapshot.data.instances.length : null;
  const coverRow = valid
    ? withChildSompi(creatorEventRow(project, snapshot.data.instances), childSompi(snapshot.data)) : null;
  // integrated shell: a site that asks for it gets one Covex row in its own colours and type.
  const [layout, setLayout] = useState('plain');
  const [theme, setTheme] = useState(null);
  // Until the site says which layout it wants, Covex draws neither the plain strip nor the cover,
  // so an integrated site never flashes the plain look. A site that says nothing is plain.
  const [layoutKnown, setLayoutKnown] = useState(false);
  const bridgeRef = useRef(null);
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
  // Event themes style informational details. Trusted reviews always use Covex controls.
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

  useLayoutEffect(() => {
    dispatch.clear();
    const clean = reviews.start();
    return () => { clean(); dispatch.clear(); };
  }, [reviews, dispatch, key, page, frameKey, left, project?.id, project?.revision,
    live?.version, wallet.address, wallet.appNetwork, wallet.network, wallet.activeWalletId, wallet.networkMismatch?.wallet, !!wallet.networkMismatch]);
  const eventName = project?.record?.name || 'This event';
  const ask = useCallback((summary, signal) => reviews.ask('spend', {
    summary, project: eventName, address: walletRef.current?.address,
  }, signal), [eventName, reviews]);
  const askKey = useCallback(label => reviews.ask('key', { label, project: eventName }), [eventName, reviews]);
  const askChat = useCallback((kind, info) => reviews.ask('chat', { kind, info, project: eventName }), [eventName, reviews]);
  const askLeave = useCallback(url => reviews.ask('link', { url, project: eventName }), [eventName, reviews]);
  const say = useCallback((text) => { setToast(text); window.setTimeout(() => setToast(''), 3200); }, []);

  const me = useCallback(() => {
      const w = walletRef.current;
      if (w?.networkMismatch || (w?.appNetwork && w.appNetwork !== 'mainnet')) {
        throw new Error('Review the selected wallet and switch to Kaspa mainnet.');
      }
      if (!w?.address) {
        // Open the wallet only for a tap in the event itself, never while the site is loading.
        if (!visitorTapped(frameRef.current)) throw new Error('Connect a wallet first.');
        openWallet();
        throw new Error('Connect a wallet first. The Covex page opened the wallet panel.');
      }
      const x = xonlyOfAddress(w.address);
      if (!x) throw new Error('This wallet has no schnorr key. Use Covex Wallet.');
      return { address: w.address, xonly: x };
    }, []);

  // The host can return a linked key's funds even when a project has
  // withdrawn its UI. Only a live, reviewed frame receives the bridge.
  const recoveryId=project?.id || (/^[a-f0-9]{64}$/.test(key) ? key : '');
  const chatContext = useCallback(() => {
    if (!recoveryId) throw new Error('The chat session has closed. Reopen this event.');
    const pid = recoveryId;
    return {
        projectId: pid,
        store: chatStore,
        api: chatApi(pid),
        utxos: (x) => chatApi(pid).utxos(x),
        addressOf: chatAddress,
        me,
        viewer: () => {
          const w=walletRef.current;
          if (!w?.address || w.networkMismatch || w.appNetwork!=='mainnet') return '';
          return xonlyOfAddress(w.address);
        },
        confirm: askChat,
        indexWarning: () => say('Kaspa accepted the transaction, but chat did not save it. Do not send it again. Check Details.'),
        signal: reviews.signal,
        signText: async (text) => {
          const w = walletRef.current;
          if (typeof w?.signClaimMessage !== 'function') throw new Error('Chat needs Covex Wallet.');
          return w.signClaimMessage(text, null, reviews.signal());
        },
        fund: async ({ chatXonly, sompi, payloadHex, accountAddress }) => {
          const signal = reviews.signal();
          const { address, xonly } = me();
          if (address !== accountAddress) throw new Error('The active wallet changed. Review chat funding again.');
          const plan = cleanPlan({ entry: 'chat key', inputs: [], outputs: [{ script_public_key_hex: p2pkSpkHex(chatXonly), value_sompi: String(sompi) }], payload_hex: payloadHex || '' }, xonly);
          const funding = await planFunding(plan, address, xonly, signal);
          const req = walletRequest(plan, funding, xonly, { project: project.record.name, note: 'Chat key for this event. It only pays chat message fees.' });
          const review = await reviewSpend({ plan, request: req, funding, address, xonly }, { signal });
          const signed = await walletRef.current.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview }, signal);
          signal.throwIfAborted();
          return review.finish(signed);
        },
      };
  }, [project, recoveryId, chatStore, me, reviews, askChat, say]);

  useEffect(() => {
    if (!project || !live || !frameRef.current || left) return undefined;
    const pid = project.id;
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
        const outputs = addressOutputs(rows);
        if (outputs.length > 500) throw new Error('Too many address outputs for a complete read.');
        return outputs;
      },
      'chain.coin': async ({ covenant_id: cid }) => getCoin(cid),
      'chain.tx': async ({ txid }) => readTx(txid),
      'registry.project': async () => project,
      'registry.companions': async () => companionsOf(project),
      'registry.instances': async ({contract} = {}) => {
        const rows = registryInstances(await getInstancesFull(pid, undefined, contract), project, contract);
        // Live descendant coins of this event's contracts that the registry reports only as child
        // coins (no contract, no state) are added with their contract and state (descendantCoins.js).
        if (!contract) return rows;
        try {
          const full = await getInstancesFull(pid);
          const extra = await descendantInstances(full, project, contract, readTx);
          const seen = new Set(rows.map((c) => String(c.txid || '').toLowerCase() + ':' + Number(c.index)));
          const added = extra.filter((c) => !seen.has(c.txid + ':' + c.index));
          const timed = await withDescendantObservations(added, (address) => readJson(`/address/${encodeURIComponent(address)}/utxos`)).catch(() => added);
          return [...rows, ...timed];
        } catch { return rows; }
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
      'tx.sign': ({ plan: raw }) => reviews.run(async signal => {
        const sessionKeys = new Set((await projectKeys(store, pid)).keys());
        const sessionPlan = isSessionOnlyPlan(raw, sessionKeys) ? cleanPlan(raw, '00'.repeat(32), { sessionKeys }) : null;
        let sessionFunding = null;
        if (sessionPlan) { try { sessionFunding = chooseFunding(sessionPlan, []); } catch { sessionFunding = null; } }
        if (sessionPlan && sessionFunding) {
          // Move key steps: no wallet coins, no wallet signature, only this project's coins.
          // A session plan that cannot pay its own fee goes on to the wallet path below.
          const plan = sessionPlan;
          const funding = sessionFunding;
          const xonly = '00'.repeat(32);
          const req = walletRequest(plan, funding, xonly, { project: project.record.name });
          if (req.needsWallet) throw new Error('This step needs your wallet.');
          const review = await reviewSpend({ plan, request: req, funding, xonly, address: '' }, { signal });
          if (!(await ask({ ...review.summary, moveKey: true }, signal))) throw new Error('Declined on the Covex page.');
          await review.recheck();
          const sessionSigs = await sessionSignatures(store, project, plan, req);
          const body = review.finish(null, sessionSigs);
          dispatch.release(body, reviews.signal());
          return { body, genesis_covenant_id: req.genesisId, signed_by: 'session' };
        }
        const { address, xonly } = me();
        const plan = cleanPlan(raw, xonly, { sessionKeys });
        const funding = await planFunding(plan, address, xonly, signal);
        let resultStep;
        try { resultStep = resultStepText(plan, project); } catch { resultStep = ''; }
        const req = walletRequest(plan, funding, xonly, { project: project.record.name, ...(resultStep ? { note: resultStep } : {}) });
        const review = await reviewSpend({ plan, request: req, funding, address, xonly }, { signal });
        const summary = review.summary;
        summary.resultStep = resultStep;
        try {
          const tx = JSON.parse(req.txJsonString);
          const slots = plan.inputs.flatMap((inp, i) => inp.sig_slots.map((x) => ({ input: i, signer: x.signer, sighash: x.sighash || 1, signed: false })));
          summary.story = spendStory({ tx, planInputs: plan.inputs.length, slots, project, walletXonly: xonly, entry: plan.entry }).lines;
        } catch { summary.story = []; }
        signal.throwIfAborted();
        if (!(await ask(summary, signal))) throw new Error('Declined on the Covex page.');
        await review.recheck();
        if (summary.story.length) req.options.covexReview = { ...req.options.covexReview, story: summary.story };
        const sessionSigs = await sessionSignatures(store, project, plan, req);
        review.current();
        const signed = req.needsWallet ? await walletRef.current.signTransactionInputs(req.txJsonString, req.options.signInputs, { covexReview: req.options.covexReview }, signal) : null;
        const body = review.finish(signed, sessionSigs);
        dispatch.release(body, reviews.signal(), req.needsWallet ? address : undefined);
        return { body, genesis_covenant_id: req.genesisId, signed_by: req.needsWallet ? 'wallet' : 'session' };
      }),
      'tx.send': async ({ body, check_only: checkOnly }) => {
        if (!checkOnly && !dispatch.hasPermit(body, reviews.signal())) {
          await reviews.run(async signal => {
            const holdings = readEventHoldings(await getInstancesFull(pid, { signal }), Date.now(), project);
            const walletXonly = walletRef.current?.address ? (xonlyOfAddress(walletRef.current.address) || '') : '';
            const prepared = holdings.complete ? prepareKeylessSpend(body, holdings.coins, walletXonly) : null;
            if (!prepared) {
              throw new Error('No current approval matches this transaction. Review it again before submitting.');
            }
            await dispatch.send({ body, check_only: true }, signal);
            signal.throwIfAborted();
            if (!(await ask(prepared.summary, signal))) throw new Error('Declined on the Covex page.');
            signal.throwIfAborted();
            const fresh = readEventHoldings(await getInstancesFull(pid, { signal }), Date.now(), project);
            const currentWallet = walletRef.current?.address ? (xonlyOfAddress(walletRef.current.address) || '') : '';
            signal.throwIfAborted();
            prepared.recheck(body, fresh.complete ? fresh.coins : [], currentWallet);
            dispatch.release(body, reviews.signal());
          });
        }
        const out = await dispatch.send({ body, check_only: checkOnly }, reviews.signal());
        const txid = checkOnly ? null : out.txid;
        // Latest coin tracking for every project: a CVX1 payload names the new coins, so the
        // page reports them as soon as Kaspa accepts the transaction. The server checks each one.
        const ph = String(body?.transaction?.payload || '');
        if (!checkOnly && txid && decodeCvx1(ph)) {
          postHintSoon({ project_id: pid, txid, payload_hex: ph }).catch(() => {});
        }
        return { ok: true, status: 200, reply: out, txid };
      },
      'tx.hint': async (h) => postHint({ ...h, project_id: pid }),
      ...chatHandlers(chatContext()),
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
        signalFor: reviews.signal,
        reviewComplete: (r, body, original) => reviews.run(async signal => {
          original.throwIfAborted();
          const account = walletRef.current?.address;
          const summary = { ...partialSummary(r, account ? xonlyOfAddress(account) : ''), completed: true };
          if (!(await ask(summary, signal))) throw new Error('Declined on the Covex page.');
          signal.throwIfAborted();
          dispatch.release(body, original, account);
        }),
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
      'steps.due': async () => (await findDue(project, reviews.signal())).map(d => ({
        label: d.rule.label, contract: d.rule.contract, covenant_id: d.inst.covenant_id,
      })),
      'steps.run': ({ label, covenant_id: cid }) => reviews.run(async signal => {
        const eligible = (await findDue(project, signal)).filter(x => x.rule.label === label &&
          x.inst.covenant_id === String(cid || '').toLowerCase());
        if (eligible.length !== 1) throw new Error('Select one current step from this event’s Details.');
        return { txid: await reviewAndRun(project, eligible[0], reviews, signal) };
      }),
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
      'ui.modal': async ({ title, text, ok, cancel }) => ({
        ok: await reviews.ask('prompt', { title, text, ok, cancel, project: eventName }),
      }),
      'ui.haptic': async ({ pattern }) => { try { return !!navigator.vibrate?.(pattern); } catch { return false; } },
      'page.info': async () => infoRef.current(),
      'page.share': (options) => shareEventCard({
        url: shareLink(window.location.origin, pid, covenantId, pageFromParam(searchRef.current.get('page')), paramsFromSearch(searchRef.current)),
        image: shareImageUrl(window.location.origin, apiUrl(`/og-event/${pid}/card.png`)),
      }, options, say),
      ...historyHandlers({ eventId: project.id }),
      'page.params': async ({ params, push, top }) => {
        const next = withParams(searchRef.current, params);
        // A value change is not a page change: the Covex page keeps its scroll unless the site asks for the top.
        keepScrollOnNextNavigation();
        setSearchRef.current(next, { replace: !push });
        if (top) showEventTop();
        return { params };
      },
      'page.route': async () => ({ page: pageFromParam(searchRef.current.get('page')) || 'index.html', params: paramsFromSearch(searchRef.current) }),
      'page.link': async ({ page: pg, params, card }) => ({
        url: shareLink(window.location.origin, pid, covenantId, pg == null ? pageFromParam(searchRef.current.get('page')) : pageFromParam(pg), params),
        ...(card === true ? { image: shareImageUrl(window.location.origin, apiUrl(`/og-event/${pid}/card.png`)) } : {}),
      }),
      'page.back': async () => { window.history.back(); return true; },
      // Covex.backToExplore(): leaves the event for Explore.
      'page.explore': async () => { window.location.assign('/'); return true; },
      // Acknowledge legacy site-kit reports without giving up the host control.
      'page.chrome': async () => true,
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
  }, [project, live, left, frameKey, page, covenantId, ask, askKey, askLeave, chatContext, me, say, store, eventName, reviews, dispatch]);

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
    const readCoins = async () => registryInstances(await getInstancesFull(project.id), project);
    const hub = createDataHub({ eventId: project.id, emit: (name, value) => bridgeRef.current?.emit('data', { name, value }), readCoins, readTip, revalidate:true });
    hubRef.current = hub;
    const stop = startLive({
      url: wsUrl(`/ws/site/${project.id}`),
      send: (type, data) => {
        if (type === 'live') liveState.current = data?.state || 'closed';
        if (type === 'tip') hub.onTip(data);
        if (type === 'coin') hub.onCoin(data);
        bridgeRef.current?.emit(type, data);
        if (type === 'lagged' || type === 'live' && data?.state === 'open') hub.invalidate();
        if ((type === 'coin' || type === 'lagged') && !refresh) {
          refresh = window.setTimeout(() => {
            refresh = null;
            refreshHoldings(version => version + 1);
          }, 400);
        }
      },
      readTip,
      readCoins,
    });
    const resume = () => { if (!document.hidden) hub.invalidate(); };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    return () => { document.removeEventListener('visibilitychange', resume); window.removeEventListener('pageshow', resume); stop(); hub.stop(); if (hubRef.current === hub) hubRef.current = null; if (refresh) window.clearTimeout(refresh); };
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

  const answer = yes => sheet?.answer(yes, () => {
    if (sheet.type === 'chat' && sheet.kind !== 'forget' && walletRef.current?.prepareWalletWindow?.() === false) {
      throw new Error('Allow the wallet window and review this chat action again.');
    }
    return true;
  });
  const chatViewer=wallet.address && !wallet.networkMismatch && wallet.appNetwork==='mainnet'
    ? xonlyOfAddress(wallet.address) : '';
  const keys=recoveryId ? <ChatKeys key={recoveryId+chatViewer} recoveryOnly={!!error} viewer={chatViewer} projectId={recoveryId} keyStore={chatStore}
    onSweep={params=>returnStoredChat(chatContext(),params)}
    onCheckReturn={params=>checkStoredReturn(chatContext(),params)} /> : null;
  const chatReview=chatAsk ? createPortal(<ChatSheet ask={chatAsk} onAnswer={answer} />, document.body) : null;

  if (error) return <main className="ps-page ps-unavailable">
    {chatReview}
    <div className="ps-wrap">
    <h1 className="ps-h1">{error === 'missing' ? 'Event not found' : 'Could not load the event'}</h1>
    <p className="ps-fine">{error === 'missing' ? 'Check the event link or open the listing from Explore.' : 'The event record is unavailable. Try again shortly.'}</p>
    {recoveryId && <MissingEventRecovery key={recoveryId+chatViewer} id={recoveryId}>{keys}</MissingEventRecovery>}
    <Link to="/" className="cs-btn">Back to Explore</Link>
  </div></main>;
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
      {/* Keep the host control outside the creator frame, even when the frame offers a shortcut. */}
      <div className="ps-event-stage">
      <DetailsSheet icon>{project ? <EventDetails project={project} embedded runSteps={<OpenSteps project={project} reviews={reviews} />} deviceKeys={<><DeviceKeys projectId={project.id} />{keys}</>} /> : null}</DetailsSheet>
      <CoinNote ids={[key, ...(project?.record?.roots || []).map((r) => r?.covenant_id)]} />
      {cover && !integrated && (layoutKnown || !live || left) ? <EventCover url={cover} svg={isSvgCover(project.cover)} row={coverRow} /> : null}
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
      </div>
      {toast ? <div className="ps-toast" role="status"><span className="ps-toast-from">From the event:</span> {toast}</div> : null}
      {review ? createPortal(<ReviewSheet review={review} onAnswer={answer} event={project} />, document.body) : null}
      {chatReview}
      {keyAsk ? createPortal(<KeySheet ask={keyAsk} onAnswer={answer} />, document.body) : null}
      {modalAsk ? createPortal(<AskSheet ask={modalAsk} onAnswer={answer} />, document.body) : null}
      {leaveAsk ? createPortal(<LeaveSheet ask={leaveAsk} onAnswer={yes => leaveAsk.answer(yes, () => openOutside(leaveAsk.url))} />, document.body) : null}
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
  const src = useMemo(() => (svg ? (text && row ? renderCoverSvg(text, JSON.parse(key), { reduced }) : '') : url), [svg, text, row, key, url, reduced]);
  if (!src) return <figure className="ps-cover ps-cover-wait" aria-hidden="true" />;
  // a vector cover is drawn inline at the device's full resolution, not as a bitmap.
  if (svg) {
    const vb = svgViewBox(src) || { width: 16, height: 10 };
    return <figure className="ps-cover"><VectorCover svg={src} still={reduced} className="ps-cover-vec" style={{ aspectRatio: `${vb.width} / ${vb.height}` }} /></figure>;
  }
  return <figure className="ps-cover"><img className="ps-cover-img" src={src} alt="" decoding="async" /></figure>;
}
