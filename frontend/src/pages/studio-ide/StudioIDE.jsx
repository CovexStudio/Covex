import { copyDesignValue } from './ideCanvasColor.js';
import { studioPreviewLabel, studioSaveLabel } from '../../components/details/detailsState.js';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { useWallet } from '../../components/WalletContext';
import { readMine, saveMine, listMine } from '../../lib/platform/myCovenants.js';
import { getClaim } from '../../lib/claim/claimApi.js';
import { hydrateClaimedWorkspace } from '../../lib/claim/claimedWorkspace.js';
import { pruneOldStudioDrafts } from '../../lib/storageQuota.js';
import WalletStorageMeter from '../../components/WalletStorageMeter.jsx';
import { draftStorageBytes } from '../../lib/planCapacity.js';
import { checkBundle, pathOk, typeOk, LIMITS, readZipReport, fileLimit, limitText, videoBytesOk, magicProblem, SITE_FILE_TYPES } from '../../lib/platform/bundle.js';
import { isLocalProject } from '../../lib/platform/studioDraftProject.js';
import LocalWorkspace, { LegacyDesign } from './LocalWorkspace.jsx';
import { readDraftCovenant } from '../../lib/platform/studioDrafts.js';
import PublicDesign from './PublicDesign.jsx';
export { default as DraftFunding } from './DraftFunding.jsx';
import { fundedIdentity, inheritedPage, verifiedRoot } from './fundedWorkspace.js';
import LifecycleControls from './LifecycleControls.jsx';
import { SCENES, liveLocalLook, requiresStudioSdk } from './ideLifecycle.js';
import { previewDocument } from './localPreview.js';
import { addressTotal } from './addressDisplay.js';
import { uiManifest, deployEvent, listProjects, getProject } from '../../lib/platform/api.js';
import { clearHandoff } from '../../lib/genesisWorkspace.js';
import { canonical, creatorProof } from '../../lib/platform/publication.js';
import { checkUpdate, publicationRoot } from './publicationRoot.js';
import { buildRecord } from '../../lib/platform/workbench.js';
import { eventPath } from '../../lib/platform/creatorEvents.js';
import { startBridge, outsideUrl, FRAME_ALLOW } from '../../lib/platform/bridge.js';
import { siteStorageHandlers } from '../../lib/platform/siteStorage.js';
import { startLive } from '../../lib/platform/siteLive.js';
import LeaveSheet, { openOutside, AskSheet } from '../../sites/LeaveSheet.jsx';
import { createDataHub, dataHandlers, DATA_FILE } from '../../lib/platform/siteData.js';
import { historyHandlers } from '../../lib/platform/siteHistory.js';
import { frameQuery, shareImageUrl } from '../../lib/platform/siteRoute.js';
import { previewLinks } from './previewLinks.js';
import { qrSvg } from '../../lib/platform/qrSvg.jsx';
import { readTheme, layoutOf } from '../../lib/platform/eventTheme.js';
import { netHandlers } from '../../lib/platform/netBridge.js';
import { getCoin, readTx, getInstances } from '../../lib/platform/api.js';
import { apiUrl, wsUrl } from '../../lib/apiBase.js';
import { readSession, openSession, forgetSession, getWorkspace, viewUrl, readDraftState, listVersions, getVersion } from './ideApi.js';
import {
  createStudioSync, decodeSavedFiles, fileChanges, restoredSettings, reviewCreation, reviewReplacement,
  sameSettings, saveMessage, verifyWorkspace, needsProjectFiles, workspaceSource, workspaceWriter, shouldRestoreFiles,
} from './studioSync.js';
import { starterFiles, isText, encodeFiles, sortPaths, fileIcon, lintSite } from './ideFiles.js';
import { SDK, sdkCompletions, covenantCompletions } from './ideSdk.js';
import { compileSource, readTip, readWorkspaceCoin, addressCoins, kasText } from './ideChain.js';
import { useObservedRead } from '../../components/useObservedRead.js';
import IdeCover from './IdeCover.jsx';
import IdeTerminal from './IdeTerminal.jsx';
import { runLocalJs } from './ideLocalJs.js';
import IdePages from './IdePages.jsx';
import { pageList, HOME } from '../../lib/platform/sitePages.js';
import { benchCompile, runTest } from '../../lib/platform/testBench.js';
import { contractOf, stateOfRedeem } from '../../lib/platform/covenantKit.js';
import IdeStyle from './IdeStyle.jsx';
import IdeData from './IdeData.jsx';
import { isFontFile } from './ideStyle.js';
import { toWoff2 } from './fontConvert.js';
import { COVER_FILE, BLANK_COVER } from './coverCode.js';
import { companionsOf } from '../../lib/platform/companions.js';
import './ide.css';
import ConnectedAccount from '../../components/ConnectedAccount.jsx';

const IdeSettle = lazy(() => import('./IdeSettle.jsx'));
const IdeCrowd = lazy(() => import('./IdeCrowd.jsx'));
// design stream: editor-side tools.
import IdeSearch from './IdeSearch.jsx';
import IdeAssets from './IdeAssets.jsx';
import IdeChecks, { useChecks } from './IdeChecks.jsx';
import IdeShortcuts from './IdeShortcuts.jsx';
import { writeZip } from './ideZip.js';
import IdeCompare from './IdeCompare.jsx';
import { bytesText } from './ideChecks.js';
import { langOf, fileGroups, compiledShape } from './ideCraft.js';
import IdeNotice, { useIdeOpen } from './IdeNotice.jsx';
import { normalizeRule } from '../../lib/platform/keeper.js';
import { feedsToAttesters, feedsProblem } from '../../lib/platform/oracleFeed.js';
import { humanEntryLabel } from '../../lib/entryArgs.js';
import { previewApproval } from '../../lib/platform/previewApproval.js';
import { createEventReviews } from '../../lib/platform/eventReviews.js';
import { quietErr } from './ideTx.js';
import { covenantLife, lifeLabel } from '../../lib/covenantLife.js';
import { pickTool } from './ideBus.js';
import { SIL, plainName, isTsSource, shown, stored, outOf, transpile } from './ideLang.js';
import { fundedPage } from './fundedPage.js';
import './ideDesign.css';
import './ideCraft.css';
import './idePhase2.css';
import './idePolish.css';
import './ideHeader.css';
import './ideFinish.css';
import './ideLook.css';
import './idePhoneFix.css';
import './ideWorkspace.css';
import './studioDesk.css';

const IdeEditor = lazy(() => import('./IdeEditor.jsx'));
const IdeInspect = lazy(() => import('./IdeInspect.jsx'));
const IdeParts = lazy(() => import('./IdeParts.jsx'));
const IdeInspector = lazy(() => import('./IdeInspector.jsx'));
const IdeTokens = lazy(() => import('./IdeTokens.jsx'));
const IdeCanvas = lazy(() => import('./IdeCanvas.jsx'));
const IdeTools = lazy(() => import('./IdeTools.jsx'));
const IdeTx = lazy(() => import('./IdeTx.jsx'));
const IdeSteps = lazy(() => import('./IdeSteps.jsx'));
const IdeSim = lazy(() => import('./IdeSim.jsx'));
const IdeDesign = lazy(() => import('./IdeDesign.jsx'));
const IdeState = lazy(() => import('./IdeTx.jsx').then((m) => ({ default: m.StateView })));

const COVEX_WALLETS = new Set(['Covex', 'CovexWeb']);
const DEVICES = [
  { id: 'phone', label: 'Phone', w: 390, h: 844 },
  { id: 'tablet', label: 'Tablet', w: 768, h: 1024 },
  { id: 'desktop', label: 'Desktop', w: 1440, h: 900 },
  { id: 'tv', label: 'TV', w: 3840, h: 2160 },
  { id: 'compare', label: 'All', w: 1440, h: 900 },
];
export const PHASE2 = true;
const GO_KEYS = { files: 'F', search: 'S', assets: 'A', pages: 'P', design: 'D', style: 'Y', covenant: 'C', tx: 'T', sim: 'M', steps: 'E', data: 'R', sdk: 'K', versions: 'V', publish: 'L', parts: 'B', inspect: 'I', canvas: 'N' };
const ACTIVITIES = [
  { id: 'files', label: 'Files' },
  { id: 'search', label: 'Search' },
  { id: 'assets', label: 'Assets' },
  { id: 'pages', label: 'Pages' },
  { id: 'canvas', label: 'Canvas' },
  { id: 'design', label: 'Themes' },
  { id: 'style', label: 'Style' },
  { id: 'parts', label: 'Parts' },
  { id: 'covenant', label: 'Covenant' },
  { id: 'inspect', label: 'Inspector' },
  { id: 'tx', label: 'Transactions', phase2: true },
  { id: 'sim', label: 'Simulate', phase2: true },
  { id: 'steps', label: 'Steps', phase2: true },
  { id: 'data', label: 'Data' },
  { id: 'sdk', label: 'SDK' },
  { id: 'versions', label: 'Versions' },
  { id: 'publish', label: 'Publish' },
].filter((a) => PHASE2 || !a.phase2).map((a, i) => ({ ...a, key: i < 10 ? String((i + 1) % 10) : '', go: GO_KEYS[a.id] || '' }));
const GUIDE = [
  { at: 'files', title: 'Your files', text: 'index.html, style.css and app.js make your event page. Add images, sounds and fonts under assets.' },
  { at: 'editor', title: 'Write code', text: 'Type Covex. for the SDK and your covenant entries. Check save status before leaving.' },
  { at: 'preview', title: 'See it live', text: 'The preview reloads as you type. Switch between phone, tablet, desktop and TV.' },
  { at: 'covenant', title: 'Your covenant', text: 'Its address, coins, state and spend paths are here. Build, test and sign spends in Transactions.' },
  { at: 'publish', title: 'Publish to Covex', text: 'Add a name, a cover and a short summary. Review the publication request in Covex Wallet. Page review follows.' },
];
const ICONS = {
  canvas: <><rect x="3" y="3" width="18" height="18" rx="2.5" /><rect x="6.5" y="7" width="7" height="5" rx="1" /><circle cx="15.5" cy="15.5" r="2.5" /><path d="M6.5 16.5h4" /></>,
  parts: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><path d="M17.5 14v7M14 17.5h7" /></>,
  inspect: <><circle cx="11" cy="11" r="6.5" /><path d="M20.5 20.5 16 16M8.5 11h5M11 8.5v5" /></>,
  files: <path d="M4 4h7l2 2h7v13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></>,
  assets: <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><circle cx="9" cy="10" r="1.8" /><path d="m4 18 5.5-5.5 4 4 2.5-2.5 4.5 4.5" /></>,
  pages: <><rect x="4" y="3" width="12" height="15" rx="1.5" /><path d="M8 21h11a1 1 0 0 0 1-1V7" /><path d="M7 8h6M7 12h6" /></>,
  covenant: <><path d="M12 3 4 7v5c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V7l-8-4Z" /><path d="m9 12 2 2 4-4" /></>,
  tx: <><path d="M4 7h13l-3-3" /><path d="M20 17H7l3 3" /></>,
  steps: <><circle cx="6" cy="6" r="2" /><circle cx="18" cy="12" r="2" /><circle cx="6" cy="18" r="2" /><path d="M8 6h4a4 4 0 0 1 4 4M8 18h4a4 4 0 0 0 4-4" /></>,
  versions: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
  style: <><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.7-.9 1.4-1.8-.3-.9.3-1.9 1.3-1.9H17a4 4 0 0 0 4-4c0-5.2-4-10.3-9-10.3Z" /><circle cx="7.5" cy="11" r="1.2" /><circle cx="10.5" cy="7" r="1.2" /><circle cx="15.5" cy="8" r="1.2" /></>,
  sdk: <><path d="m8 8-4 4 4 4" /><path d="m16 8 4 4-4 4" /><path d="m13 5-2 14" /></>,
  data: <><ellipse cx="12" cy="6" rx="7" ry="2.6" /><path d="M5 6v6c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6" /><path d="M5 12v6c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6v-6" /></>,
  publish: <><path d="M12 15V4" /><path d="m7 9 5-5 5 5" /><path d="M5 20h14" /></>,
  design: <><path d="M4 20 14.5 9.5" /><path d="m13 5 1.5-2 1.5 2 2.5.5-1.5 2 .5 2.5-2.5-1-2.5 1 .5-2.5-1.5-2Z" /><path d="M19 14v4M17 16h4M6 4v3M4.5 5.5h3" /></>,
  sim: <><circle cx="12" cy="12" r="8.5" /><path d="M10 8.5v7l6-3.5-6-3.5Z" /></>,
};
const Icon = ({ id }) => <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[id]}</svg>;

async function shrinkImage(bytes, max) {
  const bmp = await createImageBitmap(new Blob([bytes]));
  const k = Math.min(1, 3840 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  for (const q of [0.88, 0.8, 0.7, 0.6, 0.5]) {
    const b = await new Promise((r) => c.toBlob(r, 'image/webp', q));
    if (b && b.type === 'image/webp' && b.size <= max) return new Uint8Array(await b.arrayBuffer());
  }
  throw new Error('too large');
}

const now = () => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const openWallet = () => window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
const MOD = isMac ? 'Cmd' : 'Ctrl';

function useMedia(q) {
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return m;
}

export function ideZoom() {
  if (typeof window === 'undefined') return 1;
  const fs = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(fs) && fs > 0 ? fs / 16 : 1;
}

const layoutWidth = () => (typeof window === 'undefined' ? 1440 : window.innerWidth / ideZoom());

function Splitter({ axis, value, min, max, onChange, label }) {
  const start = useRef(null);
  const down = (e) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    start.current = { p: axis === 'x' ? e.clientX : e.clientY, v: value };
  };
  const move = (e) => {
    if (!start.current) return;
    const d = ((axis === 'x' ? e.clientX : e.clientY) - start.current.p) / ideZoom();
    onChange(Math.min(max, Math.max(min, start.current.v + d)));
  };
  const up = () => { start.current = null; };
  const key = (e) => {
    const step = e.shiftKey ? 48 : 16;
    if (e.key === (axis === 'x' ? 'ArrowLeft' : 'ArrowUp')) onChange(Math.max(min, value - step));
    else if (e.key === (axis === 'x' ? 'ArrowRight' : 'ArrowDown')) onChange(Math.min(max, value + step));
    else return;
    e.preventDefault();
  };
  return (
    <div
      className={`ide-split ide-split-${axis}`}
      role="separator"
      tabIndex={0}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}
    />
  );
}

/** The stored card with the cover video set or removed. The server works out derived colours. */
function cardWithVideo(card, video) {
  const base = card && typeof card === 'object' ? { ...card } : {};
  delete base.button_fg;
  if (video) base.video = video; else delete base.video;
  return Object.keys(base).length ? base : null;
}

export default function StudioIDE() {
  const { cid: rawCid = '' } = useParams();
  const cid = /^[0-9a-f]{64}$/.test(String(rawCid).toLowerCase()) ? String(rawCid).toLowerCase() : '';
  useIdeOpen();
  const {address,appNetwork,networkMismatch,activeWalletId} = useWallet();
  const phone = useMedia('(max-width: 899px)');
  if (isLocalProject(rawCid)) return <LocalWorkspace key={rawCid} id={rawCid} phone={phone}
    owner={address} network={networkMismatch ? '' : appNetwork}/>;
  if (!cid) return <Navigate to="/studio?pick=1" replace />;
  const local = readMine(cid);
  if (networkMismatch || (appNetwork && appNetwork !== 'mainnet') || (local?.owner && address !== local.owner)) {
    return createPortal(<div className="ide-root remix-review"><main id="workspace-main" tabIndex={-1} className="studio-restore">
      <h1>Studio</h1><p role="status">Connect the account and network used for this covenant.</p>
      <p>Your local design files and wallet actions stay with that account.</p>
      <PublicDesign key={cid} id={cid}/>
      <div className="ide-row"><Link className="ide-btn" to="/build?mode=spend">Inspect a public output</Link>
      <Link className="ide-btn" to="/studio?new=1">Start a separate design</Link>
      <Link to="/studio">Back to Studio</Link></div>
    </main></div>, document.body);
  }
  return <WorkspaceGate key={[cid,address,appNetwork,activeWalletId].join('/')} cid={cid} />;
}

function WorkspaceGate({ cid }) {
  const local = readMine(cid);
  const draft = readDraftCovenant(cid) || (local?.draft ? local : null);
  if (draft && !fundedIdentity(local)) {
    const target = draft.funded_as || fundedIdentity(listMine().find(row => row.draft_id === cid));
    if (target) return <Navigate to={'/studio/w/' + target} replace />;
    // An ambiguous submission can only resume the original funding review.
    let interrupted = true;
    try { interrupted = localStorage.getItem('covex:studio-funding:' + cid) !== null; }
    catch { /* No reliable evidence of a clear previous attempt. */ }
    if (interrupted) return <Navigate to={'/build?draft=' + cid} replace />;
    return <LegacyDesign id={cid} draft={draft} page={inheritedPage(cid)} />;
  }
  const funded = fundedIdentity(local);
  if (funded && funded !== cid) return <Navigate to={'/studio/w/' + funded} replace />;
  return <Workspace cid={cid} />;
}

// Keyboard formatting, file removal and a following Save can happen before
// React paints. Keep the queue's snapshot in step with each editor action.
function useEditorState(initial) {
  const [value, render] = useState(initial);
  const latest = useRef(value);
  const update = useCallback(next => {
    latest.current = typeof next === 'function' ? next(latest.current) : next;
    render(latest.current);
  }, []);
  return [value, update, latest];
}

function starterFor(entry) {
  const title = plainName(entry?.project_name || entry?.contract);
  return Object.fromEntries(Object.entries(fundedPage(title, entry)).map(([p, text]) => [p, { text }]));
}

function openFiles(files, remix = false) {
  const paths = sortPaths(Object.keys(files));
  const first = remix ? [HOME] : [HOME, 'style.css', 'app.js'];
  const tabs = [...new Set([...first.filter(path => files[path]), ...paths])].slice(0, 3);
  return { tabs, active: !remix && files['app.js'] ? 'app.js' : tabs[0] || '' };
}

function Workspace({ cid }) {
  const wallet = useWallet();
  const me = wallet.address || '';
  const covexWallet = COVEX_WALLETS.has(wallet.activeWalletId);
  const phone = useMedia('(max-width: 899px)');

  const [entry, setEntry, entryRef] = useEditorState(() => readMine(cid));
  const [liveLookup, setLiveLookup] = useState(() => cid && !entry ? 'pending' : 'done');
  // Any inherited draft may contain imported code. Require an explicit
  // workspace sign-in before uploading files or starting its scripts.
  const remix = Boolean(entry?.draft_id);
  const [cloudCopy,setCloudCopy] = useState(null);
  const navigate = useNavigate();
  const editable = !!fundedIdentity(entry) && (!entry.owner || me === entry.owner);

  useEffect(() => {
    try { pruneOldStudioDrafts(globalThis.localStorage, { protectIds: cid ? [cid] : [] }); } catch { /* Storage is unavailable. */ }
  }, [cid]);

  useEffect(() => {
    if (entry?.submission && me && me === entry.owner && wallet.appNetwork === 'mainnet' && !wallet.networkMismatch) clearHandoff(entry);
  }, [entry, me, wallet.appNetwork, wallet.networkMismatch]);

  const [facts, setFacts] = useState(null);
  const [factsErr, setFactsErr] = useState('');
  const [factsBusy, setFactsBusy] = useState(false);
  const life = useMemo(() => (entry?.source ? covenantLife(entry.source) : null), [entry]);
  const [refreshVersion, setRefreshVersion] = useState(1);
  const refreshChain = useCallback(() => setRefreshVersion(n => n + 1), []);
  const address = entry?.address || facts?.address;
  const relocated = entry && !entry.draft && /^[0-9a-f]{64}$/i.test(String(entry.covenant_id || '')) && String(entry.covenant_id).toLowerCase() !== cid;
  const [session, setSession, sessionRef] = useEditorState(() => !me || wallet.appNetwork !== 'mainnet' || remix || (entry?.owner && me !== entry.owner) ? null : readSession(me));
  const [{draft: localDraft, problem: localDraftProblem}] = useState(() => readDraftState(cid, me));
  const [inherited] = useState(() => !entry?.published && !localDraft && !localDraftProblem && inheritedPage(entry?.draft_id, me));
  const [source] = useState(() => workspaceSource({
    draft: localDraft || inherited, problem: localDraftProblem, editable, session,
    published: entry?.published || localDraft?.meta?.event_id, discover: !!me,
    starter: () => starterFor(entry),
  }));
  const [checkingPage, setCheckingPage] = useState(source.discover);
  const [recoveryNote, setRecoveryNote] = useState('');
  const [files, setFiles, filesRef] = useEditorState(source.files);
  const defaultKind = { enabled: false, slug: '', title: '', instance: '', action: 'Join', fields: [], phaseField: '', open: '0', live: '1', done: '2,3' };
  const [meta, setMeta, metaRef] = useEditorState(() => ({
    steps: [], feeds: [], fee_vault: '', name: entry?.project_name || '', summary: '',
    event_id: typeof entry?.published === 'string' && /^[a-f0-9]{64}$/i.test(entry.published) ? entry.published : '',
    ...(localDraft?.meta || inherited?.meta),
    kind: { ...defaultKind, ...((localDraft?.meta || inherited?.meta)?.kind || {}) },
  }));
  const [initial] = useState(() => ({ ...source, meta }));
  const publishedMeta = useRef(null);
  const freshFiles = useRef(null);
  const [adopted, setAdopted, adoptedRef] = useEditorState(false);
  const needsFiles = needsProjectFiles(initial, entry, meta, adopted, localDraftProblem);
  const waitingForFiles = useCallback(() => needsProjectFiles(initial, entryRef.current,
    metaRef.current, adoptedRef.current, localDraftProblem),
  [initial, entryRef, metaRef, adoptedRef, localDraftProblem]);
  const saveLocalFiles = useMemo(() => {
    const write = workspaceWriter(cid, me);
    return (...args) => write({
      ready: !waitingForFiles(), files: filesRef.current, meta: metaRef.current,
    }, ...args);
  }, [cid, me, waitingForFiles, filesRef, metaRef]);
  // Only a resolved project with editable files needs chain reads, compilation
  // and a local runtime. A published preview uses the normal public event URL.
  const resolved = !!cid && editable && !cloudCopy && !entry?.draft && liveLookup === 'done' && !relocated;
  const editorReady = resolved && !needsFiles;
  const observe = useCallback(signal => readWorkspaceCoin(cid, address, false, signal), [cid, address]);
  const chainRead = useObservedRead(observe, editorReady ? refreshVersion : false,
    8000, 18000);
  // A routine refresh of the same outpoint must not disconnect preview requests.
  const coinJson = JSON.stringify(chainRead?.value?.coin ?? null);
  const coin = useMemo(() => JSON.parse(coinJson), [coinJson]);
  const coins = useMemo(() => chainRead?.value?.coins ?? [], [chainRead]);
  const tip = chainRead?.value?.tip ?? null;
  const [incoming, setIncoming] = useState(null);
  const previewRequests = useMemo(() => previewApproval(setIncoming), []);
  const [tabs, setTabs] = useState(() => openFiles(files, remix).tabs);
  const [active, setActive] = useState(() => openFiles(files, remix).active);
  const [sessionBusy, setSessionBusy] = useState(false);
  const activeAddress = useRef(me);
  const authority = useMemo(() => ({ me, network: wallet.appNetwork, mismatch: wallet.networkMismatch,
    walletId: wallet.activeWalletId }), [me, wallet.appNetwork, wallet.networkMismatch, wallet.activeWalletId]);
  const activeAuthority = useRef(null);
  useLayoutEffect(() => {
    activeAddress.current = me;
    activeAuthority.current = authority;
    return () => { activeAddress.current = ''; activeAuthority.current = null; };
  }, [me, authority]);
  const [view, setView] = useState('');
  const [rev, setRev] = useState(0);
  const [saveState, setSaveState] = useState(() => localDraft ? 'local' : 'pending');
  const [saveProblem, setSaveProblem] = useState('');
  const [reopen, setReopen] = useState(0);
  const [dirty, setDirty, dirtyRef] = useEditorState(() => new Set());
  const remote = useRef(null);
  const seenRemote = useRef(false);
  const syncIssue = useRef(null);
  const saveTurn = useRef(0);
  const removals = useRef(new Set());
  const [device, setDevice] = useState(() => (typeof window !== 'undefined' && window.innerWidth < 900 ? 'phone' : 'desktop'));
  const [zoom, setZoom] = useState('fit');
  const [autoReload, setAutoReload] = useState(true);
  const [frameKey, setFrameKey] = useState(0);
  const [scene, setScene] = useState('');
  // Give each saved static screen a fresh opaque sandbox without restarting the live preview.
  const [screenRevision, setScreenRevision] = useState(0);
  useEffect(() => { if (!files['index.html']?.text) setScene(''); }, [files]);
  const canvasMemory = useRef(null);
  const rememberDesign = useCallback(state => { canvasMemory.current = state; }, []);
  const [startCanvas] = useState(() => editorReady && !!files['covex-canvas.json']);
  const [activity, setActivity] = useState(startCanvas ? 'canvas' : 'files');
  const [sideOpen, setSideOpen] = useState(() => startCanvas || layoutWidth() >= 1120);
  const [bottomOpen, setBottomOpen] = useState(false);
  const [layout, setLayout] = useState('split');
  const [moreTools, setMoreTools] = useState(false);
  const [wrap, setWrap] = useState(() => {
    try { return localStorage.getItem('covex:studio-wrap') !== 'off'; } catch { return true; }
  });
  const canvasOpen = !phone && activity === 'canvas' && sideOpen;
  const mode = canvasOpen ? 'canvas' : layout;
  const chooseLayout = (next) => {
    if (next === 'canvas') {
      setActivity('canvas'); setSideOpen(true);
      if (phone) setMTab('side');
    } else {
      if (activity === 'canvas') setActivity('files');
      setLayout(next);
      if (phone) setMTab(next === 'preview' ? 'preview' : 'code');
    }
  };
  const toggleWrap = () => {
    setWrap(!wrap);
    try { localStorage.setItem('covex:studio-wrap', wrap ? 'off' : 'on'); } catch { /* Session only. */ }
  };
  useEffect(() => {
    // CodeMirror remeasures wrapped lines and the selection after a layout change.
    const frame = requestAnimationFrame(() => editorApi.current?.view?.requestMeasure());
    return () => cancelAnimationFrame(frame);
  }, [wrap, mode, phone]);
  const [bottomTab, setBottomTab] = useState('console');
  const [sideW, setSideW] = useState(248);
  const [previewW, setPreviewW] = useState(() => Math.round(layoutWidth() * 0.4));
  useEffect(() => {
    if (!phone) setPreviewW(width => width < 300 ? Math.max(300, Math.round(layoutWidth() * 0.4)) : width);
  }, [phone]);
  const [bottomH, setBottomH] = useState(190);
  // The terminal opens tall enough to read a few commands and their answers.
  useEffect(() => { if (bottomTab === 'terminal') setBottomH((h) => (h < 280 ? 280 : h)); }, [bottomTab]);
  const [logs, setLogs] = useState([]);
  // Terminal, pages and the preview simulation (owner 2026-12-09).
  const [termLines, setTermLines] = useState([]);
  const [previewPage, setPreviewPage] = useState(HOME);
  // Route values of the preview page (increment 2). They enter the frame address only when a page opens.
  const [previewQuery, setPreviewQuery] = useState('');
  const routeRef = useRef({});
  const previewPageRef = useRef(HOME);
  previewPageRef.current = previewPage;
  const openPreview = (pg, params = {}) => { if (!phone && (mode === 'code' || canvasOpen)) chooseLayout('split'); setScene(''); routeRef.current = params; setPreviewQuery(frameQuery(params)); setPreviewPage(pg); };
  const [sim, setSimState] = useState({ daa: '', wallet: undefined });
  const simRef = useRef(sim);
  simRef.current = sim;
  const replWait = useRef(new Map());
  const bridgeStop = useRef(null);
  const benchRef = useRef({ key: '', compiled: null });
  const pageLayout = useRef('plain');
  const [cursor, setCursor] = useState({ line: 1, col: 1, lines: 1 });
  const [fontSize, setFontSize] = useState(() => {
    try {
      const px = Number(localStorage.getItem('covex:studio-font'));
      if (px >= 11 && px <= 22) return px;
    } catch { /* Private browsing. */ }
    return 13.5;
  });
  useEffect(() => {
    try { localStorage.setItem('covex:studio-font', String(fontSize)); } catch { /* Session only. */ }
  }, [fontSize]);
  const [cover, setCover] = useState(null);
  // The cover video: null keeps what the stored event has, '' removes it, a path sets it.
  const [coverVideo, setCoverVideo] = useState(null);
  const [publish, setPublish] = useState({ busy: false, progress: '', err: '', done: null });
  const [quotaBlocked, setQuotaBlocked] = useState(false);
  // Site files ({ text } or { bytes }) plus the chosen cover, in exact bytes.
  const pendingDraftBytes = useMemo(() => draftStorageBytes(files, cover), [files, cover]);
  const [guide, setGuide] = useState(-1);
  useEffect(() => { if (guide >= 0) setSideOpen(true); }, [guide]);
  const [mTab, setMTab] = useState(() => (startCanvas ? 'side' : 'code'));
  const [newFile, setNewFile] = useState(null);
  const tsTimers = useRef({});
  const [styleMode, setStyleMode] = useState('element');
  const [tsErr, setTsErr] = useState({});
  const [silText, setSilText] = useState(null);
  const [silOut, setSilOut] = useState({ busy: false, text: '', ok: null });
  const silKey = 'covex:studio-sil:' + String(cid || 'new').slice(0, 64);
  const readSil = () => { try { const v = localStorage.getItem(silKey); if (v !== null) return v; } catch { void 0; } return entry?.source || ''; };
  useEffect(() => { if (silText === null) return; try { if (silText === (entry?.source || '')) localStorage.removeItem(silKey); else localStorage.setItem(silKey, silText); } catch { void 0; } }, [silText, silKey, entry]);
  const compileSil = async () => {
    setSilOut({ busy: true, text: 'Compiling with the Build compiler', ok: null });
    try {
      const f = await compileSource(silText || '', entry?.constructor_args);
      const l = covenantLife(silText || '');
      const same = facts && f.scriptHex && facts.scriptHex && f.scriptHex === facts.scriptHex;
      setSilOut({ busy: false, ok: true, text: f.contract + ': ' + f.size + ' bytes, ' + f.entries.length + ' entries' + (l.issues.length ? ', ' + l.issues.length + ' spend path ' + (l.issues.length === 1 ? 'warning' : 'warnings') : '') + (facts ? (same ? '. Same script as this covenant.' : '. This script differs from the funded covenant. Review it separately in Build.') : '.') });
      log('ok', 'covenant.sil compiled: ' + f.contract + ', ' + f.size + ' bytes.');
    } catch (e) { setSilOut({ busy: false, ok: false, text: String(e.message || e).slice(0, 400) }); log('error', 'covenant.sil: ' + String(e.message || e).slice(0, 300)); }
  };
  const [confirmDel, setConfirmDel] = useState('');
  const [palette, setPalette] = useState(false);
  const goArm = useRef(0);
  const [keysOpen, setKeysOpen] = useState(false);
  const [syntax, setSyntax] = useState({});
  const [fmtSave, setFmtSave] = useState(() => { try { return localStorage.getItem('covex:studio-format-save') === '1'; } catch { return false; } });
  const handlersRef = useRef({});
  const [landscape, setLandscape] = useState(false);
  const [toast, setToast] = useState('');

  const states = useRef(new Map());
  const editorApi = useRef(null);
  const frameRef = useRef(null);
  const previewBox = useRef(null);
  const [boxSize, setBoxSize] = useState({ w: 600, h: 600 });
  const memStore = useRef(new Map());
  const [previewSheet, setPreviewSheet] = useState(null);
  const prompts = useMemo(() => createEventReviews(setPreviewSheet), []);
  const modalAsk = previewSheet?.type === 'prompt' ? previewSheet : null;
  const leaveAsk = previewSheet?.type === 'link' ? previewSheet : null;
  const liveState = useRef('closed');
  const uploadRef = useRef(null);

  const log = useCallback((kind, text, data) => {
    setLogs((l) => [...l.slice(-399), { id: `${Date.now()}-${Math.random()}`, at: now(), kind, text: String(text).slice(0, 500), data }]);
  }, [setLogs]);

  useEffect(() => {
    if (!editorReady) return undefined;
    let live = true;
    (async () => {
      const src = entry;
      if (!src?.source && !src?.artifact) return;
      setFactsBusy(true);
      try {
        const f = await compileSource(src.source, src.constructor_args, src.artifact);
        if (live) { setFacts(f); log('info', `Compiled ${f.contract}: ${f.size} bytes, ${f.entries.length} entries.`); }
      } catch (e) {
        if (live) setFactsErr(String(e.message || e));
      } finally { if (live) setFactsBusy(false); }
    })();
    return () => { live = false; };
  }, [editorReady, cid, entry, log]);

  // Opened by its funding transaction id: the workspace lives under the covenant id (design stream).
  useEffect(() => { const k = String(entry?.covenant_id || '').toLowerCase(); if (entry && !entry.draft && /^[0-9a-f]{64}$/.test(k) && k !== String(cid || '').toLowerCase()) navigate(`/studio/w/${k}`, { replace: true }); }, [entry, cid, navigate]);


  // A published event opened in a browser with no copy of it (signed out, a new device, or opened by
  // its event id): find it among published events, then open its covenant, source and name.
  // Signed in, the Covex workspace is the source of the files.
  useEffect(() => {
    if (liveLookup !== 'pending') return undefined;
    let live = true;
    (async () => {
      // A covenant claimed in Build, opened in a browser with no saved copy of it (Open Studio right
      // after the claim, a fresh browser, or a direct visit): open it for the wallet that claimed it.
      try {
        const claimed = await hydrateClaimedWorkspace(cid, me, { fetchClaim: getClaim });
        if (!live) return;
        if (claimed) { setEntry(claimed); setLiveLookup('done'); return; }
      } catch { /* not a claimed covenant of this wallet: look among published events */ }
      try {
        const list = await listProjects(me ? {owner:me} : {}).catch(() => []);
        const hit = list.find((p) => p.id === cid) || list.find((p) => (p.record?.roots || []).some((r) => r.covenant_id === cid));
        if (!hit) return;
        const full = await getProject(hit.id).catch(() => null);
        const r = full?.record;
        if (!live || !r || full.id !== hit.id || creatorProof(full) !== true) return;
        const roots = r.roots || [];
        const root = roots.find((x) => x.covenant_id === cid) || roots.find((x) => x.covenant_id) || null;
        const con = root ? (r.contracts || []).find((c) => c.name === root.contract) : null;
        const rootCid = String(root?.covenant_id || '').toLowerCase();
        setMeta((m) => ({
          ...m,
          name: m.name || r.name || '',
          summary: m.summary || r.summary || '',
          event_id: m.event_id || full.id,
          kind: m.kind?.enabled ? m.kind : (r.kind ? {
            enabled: true,
            slug: r.kind.slug || '',
            title: r.kind.title || '',
            instance: r.kind.instance || '',
            action: r.kind.action || 'Join',
            fields: Array.isArray(r.kind.fields) ? r.kind.fields : [],
            phaseField: r.kind.phases?.field || '',
            open: Array.isArray(r.kind.phases?.open) ? r.kind.phases.open.join(',') : '0',
            live: Array.isArray(r.kind.phases?.live) ? r.kind.phases.live.join(',') : '1',
            done: Array.isArray(r.kind.phases?.done) ? r.kind.phases.done.join(',') : '2,3',
          } : m.kind),
        }));
        publishedMeta.current = metaRef.current;
        // The event's own files stay with its owner: Covex serves them only inside the event page frame,
        // so they open here from the Covex workspace once the owner signs in with Covex Wallet.
        if (!sessionRef.current) {
          const note = `${r.name || 'This event'} is published. Sign in with the owner’s Covex Wallet to look for saved files.`;
          log('info', note);
          setToast(note);
        }
        if (con?.source && rootCid && Number.isSafeInteger(root.index)) setEntry({ covenant_id: rootCid, txid: root.txid, index: root.index, owner: full.owner_address, contract: con.name, source: con.source, constructor_args: con.ctor_args || con.ctorArgs || [], published: full.id });
      } catch (e) {
        if (live) log('error', `Finding the published event: ${e.message || e}`);
      } finally { setLiveLookup('done'); }
    })();
    return () => { live = false; };
  }, [liveLookup, cid]); // eslint-disable-line react-hooks/exhaustive-deps

  const chainSeen = useRef({ coin: '', coins: null });
  useEffect(() => {
    if (!chainRead?.value?.checked) return;
    const c = chainRead.value.coin;
    const key = c?.observed ? c.tx_id + ':' + c.index : '';
    const seen = chainSeen.current;
    const list = chainRead.value.coins;
    if (seen.cid === cid) {
      if (seen.coin && key && key !== seen.coin) log('chain', 'New covenant output ' + key.slice(0, 12) + '… holds ' + kasText(c.value_sompi) + '.');
      else if (seen.coin && c?.unspent === false) log('chain', 'The recorded output is spent. No successor has been verified yet.');
      const before = new Set(seen.coins);
      for (const x of list) {
        if (!before.has(x.txid + ':' + x.index)) log('chain', 'New output at this address. ' + kasText(x.sompi) + ' in ' + x.txid.slice(0, 12) + '…');
      }
    }
    chainSeen.current = { cid, coin: key, coins: list.map(x => x.txid + ':' + x.index) };
  }, [chainRead, cid, log]);

  useEffect(() => {
    if (!session || (!entry?.draft && (!entry?.owner || me === entry.owner))) return;
    setSession(null);
  }, [session, me, entry?.owner, entry?.draft, setSession]);

  const signIn = async () => {
    if (entry?.owner && me && me !== entry.owner) { setToast("Connect the account that funded this covenant."); return; }
    if (!me) { openWallet(); return; }
    if (!covexWallet) { setToast('Studio uses Covex Wallet. Connect Covex Wallet to sign in.'); openWallet(); return; }
    setSessionBusy(true);
    try {
      if (remix && !waitingForFiles()) {
        const accepted = await prompts.ask('prompt', {
          title: 'Save this copy to Covex?',
          text: 'Signing in uploads this local workspace to Covex. Review the files first. Running page scripts is a separate choice.',
          ok: 'Continue to sign in', cancel: 'Keep local',
        });
        if (!accepted) return;
      }
      if (me !== activeAddress.current) throw new Error('The active wallet changed. Sign in again.');
      const s = await openSession(me, wallet.signMessage, () => activeAuthority.current === authority);
      if (me !== activeAddress.current) throw new Error('The active wallet changed. Sign in again.');
      setSession(s);
      log('ok', 'Signed in. Checking saved files for this wallet.');
    } catch (e) {
      if (quietErr(e)) return;
      log('error', `Sign in did not finish: ${e.message || e}`);
      setToast(String(e.message || e));
    } finally { setSessionBusy(false); }
  };

  const startWithFiles = useCallback((local, explicit) => {
    const next = starterFor(local);
    const opened = openFiles(next);
    if (!explicit) freshFiles.current = next;
    setFiles(next);
    setTabs(opened.tabs);
    setActive(opened.active);
    setActivity('canvas');
    setSideOpen(true);
    setMTab('side');
    if (explicit) setDirty(new Set(Object.keys(next)));
    setAdopted(true);
  }, [setAdopted, setDirty, setFiles]);

  const adoptStarter = () => {
    if (!resolved || checkingPage || sessionBusy || (sessionRef.current && !syncIssue.current) ||
        localDraftProblem || !waitingForFiles()) return;
    const warning = entry?.published || metaRef.current.event_id ? ' Publishing an update later will replace the published page.' : '';
    if (!window.confirm('Start a new local draft? The starter files do not contain the original page.' + warning)) return;
    // A failed lookup grants no permission to sync the replacement.
    setSession(null);
    syncIssue.current = null;
    setSaveProblem('');
    setSaveState('pending');
    startWithFiles(entryRef.current, true);
    setToast('Editing a local draft. No changes were published.');
  };

  const readEditor = useCallback(() => ({
    files: filesRef.current, meta: metaRef.current, dirty: dirtyRef.current, removals: removals.current,
  }), [filesRef, metaRef, dirtyRef]);

  const recordFailure = useCallback(error => {
    const message = String(error?.message || error).slice(0, 360);
    syncIssue.current = error;
    setSaveProblem(message);
    setSaveState('error');
    log('error', 'Save failed. ' + message);
    if (error?.status === 401 && sessionRef.current) {
      forgetSession(sessionRef.current.address);
      setView('');
      setRev(0);
      setSession(null);
    }
  }, [log, sessionRef, setSession]);

  const flushAll = useCallback(async (action = {}) => {
    if (waitingForFiles()) throw new Error('Open the saved project or choose starter files before saving.');
    const target = remote.current;
    const signedIn = sessionRef.current;
    const current = () => activeAuthority.current === authority && sessionRef.current === signedIn &&
      remote.current === target && fundedIdentity(entryRef.current) === cid &&
      (!entryRef.current.owner || entryRef.current.owner === me);
    if (!current() || authority.mismatch || (authority.network && authority.network !== 'mainnet')) {
      throw new Error('Review the workspace account and network before saving.');
    }
    const turn = ++saveTurn.current;
    try {
      if (syncIssue.current) throw syncIssue.current;
      const startFiles = filesRef.current;
      const startMeta = metaRef.current;
      let localSaved = saveLocalFiles(cid, startFiles, startMeta, me);
      if (!signedIn) {
        if (action.requireRemote || action.exact) throw new Error('Sign in again before saving this version.');
        if (!localSaved) throw new Error('This browser could not save the draft. Keep this tab open and export a ZIP before reloading.');
        setSaveState('local');
        return { local: true };
      }
      if (!target || target.session !== signedIn || target.authority !== authority) {
        throw new Error('Wait for Studio to open the saved workspace, then save again.');
      }
      setSaveState('saving');
      const result = await target.queue.flush(action);
      if (!current() || target.queue.pending()) throw new Error('The active draft changed. Review it before continuing.');
      if (turn === saveTurn.current) {
        if (startFiles !== filesRef.current || startMeta !== metaRef.current) {
          localSaved = saveLocalFiles(cid, filesRef.current, metaRef.current, me);
        }
        setSaveState('saved');
        if (!localSaved) setToast('Saved to Covex. This browser could not keep a backup. Export a ZIP for a local copy.');
      }
      return result;
    } catch (error) {
      if (current() && turn === saveTurn.current && (!signedIn || target)) recordFailure(error);
      throw error;
    }
  }, [authority, sessionRef, entryRef, cid, me, filesRef, metaRef, saveLocalFiles, recordFailure, setToast, waitingForFiles]);

  const requestSave = useCallback(async () => {
    try {
      const message = await saveMessage(flushAll, 'Saved by hand');
      log('ok', message);
      setToast(message);
    } catch (e) { setToast(String(e.message || e)); }
  }, [flushAll, log, setToast]);

  const versionApi = useMemo(() => ({
    listVersions, getVersion, snapshot: label => flushAll({ label, requireRemote: true }),
  }), [flushAll]);

  const retrySave = () => {
    if (!session && syncIssue.current?.status === 401) {
      setToast('Sign in with the workspace account to compare your saved files.');
      return;
    }
    syncIssue.current = null;
    setSaveProblem('');
    if (session) {
      // A response may have been lost after the server committed. Reopen
      // first, then compare without guessing the next revision or replaying.
      setSaveState('saving');
      setReopen(n => n + 1);
    } else {
      flushAll().catch(e => setToast(String(e.message || e)));
    }
  };

  useEffect(() => {
    if (liveLookup === 'pending' || !session || !cid || !me || session.address !== me || authority.network !== 'mainnet' ||
        authority.mismatch || (entryRef.current?.owner && me !== entryRef.current.owner)) return undefined;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && activeAuthority.current === authority &&
      sessionRef.current === session && (!entryRef.current?.owner || entryRef.current.owner === me);
    const options = { current, signal: controller.signal };
    const separate = () => {
      setSession(null);
      setView('');
      setRev(0);
      setSaveState('pending');
      setToast('Kept the two projects separate. Export this browser copy to keep a backup.');
    };
    syncIssue.current = null;
    setSaveProblem('');
    setSaveState('saving');
    setView('');
    setRev(0);
    (async () => {
      try {
        let project = null;
        try { project = await getWorkspace(session.token, cid, controller.signal); }
        catch (error) { if (error.status !== 404 || error.code !== 'none') throw error; }
        if (!current()) return;
        let local = entryRef.current || readMine(cid);
        let baseMeta = null;
        if (project) {
          verifyWorkspace(project, cid, me);
          seenRemote.current = true;
          const saved = decodeSavedFiles(project);
          const covenant = project.meta.covenant;
          if (covenant?.draft) {
            if (local || covenant.funded_as || !covenant.source ||
                localStorage.getItem('covex:studio-funding:' + cid) !== null) {
              throw new Error('Review the original draft with its account in Build.');
            }
            const texts = {}, assets = {};
            for (const [path, file] of Object.entries(saved)) {
              if (file.bytes) assets[path] = project.data[path];
              else texts[path] = file.text;
            }
            if (!Object.hasOwn(texts, 'index.html')) throw new Error('The saved draft has no index.html.');
            setSession(null);
            setCloudCopy({ draft: covenant, page: { files: texts, assets, meta: { name: project.meta.name } } });
            return;
          }
          if (covenant && !local) {
            local = covenant;
            setEntry(local);
            saveMine({ ...local });
          }
          if (fundedIdentity(local) !== cid) throw new Error('Open the original covenant before editing this workspace.');
          baseMeta = restoredSettings(project.meta, publishedMeta.current || initial.meta);
          const draft = readEditor();
          const waiting = waitingForFiles();
          const restore = shouldRestoreFiles({
            initial, discovered: publishedMeta.current, fresh: freshFiles.current, draft, saved,
            waiting, remix: !!local.draft_id,
          });
          const changed = fileChanges(saved, draft.files);
          const settingsChanged = !sameSettings(baseMeta, draft.meta);
          if (local.draft_id && (covenant?.source !== local.source ||
              JSON.stringify(covenant?.constructor_args) !== JSON.stringify(local.constructor_args) ||
              (!waiting && (project.meta.event_id || changed.length || settingsChanged)))) {
            if (waiting) throw new Error('The saved project uses a different covenant. Open the original project to review its files.');
            separate();
            return;
          }
          if (restore) {
            states.current.clear();
            setFiles(saved);
            setMeta(baseMeta);
            setAdopted(true);
            const opened = openFiles(saved);
            setTabs(opened.tabs);
            setActive(opened.active);
            setActivity('files');
            setMTab('code');
            setDirty(new Set());
            removals.current.clear();
          } else if (changed.length || settingsChanged) {
            const review = await reviewReplacement({ project, saved, read: readEditor,
              ask: (type, fields) => prompts.ask(type, fields, controller.signal), session, cid, options });
            if (!current()) return;
            if (!review) { separate(); return; }
            removals.current = new Set(review.removals);
            setDirty(new Set(review.changes));
          } else {
            setDirty(new Set());
            removals.current.clear();
          }
          setView(project.view);
          setRev(project.rev);
        } else {
          if (fundedIdentity(local) !== cid) { setSession(null); return; }
          if (waitingForFiles()) {
            setSession(null);
            setSaveState('pending');
            setRecoveryNote('No saved files were found for this account. Check the original browser or device for your draft.');
            return;
          }
          const accepted = await reviewCreation({
            published: Boolean(local.published || metaRef.current.event_id), reopened: reopen > 0 || seenRemote.current,
            read: readEditor, ask: (type, fields) => prompts.ask(type, fields, controller.signal),
          });
          if (!current()) return;
          if (!accepted) { separate(); return; }
          setDirty(new Set(Object.keys(filesRef.current)));
          removals.current.clear();
        }
        if (!current()) return;
        const queue = createStudioSync({
          cid, entry: local, owner: me, network: authority.network, session, project, baseMeta,
          read: readEditor, ...options,
          onRevision: next => { seenRemote.current = true; setView(next.view); setRev(next.rev); },
          acceptFile: (path, file) => {
            if (!current() || filesRef.current[path] !== file) return;
            removals.current.delete(path);
            setDirty(paths => { const next = new Set(paths); next.delete(path); return next; });
          },
        });
        remote.current = { session, authority, queue };
        if (queue.pending()) await flushAll();
        else {
          if (!saveLocalFiles(cid, filesRef.current, metaRef.current, me)) {
            setToast('Opened the saved workspace. Export a ZIP to keep a local backup.');
          }
          setSaveState('saved');
        }
        if (current()) log('info', 'Workspace opened at revision ' + queue.revision().rev + '.');
      } catch (error) {
        if (current() && !syncIssue.current) recordFailure(error);
      }
    })();
    return () => {
      controller.abort();
      remote.current = null;
    };
  }, [session, cid, me, authority, reopen, prompts, readEditor, flushAll, recordFailure, initial, liveLookup,
    saveLocalFiles, setDirty, setEntry, setFiles, setMeta, setSession, sessionRef, entryRef, filesRef, metaRef, log,
    setAdopted, localDraftProblem, waitingForFiles]);

  // Keep the latest browser copy on suspension. Lifecycle handlers never
  // launch an upload, snapshot, wallet action or conflict resolution.
  useEffect(() => {
    if (!editorReady) return;
    const preserve = () => {
      if (waitingForFiles()) return;
      if (dirtyRef.current.size || remote.current?.queue.pending() ||
          (metaRef.current !== initial.meta && metaRef.current !== publishedMeta.current)) {
        saveLocalFiles(cid, filesRef.current, metaRef.current, me);
      }
    };
    const hidden = () => { if (document.hidden) preserve(); };
    window.addEventListener('pagehide', preserve);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', preserve);
      document.removeEventListener('visibilitychange', hidden);
      preserve();
    };
  }, [cid, editorReady, me, initial, dirtyRef, filesRef, metaRef, saveLocalFiles, waitingForFiles]);

  // Exactly one debounce for metadata and files. Any failed request remains
  // visible until the creator chooses to reopen and compare the saved draft.
  useEffect(() => {
    if (!editorReady) return;
    const unchangedMeta = initial.meta === meta || publishedMeta.current === meta;
    if (syncIssue.current) {
      if (!dirty.size && unchangedMeta) return;
      const timer = setTimeout(() => saveLocalFiles(cid, files, meta, me), 650);
      return () => clearTimeout(timer);
    }
    if (session ? !remote.current?.queue.pending() :
        ((initial.files === files || freshFiles.current === files) && unchangedMeta && !dirty.size)) return;
    setSaveState(previous => previous === 'saving' ? previous : 'pending');
    const timer = setTimeout(() => {
      flushAll().catch(e => setToast(String(e.message || e)));
    }, 650);
    return () => clearTimeout(timer);
  }, [files, dirty, flushAll, editorReady, initial, meta, session, saveLocalFiles, me, cid]);

  const restoreFiles = async (version, displayed) => {
    const reviewed = readEditor();
    if (reviewed.files !== displayed) throw new Error('The current files changed. Compare this version again.');
    const accepted = await prompts.ask('prompt', {
      title: 'Restore the files from version ' + version.n + '?',
      text: 'Keep a version of your current files first. Restoring replaces the files in this tab and removes files missing from the selected version. Your current settings stay in place.',
      ok: 'Keep a version and restore', cancel: 'Keep current files',
    });
    if (!accepted) return false;
    const unchanged = () => filesRef.current === reviewed.files && metaRef.current === reviewed.meta &&
      sessionRef.current === session && activeAuthority.current === authority;
    if (!unchanged()) throw new Error('The workspace changed. Compare this version again.');
    await flushAll({ label: 'Before restoring version ' + version.n, requireRemote: true });
    if (!unchanged()) throw new Error('The workspace changed. Compare this version again.');
    const next = version.decoded;
    const changed = fileChanges(reviewed.files, next);
    removals.current = new Set(changed.filter(path => !Object.hasOwn(next, path)));
    states.current.clear();
    setFiles(next);
    setDirty(new Set(changed));
    const tabs = ['index.html', 'style.css', 'app.js'].filter(p => next[p]);
    setTabs(tabs.length ? tabs : sortPaths(Object.keys(next)).slice(0, 3));
    setActive(next['app.js'] ? 'app.js' : Object.keys(next)[0] || '');
    await flushAll({ requireRemote: true });
    return true;
  };

  const setText = (p, text) => {
    if (p === SIL) { setSilText(text); return; }
    setFiles((f) => ({ ...f, [p]: { text } }));
    if (isTsSource(p)) {
      clearTimeout(tsTimers.current[p]);
      tsTimers.current[p] = setTimeout(() => {
        transpile(p, text).then((code) => { const o = outOf(p); setFiles((f) => ({ ...f, [o]: { text: code } })); setDirty((d) => new Set(d).add(o)); setTsErr((m) => ({ ...m, [p]: '' })); }).catch((e) => setTsErr((m) => ({ ...m, [p]: String(e.message || e).slice(0, 300) })));
      }, 450);
    }
    setDirty((d) => new Set(d).add(p));
    if (saveState === 'saved') setSaveState('pending');
  };

  const openTab = (p) => {
    if (!phone && (canvasOpen || mode === 'preview')) chooseLayout('split');
    if (p === SIL && silText === null) setSilText(readSil());
    setTabs((t) => (t.includes(p) ? t : [...t, p]));
    setActive(p);
    if (phone) setMTab('code');
  };
  const closeTab = (p) => {
    setTabs((t) => {
      const n = t.filter((x) => x !== p);
      if (active === p) setActive(n[n.length - 1] || '');
      return n;
    });
  };

  const addFile = (name) => {
    const p = stored(String(name || '').trim().replace(/^\/+/, ''));
    if (!pathOk(p) || !typeOk(p)) { setToast('Use letters, digits, dot, dash and folders, ending in a file type Covex carries, such as .html, .css, .js, .json, .csv, .glsl or .txt.'); return false; }
    if (files[p]) { setToast(`${p} is already there.`); return false; }
    if (Object.keys(files).length >= LIMITS.files) { setToast(`A project has up to ${LIMITS.files} files.`); return false; }
    setFiles((f) => ({ ...f, [p]: { text: '' } }));
    setDirty((d) => new Set(d).add(p));
    openTab(p);
    log('info', `Added ${p}.`);
    return true;
  };
  // Style tools put their CSS or SVG at the cursor of the open code file.
  const insertCode = (text) => {
    const v = editorApi.current?.view;
    if (!v || !active || !isText(active) || !files[active]) {
      void copyDesignValue(text, setToast, undefined, {
        success: 'Code copied. Open a file to insert it.',
        failure: 'Copy failed. Open a code file to insert the code directly.',
      });
      return false;
    }
    v.dispatch(v.state.replaceSelection(text));
    v.focus();
    log('ok', `Inserted into ${active}.`);
    return true;
  };
  // Writes a whole text file from a tool (the Data panel's covex-data.json).
  const writeQuiet = (path, text) => {
    setFiles((f) => ({ ...f, [path]: { text } }));
    setDirty((d) => new Set(d).add(path));
  };
  const writeTextFile = (path, text) => {
    setFiles((f) => ({ ...f, [path]: { text } }));
    setDirty((d) => new Set(d).add(path));
    log('info', `Updated ${path} in this draft.`);
  };
  // Start blank. The three page files go back to a plain page; every other file stays,
  // and a version is kept first when signed in, so nothing is lost.
  const startBlank = async () => {
    const msg = 'Start blank? index.html, style.css and app.js go back to a plain page. Your other files stay. ' + (session ? 'A version of the current files is kept first, so you can open it again in Versions.' : 'You are not signed in, so export a .zip first if you want a copy.');
    if (typeof window !== 'undefined' && !window.confirm(msg)) return;
    if (session) {
      try { await flushAll({ label: 'Before Start blank', requireRemote: true }); } catch (e) { log('error', `Version: ${e.message || e}. Nothing was changed.`); return; }
    }
    const fresh = starterFiles(plainName(facts?.contract || entry?.contract));
    setFiles((f) => { const n = { ...f }; for (const [p, text] of Object.entries(fresh)) n[p] = { text }; return n; });
    setDirty((d) => { const n = new Set(d); for (const p of Object.keys(fresh)) n.add(p); return n; });
    log('ok', 'Started blank. index.html, style.css and app.js are a plain page again.');
    setToast('Started blank. Your other files are unchanged.');
  };
  const writeCoverCode = () => {
    if (!files[COVER_FILE]) {
      setFiles((f) => ({ ...f, [COVER_FILE]: { text: BLANK_COVER } }));
      setDirty((d) => new Set(d).add(COVER_FILE));
      log('info', `Added ${COVER_FILE}. Write the cover there; it is drawn as you type.`);
    }
    openTab(COVER_FILE);
  };
  const removeFile = (p) => {
    const next = { ...filesRef.current };
    delete next[p];
    removals.current.add(p);
    filesRef.current = next;
    setFiles(next);
    dirtyRef.current = new Set(dirtyRef.current).add(p);
    setDirty((d) => new Set(d).add(p));
    saveLocalFiles(cid, next, metaRef.current, me);
    closeTab(p);
    states.current.delete(p);
    if (p === 'covex-canvas.json' && activity === 'canvas') setActivity('files');
    log('info', `Deleted ${p}.`);
  };
  // Jump to a line in a file (Search, Checks). The editor mounts lazily, so wait for its view.
  const jumpTo = (p, line = 1, col = 1, len = 0) => {
    if (!files[p] || files[p].bytes) { if (files[p]) { setActivity('assets'); setSideOpen(true); } return; }
    openTab(p);
    let tries = 0;
    const tick = () => {
      const v = editorApi.current?.view;
      if (v && v.dom.parentElement?.dataset?.path === p) {
        const ln = v.state.doc.line(Math.max(1, Math.min(v.state.doc.lines, line)));
        const from = Math.min(ln.to, ln.from + Math.max(0, col - 1));
        v.dispatch({ selection: { anchor: from, head: Math.min(ln.to, from + len) }, scrollIntoView: true });
        v.focus();
      } else if (tries++ < 60) setTimeout(tick, 50);
    };
    setTimeout(tick, 0);
  };
  // Assets writes a processed file. When it replaces a file under a new name, every code
  // reference to the old path moves to the new one so nothing breaks.
  const putAsset = (p, bytes, replaces = '') => {
    if (replaces && replaces !== p) removals.current.add(replaces);
    const moved = replaces && replaces !== p ? Object.keys(filesRef.current).filter((q) => typeof filesRef.current[q]?.text === 'string' && filesRef.current[q].text.includes(replaces)) : [];
    setFiles((f) => {
      const n = { ...f, [p]: { bytes } };
      if (replaces && replaces !== p) {
        delete n[replaces];
        for (const [q, v] of Object.entries(n)) if (typeof v.text === 'string' && v.text.includes(replaces)) n[q] = { text: v.text.split(replaces).join(p) };
      }
      return n;
    });
    setDirty((d) => { const n = new Set(d).add(p); if (replaces) n.add(replaces); moved.forEach((q) => n.add(q)); return n; });
    if (replaces && replaces !== p) { closeTab(replaces); moved.forEach((q) => states.current.delete(q)); log('info', `${replaces} is now ${p}${moved.length ? `; links in ${moved.join(', ')} were updated` : ''}.`); } else log('ok', `Saved ${p}.`);
    if (saveState === 'saved') setSaveState('pending');
  };
  const replaceIn = (p, text) => { states.current.delete(p); setText(p, text); };
  const onSyntax = useCallback((p, list) => setSyntax((s) => ((s[p] || []).length === list.length && (s[p] || []).every((x, i) => x.from === list[i].from) ? s : { ...s, [p]: list })), []);
  const formatNow = () => { const ok = editorApi.current?.format?.(); log(ok ? 'ok' : 'info', ok ? `Formatted ${active}.` : `${active || 'This file'} is already tidy.`); };
  const toggleFmtSave = () => setFmtSave((v) => { const n = !v; try { localStorage.setItem('covex:studio-format-save', n ? '1' : '0'); } catch { void 0; } setToast(n ? 'Files are formatted when you save.' : 'Format on save is off.'); return n; });
  const exportZip = () => {
    const bytes = writeZip(encodeFiles(filesRef.current));
    const a = document.createElement('a');
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
    a.href = url;
    a.download = `${String(meta.name || facts?.contract || 'covex-page').trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'covex-page'}.zip`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    log('ok', `Exported ${Object.keys(filesRef.current).length} files as ${a.download}. Add it back any time with the upload button in Files.`);
  };
  const uploadAssets = async (list) => {
    for (const file of Array.from(list || [])) {
      if (/\.zip$/i.test(file.name)) {
        // A whole site in one.zip: its files land in the tree, a single top folder is dropped.
        try {
          // buildform G14: every unreadable file is named, and every readable one is imported.
          const { files: got, problems: zipProblems } = await readZipReport(file);
          const paths = Object.keys(got);
          const tops = new Set(paths.map((x) => (x.includes('/') ? x.split('/')[0] : '')));
          const strip = tops.size === 1 && !tops.has('') ? `${[...tops][0]}/` : '';
          const add = {}; const skipped = [];
          for (const x of paths) {
            const q = x.slice(strip.length);
            if (!q || /(^|\/)(__MACOSX|\.)/.test(q)) continue;
            if (!pathOk(q) || !typeOk(q)) { skipped.push(q); continue; }
            add[q] = isText(q) ? { text: new TextDecoder().decode(got[x]) } : { bytes: got[x] };
          }
          const n = Object.keys(add).length;
          if (!n) { setToast(`${file.name} has no supported page files.`); continue; }
          if (n > LIMITS.files) { setToast(`A project has up to ${LIMITS.files} files.`); continue; }
          const prevPaths = Object.keys(filesRef.current);
          if (prevPaths.length && !window.confirm('Replace the current project files with the files from this ZIP? Export a ZIP first to keep a copy.')) continue;
          states.current.clear();
          filesRef.current = add;
          setFiles(add);
          const allChanged = new Set([...prevPaths, ...Object.keys(add)]);
          for (const path of prevPaths) if (!Object.hasOwn(add, path)) removals.current.add(path);
          dirtyRef.current = new Set([...dirtyRef.current, ...allChanged]);
          setDirty((d) => new Set([...d, ...allChanged]));
          saveLocalFiles(cid, add, metaRef.current, me);
          const nextTabs = ['index.html', 'style.css', 'app.js'].filter((k) => add[k]);
          const firstTab = nextTabs[0] || Object.keys(add).find((k) => isText(k)) || '';
          setTabs(nextTabs.length ? nextTabs : (firstTab ? [firstTab] : []));
          if (firstTab) setActive(firstTab);
          if (!add['covex-canvas.json'] && activity === 'canvas') setActivity('files');
          log('ok', `Replaced project files with ${n} file${n === 1 ? '' : 's'} from ${file.name}.`);
          zipProblems.forEach((x) => log('error', `${file.name}: ${x}`));
          if (skipped.length) log('error', `Skipped ${skipped.length}, a name or file type Covex cannot carry: ${skipped.join(', ')}. Allowed: ${SITE_FILE_TYPES.join(', ')}.`);
          if (zipProblems.length || skipped.length) setToast(`${file.name}: ${zipProblems.length + skipped.length} file${zipProblems.length + skipped.length === 1 ? '' : 's'} left out. The console lists each one.`);
        } catch (e) { setToast(`${file.name}: ${e.message || e}`); }
        continue;
      }
      let clean = file.name.replace(/[^A-Za-z0-9._-]+/g, '-');
      if (/\.(mov|m4v|ogv|mkv|avi)$/i.test(clean)) { setToast(`${file.name}: Covex carries MP4 or WebM video. Convert it first.`); continue; }
      if (file.size > 40 * 1024 * 1024) { setToast(`${file.name} is too large to add.`); continue; }
      let bytes = new Uint8Array(await file.arrayBuffer());
      // Fonts: TTF, OTF and WOFF become WOFF2, the font format a Covex site carries.
      if (isFontFile(clean) && !/\.woff2$/i.test(clean)) {
        try {
          bytes = await toWoff2(bytes);
          clean = clean.replace(/\.[^.]+$/, '.woff2');
          log('ok', `Turned ${file.name} into WOFF2.`);
        } catch (e) { setToast(`${file.name}: ${e.message || e}`); continue; }
      }
      // Large photos are made smaller as WebP so they fit the size an image file can be.
      if (bytes.length > fileLimit(clean) && /\.(png|jpe?g|webp)$/i.test(clean)) {
        try { bytes = await shrinkImage(bytes, fileLimit(clean)); clean = clean.replace(/\.[^.]+$/, '.webp'); log('info', `${file.name} was larger than ${limitText(clean)}, saved as WebP.`); } catch { /* size check below */ }
      }
      const name = /\.(html|css|js|mjs|json|txt)$/i.test(clean) ? clean : `assets/${clean}`;
      if (!typeOk(name)) { setToast(`${file.name}: this file type is not allowed.`); continue; }
      if (!videoBytesOk(name, bytes)) { setToast(`${file.name} is not a real ${/\.mp4$/i.test(name) ? 'MP4' : 'WebM'} file.`); continue; }
      if (magicProblem(name, bytes)) { setToast(`${file.name} is not a real ${magicProblem(name, bytes)} file.`); continue; }
      if (bytes.length > fileLimit(name)) { setToast(`${file.name} is larger than ${limitText(name)}.`); continue; }
      if (filesRef.current[name] && !window.confirm('Replace ' + name + '? Export a ZIP first to keep a copy.')) continue;
      states.current.delete(name);
      if (isFontFile(name)) log('info', `Use ${name} in Style, Type.`);
      setFiles((f) => ({ ...f, [name]: isText(name) ? { text: new TextDecoder().decode(bytes) } : { bytes } }));
      setDirty((d) => new Set(d).add(name));
      log('ok', `Added ${name}, ${Math.round(bytes.length / 1024)} KB.`);
    }
  };

  const reload = useCallback(() => setFrameKey((k) => k + 1), []);
  useEffect(() => { if (autoReload && saveState === 'saved') reload(); }, [rev]); // eslint-disable-line react-hooks/exhaustive-deps

  const bundle = useMemo(() => encodeFiles(files), [files]);
  const problems = useMemo(() => {
    const out = checkBundle(bundle, 'index.html').map((text) => ({ level: 'error', file: '', text }));
    const parse = Object.entries(syntax).filter(([p]) => files[p]).flatMap(([p, list]) => list.map((x) => ({ level: 'warn', file: p, line: x.line, col: x.col, text: `Line ${x.line}: ${x.text}` })));
    return [...out, ...lintSite(files), ...parse];
  }, [bundle, files, syntax]);

  const checkLimits = useMemo(() => ({ total: LIMITS.total, files: LIMITS.files, fileLimit }), []);
  const checks = useChecks(files, checkLimits);
  const checkFix = checks.filter((c) => c.level === 'error').length;

  const rootJson = JSON.stringify(verifiedRoot(entry, facts, chainRead?.value));
  const root = useMemo(() => JSON.parse(rootJson), [rootJson]);
  const previewRoot = root;
  // The preview's coin row reads like a published event's instance row: a coin still holding its
  // first state (just funded or claimed) carries that state too, and its value, so a site that reads
  // state_hex renders the same before and after deploy.
  const previewRow = () => {
    const simulated = simRef.current.coin;
    const c = simulated ?? coin;
    const r = { ...previewRoot, unspent: simulated ? true : c?.observed ? true : null };
    if (c?.state_hex != null) r.state_hex = c.state_hex;
    else if (!r.state_hex && facts?.stateLen && facts.scriptHex && simulated) {
      r.state_hex = facts.scriptHex.slice(facts.stateOffset * 2, (facts.stateOffset + facts.stateLen) * 2);
    }
    const value = c?.value_sompi ?? c?.amount ?? c?.value;
    if (c?.observed || simulated) {
      if (value != null) r.value = String(value);
      r.txid = c.txid || c.tx_id;
      r.index = c.index;
    } else delete r.value;
    return r;
  };

  const liveOnly = resolved && needsFiles && /^[0-9a-f]{64}$/i.test(meta.event_id);
  const screen = editorReady && files['index.html']?.text ? scene : '';
  const [sdk, setSdk] = useState({ status: 'loading', code: '' });
  const [sdkAttempt, retrySdk] = useState(0);
  useEffect(() => {
    if (!editorReady) return undefined;
    let live = true;
    const request = new AbortController();
    const timer = setTimeout(() => request.abort(), 12000);
    fetch('/site-sdk/v1.js', { signal: request.signal, cache: 'no-cache', redirect: 'error' })
      .then(r => r.ok && /javascript/i.test(r.headers.get('content-type')) ? r.text() : '')
      .then(code => {
        if (live) setSdk(code.trim() ? { status: 'ready', code } : { status: 'failed', code: '' });
      })
      .catch(() => { if (live) setSdk({ status: 'failed', code: '' }); })
      .finally(() => clearTimeout(timer));
    return () => { live = false; clearTimeout(timer); request.abort(); };
  }, [editorReady, sdkAttempt]);
  // A connected account does not grant permission to execute a page. An
  // approval applies to one mounted, visible version only. React replaces
  // the scope on edits, restore, account changes and navigation. Checking
  // identity during render avoids a one-frame execution before cleanup.
  const visiblePreview = liveOnly || (editorReady && (phone ? mTab === 'preview' : mode === 'preview' || mode === 'split'));
  const pageFile = files[previewPage] ? previewPage : HOME;
  const pageText = files[pageFile]?.text;
  const needsSdk = useMemo(() => editorReady && !view && requiresStudioSdk(pageText), [editorReady, view, pageText]);
  const sdkCode = needsSdk ? sdk.code : '';
  const sdkPending = needsSdk && !sdkCode;
  const previewVersion = useMemo(() => ({
    files, pageFile, previewQuery, visiblePreview, screen, view, rev, liveOnly, sdkCode,
    cid, me, actor:wallet.activeWalletId, network:wallet.appNetwork, mismatch:wallet.networkMismatch,
    event:meta.event_id, device, frameKey, session, saveState,
  }), [files, pageFile, previewQuery, visiblePreview, screen, view, rev, liveOnly, sdkCode,
    cid, me, wallet.activeWalletId, wallet.appNetwork, wallet.networkMismatch, meta.event_id, device, frameKey, session, saveState]);
  const [approvedPreview, approvePreview] = useState(null);
  const canRunPreview = !!(resolved && (liveOnly || !remix || !!view) && visiblePreview && !screen && !wallet.networkMismatch && !sdkPending &&
    (liveOnly || (view ? rev > 0 && saveState === 'saved' : me && covexWallet && files[pageFile]?.text)));
  const runningPreview = canRunPreview && approvedPreview === previewVersion;
  const runningSaved = runningPreview && !liveOnly && !!view;
  const localLive = !!(editable && me && covexWallet && !view && !screen && !liveOnly && runningPreview);
  async function reviewPreview() {
    if (!canRunPreview) return;
    if (await prompts.ask('prompt', {
      project: 'Covex Studio', title: 'Run this version?',
      text: 'Only run scripts you have reviewed. The page can read your connected public address and request data. Any wallet action needs separate approval. Closing the preview or editing a file stops the scripts.',
      ok: 'Run this version', cancel: 'Keep scripts off',
    })) approvePreview(previewVersion);
  }
  const liveLocalDoc = useMemo(() => {
    if (!localLive) return '';
    return liveLocalLook(files, files[previewPage] ? previewPage : HOME, '', sdkCode, cid);
  }, [localLive, files, previewPage, sdkCode, cid]);
  const lookDoc = useMemo(() => {
    const page = screen ? HOME : pageFile;
    if (!visiblePreview || runningPreview || liveOnly || !files[page]?.text) return '';
    return previewDocument(files, page, screen).srcDoc;
  }, [files, pageFile, visiblePreview, runningPreview, liveOnly, screen]);
  const simulatedScope = !!(!root || sim.coin || sim.daa || sim.wallet !== undefined || scene);
  useLayoutEffect(() => previewRequests.start({
    address: me, network: wallet.appNetwork, mismatch: wallet.networkMismatch, covex: covexWallet,
    simulated: simulatedScope,
  }), [previewRequests, me, wallet.activeWalletId, wallet.appNetwork, wallet.networkMismatch, covexWallet,
    simulatedScope, view, rev, frameKey, previewPage, cid, meta.event_id, coinJson, runningPreview]);
  useLayoutEffect(() => prompts.start(), [prompts, view, rev, frameKey, previewPage, cid, me, wallet.activeWalletId]);
  useLayoutEffect(() => {
    if (incoming && (activity !== 'tx' || (phone ? mTab !== 'side' : !sideOpen))) {
      incoming.answer(false);
    }
  }, [incoming, activity, phone, mTab, sideOpen]);

  const project = useMemo(() => ({
    id: meta.event_id || '',
    record: {
      name: meta.name || 'Draft',
      summary: meta.summary || '',
      contracts: facts ? [{ name: facts.contract, source: entry?.source || '', ctor_args: entry?.constructor_args || [] }] : [],
      roots: previewRoot ? [previewRoot] : [],
      steps: [],
    },
    compiled: facts ? { [facts.contract]: { ...(entry?.artifact || {}), ...compiledShape(facts) } } : {},
    draft: true,
  }), [meta, facts, entry, previewRoot]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!editable || !frame || (!runningSaved && !localLive) || scene) return undefined;
    const wrap = (name, fn) => async (p) => {
      // Never retain message parameters, partial transactions or approval replies in terminal history.
      log('call', name);
      try { const r = await fn(p); log('reply', name + ' answered'); return r; }
      catch (e) { if (!quietErr(e)) log('error', name + ' failed. Check the request in its panel.'); throw e; }
    };
    let bridgeEmit = null;
    const hub = createDataHub({
      preview: () => filesRef.current[DATA_FILE]?.text || '{"sources":[]}',
      emit: (name, value) => bridgeEmit?.('data', { name, value }),
      readTip: () => (simRef.current.daa ? Promise.resolve({ daa: simRef.current.daa, at: Date.now() }) : readTip()),
      readCoins: () => (simRef.current.coin ? Promise.resolve([simRow()]) : meta.event_id ? getInstances(meta.event_id) : Promise.resolve(previewRoot ? [{ ...previewRow() }] : [])),
    });
    const simRow = () => { const c = simRef.current.coin; return c ? { ...previewRow(), txid: c.txid, index: c.index, covenant_id: c.covenant_id || cid, value: String(c.value_sompi), state_hex: c.state_hex, simulated: true, unspent: true } : null; };
    const simCoinReply = () => { const c = simRef.current.coin; return c ? { coin: { address: coin?.address || facts?.address || '', contract: facts?.contract || '', covenant_id: c.covenant_id || cid, txid: c.txid, index: c.index, value: String(c.value_sompi), redeem_hex: c.redeem_hex, state_hex: c.state_hex, simulated: true } } : null; };
    const raw = {
      ...netHandlers({ apiUrl }),
      'chain.tip': async () => (simRef.current.daa ? { daa: simRef.current.daa, at: Date.now() } : readTip()),
      'chain.utxos': async ({ address }) => {
        const rows = await addressCoins(address);
        if (rows.length > 500) throw new Error('Too many address outputs for a complete read.');
        return rows;
      },
      'chain.coin': async ({ covenant_id: c }) => (simRef.current.coin && String(c || '').toLowerCase() === (simRef.current.coin.covenant_id || cid) ? simCoinReply() : getCoin(c)),
      'chain.tx': async ({ txid }) => readTx(txid),
      // A published event previews with its stored record (compiled scripts included), as on its page.
      'registry.project': async () => (meta.event_id ? (await getProject(meta.event_id).catch(() => null)) || project : project),
      // A deployed event's companions come from its stored record, compiled on the server.
      'registry.companions': async () => companionsOf(meta.event_id ? (await getProject(meta.event_id).catch(() => null)) || project : project),
      'registry.instances': async () => (simRef.current.coin ? [simRow()] : meta.event_id ? getInstances(meta.event_id) : (previewRoot ? [{ ...previewRow(), address: coin?.address || facts?.address }] : [])),
      'wallet.address': async () => (simRef.current.wallet !== undefined ? simRef.current.wallet || null : me || null),
      'wallet.info': async () => (simRef.current.wallet !== undefined ? { address: simRef.current.wallet || null, name: simRef.current.wallet ? 'Simulated in the terminal' : null } : { address: me || null, name: me ? (covexWallet ? 'Covex Wallet' : wallet.activeWalletId || '') : null }),
      'pages.list': async () => pageList(filesRef.current).map((x) => ({ path: x.path, title: x.title })),
      'wallet.connect': async () => { openWallet(); return me || null; },
      'store.get': async ({ key }) => ({ value: memStore.current.has(key) ? memStore.current.get(key) : null }),
      'store.set': async ({ key, value }) => { memStore.current.set(key, value); return true; },
      'store.delete': async ({ key }) => { memStore.current.delete(key); return true; },
      'store.keys': async () => [...memStore.current.keys()],
      'ui.toast': async ({ text }) => { setToast(text); return true; },
      'ui.copy': async ({ text }) => { await navigator.clipboard?.writeText(text); return true; },
      'ui.resize': async () => true,
      // The same link-out sheet as the event page, so the preview behaves like the live event.
      'ui.open': async ({ url }) => {
        const href = outsideUrl(url);
        if (!href) throw new Error('A link out is an http, https or mailto address.');
        return { opened: await prompts.ask('link', { url: href, project: 'Your page' }) };
      },
      // Storage in the preview is its own space, apart from the live event's visitors.
      ...siteStorageHandlers({ projectId: meta.event_id || `draft-${view || 'new'}`, scope: 'preview' }),
      'live.state': async () => ({ state: liveState.current }),
      // Live data in the preview: your covex-data.json through Covex's test fetch (at most once a minute a source).
      ...dataHandlers(hub),
      'ui.qr': async ({ text, size }) => ({ svg: qrSvg(text, size) }),
      'ui.modal': async ({ title, text, ok, cancel }) => ({ ok: await prompts.ask('prompt', { title, text, ok, cancel, project: 'Your page' }) }),
      'ui.haptic': async ({ pattern }) => { log('info', `The page asked for a vibration: ${pattern.join(', ')} ms.`); try { return !!navigator.vibrate?.(pattern); } catch { return false; } },
      'steps.due': async () => [],
      'tx.sign': p => previewRequests.sign(p?.plan, () => {
        log('info', 'Review the request from your page in Transactions.');
        setActivity('tx');
        if (phone) setMTab('side'); else setSideOpen(true);
      }),
      'tx.send': async params => {
        const reply = await previewRequests.send(params);
        const txid = params.check_only ? null : reply.txid;
        if (txid) log('ok', 'Accepted by the node. Awaiting confirmation for ' + txid);
        return { ok: true, status: 200, reply, txid };
      },
      'tx.hint': async () => true,
      // Covex info for the integrated layout. The preview answers with draft values and says what
      // the event page would do, so a page can be built and checked before it is deployed.
      'page.info': async () => ({ id: meta.event_id || '', name: meta.name || 'Draft', url: meta.event_id ? `${window.location.origin}/studio/c/${meta.event_id}` : '', locked_sompi: previewRow().value ?? null, instances: previewRoot ? 1 : 0, simulated: !!simRef.current.coin, creator_address: me || '', cover_url: '', layout: pageLayout.current }),
      ...previewLinks({
        origin: window.location.origin, id: meta.event_id, notify: setToast,
        image: meta.event_id ? shareImageUrl(window.location.origin, apiUrl(`/og-event/${meta.event_id}/card.png`)) : '',
        current: () => ({ page: previewPageRef.current, params: routeRef.current }),
      }),
      // The event's full history. A draft has none yet, so it answers empty lists.
      ...historyHandlers({ eventId: meta.event_id || '' }),
      // Route values of the previewed page. A change is told to the site as a 'route' event, as on the event page.
      'page.params': async ({ params }) => { routeRef.current = params; bridgeEmit?.('route', { page: previewPageRef.current, params }); return { params }; },
      'page.route': async () => ({ page: previewPageRef.current, params: routeRef.current }),
      'page.back': async () => { log('info', 'On the event page this goes back one step.'); return true; },
      'page.explore': async () => { log('info', 'On the event page this goes back to Explore.'); return true; },
      'page.chrome': async () => true,
      'page.details': async (p) => { setToast(`On the event page this opens Details${p?.part ? ` on ${p.part}` : ''}.`); return true; },
      'page.layout': async ({ layout: l, theme: t }) => {
        const r = readTheme(t || '');
        pageLayout.current = layoutOf(l);
        r.problems.forEach((x) => log('error', `covex:theme: ${x}`));
        log('info', `Layout ${pageLayout.current}${pageLayout.current === 'integrated' ? (r.fellBack ? ', Covex theme' : ', your theme') : ''}.`);
        return { layout: pageLayout.current, theme: r.theme, fell_back: r.fellBack, problems: r.problems };
      },
      'page.theme': async (vars) => { const r = readTheme(vars); r.problems.forEach((x) => log('error', `Covex.page.theme: ${x}`)); return { theme: r.theme, fell_back: r.fellBack, problems: r.problems }; },
    };
    const handlers = Object.fromEntries(Object.entries(raw).map(([k, fn]) => [k, wrap(k, fn)]));
    // Only the main preview can open or finish a financial or permission request.
    handlersRef.current = Object.fromEntries(Object.entries(handlers).filter(([method]) =>
      !/^(?:tx[.]|wallet[.]connect|ui[.](?:open|modal))/.test(method)));
    const stop = startBridge({
      frame, handlers,
      onEvent: (ev) => log('error', `Refused: ${ev.error}`),
      onLog: ({ level, text }) => {
        log(level === 'error' || level === 'warn' ? 'error' : 'info', `${level === 'warn' ? 'Warning: ' : ''}${text}`);
        setTermLines((l) => [...l, { id: `${Date.now()}-${Math.random()}`, kind: level === 'error' ? 'err' : level === 'warn' ? 'warn' : 'log', text }].slice(-600));
      },
      onPage: (pg, params) => { log('info', `The page opened ${pg}.`); openPreview(pg, params); },
      onRepl: (o) => { const done = replWait.current.get(o.id); if (done) { replWait.current.delete(o.id); done(o); } },
    });
    bridgeStop.current = stop;
    bridgeEmit = stop.emit;
    // Live updates as on the event page: the deployed event's socket, else the chain tip by polling.
    const stopLive = startLive({
      url: meta.event_id ? wsUrl(`/ws/site/${meta.event_id}`) : '',
      send: (type, data) => { if (type === 'live') liveState.current = data?.state || 'closed'; if (type === 'tip') hub.onTip(data); if (type === 'coin') hub.onCoin(data); stop.emit?.(type, data); },
      readTip: () => (simRef.current.daa ? Promise.resolve({ daa: simRef.current.daa, at: Date.now() }) : readTip()),
      readCoins: () => (simRef.current.coin ? Promise.resolve([simRow()]) : meta.event_id ? getInstances(meta.event_id) : Promise.resolve(previewRoot ? [{ ...previewRow() }] : [])),
      pollMs: 5000,
    });
    return () => { handlersRef.current = {}; stopLive(); hub.stop(); stop(); bridgeStop.current = null; };
  }, [editable, frameKey, view, runningSaved, localLive, liveLocalDoc, scene, project, me, covexWallet, root, previewRoot, coin, facts, meta.event_id, log, wallet.activeWalletId, phone, previewRequests, prompts]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = previewBox.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => setBoxSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [phone, mTab, sideOpen, editorReady]);

  const dev0 = DEVICES.find((d) => d.id === device) || DEVICES[2];
  const canTurn = dev0.id === 'phone' || dev0.id === 'tablet' || dev0.id === 'compare';
  const dev = canTurn && landscape && dev0.id !== 'compare' ? { ...dev0, w: dev0.h, h: dev0.w } : dev0;
  // Moving in or out of All swaps the main frame element, so the bridge restarts on the new one.
  const pickDevice = (id) => { if (id === 'compare') setScene(''); if ((id === 'compare') !== (device === 'compare')) setFrameKey((k) => k + 1); setDevice(id); };
  const fit = Math.min(1, (boxSize.w - 24) / dev.w);
  const scale = zoom === 'fit' ? fit : Number(zoom);
  const frameH = zoom === 'fit' ? Math.max(320, (boxSize.h - 24) / scale) : dev.h;

  const completions = useMemo(() => [...sdkCompletions(), ...covenantCompletions(facts, root?.covenant_id, coin?.address || entry?.address)], [facts, root, coin, entry]);

  const tvl = addressTotal(chainRead?.value);

  const ready = {
    compiled: !!facts && !!entry?.source && entry?.artifact?.language !== 'script',
    coin: !!root,
    site: !needsFiles && problems.every(p => p.level !== 'error'),
    name: !!meta.name.trim(),
    wallet: !!me && covexWallet && !wallet.networkMismatch && wallet.appNetwork === 'mainnet',
  };

  // The stored event this covenant belongs to. A deploy from here keeps everything it already has
  // (every contract and coin, steps, card values, oracle feeds, fee vault) and only adds this one.
  const [existing, setExisting] = useState(null);
  const findExisting = useCallback(async () => {
    let id = meta.event_id || '';
    if (!id && me) {
      const mine = await listProjects({ owner: me });
      id = mine.find((p) => (p.record?.roots || []).some((r) => r.covenant_id === cid ||
        (r.txid === entry?.txid && r.index === entry?.index)))?.id || '';
    }
    if (!id) return null;
    const full = await getProject(id);
    if (!full || full.id !== id || (me && full.owner_address !== me) || creatorProof(full) !== true) {
      throw new Error('Studio could not verify the current publication and creator. Check the event before publishing.');
    }
    return full;
  }, [meta.event_id, me, cid, entry]);
  useEffect(() => {
    if (!resolved || liveOnly) return undefined;
    let live = true;
    findExisting().then(p => {
      if (!live) return;
      setExisting(p);
      if (source.discover) setCheckingPage(false);
      if (!waitingForFiles()) return;
      if (p && !metaRef.current.event_id) {
        setMeta(previous => ({ ...previous, event_id: p.id, name: previous.name || p.record?.name || '' }));
        publishedMeta.current = metaRef.current;
      } else if (!p && source.discover && !sessionRef.current) {
        // A newly funded covenant can start on the canvas only after the
        // owner lookup has positively found no earlier publication.
        startWithFiles(entryRef.current, false);
      }
    }, () => {
      if (!live) return;
      setExisting(null);
      if (source.discover) {
        setCheckingPage(false);
        setRecoveryNote('Studio could not check for a published page. Look for the saved workspace before starting a new draft.');
      }
    });
    return () => { live = false; };
  }, [findExisting, resolved, liveOnly, source.discover, waitingForFiles, sessionRef, entryRef, metaRef, setMeta, startWithFiles]);
  // More contracts in one event (for example a table, a game and a vault): any covenant this
  // browser deployed can be added, with its contract and its open coin.
  const [extra, setExtra] = useState([]);
  const [extraBusy, setExtraBusy] = useState('');
  const publicationScope = useMemo(() => ({ root, extra, cover, coverVideo, existing, authority, entry }),
    [root, extra, cover, coverVideo, existing, authority, entry]);
  const activePublication = useRef(null);
  useLayoutEffect(() => { activePublication.current = publicationScope; }, [publicationScope]);
  const others = useMemo(() => {
    const have = new Set([cid, ...((existing?.record?.roots || []).map((r) => r.covenant_id)), ...extra.map((x) => x.cid)]);
    return listMine().filter((c) => c.covenant_id && !have.has(c.covenant_id) && c.source && (!c.owner || c.owner === me));
  }, [cid, existing, extra, me]);
  const addOther = async (c) => {
    setExtraBusy(c.covenant_id);
    try {
      const f = await compileSource(c.source, c.constructor_args, c.artifact);
      const r = await publicationRoot(c, f, me);
      if (activeAuthority.current !== authority) throw new Error('The active wallet changed.');
      setExtra((xs) => [...xs, { cid: c.covenant_id, contract: f.contract, source: c.source, ctorArgs: c.constructor_args || [], root: r, entry: c, facts: f }]);
      log('ok', `Added ${f.contract} (${c.covenant_id.slice(0, 8)}…) to this event.`);
    } catch (e) { setToast(`Could not add it: ${e.message || e}`); }
    setExtraBusy('');
  };
  const carried = useMemo(() => {
    const r = existing?.record || {};
    const names = new Set((r.contracts || []).map((c) => c.name));
    if (facts?.contract) names.add(facts.contract);
    const coins = new Set((r.roots || []).map((x) => x.covenant_id || `${x.txid}:${x.index}`));
    if (root) coins.add(root.covenant_id || `${root.txid}:${root.index}`);
    for (const x of extra) { names.add(x.contract); coins.add(x.cid); }
    return { contracts: [...names], coins: coins.size, steps: (r.steps || []).length, feeds: (r.attesters || []).length, card: !!r.card, vault: !!r.fee_vault };
  }, [existing, facts, root, extra]);

  const planSteps = () => {
    const list = meta.steps || [];
    if (!list.length || !facts) return [];
    const byName = { [facts.contract]: { entries: facts.entryAbi || {} } };
    return list.map((r, i) => { try { return normalizeRule({ ...r, contract: facts.contract }, byName); } catch (e) { throw new Error('Step ' + (i + 1) + ': ' + (e.message || e)); } });
  };
  const planAttesters = () => {
    const list = meta.feeds || [];
    if (!list.length) return [];
    const p = feedsProblem(list);
    if (p) throw new Error('Facts: ' + p);
    return feedsToAttesters(list);
  };
  const benchFor = async () => {
    const src = entry?.source;
    if (!src) throw new Error('This workspace has no SilverScript source yet. Open a covenant you compiled in Build.');
    const ctor = (entry.constructor_args || []).map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? { ...a, value: a.value ?? a.data, data: a.data ?? a.value } : a));
    const key = JSON.stringify([src, ctor]);
    if (benchRef.current.key !== key) benchRef.current = { key, compiled: await benchCompile(src, ctor), ctor };
    return { compiled: benchRef.current.compiled, ctor: benchRef.current.ctor };
  };
  const publishing = useRef(false);
  const doPublish = async () => {
    if (publishing.current) return;
    publishing.current = true;
    setPublish({ busy: true, progress: 'Preparing', err: '', done: null });
    try {
      if (waitingForFiles()) throw new Error('Open your page files before publishing.');
      if (!me || !editable) { openWallet(); throw new Error('Connect the workspace owner first.'); }
      if (!covexWallet) throw new Error('Publishing on Covex uses Covex Wallet. Connect Covex Wallet.');
      if (!ready.compiled) throw new Error('Publication needs a supported contract source and a matching script.');
      if (!root || !ready.wallet) throw new Error('Verify the wallet network and open covenant output before publishing.');
      if (coverVideo && !filesRef.current[coverVideo]) throw new Error(`The cover video ${coverVideo} is not in your files. Add it under Assets or pick another.`);
      const saved = await flushAll({ verify: true });
      const isCurrent = () => activePublication.current === publicationScope && activeAuthority.current === authority && activeAddress.current === me &&
        filesRef.current === files && metaRef.current === meta && sessionRef.current === session &&
        (!session || (remote.current?.queue.revision().view === saved.view && remote.current?.queue.revision().rev === saved.rev));
      if (!isCurrent()) throw new Error('The active workspace changed. Review it before publishing.');
      const proposed = [{ name: facts.contract, source: entry.source, ctor_args: entry.constructor_args || [] },
        ...extra.map(x => ({ name: x.contract, source: x.source, ctor_args: x.ctorArgs }))];
      checkUpdate([], proposed);
      for (const item of [...extra, { entry, facts, root }]) {
        const observed = await publicationRoot(item.entry, item.facts, me);
        if (!isCurrent() || canonical(observed) !== canonical(item.root)) {
          refreshChain();
          throw new Error('The active wallet, interface or covenant changed. Review the refreshed output before publishing.');
        }
      }
      const old = await findExisting();
      if (!isCurrent() || (old?.id || '') !== (existing?.id || '') || old?.digest !== existing?.digest) {
        setExisting(old);
        throw new Error('The event changed. Check its current version before publishing.');
      }
      checkUpdate(old?.record?.contracts || [], proposed);
      const projectId = old?.id || null;
      const rec = buildRecord({
        name: meta.name, summary: meta.summary,
        contracts: [{ name: facts.contract, source: entry?.source || '', ctorArgs: entry?.constructor_args || [] }, ...extra.filter((x, i, a) => x.contract !== facts.contract && a.findIndex((y) => y.contract === x.contract) === i).map((x) => ({ name: x.contract, source: x.source, ctorArgs: x.ctorArgs }))],
        roots: [root, ...extra.map((x) => x.root)],
        kind: meta.kind?.enabled ? {
          enabled: true,
          slug: String(meta.kind.slug || '').trim() || (String(meta.kind.title || meta.name || 'event').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'event') + '-' + cid.slice(0, 6),
          title: String(meta.kind.title || meta.name || '').trim(),
          instance: meta.kind.instance || facts.contract,
          action: String(meta.kind.action || 'Join').trim() || 'Join',
          fields: Array.isArray(meta.kind.fields) ? meta.kind.fields : [],
          phaseField: meta.kind.phaseField || '',
          open: meta.kind.open || '0',
          live: meta.kind.live || '1',
          done: meta.kind.done || '2,3',
        } : null,
        feeVault: meta.fee_vault || '', steps: planSteps(), attesters: planAttesters(),
        ui: uiManifest('index.html', bundle),
        cover: cover ? { sha256: cover.sha256, type: cover.type, size: cover.size } : null,
        card: coverVideo ? { video: coverVideo } : null,
      });
      if (old?.record) {
        // Keep what the stored event has. This covenant's contract and coin are added if missing.
        const o = old.record;
        const contracts = [...(o.contracts || [])];
        for (const c of rec.contracts) if (!contracts.some((x) => x.name === c.name)) contracts.push(c);
        const roots = [...(o.roots || [])];
        for (const n of rec.roots) if (!roots.some((r) => (r.covenant_id && r.covenant_id === n.covenant_id) || (r.txid === n.txid && Number(r.index || 0) === Number(n.index || 0)))) roots.push(n);
        Object.assign(rec, { contracts, roots });
        const mine = { steps: !!(meta.steps || []).length, attesters: !!(meta.feeds || []).length, fee_vault: !!meta.fee_vault, kind: !!meta.kind?.enabled };
        for (const k of ['steps', 'attesters', 'fee_vault', 'kind', 'card', 'listed']) if (!mine[k] && o[k] !== undefined && o[k] !== null) rec[k] = o[k];
        if (!cover && o.cover && old.cover?.review === 'passed') rec.cover = o.cover;
        if (coverVideo !== null) rec.card = cardWithVideo(o.card, coverVideo);
        log('info', `Keeping ${contracts.length} contract${contracts.length === 1 ? '' : 's'}, ${roots.length} coin${roots.length === 1 ? '' : 's'}, ${(o.steps || []).length} steps and ${(o.attesters || []).length} Facts signers of the stored event.`);
      }
      setPublish((p) => ({ ...p, progress: 'Sign in Covex Wallet' }));
      log('info', 'Publishing on Covex. Covex Wallet asks for one signature.');
      const out = await deployEvent({
        record: rec, projectId, address: me, signMessage: wallet.signMessage, isCurrent, uiFiles: bundle,
        cover: cover ? { type: cover.type, bytes: cover.bytes } : null,
        onProgress: (a, b) => setPublish((p) => ({ ...p, progress: `Sending files ${Math.round((100 * a) / Math.max(1, b))}%` })),
      });
      if (session) {
        try {
          if (!isCurrent()) throw new Error('The active workspace changed.');
          await flushAll({ exact: saved, label: ('Deployed revision ' + (out.revision || '')).trim() });
        } catch (error) {
          const message = 'Published, but Studio could not keep a version. ' + (error.message || error);
          log('error', message);
          setToast(message);
        }
      }
      setExisting(out);
      setAdopted(true);
      setMeta((m) => ({ ...m, event_id: out.id }));
      const review = out?.ui?.review;
      log(review === 'flagged' ? 'error' : 'ok', review === 'passed' ? 'Published. The page review passed.' : review === 'flagged' ? `Review flagged the page: ${(out.ui.flags || []).join('; ')}` : 'Published. The page is still arriving.');
      setPublish({ busy: false, progress: '', err: '', done: out });
    } catch (e) {
      if (quietErr(e)) { setPublish({ busy: false, progress: '', err: 'Approval cancelled. Review the event before trying again.', done: null }); return; }
      const msg = String(e.message || e).slice(0, 400);
      log('error', `Publish to Covex: ${msg}`);
      setPublish({ busy: false, progress: '', err: msg, done: null });
    } finally { publishing.current = false; }
  };

  const go = (a) => {
    if (!phone && (a === 'inspect' || a === 'style') && layout === 'code') setLayout('split');
    if (phone) { setActivity(a); setMTab('side'); return; }
    if (activity === a && sideOpen) setSideOpen(false); else { setActivity(a); setSideOpen(true); }
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.defaultPrevented || e.isComposing || modalAsk || leaveAsk) return;
      const mod = e.metaKey || e.ctrlKey;
      if (palette || keysOpen) {
        if (e.key === 'Escape' || (mod && (e.key === '/' || e.key.toLowerCase() === 'k'))) {
          e.preventDefault(); setPalette(false); setKeysOpen(false);
        }
        return;
      }
      if (e.key === 'Escape') { setNewFile(null); setConfirmDel(''); return; }
      if (!editorReady || waitingForFiles()) return;
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); if (fmtSave) editorApi.current?.format?.(); void requestSave(); }
      else if (mod && !e.shiftKey && e.key === 'Enter') { e.preventDefault(); reload(); }
      else if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); toggleTools(); }
      else if (mod && e.key.toLowerCase() === 'j') { e.preventDefault(); toggleConsole(); }
      else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((v) => !v); }
      else if (e.shiftKey && e.altKey && e.code === 'KeyF') { e.preventDefault(); formatNow(); }
      else if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); setPalette('files'); }
      else if (mod && e.key === '/') { e.preventDefault(); setKeysOpen((v) => !v); }
      else if (mod && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); setActivity('search'); setSideOpen(true); if (phone) setMTab('side'); }
      else if (mod && e.shiftKey && e.key.toLowerCase() === 'e') { e.preventDefault(); exportZip(); }
      else if (e.altKey && !mod && e.code === 'KeyR') { e.preventDefault(); setLandscape((v) => !v); }
      else if (e.altKey && !mod && e.code === 'KeyZ') { e.preventDefault(); setZoom((z) => (z === 'fit' ? '0.5' : z === '0.5' ? '1' : 'fit')); }
      else if (e.altKey && !mod && /^Digit[0-9]$/.test(e.code)) { const a = ACTIVITIES.find((x) => x.key === e.code.slice(5)); if (a) { e.preventDefault(); go(a.id); } }
      else if (mod && e.shiftKey && e.key === 'Enter') { e.preventDefault(); showPanel('checks'); }
      else if (!mod && !e.altKey && !e.shiftKey && !(e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"], .cm-editor, .ide-term'))) {
        const k = e.key.toUpperCase();
        if (goArm.current && Date.now() - goArm.current < 1200) { goArm.current = 0; const a = ACTIVITIES.find((x) => x.go === k); if (a) { e.preventDefault(); go(a.id); } }
        else if (k === 'G') goArm.current = Date.now();
      }

    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => { if (!toast) return undefined; const id = setTimeout(() => setToast(''), 4200); return () => clearTimeout(id); }, [toast]);

  const endGuide = () => { setGuide(-1); try { localStorage.setItem('covex:studio-guide', 'done'); } catch { void 0; } };

  // Phones: the Tools strip scrolls sideways; the open tool always scrolls into view, so it is never cut at the edge.
  const toolStripRef = useRef(null);
  useEffect(() => { const el = toolStripRef.current?.querySelector('[aria-selected="true"]'); if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [activity, mTab, phone]);
  const chooseScreen = id => {
    if (id && device === 'compare') pickDevice('desktop');
    setScene(id);
    if (phone) setMTab('preview');
  };

  if (!cid) return <Navigate to="/studio?pick=1" replace />;
  if (cloudCopy) return <LegacyDesign id={cid} remote draft={cloudCopy.draft} page={cloudCopy.page}/>;
  if (entry?.draft) return <LegacyDesign id={cid} draft={entry} page={inheritedPage(cid, me)} />;
  if (!resolved) return createPortal(<div className="ide-root remix-review"><main id="workspace-main" tabIndex={-1} className="studio-restore">
    <Link to="/studio?pick=1">Back to Studio</Link>
    <h1>{liveLookup === 'pending' ? 'Finding your covenant' : 'Open a funded covenant'}</h1>
    <p role="status">{entry?.owner && me !== entry.owner ? 'Connect the account that funded this covenant.' : 'Open an existing covenant with its owner account or fund a new covenant in Build.'}</p>
    {localDraftProblem && editable && <p role="alert">{localDraftProblem}</p>}
    {liveLookup!=="pending" && <PublicDesign id={cid}/>}
    {saveProblem && <p role="alert">{saveProblem}</p>}
    <div className="restore-actions">
    {saveProblem && session && <button className="ide-btn" type="button" onClick={retrySave}>Check saved workspace</button>}
    {me && !session && (!entry?.owner || me===entry.owner) ? <button className="ide-btn" type="button" disabled={sessionBusy} onClick={signIn}>Find saved workspace</button> : null}
    <Link className="ide-btn" to="/build">Open Build</Link>
    </div>
    {toast && <p role="status">{toast}</p>}
  </main></div>, document.body);

  if (needsFiles) {
    const looking = !!session && !saveProblem;
    return createPortal(<div className="ide-root remix-review">
      <main id="workspace-main" tabIndex={-1} className="studio-restore" data-testid={liveOnly ? 'ide-live-only' : undefined}>
        <Link to="/studio?pick=1">Back to Studio</Link>
        <h1>{meta.name || entry?.project_name || entry?.contract || 'Open your project'}</h1>
        {localDraftProblem && <p role="alert">{localDraftProblem}</p>}
        {liveOnly && <p>Open the published page as a visitor or choose Run scripts to preview it here.</p>}
        {looking ? <p role="status">Checking the saved workspace for this account…</p>
          : checkingPage ? <p role="status">Checking for a published page…</p>
            : <>
              {recoveryNote && !saveProblem && <p role="status">{recoveryNote}</p>}
              {!localDraftProblem && <p>Starter files create a separate local draft. They do not contain the original page.</p>}
              {!session && !recoveryNote && <p>Sign in with the owner’s Covex Wallet to look for editable files.</p>}
            </>}
        {saveProblem && <p role="alert">{saveProblem}</p>}
        {!checkingPage && !looking && <div className="restore-actions" data-testid="ide-files-live">
          {session
            ? <button className="ide-btn ide-btn-mint" type="button" onClick={retrySave}>Check saved workspace</button>
            : <button className="ide-btn ide-btn-mint" type="button" disabled={sessionBusy} onClick={signIn}>
              {sessionBusy ? 'Waiting for wallet…' : me ? 'Find saved workspace' : 'Connect wallet'}
            </button>}
          {!localDraftProblem && <button className="ide-btn" type="button" data-testid="ide-files-starter"
            disabled={sessionBusy} onClick={adoptStarter}>Use starter files</button>}
        </div>}
        {toast && <p role="status">{toast}</p>}
        {liveOnly && <section aria-label="Published page">
          <div className="restore-actions">
            <a href={'/studio/c/' + encodeURIComponent(meta.event_id)}>Open the event</a>
            {canRunPreview && (runningPreview
              ? <button className="ide-btn" type="button" onClick={() => approvePreview(null)}>Stop scripts</button>
              : <button className="ide-btn" type="button" onClick={reviewPreview}>Run scripts</button>)}
          </div>
          {/* Only the trusted Covex host can load here. Creator code remains
              inside the public event page's own sandbox after approval. */}
          {runningPreview && <div data-testid="ide-live-site" style={{ position: 'relative', height: 'min(75dvh, 800px)', marginTop: 16 }}>
            <iframe className="ide-frame" title={`${meta.name || 'The event'} as visitors see it`}
              src={`/studio/c/${encodeURIComponent(meta.event_id)}`} referrerPolicy="no-referrer"
              style={{ width: '100%', height: '100%' }} />
          </div>}
        </section>}
      </main>
      {modalAsk && createPortal(<AskSheet ask={modalAsk} onAnswer={yes => modalAsk.answer(yes)} />, document.body)}
    </div>, document.body);
  }

  const fileList = sortPaths(Object.keys(files));
  const saveLabel = studioSaveLabel({liveOnly, state:saveState, connected:!!session});
  const name = facts?.contract || entry?.contract || 'Covenant';
  const guideAt = guide >= 0 ? GUIDE[guide]?.at : '';

  const sitePages = pageList(files);
  const sidePanel = (
    <aside className={`ide-side${guideAt === activity || (guideAt === 'files' && activity === 'files') ? ' ide-glow' : ''}`} aria-label={ACTIVITIES.find((a) => a.id === activity)?.label}>
      <div className="ide-side-head">
        <h2 className="ide-side-title">{ACTIVITIES.find((a) => a.id === activity)?.label}</h2>
        {activity === 'files' ? (
          <div className="ide-side-acts">
            <button type="button" className="ide-icon-btn" aria-label="New file" title="New file" onClick={() => setNewFile('')}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></button>
            <button type="button" className="ide-icon-btn" aria-label="Add files or import a .zip" title="Add files or import a .zip" onClick={() => uploadRef.current?.click()}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5M5 20h14" /></svg></button>
            <input ref={uploadRef} type="file" multiple className="ide-sr" aria-label="Add files or a .zip" accept=".zip,.html,.css,.js,.mjs,.json,.txt,.png,.jpg,.jpeg,.webp,.gif,.svg,.mp3,.ogg,.wav,.woff2,.woff,.ttf,.otf,.mp4,.webm" onChange={(e) => { uploadAssets(e.target.files); e.target.value = ''; }} />
          </div>
        ) : null}
      </div>
      <div className="ide-side-body" ref={(el) => { if (el && el.dataset.at !== activity) { el.dataset.at = activity; el.scrollTop = 0; } }}>
        {activity === 'files' ? (
          <>
            {newFile !== null ? (
              <form className="ide-newfile" onSubmit={(e) => { e.preventDefault(); if (addFile(newFile)) setNewFile(null); }}>
                <input autoFocus className="ide-input" aria-label="New file name" placeholder="scene.js or assets/data.json" value={newFile} onChange={(e) => setNewFile(e.target.value)} />
                <div className="ide-row"><button type="submit" className="ide-btn ide-btn-mint ide-btn-sm">Add</button><button type="button" className="ide-btn ide-btn-sm" onClick={() => setNewFile(null)}>Cancel</button></div>
              </form>
            ) : null}
            <div className="ide-tree-groups">
              {fileGroups(fileList).map((g) => (
                <div key={g.id} className="ide-tree-group">
                  <h3 className="ide-tree-head"><span>{g.label}</span><span className="ide-tree-count">{g.paths.length}</span></h3>
                  <ul className="ide-tree" role="tree" aria-label={g.label}>
              {g.paths.map((p) => {
                const ic = fileIcon(p);
                const depth = p.split('/').length - 1;
                return (
                  <li key={p} role="treeitem" aria-selected={active === p} className={`ide-tree-item${active === p ? ' is-active' : ''}${dirty.has(p) ? ' is-dirty' : ''}`} style={{ paddingLeft: 10 + depth * 14 }}>
                    <button type="button" className="ide-tree-open" onClick={() => (files[p]?.bytes ? (setActivity('assets'), setToast(`${p} is in Assets. Use it in your code as ${p}.`)) : openTab(p))}>
                      <span className={`ide-ficon tone-${ic.tone}`}>{ic.label}</span>
                      <span className="ide-tree-name">{shown(p)}</span>
                      <span className="ide-tree-size">{bytesText(files[p]?.bytes ? files[p].bytes.length : new TextEncoder().encode(files[p]?.text || '').length)}</span>
                      {dirty.has(p) ? <span className="ide-sr">, not saved yet</span> : null}
                    </button>
                    {confirmDel === p ? (
                      <span className="ide-tree-confirm">
                        <button type="button" className="ide-btn ide-btn-danger ide-btn-sm" onClick={() => { removeFile(p); setConfirmDel(''); }}>Delete</button>
                        <button type="button" className="ide-btn ide-btn-sm" onClick={() => setConfirmDel('')}>Keep</button>
                      </span>
                    ) : p !== 'index.html' ? (
                      <button type="button" className="ide-icon-btn ide-tree-del" aria-label={`Delete ${p}`} title="Delete" onClick={() => setConfirmDel(p)}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" /></svg></button>
                    ) : null}
                  </li>
                );
              })}
                  </ul>
                </div>
              ))}
            </div>
            {(() => {
              const used = Object.values(bundle).reduce((n, b) => n + b.length, 0);
              return (
                <div className="ide-side-foot">
                  <p className="ide-side-foot-row"><span>{fileList.length} {fileList.length === 1 ? 'file' : 'files'}, {bytesText(used)}</span><span>of {bytesText(LIMITS.total)}</span></p>
                  <div className="ide-meter" role="meter" aria-label="Page size" aria-valuemin={0} aria-valuemax={LIMITS.total} aria-valuenow={used}><span style={{ width: `${Math.max(1, Math.min(100, (used / LIMITS.total) * 100))}%` }} /></div>
                  <p className="ide-side-foot-help">Upload media, fonts or a project ZIP. Large photos convert to WebP.</p>
                  <button type="button" className="ide-btn ide-btn-sm ide-btn-quiet ide-blank-btn" data-testid="ide-start-blank" onClick={startBlank}>Start blank</button>
                </div>
              );
            })()}
          </>
        ) : null}
        {activity === 'pages' ? (
          <IdePages
            files={files}
            current={files[previewPage] ? previewPage : HOME}
            onShow={(pg) => { openPreview(pg); if (phone) setMTab('preview'); }}
            onOpenCode={openTab}
            onWrite={(pth, text) => { if (!files[pth]) log('info', `Added ${pth}.`); setText(pth, text); }}
            onToast={setToast}
            eventPath={meta.event_id ? eventPath(meta.event_id, cid) : ''}
          />
        ) : null}
        {activity === 'search' ? <IdeSearch files={files} onJump={jumpTo} onReplace={replaceIn} setToast={setToast} /> : null}
        {activity === 'assets' ? <IdeAssets files={files} onUpload={uploadAssets} onSave={putAsset} onRemove={removeFile} onInsert={insertCode} setToast={setToast} /> : null}
        {activity === 'covenant' ? (
          <div className="ide-pad ide-stack">
            <div className="ide-kv">
              <span className="ide-k">Contract</span><span className="ide-v">{name}</span>
              <span className="ide-k">{entry.covenant_id ? 'Covenant id' : 'Funding transaction'}</span><span className="ide-v"><IdeId value={cid} label={entry.covenant_id ? 'Covenant id' : 'Funding transaction'} /></span>
              <span className="ide-k">Address</span><span className="ide-v">{coin?.address || entry?.address || facts?.address ? <IdeId value={coin?.address || entry?.address || facts?.address} label="Address" /> : chainRead ? 'Unavailable' : 'Reading'}</span>
              <span className="ide-k">At address</span><span className="ide-v ide-mint">{kasText(tvl)}</span>
              <span className="ide-k">Unspent outputs</span><span className="ide-v">{tvl === null ? 'Unavailable' : coins.length}</span>
              <span className="ide-k">DAA</span><span className="ide-v">{tip ? Number(tip.daa).toLocaleString('en-US') : chainRead ? 'Unavailable' : 'Checking'}</span>
              <span className="ide-k">Funding output</span><span className="ide-v"><IdeId value={entry.txid + ':' + entry.index} label="Funding output" /></span>
              {entry.sompi && <><span className="ide-k">Initial amount</span><span className="ide-v">{kasText(entry.sompi)}</span></>}
              {entry.artifact?.compiler_version && <><span className="ide-k">Compiler</span><span className="ide-v">{entry.artifact.compiler_version}</span></>}
              {facts ? (<><span className="ide-k">Script</span><span className="ide-v">{facts.size} bytes</span></>) : null}
              {facts?.stateLen ? (<><span className="ide-k">State</span><span className="ide-v">{facts.stateLen} bytes</span></>) : null}
            </div>
            {factsErr ? <p className="ide-err" role="alert">{factsErr}</p> : null}
            {!entry ? <p className="ide-warn">This browser has no record of the deploy. Sign in to load it from your workspace, or open it from Build.</p> : null}
            {facts ? (
              <>
                {root && coin?.observed && coin?.redeem_hex ? <Suspense fallback={null}><IdeState facts={facts} redeem={coin?.redeem_hex || facts.scriptHex} title={coin?.redeem_hex ? 'State now' : 'Starting state'} /></Suspense> : null}
                <h3 className="ide-h3">Spend paths</h3>
                <p className="ide-fine">Entries come from the compiled contract. Editing a source copy or an interface cannot change the funded script.</p>
                <ul className="ide-list">{facts.entries.map((e) => { const a = facts.entryAbi?.[e]?.args || facts.entryAbi?.[e]?.params || []; const h = humanEntryLabel(e); return <li key={e} className="ide-path"><span className="ide-path-name">{h.label}{h.raw !== h.label ? <code className="ide-path-raw">{e}</code> : null}</span><span className="ide-fine">{a.length ? a.map((x) => `${typeText(x.type ?? x.kind)} ${x.name || ''}`.trim()).join(', ') : 'No arguments'}</span></li>; })}</ul>
                <div className="ide-row"><button type="button" className="ide-btn ide-btn-sm" onClick={() => go('tx')} disabled={!root}>Build a spend</button>{entry?.source ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => openTab(SIL)}>Open the source</button> : null}</div>
                {life?.entries.length ? (<><h3 className="ide-h3">What each path leaves</h3><ul className="ide-list ide-life">{life.entries.map((e) => <li key={e.name}><code className="ide-code-inline">{e.name}</code><span className={'ide-life-tag is-' + e.keeps}>{lifeLabel(e)}</span></li>)}</ul></>) : null}
                {life?.issues.length ? <ul className="ide-life-issues" data-testid="ide-life-issues">{life.issues.map((i) => <li key={i.entry} className={'is-' + i.level}><strong>{i.level === 'error' ? 'Review the funded rules' : 'Check'}</strong><span>{i.text}</span></li>)}</ul> : null}
                {facts.fields?.length ? (<><h3 className="ide-h3">State fields</h3><ul className="ide-list">{facts.fields.map((f) => <li key={f.name}><code className="ide-code-inline">{f.name}</code><span className="ide-fine">{typeText(f.type)}</span></li>)}</ul></>) : null}
              </>
            ) : null}
            {Array.isArray(entry?.constructor_args) && entry.constructor_args.length ? (
              <>
                <h3 className="ide-h3">Constructor values</h3>
                <ul className="ide-list">{entry.constructor_args.map((a, i) => <li key={i}><span className="ide-fine">{typeText(a.kind) || typeof a}</span><code className="ide-code-inline ide-wrap">{argText(a)}</code></li>)}</ul>
              </>
            ) : null}
            <h3 className="ide-h3">Coins</h3>
            {coins.length ? (
              <ul className="ide-list">{coins.map((c) => <li key={`${c.txid}:${c.index}`}><IdeId value={c.txid} label="Coin" /><span className="ide-mint">{kasText(c.sompi)}</span></li>)}</ul>
            ) : <p className="ide-fine" role="status">{!chainRead ? 'Checking current outputs' : tvl !== null ? 'No unspent outputs at this address.' : 'Current outputs unavailable. Refresh to try again.'}</p>}
            <div className="ide-row"><button type="button" className="ide-btn ide-btn-sm" onClick={refreshChain}>Refresh</button><Link className="ide-btn ide-btn-sm" to="/build">Open Build</Link></div>
            <Suspense fallback={null}><IdeSettle source={silText ?? readSil()} hasSource={!!String(silText ?? readSil()).trim()} onWrite={(t) => { setSilText(t); if (saveState === 'saved') setSaveState('pending'); }} onOpenSource={() => openTab(SIL)} funded /></Suspense>
            <Suspense fallback={null}><IdeCrowd source={silText ?? readSil()} hasSource={!!String(silText ?? readSil()).trim()} onWrite={(t) => { setSilText(t); if (saveState === 'saved') setSaveState('pending'); }} onOpenSource={() => openTab(SIL)} funded /></Suspense>
          </div>
        ) : null}
        {activity === 'style' ? (
          <>
            <div className="ide-seg ide-insp-mode" role="group" aria-label="Style tools">
              {[['element', 'Element'], ['tokens', 'Tokens'], ['make', 'Make CSS']].map(([k, l]) => <button key={k} type="button" className={'ide-seg-btn' + (styleMode === k ? ' is-on' : '')} aria-pressed={styleMode === k} onClick={() => setStyleMode(k)} data-testid={'ide-style-mode-' + k}>{l}</button>)}
            </div>
            {styleMode === 'element' ? <Suspense fallback={<div className="ide-loading">Loading</div>}><IdeInspect repl={(code, mode) => termCtx.repl(code, mode)} files={files} onWrite={writeTextFile} hasPreview={!!(view && rev > 0)} onPicking={(on) => { if (phone) setMTab(on ? 'preview' : 'side'); }} openPreview={() => { openPreview(previewPage || HOME); if (phone) setMTab('preview'); }} /></Suspense> : styleMode === 'tokens' ? <Suspense fallback={<div className="ide-loading">Loading</div>}><IdeTokens files={files} onWrite={writeQuiet} setToast={setToast} onJump={(p, t) => { const col = t.start - (files[p]?.text || '').lastIndexOf('\n', t.start - 1); jumpTo(p, t.line, col, t.value.length); if (phone) setMTab('code'); }} /></Suspense> : <IdeStyle files={files} activePath={active} onInsert={insertCode} />}
          </>
        ) : null}
        {activity === 'canvas' && phone ? <Suspense fallback={<div className="ide-loading">Loading</div>}><IdeCanvas key={cid} memory={canvasMemory} rememberDesign={rememberDesign} files={files} onWrite={writeQuiet} onSaveAsset={putAsset} creator={me} setToast={setToast} phone={true} openAssets={() => go('assets')} openFile={(p) => { if (files[p]) { openTab(p); if (phone) setMTab('code'); } }} /></Suspense> : null}
        {activity === 'canvas' && !phone ? <p className="ide-fine">The canvas is open in the main area.</p> : null}
        {activity === 'parts' ? <Suspense fallback={<div className="ide-loading">Loading</div>}><IdeParts facts={facts} covenantId={root?.covenant_id || ''} files={files} onWrite={writeQuiet} openFile={(p) => { if (files[p]) openTab(p); }} setToast={setToast} /></Suspense> : null}
        {activity === 'inspect' ? <Suspense fallback={<div className="ide-loading">Loading</div>}><IdeInspector facts={facts} coin={coin} isDraft={false} onRefresh={refreshChain} /></Suspense> : null}
        {activity === 'data' ? <IdeData files={files} onInsert={insertCode} onWrite={writeTextFile} /> : null}
        {activity === 'sdk' ? (
          <div className="ide-pad ide-stack">
            <p className="ide-fine">Load <code className="ide-code-inline">/site-sdk/v1.js</code> in index.html. Then everything below is on <code className="ide-code-inline">window.Covex</code>. Every call returns a promise.</p>
            {SDK.map((g) => (
              <section key={g.group}>
                <h3 className="ide-h3">{g.group}</h3>
                <ul className="ide-sdk">{g.items.map((it) => (
                  <li key={it.name}>
                    <button type="button" className="ide-sdk-item" onClick={() => { navigator.clipboard?.writeText(it.name); setToast(`Copied ${it.name}`); }} title="Copy">
                      <code>{it.name.split(/(?<=[(.])/).map((part, i) => <span key={i}>{part}{i < it.name.split(/(?<=[(.])/).length - 1 ? <wbr /> : null}</span>)}</code><span className="ide-fine">{it.info}</span>
                    </button>
                  </li>
                ))}</ul>
              </section>
            ))}
            {facts ? (
              <section>
                <h3 className="ide-h3">Your covenant</h3>
                <p className="ide-fine">Type {root?.covenant_id && <><code className="ide-code-inline">COVENANT_ID</code>, </>} <code className="ide-code-inline">COVENANT_ADDRESS</code> or an entry name in app.js to insert it.</p>
              </section>
            ) : null}
          </div>
        ) : null}
        {activity === 'publish' ? (
          <div className="ide-pad ide-stack">
            <label className="ide-field"><span>Name</span><input className="ide-input" maxLength={80} value={meta.name} onChange={(e) => setMeta({ ...meta, name: e.target.value })} placeholder="What people see on Explore" /></label>
            <label className="ide-field"><span>Summary</span><textarea className="ide-input ide-textarea" maxLength={280} value={meta.summary} onChange={(e) => setMeta({ ...meta, summary: e.target.value })} placeholder="One or two plain sentences" /><span className="ide-count">{meta.summary.length} of 280</span></label>
            <div className="ide-field"><span>Cover</span><IdeCover cover={cover} onCover={setCover} title={meta.name} files={files} onWriteCode={writeCoverCode} videos={fileList.filter((p) => /\.(mp4|webm)$/i.test(p))} video={coverVideo ?? existing?.record?.card?.video ?? ''} onVideo={setCoverVideo} cardMode={existing?.record?.card?.mode || ''} /></div>
            <ConnectedAccount />
            <div className="ide-stack" data-testid="ide-instances-setting">
              <h3 className="ide-h3">Instances people can join</h3>
              <label className="ide-check-toggle">
                <input
                  type="checkbox"
                  data-testid="ide-kind-enabled"
                  checked={!!meta.kind?.enabled}
                  onChange={(e) => setMeta({ ...meta, kind: { ...defaultKind, ...(meta.kind || {}), enabled: e.target.checked, instance: meta.kind?.instance || facts?.contract || entry?.contract || '' } })}
                />
                <span>Show its open coins as instances people can join</span>
              </label>
              {meta.kind?.enabled ? (
                <div className="ide-stack">
                  <label className="ide-field">
                    <span>Instance title</span>
                    <input className="ide-input" maxLength={80} value={meta.kind.title || ''} onChange={(e) => setMeta({ ...meta, kind: { ...defaultKind, ...meta.kind, title: e.target.value } })} placeholder={meta.name || 'Open instances'} />
                  </label>
                  <label className="ide-field">
                    <span>Button label</span>
                    <input className="ide-input" maxLength={32} value={meta.kind.action || ''} onChange={(e) => setMeta({ ...meta, kind: { ...defaultKind, ...meta.kind, action: e.target.value } })} placeholder="Join" />
                  </label>
                  <label className="ide-field">
                    <span>Instance group id</span>
                    <input className="ide-input" maxLength={40} value={meta.kind.slug || ''} onChange={(e) => setMeta({ ...meta, kind: { ...defaultKind, ...meta.kind, slug: e.target.value } })} placeholder="Generated from the name if left blank" />
                  </label>
                  {facts?.fields?.length ? (
                    <label className="ide-field">
                      <span>Phase state field (optional)</span>
                      <select className="ide-input" value={meta.kind.phaseField || ''} onChange={(e) => setMeta({ ...meta, kind: { ...defaultKind, ...meta.kind, phaseField: e.target.value } })}>
                        <option value="">No phase field</option>
                        {facts.fields.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
                      </select>
                    </label>
                  ) : null}
                  <p className="ide-fine">Open coins of this covenant appear in the event lobby so people can pick one and join.</p>
                </div>
              ) : <p className="ide-fine">Turn this on if people should see and join open coins of this covenant.</p>}
            </div>
            <h3 className="ide-h3">Publication contents</h3>
            <dl className="ide-carry" data-testid="ide-carry">
              <div><dt>Contracts</dt><dd>{carried.contracts.join(', ') || 'None yet'}</dd></div>
              <div><dt>Coins</dt><dd>{carried.coins}</dd></div>
              <div><dt>Steps</dt><dd>{carried.steps}</dd></div>
              <div><dt>Facts</dt><dd>{carried.feeds}</dd></div>
              <div><dt>Card values</dt><dd>{carried.card ? 'Yours' : 'Covex draws the card'}</dd></div>
            </dl>
              <div className="ide-stack" data-testid="ide-add-contracts">
                <h3 className="ide-h3">More contracts in this event</h3>
                {extra.map((x) => (
                  <div key={x.cid} className="ide-carry-row"><span>{x.contract} <span className="ide-fine">{x.cid.slice(0, 8)}…{x.cid.slice(-6)}</span></span><button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" onClick={() => setExtra((xs) => xs.filter((y) => y.cid !== x.cid))}>Remove</button></div>
                ))}
                {others.slice(0, 12).map((c) => (
                  <div key={c.covenant_id} className="ide-carry-row"><span>{c.contract || 'Covenant'} <span className="ide-fine">{c.covenant_id.slice(0, 8)}…{c.covenant_id.slice(-6)}</span></span><button type="button" className="ide-btn ide-btn-sm" disabled={!!extraBusy} onClick={() => addOther(c)}>{extraBusy === c.covenant_id ? 'Adding' : 'Add'}</button></div>
                ))}
                <p className="ide-fine">{others.length || extra.length ? 'Covenants you deployed on Kaspa from this browser can be added here. ' : 'No other covenant of yours was deployed from this browser. '}To add a contract from its source and constructor values, with or without a coin, open Event settings and use More contracts.</p>
              </div>
            <>
            <p className="ide-fine">{existing ? 'Everything the event already has stays. Add contracts and coins, write steps, card values and Facts in the event settings, then publish here.' : 'After publication, add more contracts and coins, steps, card values and oracle feeds in the event settings.'}</p>
            {existing && <Link className="ide-btn" data-testid="ide-event-settings" to={`/studio/publish?update=${existing.id}`} style={{ whiteSpace: 'normal', height: 'auto', minHeight: 44, textAlign: 'center' }}>Event settings</Link>}
            </>
            {life?.issues.length ? <ul className="ide-life-issues" data-testid="ide-life-deploy">{life.issues.map((i) => <li key={i.entry} className={'is-' + i.level}><strong>{i.level === 'error' ? 'Review the funded rules' : 'Check'}</strong><span>{i.text}</span></li>)}</ul> : null}
            <h3 className="ide-h3">Checks</h3>
            <button type="button" className="ide-btn ide-btn-sm ide-checks-open" data-testid="ide-open-checks" onClick={() => { setBottomTab('checks'); setBottomOpen(true); if (phone) setMTab('console'); }}>{checks.length ? `Page checks: ${checkFix} to fix, ${checks.length - checkFix} to look at` : 'Page checks: all pass'}</button>
            <ul className="ide-checks">
              {[['compiled', 'Covenant compiled'], ['coin', 'Open output verified on Kaspa'], ['site', 'Page passes the checks'], ['name', 'Name added'], ['wallet', 'Covex Wallet connected']].map(([k, label]) => (
                <li key={k} className={ready[k] ? 'is-ok' : 'is-no'}><span className="ide-check-label">{label}</span><span className="ide-check-state">{ready[k] ? 'Done' : 'Not yet'}</span></li>
              ))}
            </ul>
            {needsFiles && <p className="ide-fine">Open the saved project or choose starter files before publishing an update.</p>}
            {!ready.coin && <p className="ide-fine">You can keep editing while Studio checks for an unspent output. Publication stays off until verification succeeds. Do not fund again.</p>}
            {ready.coin && !root?.covenant_id && <p className="ide-fine">Plain script outputs require a matching creator claim before publication. Review the claim in Build.</p>}
            {entry?.artifact?.language === 'script' && <p className="ide-fine">Raw script designs can be exported. Publishing requires a supported source that reproduces the funded script.</p>}
            {publish.err ? <p className="ide-err" role="alert">{publish.err}</p> : null}
            {publish.done ? (
              <div className="ide-done" role="status">
                <p>{publish.done.ui?.review === 'flagged' ? 'Page review flagged this version. Check the warnings before publishing again.' : publish.done.ui?.review === 'passed' ? 'Published. The page review passed.' : 'Publication recorded. Page review is pending.'}</p>
                <Link className="ide-btn ide-btn-mint" to={eventPath(publish.done.id, cid)}>Open the event</Link>
              </div>
            ) : null}
            <WalletStorageMeter
              address={me || ''}
              pendingBytes={pendingDraftBytes}
              existingProjectId={meta.event_id || existing?.id || null}
              refreshKey={publish.done ? 1 : 0}
              onQuotaState={(st) => setQuotaBlocked(Boolean(st?.blocked))}
            />
            <button type="button" className="ide-btn ide-btn-mint ide-btn-lg" disabled={publish.busy || quotaBlocked || !Object.values(ready).every(Boolean)} onClick={doPublish}>
              {publish.busy ? publish.progress || 'Publishing' : meta.event_id ? 'Publish update' : 'Publish event'}
            </button>
            {!ready.wallet ? <button type="button" className="ide-btn" onClick={openWallet}>Connect Covex Wallet</button> : null}
            {meta.event_id ? <p className="ide-fine">Updates keep the same event and its link.</p> : null}
          </div>
        ) : null}
        {activity === 'tx' ? (
          <Suspense fallback={<p className="ide-fine ide-pad">Loading</p>}>
            <IdeTx facts={facts} factsBusy={factsBusy} factsErr={factsErr} entry={entry} coin={root ? coin : null} root={root} cid={cid} wallet={wallet} me={me} covexWallet={covexWallet} log={log} setToast={setToast} tip={tip} meta={meta} incoming={incoming} onIncoming={previewRequests.answer} bench={benchFor} sim={sim} />
          </Suspense>
        ) : null}
        {activity === 'steps' ? (
          <Suspense fallback={<p className="ide-fine ide-pad">Loading</p>}>
            <IdeSteps facts={facts} factsBusy={factsBusy} factsErr={factsErr} coin={coin} root={root} cid={cid} tip={tip} meta={meta} setMeta={setMeta} log={log} sim={sim} roots={[...(root ? [{ ...root, sompi: coin?.value_sompi ?? coin?.value }] : []), ...extra.map((x) => x.root)].filter((r) => r && r.covenant_id)} />
          </Suspense>
        ) : null}
        {activity === 'sim' ? (
          <Suspense fallback={<p className="ide-fine ide-pad">Loading</p>}>
            <IdeSim facts={facts} factsBusy={factsBusy} factsErr={factsErr} coin={coin} root={root} cid={cid} tip={tip} sim={sim} setSim={(patch) => setSimState((x) => ({ ...x, ...patch }))} emit={(n, d) => bridgeStop.current?.emit?.(n, d)} log={log} me={me} simDraft={null} />
          </Suspense>
        ) : null}
        {activity === 'design' ? (
          <Suspense fallback={<p className="ide-fine ide-pad">Loading</p>}>
            <IdeDesign files={files} cid={cid} activePath={active} onInsert={insertCode} onWrite={writeTextFile} setToast={setToast} />
          </Suspense>
        ) : null}
        {activity === 'versions' ? (
          <Suspense fallback={<p className="ide-fine ide-pad">Loading</p>}>
            <IdeTools key={[cid, me, reopen, session ? 'remote' : 'local'].join('/')}
              tool={activity} cid={cid} facts={facts} entry={entry} coin={coin} root={root} tip={tip}
              wallet={wallet} me={me} covexWallet={covexWallet} session={session} log={log} setToast={setToast}
              files={files} meta={meta} setMeta={setMeta}
              restore={restoreFiles}
              api={versionApi}
            />
          </Suspense>
        ) : null}
      </div>
      {guide >= 0 && GUIDE[guide] ? (
        <div className="ide-guide" role="region" aria-labelledby="ide-guide-title">
          <span className="ide-guide-step">{guide + 1} of {GUIDE.length}</span>
          <h2 id="ide-guide-title" className="ide-guide-title">{GUIDE[guide].title}</h2>
          <p className="ide-guide-text">{GUIDE[guide].text}</p>
          <div className="ide-row">
            <button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" onClick={endGuide}>Skip</button>
            <span className="ide-grow" />
            {guide > 0 ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => setGuide(guide - 1)}>Back</button> : null}
            <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={() => {
              const n = guide + 1;
              if (n >= GUIDE.length) { endGuide(); return; }
              setGuide(n);
              const at = GUIDE[n].at;
              if (ACTIVITIES.some((a) => a.id === at)) { setActivity(at); setSideOpen(true); if (phone) setMTab('side'); }
            }}>{guide + 1 >= GUIDE.length ? 'Start building' : 'Next'}</button>
          </div>
        </div>
      ) : null}
    </aside>
  );

  const historyControls = (
    <div className="desk-history" role="group" aria-label="Edit">
      <button type="button" className="ide-hbtn is-icon" aria-label="Undo" title={`Undo (${MOD}+Z)`} onClick={() => editorApi.current?.undo()}><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></svg></button>
      <button type="button" className="ide-hbtn is-icon" aria-label="Redo" title={`Redo (${MOD}+Shift+Z)`} onClick={() => editorApi.current?.redo()}><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5" /><path d="M20 9H10a6 6 0 0 0 0 12h3" /></svg></button>
    </div>
  );
  const wrapControl = (
    <button className="ide-ed-act desk-wrap" type="button" onClick={toggleWrap} aria-pressed={wrap}
      aria-label="Wrap long lines" title="Wrap long lines without changing the file">Wrap</button>
  );
  const editor = (
    <section className={`ide-editor${guideAt === 'editor' ? ' ide-glow' : ''}`} aria-label="Editor">
      <div className="ide-tabs" role="tablist" aria-label="Open files" ref={(el) => { const a = el?.querySelector('.ide-tab.is-active'); if (a && (a.offsetLeft < el.scrollLeft || a.offsetLeft + a.offsetWidth > el.scrollLeft + el.clientWidth)) { const pad = parseFloat(getComputedStyle(el).paddingLeft) || 0; if (el.scrollWidth - el.clientWidth <= pad && a.offsetLeft + a.offsetWidth <= el.scrollWidth) el.scrollLeft = 0; else el.scrollLeft = Math.max(0, a.offsetLeft + a.offsetWidth - el.clientWidth); } }}>
        {tabs.map((p) => (
          <div key={p} className={`ide-tab${active === p ? ' is-active' : ''}${dirty.has(p) ? ' is-dirty' : ''}`} role="presentation">
            <button type="button" role="tab" aria-selected={active === p} className="ide-tab-open" onClick={() => setActive(p)}>
              <span className={`ide-ficon tone-${fileIcon(p).tone}`}>{fileIcon(p).label}</span>
              <span className="ide-tab-name">{shown(p).split('/').pop()}</span>
              {dirty.has(p) ? <span className="ide-sr">, not saved yet</span> : null}
            </button>
            <button type="button" className="ide-tab-x" aria-label={`Close ${p}`} onClick={() => closeTab(p)}>
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </div>
        ))}
      </div>
      {active === SIL ? (
        <div className="ide-ed-bar ide-sil-bar">
          {historyControls}

          <span className="ide-ed-path"><span className="is-leaf">{SIL}</span></span>
          <span className="ide-grow" />
          {silOut.text ? <span className={'ide-ed-chip ' + (silOut.ok === false ? 'is-warn' : 'is-ok')} role="status">{silOut.ok === false ? 'Does not compile' : silOut.busy ? 'Compiling' : 'Compiles'}</span> : null}
          <span className="ide-ed-meta">Independent source copy</span>
          {wrapControl}
          <button type="button" className="ide-ed-act" disabled={silOut.busy || !silText} onClick={compileSil}>Compile</button>
          <Link className="ide-ed-act" to="/build">Open Build</Link>
        </div>
      ) : null}
      {active === SIL ? <p className="ide-sil-out">Editing this copy does not change the funded covenant. Publish always uses the original source.</p> : null}
      {active === SIL && silOut.text ? <p className={'ide-sil-out' + (silOut.ok === false ? ' is-bad' : '')}>{silOut.text}</p> : null}
      {active && isTsSource(active) && tsErr[active] ? <p className="ide-sil-out is-bad">{tsErr[active]}</p> : null}
      {active && isTsSource(active) && !tsErr[active] ? <p className="ide-sil-out">Builds to {outOf(active)} in your browser on every change. Load that file in your page.</p> : null}
      {active && files[active] && !files[active].bytes ? (
        <div className="ide-ed-bar">
          {historyControls}
          <span className="ide-ed-path">{active.split('/').map((seg, i, a) => <span key={i} className={i === a.length - 1 ? 'is-leaf' : ''}>{seg}</span>)}</span>
          <span className="ide-grow" />
          {problems.filter((x) => x.file === active).length ? <button type="button" className="ide-ed-chip is-warn" onClick={() => showPanel('problems')}>{problems.filter((x) => x.file === active).length} to look at</button> : null}
          <span className="ide-ed-meta">{langOf(active)}</span>
          <span className="ide-ed-meta">{(files[active].text || '').split('\n').length.toLocaleString('en-US')} lines</span>
          {wrapControl}
          <button type="button" className="ide-ed-act" title="Format this file (Shift+Alt+F)" onClick={formatNow}>Format</button>
        </div>
      ) : null}
      <div className="ide-editor-body">
        {active === SIL ? (
          <Suspense fallback={<div className="ide-loading">Loading the editor</div>}>
            <IdeEditor key={SIL} path={SIL} value={silText ?? ''} onChange={(t) => setSilText(t)} completions={[]} states={states} fontSize={fontSize} apiRef={editorApi} onCursor={setCursor} onProblems={() => {}} />
          </Suspense>
        ) : active && files[active] && !files[active].bytes ? (
          <Suspense fallback={<div className="ide-loading">Loading the editor</div>}>
            <IdeEditor key={active} path={active} value={files[active].text} onChange={(t) => setText(active, t)} completions={completions} states={states} fontSize={fontSize} apiRef={editorApi} onCursor={setCursor} onProblems={onSyntax} />
          </Suspense>
        ) : (
          <div className="ide-blank">
            <h3 className="ide-blank-title">No file open</h3>
            <p className="ide-blank-text">Pick a file in Files, or press {MOD} P and type its name.</p>
            <div className="ide-row"><button type="button" className="ide-btn ide-btn-sm" onClick={() => go('files')}>Show files</button><button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" onClick={() => setPalette(true)}>Commands</button></div>
          </div>
        )}
      </div>
    </section>
  );

  const preview = (
    <section className={`ide-preview${guideAt === 'preview' ? ' ide-glow' : ''}`} aria-label="Preview"
      aria-description={studioPreviewLabel({
        scene: !!screen, saved: runningSaved, revision: Number(rev), published: liveOnly && runningPreview,
        running: !!(localLive && liveLocalDoc), layout: !!lookDoc,
      })} hidden={phone && mTab !== 'preview'}>
      <div className="ide-preview-bar">
        <div className="ide-seg" role="radiogroup" aria-label="Device">
          {DEVICES.map((d) => (
            <button key={d.id} type="button" role="radio" aria-checked={device === d.id} className={`ide-seg-btn${device === d.id ? ' is-on' : ''}`} onClick={() => pickDevice(d.id)}>{d.label}</button>
          ))}
        </div>
        {canTurn ? <button type="button" className={`ide-icon-btn${landscape ? ' is-on' : ''}`} aria-pressed={landscape} aria-label="Turn sideways" title="Turn sideways (Alt+R)" onClick={() => setLandscape((v) => !v)}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="7" y="3" width="10" height="18" rx="2" transform={landscape ? 'rotate(90 12 12)' : undefined} /><path d="M3 9a9 9 0 0 1 4-5M21 15a9 9 0 0 1-4 5" /></svg></button> : null}
        {device === 'compare' ? <span className="ide-fine ide-nowrap">Side by side</span> : (<>
          <div className="ide-seg ide-zoom" role="radiogroup" aria-label="Zoom">{[['fit', 'Fit'], ['0.5', '50%'], ['1', '100%']].map(([z, l]) => <button key={z} type="button" role="radio" aria-checked={zoom === z} className={`ide-seg-btn${zoom === z ? ' is-on' : ''}`} title="Zoom (Alt+Z)" onClick={() => setZoom(z)}>{l}</button>)}</div>
          <span className="ide-fine ide-nowrap">{dev.w} by {dev.h}{scale !== 1 ? `, ${Math.round(scale * 100)}%` : ''}</span>
        </>)}
        <span className="ide-grow" />
        {!screen && <label className="ide-toggle"><input type="checkbox" checked={autoReload} onChange={(e) => setAutoReload(e.target.checked)} /><span>Auto reload</span></label>}
        <button type="button" className="ide-icon-btn" aria-label="Reload preview" title={`Reload (${MOD}+Enter)`} onClick={reload}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" /></svg></button>
      </div>
      {!liveOnly && files['index.html']?.text ? (
        <LifecycleControls scene={screen} setScene={chooseScreen} html={files['index.html'].text}
          save={html => {
            replaceIn('index.html', html);
            setScreenRevision(n => n + 1);
            setToast('Updated index.html. Check the screen in preview.');
          }} />
      ) : null}
      {!screen && view && rev > 0 ? (
        <div className="ide-urlbar">
          <svg className="ide-urlbar-ic" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
          <span className="ide-urlbar-host" title="Your saved files, run against the real chain. Visitors see them after publication and review.">Preview</span>
          {sitePages.length > 1 ? (
            <select className="ide-urlbar-page" aria-label="Page in the preview" value={files[previewPage] ? previewPage : HOME} onChange={(e) => openPreview(e.target.value)}>
              {sitePages.map((pg) => <option key={pg.path} value={pg.path}>{pg.path}{pg.title ? `, ${pg.title}` : ''}</option>)}
            </select>
          ) : <span className="ide-urlbar-path">{files[previewPage] ? previewPage : HOME}</span>}
          <span className="ide-grow" />
          <span className="ide-urlbar-rev">Revision {rev}</span>
        </div>
      ) : null}
      {visiblePreview && !screen && sdkPending ? (
        <div className="ide-script-choice">
          <span role="status">{sdk.status === 'failed' ? 'Covex SDK unavailable. Scripts are off.' : 'Loading the Covex SDK…'}</span>
          {sdk.status === 'failed' && <button type="button" className="ide-btn ide-btn-sm" onClick={() => {
            setSdk({ status: 'loading', code: '' });
            retrySdk(n => n + 1);
          }}>Retry SDK</button>}
        </div>
      ) : visiblePreview && !screen && canRunPreview ? (
        <div className="ide-script-choice" aria-label="Page scripts" role="group">
          <span role="status">{runningPreview ? 'Scripts running' : liveOnly ? 'Published page' : 'Scripts off'}</span>
          {runningPreview
            ? <button type="button" className="ide-btn ide-btn-sm" onClick={()=>approvePreview(null)}>Stop scripts</button>
            : <button type="button" className="ide-btn ide-btn-sm" onClick={reviewPreview}>Run scripts</button>}
        </div>
      ) : null}
      <div className="ide-preview-box" ref={previewBox}>
        {!visiblePreview ? null : screen ? (
          <div className="ide-device" style={{ width: dev.w * scale, height: frameH * scale }}>
            <iframe className="ide-frame" key={`${frameKey}:${screenRevision}`} title={SCENES[screen][0] + ' design preview'} srcDoc={lookDoc}
              sandbox="" referrerPolicy="no-referrer" style={{ width: dev.w, height: frameH, transform: `scale(${scale})` }} />
          </div>
        ) : runningSaved && device === 'compare' ? (
          <IdeCompare src={`${viewUrl(view, rev, files[previewPage] ? previewPage : HOME)}#covenant=${cid}`} frameKey={frameKey} mainRef={frameRef} handlersRef={handlersRef} box={boxSize} turned={landscape} onLog={(t) => log('error', t)} />
        ) : runningSaved ? (
          <div className={`ide-device is-${dev0.id}${canTurn && landscape ? ' is-turned' : ''}`} style={{ width: dev.w * scale, height: frameH * scale }}>
            <iframe
              key={frameKey}
              ref={frameRef}
              className="ide-frame"
              title="Page preview"
              src={`${viewUrl(view, rev, files[previewPage] ? previewPage : HOME)}${previewQuery}#covenant=${cid}`}
              sandbox="allow-scripts allow-forms allow-pointer-lock"
              referrerPolicy="no-referrer"
              allow={FRAME_ALLOW}
              allowFullScreen
              style={{ width: dev.w, height: frameH, transform: `scale(${scale})` }}
            />
          </div>
        ) : localLive && liveLocalDoc ? (
          <div className={`ide-device is-${dev0.id}${canTurn && landscape ? ' is-turned' : ''}`} style={{ width: dev.w * scale, height: frameH * scale }}>
            <iframe
              key={`${frameKey}-${sdkCode ? 'sdk' : 'ext'}`}
              ref={frameRef}
              className="ide-frame"
              title="Page preview"
              srcDoc={liveLocalDoc}
              sandbox="allow-scripts allow-forms allow-pointer-lock"
              referrerPolicy="no-referrer"
              allow={FRAME_ALLOW}
              allowFullScreen
              style={{ width: dev.w, height: frameH, transform: `scale(${scale})` }}
            />
          </div>
        ) : lookDoc ? (
          <div className="ide-look">
            <div className={`ide-device is-${dev0.id}${canTurn && landscape ? ' is-turned' : ''}`} style={{ width: dev.w * scale, height: frameH * scale }}>
              <iframe className="ide-frame" title="How your page looks, scripts off" srcDoc={lookDoc} sandbox="" referrerPolicy="no-referrer" style={{ width: dev.w, height: frameH, transform: `scale(${scale})` }} />
            </div>
            {!canRunPreview && !sdkPending && <div className="ide-look-bar" data-testid="ide-look-bar">
              <p className="ide-look-text"><strong>Scripts off.</strong> {view ? 'Save this version before running the page.' : 'You can review the layout without running the page.'}</p>
            </div>}
          </div>
        ) : (
          <div className="ide-preview-empty">
            {view ? <><span className="ide-spin" aria-hidden="true" /><h3 className="ide-h3">Saving your files</h3><p className="ide-fine">Review the saved version before running its scripts.</p></> : <>
            <p className="ide-eyebrow">Preview</p>
            <h3 className="ide-blank-title">Preview your page</h3>
            <p className="ide-blank-text">Add an index.html file to check the layout. Scripts stay off until you choose to run them.</p>
            <ol className="ide-steps">
              <li><span className="ide-step-n">1</span><span><strong>Sign in with Covex Wallet.</strong> One signed message, no transaction.</span></li>
              <li><span className="ide-step-n">2</span><span><strong>Your files save to Covex</strong> for this wallet, so they follow you to any device.</span></li>
              <li><span className="ide-step-n">3</span><span><strong>Edit and watch.</strong> Check your page at phone, tablet and desktop sizes.</span></li>
            </ol>
            <button type="button" className="ide-btn ide-btn-mint" disabled={sessionBusy} onClick={signIn}>{sessionBusy ? 'Waiting for the wallet' : me ? 'Sign in to preview' : 'Connect Covex Wallet'}</button>
            </>}
          </div>
        )}
      </div>
    </section>
  );

  // The terminal's view of this workspace (owner 2026-12-09). JavaScript runs in the preview frame;
  // SilverScript runs on the Kaspa engine through the test bench; nothing is signed or sent.
  const termCtx = {
    files,
    extra: {
      ls: (_, o) => Object.keys(filesRef.current).sort().map((p) => o.out(shown(p).padEnd(32) + (filesRef.current[p].bytes ? filesRef.current[p].bytes.length + ' bytes' : (filesRef.current[p].text || '').split('\n').length + ' lines'))),
      cat: ([f], o) => { if (f === SIL) return String(silText ?? readSil()).split('\n').map(o.out); const p = filesRef.current[f] ? f : stored(f); const x = filesRef.current[p]; if (!x) return [o.err('There is no file ' + f + '. Type ls.')]; if (x.bytes) return [o.note(f + ' is ' + x.bytes.length + ' bytes of binary.')]; return String(x.text || '').split('\n').slice(0, 400).map(o.out); },
      new: ([f], o) => (f && addFile(f) ? [o.note('Added ' + f + '.' + (/\.(map|data|bin)$/i.test(f) ? ' To run new ' + f + ' as JavaScript instead, end the line with ;' : ''))] : [o.err('Name the file, for example new app.tsx.')]),
      source: (_, o) => { openTab(SIL); return [o.note('Opened covenant.sil.')]; },
      build: async (_, o) => { if (silText === null) setSilText(readSil()); await compileSil(); return [o.note('See the bar above the editor for the result.')]; },
      state: async (_, o) => { if (!facts?.fields?.length) return [o.note('This covenant keeps no state.')]; const red = coin?.redeem_hex; if (!red) return [o.note('No coin on chain to read yet.')]; await termCtx.compile(); const v = stateOfRedeem(contractOf(benchRef.current.compiled), red); return [o.note(coin?.redeem_hex ? 'State of the coin on chain now:' : 'Starting state of the draft:'), ...facts.fields.map((f) => o.out(f.name.padEnd(20) + ' ' + (typeof v[f.name] === 'object' ? JSON.stringify(v[f.name]) : String(v[f.name]))))]; },
      coin: (_, o) => (coin ? [o.out('Coin ' + String(coin.tx_id || coin.txid || '').slice(0, 16) + '… holds ' + kasText(coin.value_sompi || coin.amount || coin.sompi || '0'))] : [o.note('No coin found on chain.')]),
      paths: (_, o) => { if (!life) return [o.note('Open a covenant with its source first.')]; return [...life.entries.map((e) => o.out(e.name.padEnd(20) + ' ' + lifeLabel(e))), ...life.issues.map((i) => (i.level === 'error' ? o.err(i.text) : o.note(i.text)))]; },
      checks: (_, o) => { setBottomTab('checks'); setBottomOpen(true); return [o.note(checks.length + ' page checks to look at. Opened Checks.')]; },
      go: ([a], o) => { const t = ACTIVITIES.find((x) => x.id === a || x.label.toLowerCase() === String(a || '').toLowerCase() || (a === 'deploy' && x.id === 'publish') || (a === 'simulate' && x.id === 'sim') || (a === 'transactions' && x.id === 'tx')); if (!t) return [o.err('Tools: ' + ACTIVITIES.map((x) => x.label.toLowerCase()).join(', '))]; go(t.id); return [o.note('Opened ' + t.label + '.')]; },
      design: ([a], o) => { if (!a) return [o.err('Name a design tool.')]; go('design'); setTimeout(() => pickTool('design', a), 30); return [o.note('Opened Design, ' + a + '.')]; },
      preview: (args, o) => { for (const a of args) { if (DEVICES.some((d) => d.id === a)) pickDevice(a); else if (a === 'all') pickDevice('compare'); else if (a === 'fit') setZoom('fit'); else if (a === '50') setZoom('0.5'); else if (a === '100') setZoom('1'); else if (a === 'turn') setLandscape((v) => !v); else return [o.err('preview takes phone, tablet, desktop, tv, all, fit, 50, 100 or turn.')]; } return [o.note('Preview updated.')]; },
      inspect: async ([sel], o) => { if (!sel) return [o.err('Name a CSS selector, for example inspect h1.')]; const code = 'const e=document.querySelector(' + JSON.stringify(sel) + ');if(!e)return "Nothing matches ' + sel.replace(/["\\]/g, '') + '";const r=e.getBoundingClientRect(),s=getComputedStyle(e);return [e.tagName.toLowerCase()+(e.id?"#"+e.id:"")+(e.className&&typeof e.className==="string"?"."+e.className.trim().split(/\\s+/).join("."):""),"box "+Math.round(r.width)+" by "+Math.round(r.height)+" at "+Math.round(r.left)+", "+Math.round(r.top),"display "+s.display+", position "+s.position,"font "+s.fontFamily.split(",")[0]+" "+s.fontSize+" / "+s.lineHeight+", weight "+s.fontWeight,"color "+s.color+" on "+s.backgroundColor,"margin "+s.margin+", padding "+s.padding,"border "+s.border+", radius "+s.borderRadius,"shadow "+s.boxShadow].join("\\n")'; const r = await termCtx.repl('(()=>{' + code + '})()', 'auto'); return String(r.text || '').split('\n').map(r.ok ? o.out : o.err); },
      reload: (_, o) => { reload(); return [o.note('Reloaded the preview.')]; },
      save: async (_, o) => [o.note(await saveMessage(flushAll, 'Saved from the terminal'))],
      format: (_, o) => { formatNow(); return [o.note('Formatted the open file.')]; },
      export: (_, o) => { exportZip(); return [o.note('Exporting the project as .zip.')]; },
      deploy: (_, o) => { go('publish'); return [o.note('Opened Publish. Review and approve publication separately in Covex Wallet.')]; },
    },
    hasPreview: !!(!scene && (runningSaved || localLive)),
    localRepl: (code, mode) => runLocalJs(code, mode),
    pages: () => pageList(filesRef.current),
    openPage: (pg) => openPreview(pg),
    repl: (code, mode) => new Promise((resolve) => {
      const w = frameRef.current?.contentWindow;
      if (!w) { resolve({ ok: false, text: 'The preview is not running. Open the preview and try again.' }); return; }
      const id = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
      const timer = setTimeout(() => { replWait.current.delete(id); resolve({ ok: false, text: 'No answer from the preview in 20 seconds. Check that this page loads /site-sdk/v1.js.' }); }, 20000);
      replWait.current.set(id, (o) => { clearTimeout(timer); resolve(o); });
      w.postMessage({ cvx: 1, repl: id, code, mode }, '*');
    }),
    compile: async () => {
      const src = entry?.source;
      if (!src) throw new Error('This workspace has no SilverScript source yet. Open a covenant you compiled in Build.');
      const ctor = (entry.constructor_args || []).map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? { ...a, value: a.value ?? a.data, data: a.data ?? a.value } : a));
      const key = JSON.stringify([src, ctor]);
      if (benchRef.current.key !== key) benchRef.current = { key, compiled: await benchCompile(src, ctor), ctor };
      const c = contractOf(benchRef.current.compiled);
      return { name: c.name, size: String(benchRef.current.compiled.script_hex || '').length / 2, entries: c.entries };
    },
    test: (t) => runTest(t, { source: entry?.source, ctor: benchRef.current.ctor, compiled: benchRef.current.compiled }),
    sim: () => simRef.current,
    setSim: (patch) => setSimState((x) => ({ ...x, ...patch })),
    emit: (name, data) => bridgeStop.current?.emit?.(name, data),
  };

  const errors = problems.filter((p) => p.level === 'error').length;
  const bottom = (
    <section className="ide-bottom" aria-label="Console and problems">
      <div className="ide-bottom-bar" role="tablist">
        <button type="button" role="tab" aria-selected={bottomTab === 'console'} className={`ide-btab${bottomTab === 'console' ? ' is-on' : ''}`} onClick={() => setBottomTab('console')}>Console</button>
        <button type="button" role="tab" aria-selected={bottomTab === 'terminal'} className={`ide-btab${bottomTab === 'terminal' ? ' is-on' : ''}`} onClick={() => setBottomTab('terminal')}>Terminal</button>
        <button type="button" role="tab" aria-selected={bottomTab === 'problems'} className={`ide-btab${bottomTab === 'problems' ? ' is-on' : ''}`} onClick={() => setBottomTab('problems')}>Problems{problems.length ? <span className={`ide-badge${errors ? ' is-err' : ''}`}>{problems.length}</span> : null}</button>
        <button type="button" role="tab" aria-selected={bottomTab === 'checks'} className={`ide-btab${bottomTab === 'checks' ? ' is-on' : ''}`} onClick={() => setBottomTab('checks')}>Checks{checks.length ? <span className={`ide-badge${checkFix ? ' is-err' : ''}`}>{checks.length}</span> : null}</button>
        <span className="ide-grow" />
        {bottomTab === 'console' ? <button type="button" className="ide-btn ide-btn-sm ide-btn-quiet" onClick={() => setLogs([])}>Clear</button> : null}
        <button type="button" className="ide-icon-btn" aria-label="Hide panel" title={`Hide (${MOD}+J)`} onClick={() => phone ? setMTab('code') : setBottomOpen(false)}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg></button>
      </div>
      {bottomTab === 'terminal' ? <IdeTerminal ctx={termCtx} lines={termLines} setLines={setTermLines} /> : null}
      {bottomTab === 'checks' ? <IdeChecks files={files} results={checks} limits={checkLimits} onJump={jumpTo} /> : null}
      <div className="ide-bottom-body" role="log" aria-live="polite" hidden={bottomTab === 'terminal' || bottomTab === 'checks'}>
        {bottomTab === 'terminal' || bottomTab === 'checks' ? null : bottomTab === 'console' ? (
          logs.length ? logs.map((l) => (
            <div key={l.id} className={`ide-log is-${l.kind}`}>
              <span className="ide-log-at">{l.at}</span>
              <span className="ide-log-kind">{l.kind}</span>
              <span className="ide-log-text">{l.text}{l.data !== undefined ? <code className="ide-log-data">{(() => { try { return JSON.stringify(l.data).slice(0, 240); } catch { return ''; } })()}</code> : null}</span>
            </div>
          )) : <div className="ide-blank is-low"><h3 className="ide-blank-title">Quiet so far</h3><p className="ide-blank-text">Every call your page makes to Covex, each save and each chain update is listed here with its answer.</p></div>
        ) : problems.length ? problems.map((p, i) => (
          <button type="button" key={i} className={`ide-problem is-${p.level}`} onClick={() => p.file && files[p.file] && (p.line ? jumpTo(p.file, p.line, p.col || 1) : openTab(p.file))}>
            <span className="ide-log-kind">{p.level === 'error' ? 'Error' : 'Note'}</span><span className="ide-log-text">{p.file ? `${p.file}: ` : ''}{p.text}</span>
          </button>
        )) : <div className="ide-blank is-low"><h3 className="ide-blank-title">No problems</h3><p className="ide-blank-text">Every file parses, every page has what it needs and the covenant compiles.</p></div>}
      </div>
    </section>
  );

  const openTool = a => {
    if (!phone && (a === 'inspect' || a === 'style') && layout === 'code') setLayout('split');
    setActivity(a); setSideOpen(true); if (phone) setMTab('side'); };
  const toggleTools = () => phone ? setMTab(t => t === 'side' ? 'code' : 'side') : setSideOpen(v => !v);
  const toggleConsole = () => {
    if (phone) setMTab(t => t === 'console' ? 'code' : 'console');
    else if (canvasOpen) { chooseLayout('split'); setBottomOpen(true); }
    else setBottomOpen(v => !v);
  };
  const pick = (area, tool) => { openTool(area); setTimeout(() => pickTool(area, tool), 30); };
  const showPanel = (t) => { if (canvasOpen) chooseLayout('split'); setBottomTab(t); setBottomOpen(true); if (phone) setMTab('console'); };
  const paletteItems = [
    ...ACTIVITIES.map((a) => ({ id: `go-${a.id}`, group: 'Tools', label: `Open ${a.label}`, keys: [a.key ? `Alt ${a.key}` : '', `G ${a.go}`].filter(Boolean).join(' or '), run: () => openTool(a.id) })),
    ...[['direction', 'Direction', 'a full look from your mood'], ['color', 'Color', 'palettes and ramps'], ['type', 'Type', 'font pairing and fluid sizes'], ['layout', 'Layout', 'grids, stages and building blocks'], ['blocks', 'Blocks', 'buttons, cards, seats, boards'], ['motion', 'Motion', 'timelines and easing'], ['scene', 'Scene', 'live backgrounds'], ['sound', 'Sound', 'interface sounds'], ['check', 'Check', 'contrast, reading and speed']].map(([k, l, d]) => ({ id: `design-${k}`, group: 'Design', label: `Design: ${l}, ${d}`, run: () => pick('design', k) })),
    ...[['color', 'Color'], ['gradient', 'Gradient'], ['type', 'Type'], ['shape', 'Shape'], ['box', 'Box'], ['motion', 'Motion']].map(([k, l]) => ({ id: `style-${k}`, group: 'Style', label: `Style: ${l}`, run: () => pick('style', k) })),
    { id: 'tx-build', group: 'Covenant', label: 'Transactions: build, test and sign a spend', run: () => pick('tx', 'build') },
    { id: 'tx-page', group: 'Covenant', label: 'Transactions: spends asked for by your page', run: () => pick('tx', 'page') },
    { id: 'tx-sent', group: 'Covenant', label: 'Transactions: sent', run: () => pick('tx', 'sent') },
    { id: 'canvas', group: 'Design', label: 'Canvas: place, move and layer text, shapes, images and video', keys: 'G N', run: () => openTool('canvas') },
    { id: 'simulate', group: 'Covenant', label: 'Simulate time, state and wallet in the preview', run: () => openTool('sim') },
    ...[['rules', 'Steps: write a step anyone can run'], ['run', 'Steps: runner'], ['vault', 'Steps: fee vault'], ['feeds', 'Steps: Facts']].map(([k, l]) => ({ id: `steps-${k}`, group: 'Covenant', label: l, run: () => pick('steps', k) })),
    { id: 'cov-source', group: 'Covenant', label: 'Open the covenant source, covenant.sil', run: () => openTab(SIL) },
    { id: 'cov-paths', group: 'Covenant', label: 'Covenant: what each spend path leaves', run: () => openTool('covenant') },
    { id: 'cov-refresh', group: 'Covenant', label: 'Covenant: read the chain again', run: refreshChain },
    ...(!liveOnly && files['index.html']?.text ? Object.entries(SCENES).map(([id, [label]]) => ({
      id: 'screen-' + id, group: 'Preview', label: 'Preview screen: ' + label, run: () => chooseScreen(id),
    })) : []),
    { id: 'reload', group: 'Preview', label: 'Reload preview', keys: `${MOD} Enter`, run: reload },
    ...DEVICES.map((d) => ({ id: `dev-${d.id}`, group: 'Preview', label: d.id === 'compare' ? 'Preview every screen side by side' : `Preview on ${d.label}`, run: () => { pickDevice(d.id); if (phone || canvasOpen || layout === 'code') chooseLayout('preview'); } })),
    ...[['fit', 'Fit the preview to the panel'], ['0.5', 'Preview at half size'], ['1', 'Preview at full size']].map(([z, l]) => ({ id: `zoom-${z}`, group: 'Preview', label: l, keys: 'Alt Z', run: () => setZoom(z) })),
    { id: 'turn', group: 'Preview', label: landscape ? 'Turn the preview upright' : 'Turn the preview sideways', keys: 'Alt R', run: () => setLandscape((v) => !v) },
    { id: 'new', group: 'Files', label: 'New file', run: () => { openTool('files'); setNewFile(''); } },
    { id: 'save', group: 'Files', label: session ? 'Save a version' : 'Save in this browser', keys: MOD + ' S', run: requestSave },
    { id: 'find', group: 'Files', label: 'Find in all files', keys: `${MOD} Shift F`, run: () => openTool('search') },
    { id: 'zip', group: 'Files', label: 'Export the project as .zip', keys: `${MOD} Shift E`, run: exportZip },
    { id: 'blank', group: 'Files', label: 'Start blank: reset index.html, style.css and app.js', run: startBlank },
    { id: 'import', group: 'Files', label: 'Import files or a .zip', run: () => { openTool('files'); setTimeout(() => uploadRef.current?.click(), 80); } },
    { id: 'format', group: 'Editor', label: 'Format this file', keys: 'Shift Alt F', run: formatNow },
    { id: 'fmtsave', group: 'Editor', label: fmtSave ? 'Stop formatting on save' : 'Format files when saving', run: toggleFmtSave },
    { id: 'font+', group: 'Editor', label: 'Larger code', run: () => setFontSize((f) => Math.min(22, f + 1)) },
    { id: 'font-', group: 'Editor', label: 'Smaller code', run: () => setFontSize((f) => Math.max(11, f - 1)) },
    { id: 'reset-view', group: 'View', label: 'Reset layout and code size', run: () => {
      setFontSize(13.5); setSideW(300); setPreviewW(Math.round(layoutWidth() * 0.4)); setBottomH(190);
      setZoom('fit'); setLandscape(false); setSideOpen(true); setLayout('split'); setActivity('files'); setMTab('code');
    } },
    { id: 'wrap', group: 'View', label: wrap ? 'Stop wrapping long lines' : 'Wrap long lines', run: toggleWrap },
    ...(!phone ? ['code', 'split', 'preview'].map(key => ({
      id: 'layout-' + key, group: 'View', label: { code: 'Focus on code', split: 'Split code and preview', preview: 'Focus on preview' }[key],
      run: () => chooseLayout(key),
    })) : []),
    { id: 'side', group: 'View', label: 'Show or hide the side panel', keys: `${MOD} B`, run: toggleTools },
    { id: 'panel', group: 'View', label: 'Show or hide the console', keys: `${MOD} J`, run: toggleConsole },
    { id: 'console', group: 'View', label: 'Show the console', run: () => showPanel('console') },
    { id: 'terminal', group: 'View', label: 'Open the terminal', run: () => showPanel('terminal') },
    { id: 'problems', group: 'View', label: 'Show problems', run: () => showPanel('problems') },
    { id: 'checks', group: 'View', label: 'Run the page checks', keys: `${MOD} Shift Enter`, run: () => showPanel('checks') },
    { id: 'deploy', group: 'Publish', label: 'Publish to Covex', keys: 'G L', run: () => openTool('publish') },
    { id: 'wallet', group: 'Publish', label: 'Connect Covex Wallet', run: openWallet },
    ...(!session ? [{ id: 'signin', group: 'Publish', label: 'Sign in with Covex Wallet', run: signIn }] : []),
    { id: 'guide', group: 'Help', label: 'Show the guide', run: () => setGuide(0) },
    { id: 'keys', group: 'Help', label: 'Keyboard shortcuts', keys: `${MOD} /`, run: () => setKeysOpen(true) },
    ...fileList.filter((p) => !files[p]?.bytes).map((p) => ({ id: `file-${p}`, group: 'Open a file', label: p, run: () => openTab(p) })),
  ];

  const primaryTools = ['files', 'search', 'assets', 'pages', 'design', 'style', 'parts', 'covenant', 'versions'];
  const visibleTools = ACTIVITIES.filter(({ id }) =>
    id !== 'publish' && id !== 'canvas' && (primaryTools.includes(id) || moreTools || activity === id || guideAt === id));
  const originText = root ? 'Output verified' : coin?.unspent === false ? 'Output spent' :
    chainRead?.status === 'unavailable' ? 'Check unavailable' :
    chainRead?.value?.checked && !chainRead.value.address ? 'Address unavailable' :
    entry.submission === 'accepted' ? 'Awaiting indexing' :
    chainRead?.value?.checked === true && !coin && chainRead.value.address ? 'No open output found' : 'Checking funding';
  return createPortal(
    <div id="workspace-main" tabIndex={-1} className="ide-root studio-desk" data-layout={mode} data-wrap={wrap ? 'on' : 'off'} data-testid="studio-ide" data-phone={phone ? '1' : '0'} style={{ '--ide-side-w': `${sideW / 16}rem`, '--ide-preview-w': `${previewW / 16}rem`, '--ide-bottom-h': `${bottomH / 16}rem` }}>
      <header className="ide-top">

        <div className="ide-crumb">
          <Link to="/studio?pick=1" className="ide-studio" title="Back to Studio projects">Projects</Link>
          <span className="ide-crumb-name" title={meta.name || name}>{meta.name || plainName(name) || 'Covenant'}</span>
          {originText ? <span className="ide-origin" data-testid="ide-origin" title={root ? "Open output verified on Kaspa" : "Editing is available while Studio checks the current output."}>{originText}</span> : null}
          <span className="ide-save-slot"><span className={`ide-save is-${saveState}`} role="status">{saveLabel}</span></span>
        </div>
        {!phone ? (
          <div className="desk-modes" role="group" aria-label="Workspace layout">
            {[['code','Code'], ['split','Split'], ['preview','Preview'], ['canvas','Design']].map(([key,label]) =>
              <button type="button" key={key} aria-pressed={mode === key}
                title={key === 'canvas' ? 'Open the design canvas' : label + ' view'}
                onClick={() => chooseLayout(key)}>{label}</button>)}
          </div>
        ) : null}
        <span className="ide-grow" />
        {!phone ? (
          <>
            <button type="button" className="ide-hcmd" onClick={() => setPalette(true)} aria-label="Commands" title={`Commands (${MOD}+K)`}><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg><span className="ide-hcmd-t">Commands</span><kbd>{MOD} K</kbd></button>
            <div className="ide-hgroup is-more" role="group" aria-label="Project">
              <button type="button" className="ide-hbtn is-icon" aria-label="Keyboard shortcuts" title={`Keyboard shortcuts (${MOD}+/)`} onClick={() => setKeysOpen(true)}><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="6" width="19" height="12" rx="2.5" /><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M8 14h8" /></svg></button>
              <button type="button" className="ide-hbtn is-icon" aria-label="Export the project as .zip" title={`Export as .zip (${MOD}+Shift+E)`} onClick={exportZip}><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11" /><path d="m7.5 10.5 4.5 4.5 4.5-4.5" /><path d="M5 20h14" /></svg></button>
            </div>
          </>
        ) : null}
        {/* Not an account login: one signed Covex Wallet message keeps this workspace and its versions on Covex for that wallet. */}
        {!session && !phone ? <button type="button" className="ide-hbtn is-text" disabled={sessionBusy} onClick={signIn} aria-label="Save to Covex with Covex Wallet" title="Keep this workspace and its versions on Covex for your wallet. One signed message in Covex Wallet, no transaction. Until then it is saved in this browser."><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 8.5a4 4 0 0 1-.5 9.5" /><path d="M12 12v8" /><path d="m9 15 3-3 3 3" /></svg><span>{sessionBusy ? 'Waiting' : 'Save to Covex'}</span></button> : null}

        <button type="button" className="ide-hbtn is-primary" aria-label="Publish event" onClick={() => go('publish')}><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V5" /><path d="m7 10 5-5 5 5" /><path d="M5 19h14" /></svg><span>Publish</span></button>
      </header>
      <IdeNotice />
      {saveState === 'error' ? (
        <div className="desk-save-warning" role="alert">
          <span>{saveProblem || 'Changes are not saved. Keep this tab open or export a copy.'}</span>
          <button type="button" onClick={retrySave}>{session ? 'Compare saved files' : 'Retry save'}</button>
          <button type="button" onClick={exportZip}>Export ZIP</button>
        </div>
      ) : null}

      {phone ? (
        <div className="ide-mobile">
          <div className="ide-mobile-body">
            {mTab === 'side' ? (
              <div className="ide-mobile-side">
                <div className="ide-seg ide-seg-scroll" role="tablist" aria-label="Tools" ref={toolStripRef}>
                  {ACTIVITIES.map((a) => <button key={a.id} type="button" role="tab" aria-selected={activity === a.id} className={`ide-seg-btn${activity === a.id ? ' is-on' : ''}`} onClick={() => setActivity(a.id)}>{a.label}</button>)}
                </div>
                {sidePanel}
              </div>
            ) : mTab === 'code' ? editor : mTab === 'preview' ? null : bottom}
            {/* Hiding Preview unmounts its frame and revokes permission to run. */}
            {preview}
          </div>
          <nav className="ide-mobile-nav" aria-label="Studio">
            {[['side', 'Tools'], ['code', 'Code'], ['preview', 'Preview'], ['console', 'Console']].map(([id, label]) => (
              <button key={id} type="button" className={`ide-mnav${mTab === id ? ' is-on' : ''}`} aria-current={mTab === id ? 'page' : undefined} onClick={() => setMTab(id)}>{label}{id === 'console' && errors ? <span className="ide-badge is-err">{errors}</span> : null}</button>
            ))}
            <button type="button" className="ide-mnav" aria-label="Commands" aria-haspopup="dialog" onClick={() => setPalette(true)}>Search</button>
          </nav>
        </div>
      ) : (
        <div className="ide-main">
          <nav className="ide-activity" aria-label="Tools">
            {visibleTools.map((a) => (
              <button key={a.id} type="button" className={`ide-act${activity === a.id && sideOpen ? ' is-on' : ''}${guideAt === a.id ? ' ide-glow' : ''}`} aria-label={a.label} aria-pressed={activity === a.id && sideOpen} title={`${a.label} (${a.key ? `Alt+${a.key}, ` : ''}G then ${a.go})`} onClick={() => go(a.id)}>
                <Icon id={a.id} />
                <span className="ide-act-label">{a.label === 'Transactions' ? 'Tx' : a.label}</span>
              </button>
            ))}
            <button type="button" className="ide-act desk-more" aria-label={moreTools ? 'Fewer tools' : 'More tools'}
              aria-expanded={moreTools} onClick={() => setMoreTools(v => !v)}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={moreTools ? 'M5 12l5-5 5 5' : 'M5 8l5 5 5-5'} />
              </svg>
              <span className="ide-act-label">{moreTools ? 'Less' : 'More'}</span>
            </button>
          </nav>
          {sideOpen && activity !== 'canvas' ? (<>{sidePanel}<Splitter axis="x" value={sideW} min={220} max={560} onChange={setSideW} label="Resize side panel" /></>) : null}
          <div className="ide-center">
            <div className={'ide-work' + (activity === 'canvas' && sideOpen ? ' is-canvas' : '')}>
              {activity === 'canvas' && sideOpen ? <Suspense fallback={<div className="ide-loading">Loading</div>}><IdeCanvas key={cid} memory={canvasMemory} rememberDesign={rememberDesign} files={files} onWrite={writeQuiet} onSaveAsset={putAsset} creator={me} setToast={setToast} phone={false} openAssets={() => go('assets')} openFile={(p) => { if (files[p]) { openTab(p); if (phone) setMTab('code'); } }} /></Suspense> : (<>
              {editor}
              {layout === 'split' ? <Splitter axis="x" value={-previewW} min={-Math.round(layoutWidth() * 0.7)} max={-300} onChange={(v) => setPreviewW(-v)} label="Resize preview" /> : null}
              </>)}
              <div className="ide-work-preview" style={{ display: canvasOpen || layout === 'code' ? 'none' : 'contents' }}>{preview}</div>
            </div>
            {bottomOpen && !(activity === 'canvas' && sideOpen) ? (<><Splitter axis="y" value={-bottomH} min={-520} max={-90} onChange={(v) => setBottomH(-v)} label="Resize console" />{bottom}</>) : null}
          </div>
        </div>
      )}

      {!phone ? (
        <footer className="ide-status">
          {!bottomOpen && !canvasOpen ? (
            <div className="desk-dock" role="group" aria-label="Open panel">
              <button type="button" onClick={() => showPanel('console')}>Console</button>
              <button type="button" onClick={() => showPanel('terminal')}>Terminal</button>
            </div>
          ) : null}
          <span className="ide-st is-strong" title={'Contract ' + name}>{meta.name || plainName(name) || 'Covenant'}{facts ? `, ${facts.size.toLocaleString('en-US')} byte script` : ''}</span>
          <span className="ide-st" role="status">{saveLabel}</span>
          <span className="ide-st desk-cursor">{canvasOpen ? 'Design canvas' : active ? `${langOf(active)}, line ${cursor.line}, column ${cursor.col}` : 'No file open'}</span>
          <span className="ide-grow" />
          <button type="button" className={`ide-st ide-st-btn${errors ? ' is-err' : problems.length ? ' is-warn' : ''}`} onClick={() => showPanel('problems')}>{problems.length ? `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}` : 'No problems'}</button>
          <button type="button" className={`ide-st ide-st-btn${checkFix ? ' is-err' : checks.length ? ' is-warn' : ''}`} onClick={() => showPanel('checks')}>{checks.length ? `Checks: ${checkFix} to fix, ${checks.length - checkFix} to look at` : 'Checks pass'}</button>
          <span className="ide-st is-wide" title="Page size and the limit">{bytesText(Object.values(files).reduce((n, f) => n + (f.bytes ? f.bytes.length : (f.text || '').length), 0))} of {bytesText(LIMITS.total)}</span>
          <button type="button" className="ide-st ide-st-btn is-wide" onClick={toggleFmtSave}>{fmtSave ? 'Format on save' : 'Format on save off'}</button>
          <span className="ide-st" title="Kaspa DAA score of the newest block">{tip ? `DAA ${Number(tip.daa).toLocaleString('en-US')}` : 'DAA reading'}</span>
          {tvl !== null ? <span className="ide-st is-mint">{kasText(tvl)} at address</span> : null}
          <span className="ide-st">{me && covexWallet ? 'Covex Wallet' : me ? 'Not Covex Wallet' : 'No wallet'}</span>
        </footer>
      ) : null}

      {palette ? <Palette filesFirst={palette === 'files'} items={paletteItems} onClose={() => setPalette(false)} /> : null}
      {keysOpen ? <IdeShortcuts onClose={() => setKeysOpen(false)} /> : null}


      {toast ? <div className="ide-toast" role="status">{toast}</div> : null}
      {modalAsk ? createPortal(<AskSheet ask={modalAsk} onAnswer={(yes) => modalAsk.answer(yes)} />, document.body) : null}
      {leaveAsk ? createPortal(<LeaveSheet ask={leaveAsk} onAnswer={(yes) => leaveAsk.answer(yes, () => openOutside(leaveAsk.url))} />, document.body) : null}
    </div>,
    document.body,
  );
}

function IdeId({ value, label }) {
  const [done, setDone] = useState(false);
  const raw = String(value || '');
  const tail = raw.length > 14 ? raw.slice(-6) : '';
  const head = tail ? raw.slice(0, -6) : raw;
  const copy = async () => {
    try { await navigator.clipboard.writeText(raw); setDone(true); setTimeout(() => setDone(false), 1400); } catch { setDone(false); }
  };
  return (
    <span className="ide-id" title={raw}>
      <span className="ide-id-text" aria-label={`${label}: ${raw}`}><span className="ide-id-head">{head}</span>{tail ? <span className="ide-id-tail">{tail}</span> : null}</span>
      <button type="button" className="ide-id-copy" onClick={copy} aria-label={done ? `${label} copied` : `Copy ${label}`}>
        {done ? <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg> : <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h8" /></svg>}
      </button>
    </span>
  );
}

function typeText(t) {
  if (t == null) return '';
  if (typeof t === 'string') return t;
  if (typeof t === 'object') {
    if (t.kind === 'fixed_bytes' && t.len != null) return `byte[${t.len}]`;
    if (t.kind === 'fixed_array' && t.len != null) return `${typeText(t.item)}[${t.len}]`;
    if (t.kind === 'array') return `${typeText(t.item)}[]`;
    return String(t.name || (typeof t.kind === 'string' ? t.kind : '') || (typeof t.type === 'string' ? t.type : '') || t.base || '');
  }
  return String(t);
}

function argText(a) {
  const v = a && typeof a === 'object' ? (a.value ?? a.data) : a;
  if (Array.isArray(v)) return v.every((x) => Number.isInteger(Number(x)) && Number(x) >= 0 && Number(x) < 256) ? v.map((x) => Number(x).toString(16).padStart(2, '0')).join('') : JSON.stringify(v);
  if (v && typeof v === 'object') return JSON.stringify(v);
  return String(v ?? '');
}

const RECENT = 'covex:ide-recent';
const fuzzy = (q, text) => {
  if (!q) return 1;
  const t = text.toLowerCase(); const w = q.toLowerCase().trim();
  if (!w) return 1;
  const at = t.indexOf(w);
  if (at === 0) return 100;
  if (at > 0) return 80 - Math.min(40, at);
  let i = 0; let score = 0; let run = 0;
  for (const ch of t) { if (ch === w[i]) { i += 1; run += 1; score += run; } else run = 0; if (i === w.length) break; }
  return i === w.length ? score : 0;
};

function Palette({ items, onClose, filesFirst }) {
  const [scope, setScope] = useState(filesFirst ? 'Files' : 'All');
  const inputRef = useRef(null);
  useEffect(() => {
    const opener = document.activeElement;
    inputRef.current?.focus();
    return () => opener?.focus?.({ preventScroll: true });
  }, []);
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const listRef = useRef(null);
  const recent = useMemo(() => { try { const ids = JSON.parse(localStorage.getItem(RECENT) || '[]'); return Array.isArray(ids) ? ids.slice(0, 8) : []; } catch { return []; } }, []);
  const list = useMemo(() => {
    const choices = items.filter(item => {
      if (scope === 'Files') return item.group === 'Open a file' || item.id === 'cov-source';
      if (scope === 'Tools') return ['Tools', 'Design', 'Style', 'Covenant'].includes(item.group);
      if (scope === 'View') return ['View', 'Editor', 'Preview'].includes(item.group);
      return true;
    });
    if (!q.trim()) {
      if (scope !== 'All') return choices;
      const rec = recent.map((id) => items.find((it) => it.id === id)).filter(Boolean).slice(0, 5).map((it) => ({ ...it, group: 'Recent' }));
      const seen = new Set(rec.map((it) => it.id));
      return [...rec, ...items.filter((it) => !seen.has(it.id) && it.group !== 'Open a file')].slice(0, 80);
    }
    return choices.map((it) => ({ it, s: fuzzy(q, it.label) + (fuzzy(q, it.group || '') ? 2 : 0) })).filter((x) => x.s > 2 || fuzzy(q, x.it.label) > 0).sort((a, b) => b.s - a.s).slice(0, 60).map((x) => x.it);
  }, [q, items, recent, scope]);
  useEffect(() => { listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [i]);
  const run = (it) => { try { localStorage.setItem(RECENT, JSON.stringify([it.id, ...recent.filter((x) => x !== it.id)].slice(0, 8))); } catch { void 0; } onClose(); setTimeout(() => it.run(), 0); };
  return (
    <div className="ide-palette-back" onMouseDown={onClose}>
      <div className="ide-palette" role="dialog" aria-modal="true" aria-label="Commands" onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={e => {
          if (e.key !== 'Tab') return;
          const controls = e.currentTarget.querySelectorAll('input,button');
          const start = controls[0], end = controls[controls.length - 1];
          if (e.target === (e.shiftKey ? start : end)) { e.preventDefault(); (e.shiftKey ? end : start).focus(); }
        }}>
        <div className="ide-palette-head">
          <input
            ref={inputRef} role="combobox" aria-expanded="true" aria-autocomplete="list" className="ide-input ide-palette-input" placeholder="Find commands, tools or files" value={q}
            aria-label="Command" aria-controls="ide-palette-list" aria-activedescendant={list[i] ? `pal-${i}` : undefined}
            onChange={(e) => { setQ(e.target.value); setI(0); }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !list.length) return;
              if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(list.length - 1, x + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }
              else if (e.key === 'PageDown') { e.preventDefault(); setI((x) => Math.min(list.length - 1, x + 8)); }
              else if (e.key === 'PageUp') { e.preventDefault(); setI((x) => Math.max(0, x - 8)); }
              else if (e.key === 'Enter' && list[i]) { e.preventDefault(); run(list[i]); }

            }}
          />
          <button type="button" className="ide-icon-btn ide-palette-x" aria-label="Close" onClick={onClose}><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
        </div>
        <div role="group" aria-label="Search in" className="ide-pal-scopes">
          {['All', 'Tools', 'Files', 'View'].map(s => (
            <button key={s} type="button" aria-pressed={scope === s}
              onClick={() => { setScope(s); setI(0); inputRef.current?.focus(); listRef.current.scrollTop = 0; }}>{s}</button>
          ))}
        </div>
        <ul id="ide-palette-list" ref={listRef} className="ide-palette-list" role="listbox" aria-label="Commands">
          {list.map((it, k) => (
            <li key={it.id + k} id={`pal-${k}`} role="option" aria-selected={k === i} className={k === i ? 'is-on' : ''} onMouseEnter={() => setI(k)} onClick={() => run(it)}>
              {k === 0 || list[k - 1].group !== it.group ? <span className="ide-pal-group" aria-hidden="true">{it.group}</span> : null}
              <span className="ide-pal-row"><span className="ide-pal-label">{it.label}</span>{it.keys ? <span className="ide-pal-keys">{it.keys.split(' ').map((p, n) => (p === 'or' ? <span key={n} className="ide-keys-or">or</span> : <kbd key={n}>{p}</kbd>))}</span> : null}</span>
            </li>
          ))}
          {!list.length ? <li className="ide-fine">Nothing matches.</li> : null}
        </ul>
        <div className="ide-palette-foot" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> run</span><span><kbd>Esc</kbd> close</span></div>
      </div>
    </div>
  );
}
