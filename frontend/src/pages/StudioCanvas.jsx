// /studio: an empty canvas and the tools. Nothing else.
//
// A new page has no content blocks. The person places tools (Stack, Row, Grid,
// Spacer, Heading, Text, Divider, Image, Coin value, Entry form, Wallet
// request) and sets the root tokens. The page is kept on this device. Copy page
// writes the layout file. There is no account.
//
// Rails: this page does not sign, does not fetch a coin, and does not send KAS.
// Studio opens when this browser has a covenant source: a script compiled on
// Build this session, or a covenant saved on this device. Each lock keeps its own
// script and its own coin. There is no cap on locks or entries.
import OpcodeListing from '../components/OpcodeListing.jsx';
import { defaultEntryButtonText, humanEntryLabel, typeLabel } from '../lib/entryArgs.js';
import { COVENANT_LAYOUTS, covenantLayout } from '../lib/studioLayout.js';
import { Suspense, createContext, lazy, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Puck, createUsePuck } from '@measured/puck';
import '@measured/puck/puck.css';
import puckConfig from '../lib/puckConfig';
import MobileStudioEditor from '../components/MobileStudioEditor.jsx';
import StudioOpenGate from '../components/StudioOpenGate.jsx';
import { setStudioLockNames } from '../lib/studioTools.jsx';
import { lockEntryModel, prepareWalletRequest, studioSources, validateWalletRequest } from '../lib/studioEntries.js';
import { forgetClaimSite, saveClaimSite } from '../lib/claimSite.js';
import { readIndexedCoin } from '../lib/readLiveCoin.js';
import { serializeCode } from '../studio-code/codeCompile.js';
import { CANVAS_CODE_KEY, CANVAS_LOCKS_KEY, CANVAS_PAGE_KEY, canvasLayoutFile, cleanCanvasCode, canvasLockRows, loadCanvasPage, readCanvasJson, readCanvasLayoutFile, writeCanvasJson } from '../lib/studioCanvas.js';

const EMPTY_PAGE = Object.freeze({ content: [], root: { props: {} } });
const VIEWPORTS = [
  { width: 390, height: 'auto', label: 'Phone', icon: 'Smartphone' },
  { width: 1280, height: 'auto', label: 'Desktop', icon: 'Monitor' },
];

const CanvasContext = createContext(null);
const CodeWorkspace = lazy(() => import('../studio-code/CodeWorkspace.jsx'));
// The layout's code field is what serializeCode writes: { files, entry }.
const PAGE_SIZE = 20;

function useIsPhone() {
  const query = '(max-width: 767px)';
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mql = window.matchMedia(query);
    const on = (event) => setPhone(event.matches);
    mql.addEventListener?.('change', on);
    return () => mql.removeEventListener?.('change', on);
  }, []);
  return phone;
}

const bar = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl border border-white/15 px-3 text-[13px] font-semibold text-white hover:bg-white/5 disabled:cursor-not-allowed disabled:border-white/10 disabled:text-white/40 disabled:hover:bg-transparent';

function CanvasToolbar({ history, preview }) {
  const ctx = useContext(CanvasContext);
  return (
    <div className="cvx-studio-toolbar cvx-canvas-toolbar flex flex-wrap items-center gap-2 border-b border-white/10 bg-[#0b0d12] px-3 py-2" data-canvas-toolbar>
      <div className="min-w-0 basis-full sm:basis-auto sm:flex-1">
        <h1 className="truncate text-[15px] font-semibold text-white">{ctx?.title || 'Studio'}</h1>
        <p className="truncate text-[12px] text-[#f7f8fa]/70" role="status" aria-live="polite">{ctx?.status}</p>
      </div>
      <Link to="/sandbox" className={bar} data-studio-build-link>Build</Link>
      <div className="flex gap-1 rounded-xl border border-white/10 bg-[#07080c] p-1" role="tablist" aria-label="Studio mode">
        {[['visual', 'Visual'], ['code', 'Code']].map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={ctx?.mode === id}
            data-studio-mode={id}
            className="inline-flex min-h-11 min-w-11 items-center rounded-lg px-3 text-[13px] font-semibold"
            style={ctx?.mode === id ? { background: '#49eacb', color: '#04120e' } : { background: 'transparent', color: '#f7f8fa' }}
            onClick={() => ctx?.setMode(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {history ? (
        <>
          <button type="button" className={bar} aria-label="Undo" disabled={!history.hasPast} onClick={history.back}>Undo</button>
          <button type="button" className={bar} aria-label="Redo" disabled={!history.hasFuture} onClick={history.forward}>Redo</button>
        </>
      ) : null}
      {preview ? (
        <button
          type="button"
          className={bar}
          aria-pressed={preview.on}
          data-canvas-try
          title="Clicks reach the blocks, so a form or a wallet request can be tried. Nothing is signed or sent."
          onClick={preview.toggle}
        >
          {preview.on ? 'Back to editing' : 'Try the page'}
        </button>
      ) : null}
      <button type="button" className={bar} onClick={ctx?.openLocks} aria-haspopup="dialog">Covenants {ctx?.lockCount}</button>
      <button type="button" className={bar} onClick={ctx?.copyPage} data-testid="canvas-copy-page" title="Writes a layout file. It holds the page only, never wallet keys. There is no account.">Copy page</button>
      <label className={`${bar} cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-[#49eacb]`} data-testid="canvas-open-page">
        Open layout file
        <input
          type="file"
          accept="application/json,.json"
          className="sr-only"
          aria-label="Open layout file"
          onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void ctx?.openPage(file); }}
        />
      </label>
      <button type="button" className={bar} onClick={ctx?.clearPage}>Clear page</button>
    </div>
  );
}

const useCanvasPuck = createUsePuck();

function CanvasPuckHeader() {
  const history = useCanvasPuck((s) => s.history);
  const mode = useCanvasPuck((s) => s.appState?.ui?.previewMode);
  const dispatch = useCanvasPuck((s) => s.dispatch);
  const preview = {
    on: mode === 'interactive',
    toggle: () => dispatch({ type: 'setUi', ui: { previewMode: mode === 'interactive' ? 'edit' : 'interactive' } }),
  };
  return <CanvasToolbar history={history} preview={preview} />;
}

// Each tool in the list can be dragged, or added with its own button. The button
// puts the block at the end of the page, so a keyboard alone can build a page.
function CanvasDrawerItem({ children, name }) {
  const dispatch = useCanvasPuck((s) => s.dispatch);
  const count = useCanvasPuck((s) => (s.appState?.data?.content || []).length);
  const label = puckConfig.components?.[name]?.label || name;
  const add = () => dispatch({
    type: 'insert',
    componentType: name,
    destinationIndex: count,
    destinationZone: 'root:default-zone',
  });
  return (
    <div className="cvx-canvas-tool flex items-stretch gap-1.5">
      <div className="min-w-0 flex-1">{children}</div>
      <button
        type="button"
        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-white/15 px-2 text-[12px] font-semibold text-[#49eacb] hover:bg-white/5"
        aria-label={`Add ${label}`}
        data-canvas-add={name}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={add}
      >
        Add
      </button>
    </div>
  );
}

function CanvasDrawer({ children }) {
  return (
    <div className="flex min-w-0 flex-col">
      <EntriesSidebar />
      <p className="px-3 pb-1 pt-4 text-[12px] font-bold uppercase tracking-[0.14em] text-[#f7f8fa]/70">Blocks</p>
      {children}
    </div>
  );
}

const CANVAS_OVERRIDES = Object.freeze({ header: CanvasPuckHeader, drawerItem: CanvasDrawerItem, drawer: CanvasDrawer });

// The funded or claimed covenants this browser holds. Each can sit on this page,
// read its coin from the node on request, or be forgotten on this device.
// Copy page writes this list into the layout file and Open layout file restores it.
function LocksPanel({ chosen, onChange, onClose }) {
  const [saved, setSaved] = useState(() => studioSources());
  const [shown, setShown] = useState(PAGE_SIZE);
  const [reads, setReads] = useState({});
  const ref = useRef(null);
  useEffect(() => {
    ref.current?.querySelector('button')?.focus();
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const read = async (tx) => {
    setReads((cur) => ({ ...cur, [tx]: { reading: true } }));
    let coin;
    try {
      coin = await readIndexedCoin({ covenantId: tx });
    } catch (error) {
      coin = { live: false, reason: error?.message || 'The node did not answer.' };
    }
    setReads((cur) => ({ ...cur, [tx]: { coin } }));
  };
  const forget = (tx) => {
    if (!window.confirm('Forget this covenant on this device? The coin is not touched.')) return;
    forgetClaimSite(tx);
    setSaved(studioSources());
    onChange(chosen.filter((id) => id !== tx));
  };
  return (
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/75 sm:items-center sm:p-4" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Covenants" className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-3xl border border-white/10 bg-[#0c0e14] p-5 sm:rounded-3xl" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[17px] font-bold text-white">Covenants</h2>
            <p className="mt-1 text-[13px] text-[#f7f8fa]/70">{chosen.length} on this page, {saved.length} in this browser. Each keeps its own coin.</p>
          </div>
          <button type="button" onClick={onClose} className={bar}>Close</button>
        </div>
        <ul className="mt-4 space-y-2" data-covenant-list>
          {saved.slice(0, shown).map((row) => {
            const on = chosen.includes(row.tx);
            const r = reads[row.tx];
            return (
              <li key={row.tx} className="rounded-xl border border-white/10 bg-[#12161e] p-3" data-covenant-row={row.tx}>
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-semibold text-white [overflow-wrap:anywhere]">{row.name || row.tx.slice(0, 12)}</p>
                    <p className="mt-0.5 text-[12px] text-[#f7f8fa]/70">{row.origin === 'deploy' ? 'Funded on Build' : 'Claimed'}{on ? `, lock ${chosen.indexOf(row.tx) + 1} on this page` : ''}</p>
                    <p className="mt-1 break-all font-mono text-[12px] text-[#c9d1dc]">{row.address || row.tx}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={bar} onClick={() => onChange(on ? chosen.filter((id) => id !== row.tx) : [...chosen, row.tx])}>{on ? 'Take off page' : 'Put on page'}</button>
                    <button type="button" className={bar} disabled={r?.reading} onClick={() => read(row.tx)} data-covenant-read>Read coin</button>
                    <button type="button" className={bar} onClick={() => forget(row.tx)}>Forget</button>
                  </div>
                </div>
                {r?.coin ? (
                  <p className="mt-2 text-[12px] leading-5 text-[#f7f8fa]" role="status">
                    {r.coin.live ? `Live coin: ${(Number(r.coin.amountSompi) / 1e8).toLocaleString(undefined, { maximumFractionDigits: 8 })} KAS, as the node returned it.` : r.coin.reason}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
        {saved.length > shown ? <button type="button" className={`${bar} mt-2`} onClick={() => setShown((n) => n + PAGE_SIZE)}>Show more</button> : null}
        {!saved.length ? (
          <p className="mt-4 text-[14px] text-[#f7f8fa]">Fund a covenant on <Link to="/sandbox" className="inline-flex min-h-11 items-center text-[#49eacb] underline">Build</Link> or <Link to="/sandbox#claim" className="inline-flex min-h-11 items-center text-[#49eacb] underline">claim</Link> one there, and it appears here.</p>
        ) : null}
      </div>
    </div>
  );
}

// The left panel: every entry of every lock on the page, read from the covenant.
// Each entry shows its arguments, its source logic when the source is on this
// device, and the opcodes its lock's redeem carries. Add button places an Entry
// button block. Ticked entries become one Combined request block.
function EntriesSidebar() {
  const ctx = useContext(CanvasContext);
  const model = ctx?.model || [];
  const [shown, setShown] = useState(PAGE_SIZE);
  const [picked, setPicked] = useState([]);
  const flat = model.flatMap((lock) => lock.entries.map((entry) => ({ lock, entry, key: `${lock.index + 1}:${entry.name}` })));
  const toggle = (key) => setPicked((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]));
  return (
    <section className="border-b border-white/10 px-3 pb-3 pt-2" aria-label="Entries" data-entries-sidebar>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-[12px] font-bold uppercase tracking-[0.14em] text-[#49eacb]">Entries</h2>
      </div>
      {model.length ? (
        <div className="mt-2 rounded-xl border border-white/10 bg-[#0c0e14] p-2.5" data-layout-from-covenant>
          <p className="text-[12px] leading-5 text-[#f7f8fa]/80">Lay out the page from this covenant: its name, what it holds, and one button per entry.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {COVENANT_LAYOUTS.map((l) => (
              <button key={l.id} type="button" className="inline-flex min-h-11 items-center rounded-lg border border-white/15 px-3 text-[12px] font-semibold text-[#49eacb] hover:bg-white/5" data-layout={l.id} onClick={() => ctx?.applyLayout(l.id)}>{l.label}</button>
            ))}
          </div>
        </div>
      ) : null}
      {!flat.length ? <p className="mt-2 text-[13px] text-[#f7f8fa]/80">The locks on this page declare no entries this page can read.</p> : null}
      <ul className="mt-2 space-y-2">
        {flat.slice(0, shown).map(({ lock, entry, key }) => { const human = humanEntryLabel(entry.name); return (
          <li key={`${lock.id}:${entry.name}`} className="rounded-xl border border-white/10 bg-[#0c0e14] p-2.5" data-entry-row={entry.name} data-entry-role={human.role}>
            <div className="flex flex-wrap items-start gap-2">
              <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-[#49eacb]" checked={picked.includes(key)} onChange={() => toggle(key)} aria-label={`Combine ${human.label}`} />
              <div className="min-w-0 flex-1 basis-[calc(100%-1.5rem)]">
                <p className="text-[13px] font-semibold text-white [overflow-wrap:anywhere]" data-entry-label>{human.label}</p>
                {human.label.toLowerCase().replace(/\s+/g, '') !== entry.name.toLowerCase().replace(/_/g, '') ? <p className="font-mono text-[11px] text-[#f7f8fa]/60 [overflow-wrap:anywhere]" data-entry-raw>{entry.name}</p> : null}
                {human.note ? <p className="text-[12px] text-[#f7f8fa]/70">{human.note}</p> : null}
                <p className="text-[12px] text-[#f7f8fa]/70 [overflow-wrap:anywhere]">
                  Lock {lock.index + 1}{entry.args.length ? `, ${entry.args.map((arg) => `${arg.name}${arg.type ? `: ${typeLabel(arg.type)}` : ''}`).join(', ')}` : ', no arguments'}
                </p>
              </div>
              <button type="button" className="ml-6 inline-flex min-h-11 shrink-0 items-center rounded-lg border border-white/15 px-3 text-[12px] font-semibold text-[#49eacb] hover:bg-white/5" data-entry-add={entry.name} onClick={() => ctx?.addEntryButton(lock.index, entry.name)}>Add button</button>
            </div>
            <details className="mt-1" data-entry-logic={entry.name}>
              <summary className="flex min-h-11 cursor-pointer items-center text-[12px] font-semibold text-[#f7f8fa]/80">Logic and opcodes</summary>
              {entry.logic ? (
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-[#07080c] p-2 font-mono text-[12px] leading-5 text-[#e6edf3]">{entry.logic}</pre>
              ) : <p className="text-[12px] text-[#f7f8fa]/70">The source is not on this device, so the logic is not shown.</p>}
              <p className="mt-2 text-[12px] font-semibold text-[#f7f8fa]/80">Opcodes in lock {lock.index + 1} ({lock.opcodes.length})</p>
              <p className="mt-1 break-words font-mono text-[12px] leading-5 text-[#c9d1dc]">{lock.opcodes.length ? lock.opcodes.join(' ') : 'No redeem bytes on this device.'}</p>
            </details>
          </li>
        ); })}
      </ul>
      {model.map((lock) => (
        <details key={`state-${lock.id}`} className="mt-2 rounded-xl border border-white/10 bg-[#0c0e14] p-2.5" data-state-view={lock.index + 1}>
          <summary className="flex min-h-11 cursor-pointer items-center text-[12px] font-semibold text-[#f7f8fa]/80">State in lock {lock.index + 1}{lock.state?.ok ? ` (${lock.state.rows.length} ${lock.state.rows.length === 1 ? 'field' : 'fields'}, ${lock.state.bytes} bytes)` : ''}</summary>
          {lock.state?.ok ? (
            <dl className="mt-1 grid gap-1">
              {lock.state.rows.map((row) => (
                <div key={row.name} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2 text-[12px]" data-state-field={row.name}>
                  <dt className="text-[#f7f8fa]/70 [overflow-wrap:anywhere]">{row.name}</dt>
                  <dd className="m-0 font-mono text-[#e6edf3] [overflow-wrap:anywhere]">{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : <p className="text-[12px] text-[#f7f8fa]/70">{lock.state?.reason || 'No state on this device.'}</p>}
          <p className="mt-2 text-[12px] text-[#f7f8fa]/60">Read from the redeem on this device. This page does not build the next output.</p>
        </details>
      ))}
      {model.filter((lock) => lock.redeem_hex).map((lock) => (
        <div key={`ops-${lock.id}`} className="mt-2 min-w-0" data-studio-opcodes={lock.index + 1}>
          <OpcodeListing hex={lock.redeem_hex} entryNames={lock.entries.map((entry) => entry.name)} />
        </div>
      ))}
      {flat.length > shown ? <button type="button" className={`${bar} mt-2 w-full`} onClick={() => setShown((n) => n + PAGE_SIZE)}>Show more entries</button> : null}
      {picked.length ? (
        <button
          type="button"
          className="mt-2 inline-flex min-h-11 w-full items-center justify-center rounded-xl text-[13px] font-bold"
          style={{ background: '#49eacb', color: '#04120e' }}
          data-combine-add
          onClick={() => { ctx?.addCombined(picked); setPicked([]); }}
        >
          Add combined request ({picked.length})
        </button>
      ) : null}
      <p className="mt-3 text-[12px] leading-5 text-[#f7f8fa]/70">Each button prepares a wallet request the visitor approves in your wallet.</p>
    </section>
  );
}

// Direct /studio with no funded or claimed covenant: the wallet's covenants, a pasted id,
// and Build and Claim, all on one screen (components/StudioOpenGate.jsx).
function StudioGate({ lastLockId }) {
  return <StudioOpenGate lastLockId={lastLockId} />;
}

export default function StudioCanvas({ lastLockId = '' }) {
  const phone = useIsPhone();
  const [data, setData] = useState(loadCanvasPage);
  const [sources, setSources] = useState(() => studioSources());
  const [lockIds, setLockIds] = useState(() => {
    const ids = readCanvasJson(CANVAS_LOCKS_KEY, []);
    const kept = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
    if (kept.length || !sources.length) return kept;
    // The first open after a compile or claim starts with that covenant on the page.
    return [sources[0].tx];
  });
  const [code, setCode] = useState(() => {
    const stored = readCanvasJson(CANVAS_CODE_KEY, null);
    return cleanCanvasCode(stored);
  });
  const [mode, setMode] = useState('visual');
  const [locksOpen, setLocksOpen] = useState(false);
  const [status, setStatus] = useState('');
  const [mountKey, setMountKey] = useState(0);
  const dataRef = useRef(data);
  const codeRef = useRef(code);

  const live = useMemo(() => {
    const rows = canvasLockRows(lockIds.filter((id) => sources.some((row) => row.tx === id)));
    setStudioLockNames(rows.map((row) => row.name));
    return { page_locks: rows };
  }, [lockIds, sources]);
  const model = useMemo(() => lockEntryModel(live.page_locks, sources), [live, sources]);
  const blockCount = (data?.content || []).length;

  const onChange = useCallback((next) => {
    dataRef.current = next;
    setData(next);
    setStatus(writeCanvasJson(CANVAS_PAGE_KEY, next) ? 'Saved on this device.' : 'This browser did not keep the page.');
  }, []);

  const changeLocks = useCallback((ids) => {
    const next = ids.filter((id) => typeof id === 'string');
    setLockIds(next);
    writeCanvasJson(CANVAS_LOCKS_KEY, next);
  }, []);

  const copyPage = useCallback(() => {
    const file = canvasLayoutFile(dataRef.current, lockIds, codeRef.current, studioSources());
    const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'covex-page.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus('Layout file written. It holds the page, never wallet keys.');
  }, [lockIds]);

  const changeCode = useCallback((next) => {
    const clean = cleanCanvasCode(serializeCode(next));
    codeRef.current = clean;
    setCode(clean);
    setStatus(writeCanvasJson(CANVAS_CODE_KEY, clean) ? 'Code saved on this device.' : 'This browser did not keep the code.');
  }, []);

  const applyLayout = useCallback((layoutId) => {
    if ((dataRef.current?.content || []).length && !window.confirm('Replace the blocks on this page with a layout made from the covenant? The tokens stay.')) return;
    const made = covenantLayout(model.map((lock) => ({ name: lock.name, entries: lock.entries })), { layout: layoutId });
    const next = { content: made.content, zones: made.zones, root: { props: { ...made.root.props, ...(dataRef.current?.root?.props || {}) } } };
    dataRef.current = next;
    setData(next);
    writeCanvasJson(CANVAS_PAGE_KEY, next);
    setMountKey((k) => k + 1);
    setMode('visual');
    setStatus(`Laid out the page from the covenant (${COVENANT_LAYOUTS.find((l) => l.id === layoutId)?.label || 'one column'}).`);
  }, [model]);

  const addEntryButton = useCallback((lockIndex, entryName) => {
    const base = dataRef.current || EMPTY_PAGE;
    const block = { type: 'EntryButton', props: { id: `EntryButton-${Date.now().toString(36)}`, lock: lockIndex, entry: entryName, label: defaultEntryButtonText(entryName) } };
    const next = { ...base, content: [...(base.content || []), block] };
    dataRef.current = next;
    setData(next);
    writeCanvasJson(CANVAS_PAGE_KEY, next);
    setMountKey((k) => k + 1);
    setMode('visual');
    setStatus(`Added a button for ${humanEntryLabel(entryName).label}.`);
  }, []);

  // The Code tab reads the same locks, entries, and read path as the Visual tab,
  // and its wallet requests go through the same validation and handNextOutput.
  const [codeRequest, setCodeRequest] = useState(null);
  const codeLocks = useMemo(() => model.map((lock) => ({ id: lock.id, index: lock.index, name: lock.name, address: lock.address, scriptHash: lock.script_hash, opcodes: lock.opcodes })), [model]);
  const codeEntriesFor = useCallback((lockId) => {
    const lock = model.find((row) => row.id === lockId);
    return lock ? lock.entries.map((entry) => ({ name: entry.name, args: entry.args, opcodes: lock.opcodes })) : [];
  }, [model]);
  const codeReadLock = useCallback(async (lockId) => {
    const coin = await readIndexedCoin({ covenantId: lockId }).catch((error) => ({ live: false, reason: error?.message || 'The node did not answer.' }));
    return coin?.live ? { live: true, amountSompi: coin.amountSompi, covenantId: coin.covenantId } : { live: false, reason: coin?.reason || '' };
  }, []);
  const codeWalletRequest = useCallback((request) => {
    const list = Array.isArray(request) ? request : [request];
    const items = list.map((item) => ({ lock: model.findIndex((row) => row.id === item?.lockId), entry: item?.entry, args: item?.args || {} }));
    const checked = validateWalletRequest({ items }, model);
    if (!checked.ok) {
      setCodeRequest({ error: checked.reason });
      return { prepared: false, reason: checked.reason, signed: false, sent: false };
    }
    const prepared = prepareWalletRequest(checked.items, model, live.page_locks);
    setCodeRequest(prepared);
    return { prepared: true, items: prepared.items.length, mass: prepared.mass, signed: false, sent: false };
  }, [model, live]);

  const addCombined = useCallback((keys) => {
    const base = dataRef.current || EMPTY_PAGE;
    const block = { type: 'CombinedRequest', props: { id: `CombinedRequest-${Date.now().toString(36)}`, items: keys.join(', '), label: '' } };
    const next = { ...base, content: [...(base.content || []), block] };
    dataRef.current = next;
    setData(next);
    writeCanvasJson(CANVAS_PAGE_KEY, next);
    setMountKey((k) => k + 1);
    setMode('visual');
    setStatus(`Added a combined request for ${keys.length} entr${keys.length === 1 ? 'y' : 'ies'}.`);
  }, []);

  const openPage = useCallback(async (file) => {
    let text = '';
    try {
      text = await file.text();
    } catch {
      setStatus('This file could not be read.');
      return;
    }
    const read = readCanvasLayoutFile(text, Object.keys(puckConfig.components || {}));
    if (read.error) {
      setStatus(read.error);
      return;
    }
    if ((dataRef.current?.content || []).length && !window.confirm('Opening this file replaces the page on this device.')) return;
    dataRef.current = read.page;
    setData(read.page);
    writeCanvasJson(CANVAS_PAGE_KEY, read.page);
    for (const row of read.covenants || []) {
      if (!studioSources().some((item) => item.tx === row.tx)) saveClaimSite(row);
    }
    setSources(studioSources());
    const ids = read.locks;
    setLockIds(ids);
    if (read.code) {
      codeRef.current = read.code;
      setCode(read.code);
      writeCanvasJson(CANVAS_CODE_KEY, read.code);
    }
    writeCanvasJson(CANVAS_LOCKS_KEY, ids);
    setMountKey((k) => k + 1);
    const n = read.page.content.length;
    setStatus(`Opened ${n} block${n === 1 ? '' : 's'}.${read.dropped ? ` ${read.dropped} unknown block${read.dropped === 1 ? ' was' : 's were'} left out.` : ''}`);
  }, []);

  const clearPage = useCallback(() => {
    if ((dataRef.current?.content || []).length && !window.confirm('Clear every block from this page? The tokens stay.')) return;
    const next = { content: [], root: dataRef.current?.root || { props: {} } };
    dataRef.current = next;
    setData(next);
    writeCanvasJson(CANVAS_PAGE_KEY, next);
    setMountKey((k) => k + 1);
    setStatus('The page is empty.');
  }, []);

  const ctx = useMemo(() => ({
    status: status || (blockCount ? `${blockCount} block${blockCount === 1 ? '' : 's'} on this page.` : 'The page is empty. Add an entry button or a block.'),
    lockCount: lockIds.length,
    openLocks: () => setLocksOpen(true),
    title: live.page_locks[0]?.name || 'Studio',
    mode,
    setMode,
    model,
    addEntryButton,
    applyLayout,
    addCombined,
    copyPage,
    openPage,
    clearPage,
  }), [status, blockCount, lockIds.length, live, mode, model, addEntryButton, applyLayout, addCombined, copyPage, openPage, clearPage]);

  if (!sources.length) return <StudioGate lastLockId={lastLockId} />;

  return (
    <CanvasContext.Provider value={ctx}>
      <div className="covex-studio covex-studio-canvas relative flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent" data-studio-canvas>
        {mode === 'code' ? (
          <>
            <CanvasToolbar />
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-3">
              {codeRequest ? (
                <div className="mb-3 rounded-2xl border border-white/10 bg-[#0c0e14] p-4" data-code-wallet-request>
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-[14px] font-semibold text-white">Wallet request from the page</h2>
                    <button type="button" className={bar} onClick={() => setCodeRequest(null)}>Close</button>
                  </div>
                  {codeRequest.error ? <p className="mt-2 text-[13px] text-[#f7f8fa]" role="status">{codeRequest.error}</p> : (
                    <>
                      <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-[#07080c] p-3 font-mono text-[12px] leading-5 text-[#e6edf3]">{JSON.stringify(codeRequest.items, null, 2)}</pre>
                      <p className="mt-2 text-[12px] text-[#f7f8fa]/80" role="status">
                        {codeRequest.mass.over
                          ? `Estimated mass ${codeRequest.mass.mass} is over the Kaspa standard limit of ${codeRequest.mass.limit}. Split these entries into more than one request.`
                          : `Estimated mass ${codeRequest.mass.mass} of ${codeRequest.mass.limit}. The visitor approves in your wallet.`}
                      </p>
                    </>
                  )}
                </div>
              ) : null}
              <Suspense fallback={<p className="p-4 text-[14px] text-[#f7f8fa]">Loading the code workspace.</p>}>
                <CodeWorkspace
                  locks={codeLocks}
                  entriesFor={codeEntriesFor}
                  readLock={codeReadLock}
                  onWalletRequest={codeWalletRequest}
                  value={code}
                  onChange={changeCode}
                />
              </Suspense>
            </div>
          </>
        ) : phone ? (
          <>
            <CanvasToolbar />
            <details className="border-b border-white/10 bg-[#0b0d12]" data-phone-entries>
              <summary className="flex min-h-11 cursor-pointer items-center px-3 text-[14px] font-semibold text-white">Entries ({model.reduce((n, lock) => n + lock.entries.length, 0)})</summary>
              <EntriesSidebar />
            </details>
            <MobileStudioEditor key={mountKey} data={data} liveData={live} deviceOnly onChange={(next) => onChange(next)} />
          </>
        ) : (
          <div className="covex-studio-edit flex min-h-0 min-w-0 flex-1 flex-col">
            <Puck
              key={mountKey}
              config={puckConfig}
              data={data || EMPTY_PAGE}
              metadata={{ live }}
              viewports={VIEWPORTS}
              onChange={onChange}
              overrides={CANVAS_OVERRIDES}
            />
          </div>
        )}
        {locksOpen ? <LocksPanel chosen={lockIds} onChange={changeLocks} onClose={() => { setLocksOpen(false); setSources(studioSources()); }} /> : null}
      </div>
    </CanvasContext.Provider>
  );
}
