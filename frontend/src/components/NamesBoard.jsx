import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fromHex, ownerAddress, subnameKey, subnameValue } from '@dotk/sdk';
import { useWallet } from './WalletContext.jsx';
import { payerFromClick } from '../lib/walletClick.js';
import {
  POSTED_TIERS,
  VENUE_KAS,
  postedKasFromGenesis,
  postedTiersFromGenesis,
  venueLine,
} from '../lib/dotkVenue.js';
import { VENUE_SOMPI } from '../lib/dotkVenue.js';
import { kasText as displayKas } from '../lib/covenantGames.js';
import {
  accountFromAddress,
  createRegistrar,
  finishPendingThroughHall,
  friendlyError,
  loadGenesis,
  loadHealth,
  loadSnapshot,
  readClient,
  registerThroughHall,
} from '../lib/dotkHall.js';
import {
  featuredStudioNames,
  nameIsFree,
  nameIsPending,
  nameIsTaken,
  nameKindLabel,
  parseStudioName,
  readStudioNameSafe,
  suggestStudioNames,
} from '../lib/studioNames.js';
import './namesBoard.css';

const PAGE = 24;
const LETTERS = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('');
const DEFAULT_FEATURED = 'kaspa, bitcoin, k, kas, wallet, name, ai, btc';
const TABS = [
  ['lookup', 'Look up'],
  ['directory', 'Directory'],
  ['mine', 'Mine'],
  ['price', 'Price'],
  ['how', 'How'],
];

function emptyWallet() {
  return {
    address: '',
    canSignCovenant: true,
    covenantSignReason: '',
    prepareWalletWindow: () => true,
    signalWalletBusy: () => {},
    clearWalletBusy: () => {},
    connect: async () => ({ success: false }),
    signTransactionInputs: null,
  };
}

function useBoardWallet() {
  try {
    return useWallet();
  } catch {
    return emptyWallet();
  }
}

function ownerText(deed) {
  try {
    const addr = ownerAddress('kaspa', Number(deed.ownerType), fromHex(deed.owner));
    return addr || `${deed.ownerType}:${String(deed.owner || '').slice(0, 12)}`;
  } catch {
    return String(deed.owner || '').slice(0, 18);
  }
}

function shortAddr(value) {
  const s = String(value || '');
  if (s.length < 22) return s;
  return `${s.slice(0, 18)}...${s.slice(-8)}`;
}

function postedKasForName(name, params) {
  return postedKasFromGenesis(name, params);
}

function ageFromDaa(accepted, tip, bps = 10) {
  const a = Number(accepted);
  const t = Number(tip);
  const rate = Number(bps) > 0 ? Number(bps) : 10;
  if (!a || !t || t <= a) return '';
  const hours = (t - a) / (rate * 3600);
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
  if (hours < 48) return `${Math.round(hours)}h`;
  return `${Math.round(hours / 24)}d`;
}

function lengthCounts(rows) {
  const counts = { 2: 0, 3: 0, 4: 0, 5: 0 };
  const owners = new Set();
  for (const row of rows) {
    const n = String(row.name || '').length;
    if (n >= 5) counts[5] += 1;
    else if (n >= 2) counts[n] += 1;
    owners.add(ownerText(row));
  }
  return { ...counts, owners: owners.size };
}

const TAB_FACE = {
  lookup: 'My',
  directory: 'Names',
  mine: 'Mine',
  price: 'Price',
  how: 'How',
};

function CopyLine({ value, label }) {
  const [copied, setCopied] = useState(false);
  if (!value) return null;
  return (
    <button
      type="button"
      className="nb-copy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        } catch { /* private mode */ }
      }}
    >
      {copied ? 'Copied' : (label || 'Copy')}
    </button>
  );
}

function progressFromStatus(message) {
  const text = String(message || '');
  if (/Inscribed|Reveal sent|Transferred|Records saved|Records cleared|Released/i.test(text)) return 'done';
  if (/Waiting for it to land|wait for the commit/i.test(text)) return 'wait';
  if (/Approve the reveal|Rebuilding the reveal/i.test(text)) return 'reveal';
  if (/Approve the commit|Building the commit/i.test(text)) return 'commit';
  return '';
}

export default function NamesBoard({
  live = {},
  title = 'Inscribe .k domain',
  helper = '',
  ctaLabel = 'Inscribe',
  featured = DEFAULT_FEATURED,
  resolveTokens = (value) => value,
  intent = null,
}) {
  const wallet = useBoardWallet();
  const creatorAddress = String(live?.creator_addr || '').trim();
  const heading = resolveTokens(title, live);
  const lede = resolveTokens(helper, live);
  const inscribeLabel = resolveTokens(ctaLabel, live) || 'Inscribe';
  const featuredList = resolveTokens(featured, live) || DEFAULT_FEATURED;
  const suggestRef = useRef(null);

  const [tab, setTab] = useState('lookup');
  const [query, setQuery] = useState(String(intent?.name || ''));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const [progress, setProgress] = useState('');
  const [info, setInfo] = useState(null);
  const [resolved, setResolved] = useState(null);
  const [history, setHistory] = useState(null);
  const [stats, setStats] = useState(null);
  const [rows, setRows] = useState([]);
  const [filter, setFilter] = useState('');
  const [letter, setLetter] = useState('');
  const [page, setPage] = useState(0);
  const [dirError, setDirError] = useState('');
  const [genesisParams, setGenesisParams] = useState(null);
  const [transferTo, setTransferTo] = useState(String(intent?.to || ''));
  const [url, setUrl] = useState('');
  const [subLabel, setSubLabel] = useState('');
  const [subPayee, setSubPayee] = useState('');
  const [openSuggest, setOpenSuggest] = useState(false);
  const [activeSuggest, setActiveSuggest] = useState(-1);

  const classified = useMemo(() => (query ? parseStudioName(query) : null), [query]);
  const name = classified?.ok && classified.kind === 'name' ? classified.parent : '';
  const lookedName = info?.classified?.kind === 'name' ? info.classified.parent : '';
  const showLookup = Boolean(name && lookedName === name);
  const lookupKind = showLookup ? info?.lookup?.kind : '';
  const quote = showLookup ? info?.quote : null;
  const mine = Boolean(showLookup && wallet.address && resolved?.address && wallet.address === resolved.address);
  const chips = useMemo(() => featuredStudioNames(featuredList, rows), [featuredList, rows]);
  const suggestions = useMemo(() => suggestStudioNames(query, rows, 8), [query, rows]);

  const setNote = useCallback((message, nextKind = '') => {
    setKind(nextKind);
    setStatus(message);
    const next = progressFromStatus(message);
    if (next) setProgress(next);
  }, []);

  const reload = useCallback(async (raw) => {
    const target = String(raw || query || '').trim();
    if (!target) return;
    setBusy(true);
    setOpenSuggest(false);
    setNote('Looking up this name.');
    const result = await readStudioNameSafe(target, { creatorAddress });
    if (!result.ok) {
      setInfo(null);
      setResolved(null);
      setHistory(null);
      setNote(result.reason || 'Could not look up this name.', 'err');
      setBusy(false);
      return;
    }
    setInfo(result);
    if (result.note) setNote(result.note);
    else setNote('');
    const parent = result.classified?.parent;
    if (parent && result.classified?.kind === 'name') {
      const dotk = readClient();
      const [res, hist] = await Promise.all([
        dotk.resolveName(parent).catch(() => null),
        dotk.history(parent).catch(() => null),
      ]);
      setResolved(res);
      setHistory(hist);
      const records = res?.records || {};
      if (typeof records.url === 'string') setUrl(records.url);
    } else {
      setResolved(null);
      setHistory(null);
    }
    setBusy(false);
  }, [creatorAddress, query, setNote]);

  useEffect(() => {
    const seed = String(intent?.name || '').trim();
    if (!seed) return;
    setQuery(seed);
    setTab('lookup');
    if (intent?.to) setTransferTo(String(intent.to));
    void reload(seed);
    // intent.name is the only seed we honour.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent?.name]);

  useEffect(() => {
    let liveFlag = true;
    let lastSeq = null;
    const applyHealth = (body) => {
      if (!body) return;
      const last = body.lastBlock || {};
      setStats({
        registered: Number(body?.active ?? 0),
        pending: Number(body?.pending ?? 0),
        tip: Number(last.daaScore ?? body?.tipBlueScore ?? 0),
        bps: Number(body?.netBps ?? 10),
        seq: Number(body?.historySeq ?? 0),
      });
    };
    const pull = async ({ forceSnap = false } = {}) => {
      const [body, snap, genesis] = await Promise.all([
        loadHealth().catch(() => readClient().status().catch(() => null)),
        loadSnapshot({ force: forceSnap }).catch((error) => {
          if (liveFlag) setDirError(friendlyError(error));
          return null;
        }),
        loadGenesis().catch(() => null),
      ]);
      if (!liveFlag) return;
      applyHealth(body);
      const seq = Number(body?.historySeq ?? 0);
      lastSeq = seq;
      if (snap) {
        setRows(Array.isArray(snap.deeds) ? snap.deeds : []);
        setDirError('');
      }
      if (genesis?.params) setGenesisParams(genesis.params);
    };
    void pull({ forceSnap: true });
    const tick = window.setInterval(async () => {
      const body = await loadHealth().catch(() => null);
      if (!liveFlag || !body) return;
      applyHealth(body);
      const seq = Number(body.historySeq ?? 0);
      if (lastSeq != null && seq !== lastSeq) {
        lastSeq = seq;
        const snap = await loadSnapshot({ force: true }).catch((error) => {
          if (liveFlag) setDirError(friendlyError(error));
          return null;
        });
        if (liveFlag && snap) {
          setRows(Array.isArray(snap.deeds) ? snap.deeds : []);
          setDirError('');
        }
      }
    }, 12_000);
    return () => {
      liveFlag = false;
      window.clearInterval(tick);
    };
  }, []);

  useEffect(() => {
    const onDoc = (event) => {
      if (!suggestRef.current?.contains(event.target)) setOpenSuggest(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const run = useCallback(async (label, work) => {
    if (!creatorAddress) {
      setNote('This page has no recorded creator, so the 1 KAS hall fee cannot be paid. Inscribe stays closed.', 'err');
      return;
    }
    setBusy(true);
    setProgress('commit');
    setNote(label);
    try {
      const payer = await payerFromClick({
        address: wallet.address,
        canSignCovenant: wallet.canSignCovenant,
        covenantSignReason: wallet.covenantSignReason,
        prepareWalletWindow: wallet.prepareWalletWindow,
        signalWalletBusy: wallet.signalWalletBusy,
        clearWalletBusy: wallet.clearWalletBusy,
        connect: wallet.connect,
        action: label,
      });
      const registrar = createRegistrar({
        address: payer,
        signTransactionInputs: wallet.signTransactionInputs,
      });
      await work(registrar, payer);
    } catch (error) {
      setNote(friendlyError(error), 'err');
    } finally {
      setBusy(false);
    }
  }, [creatorAddress, setNote, wallet]);

  const onConnect = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      await payerFromClick({
        address: wallet.address,
        canSignCovenant: wallet.canSignCovenant,
        covenantSignReason: wallet.covenantSignReason,
        prepareWalletWindow: wallet.prepareWalletWindow,
        signalWalletBusy: wallet.signalWalletBusy,
        clearWalletBusy: wallet.clearWalletBusy,
        connect: wallet.connect,
        action: 'Connect a wallet',
      });
      setNote('Your wallet is connected.');
    } catch (error) {
      setNote(friendlyError(error), 'err');
    } finally {
      setBusy(false);
    }
  };

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return rows.filter((row) => {
      const n = String(row.name || '');
      if (letter && !n.startsWith(letter)) return false;
      if (!q) return true;
      const owner = ownerText(row).toLowerCase();
      const key = String(row.key || '').toLowerCase();
      return n.includes(q) || owner.includes(q) || key.startsWith(q);
    }).slice().sort((a, b) => Number(b.acceptedDaa || 0) - Number(a.acceptedDaa || 0));
  }, [rows, filter, letter]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const slice = filtered.slice(page * PAGE, page * PAGE + PAGE);
  const mineRows = useMemo(() => {
    if (!wallet.address) return [];
    return rows.filter((row) => ownerText(row) === wallet.address);
  }, [rows, wallet.address]);
  const census = useMemo(() => lengthCounts(rows), [rows]);

  const pickName = (raw) => {
    setQuery(raw);
    setTab('lookup');
    setOpenSuggest(false);
    void reload(raw);
  };

  const onLookUp = (event) => {
    event.preventDefault();
    if (activeSuggest >= 0 && suggestions[activeSuggest]) {
      pickName(suggestions[activeSuggest].name);
      return;
    }
    setTab('lookup');
    void reload(query);
  };

  const onLookupKey = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpenSuggest(true);
      setActiveSuggest((n) => Math.min(n + 1, suggestions.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveSuggest((n) => Math.max(n - 1, -1));
    } else if (event.key === 'Escape') {
      setOpenSuggest(false);
      setActiveSuggest(-1);
    }
  };

  const statusKind = nameKindLabel(lookupKind);
  const taken = nameIsTaken(lookupKind);
  const free = nameIsFree(lookupKind);
  const pending = nameIsPending(lookupKind);
  const records = showLookup ? (resolved?.records || {}) : {};
  const recordUrl = typeof records.url === 'string' ? records.url : '';
  const step = progress === 'done' ? 3 : progress === 'reveal' ? 2 : progress === 'wait' ? 1 : progress === 'commit' ? 0 : -1;

  const priceRows = genesisParams ? postedTiersFromGenesis(genesisParams) : POSTED_TIERS;
  const postedKas = name ? postedKasForName(name, genesisParams) : 0;
  const lookupAge = showLookup
    ? ageFromDaa(info?.lookup?.acceptedDaa || resolved?.acceptedDaa, stats?.tip, stats?.bps)
    : '';

  return (
    <section className="nb" data-names-board="1" data-names-kind={lookupKind || ''} data-names-tab={tab}>
      <header className="nb-top">
        <button type="button" className="nb-brand" onClick={() => setTab('lookup')}>
          dot<span>.k</span>
        </button>
        <div className="nb-tabs" role="tablist" aria-label="Names board">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? 'is-on' : ''}
              onClick={() => setTab(id)}
            >
              {TAB_FACE[id] || label}
              {id === 'mine' && mineRows.length ? ` ${mineRows.length}` : ''}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="nb-wallet"
          onClick={onConnect}
          disabled={busy}
          data-testid="names-board-connect"
        >
          {wallet.address ? shortAddr(wallet.address) : 'Connect wallet'}
        </button>
      </header>

      {tab === 'lookup' ? (
        <div className="nb-home">
          <h2 className="nb-sr">{heading}</h2>
          <p className="nb-hero-mark" aria-hidden="true">dot<span>.k</span></p>
          <p className="nb-tag">{lede || 'Choose a name. Unique on Kaspa.'}</p>
          <p className="nb-checks">
            Silverscript v1.0.0, live .k registry
            {stats?.registered != null ? `, ${stats.registered.toLocaleString()} names` : ''}
          </p>
          <p className="nb-lede nb-sr">
            Look up a .k name. Inscribe only if it is free. The live registry receives the posted tier in full.
          </p>
        </div>
      ) : null}

      {tab === 'lookup' || tab === 'directory' ? (
      <form
        className="nb-lookup"
        onSubmit={(event) => {
          if (tab === 'directory') {
            event.preventDefault();
            return;
          }
          onLookUp(event);
        }}
        ref={suggestRef}
      >
        <label className="nb-field">
          <span>{tab === 'directory' ? 'Name / Owner / Key' : 'Register a new name'}</span>
          <span className="nb-lookup-row">
            <input
              value={tab === 'directory' ? filter : query}
              onChange={(event) => {
                if (tab === 'directory') {
                  setFilter(event.target.value);
                  setPage(0);
                  return;
                }
                setQuery(event.target.value);
                setOpenSuggest(true);
                setActiveSuggest(-1);
              }}
              onFocus={() => { if (tab !== 'directory') setOpenSuggest(true); }}
              onKeyDown={tab === 'directory' ? undefined : onLookupKey}
              aria-label="Look up a .k name"
              aria-autocomplete="list"
              aria-expanded={tab !== 'directory' && openSuggest && suggestions.length > 0}
              placeholder={tab === 'directory' ? 'Name / Owner / Key' : 'the name you want'}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              inputMode="search"
              autoComplete="off"
            />
            {tab === 'lookup' ? <span className="nb-suffix">.k</span> : null}
          </span>
        </label>
        {tab === 'lookup' ? <button type="submit" disabled={busy}>Look up</button> : null}
        {tab === 'lookup' && openSuggest && suggestions.length ? (
          <ul className="nb-suggest" role="listbox">
            {suggestions.map((row, i) => (
              <li key={row.name}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === activeSuggest}
                  className={i === activeSuggest ? 'is-on' : ''}
                  onClick={() => pickName(row.name)}
                >
                  <b>{row.name}.k</b>
                  <span>{nameKindLabel(row.kind) || 'Taken'}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </form>
      ) : null}

      {tab === 'lookup' ? (
        <div className="nb-panel">
          {classified && !classified.ok ? (
            <p className="nb-lede">{classified.reason}</p>
          ) : null}

          {showLookup && statusKind ? (
            <div className={`nb-result is-${free ? 'free' : (pending ? 'pending' : 'taken')}`}>
              <div className="nb-result-head">
                <p className="nb-result-name">{name}.k</p>
                <p className="nb-result-state" data-testid="names-board-state">
                  {free ? 'available' : (pending ? 'pending' : 'Taken / already inscribed')}
                </p>
              </div>
              {free && quote ? (
                <>
                  <p className="nb-price-line">
                    <b>{postedKas.toLocaleString()} KAS</b>
                    <span> to register</span>
                  </p>
                  <p className="nb-price-sub">
                    {quote.registryFeeKas} KAS to destfund. {quote.lockedKas} KAS back on release. 1 extra KAS to this page creator. Network fees extra.
                  </p>
                </>
              ) : null}
              {taken && !pending ? (
                <div className="nb-facts">
                  <p>This name is already inscribed. The length fee is not a listing price. Live listings stay on the original venue.</p>
                  {lookupAge ? <p><span>Age</span> {lookupAge}</p> : null}
                  {resolved?.address ? (
                    <p className="nb-mono">Owner {resolved.address} <CopyLine value={resolved.address} label="Copy" /></p>
                  ) : null}
                </div>
              ) : null}
              {recordUrl ? (
                <p className="nb-lede">Recorded URL {recordUrl}</p>
              ) : null}
              <div className="nb-actions">
                {free ? (
                  <button
                    type="button"
                    className="nb-btn"
                    disabled={busy || !creatorAddress || !name}
                    data-testid="names-board-inscribe"
                    onClick={() => run('Inscribe this name', async (registrar) => {
                      const result = await registerThroughHall({
                        registrar,
                        name,
                        creatorAddress,
                        onStatus: setNote,
                      });
                      setProgress('done');
                      setNote(`Inscribed ${name}.k. Reveal ${result.reveal}`);
                      await reload(name);
                    })}
                  >
                    {inscribeLabel}
                  </button>
                ) : null}
                {pending ? (
                  <button
                    type="button"
                    className="nb-btn"
                    disabled={busy || !creatorAddress || !name}
                    data-testid="names-board-finish"
                    onClick={() => run('Finish this registration', async (registrar) => {
                      const result = await finishPendingThroughHall({
                        registrar,
                        name,
                        creatorAddress,
                        onStatus: setNote,
                      });
                      setProgress('done');
                      setNote(`Reveal sent ${result.reveal}`);
                      await reload(name);
                    })}
                  >
                    Finish reveal
                  </button>
                ) : null}
              </div>
              {free && quote ? (
                <details className="nb-more">
                  <summary>How this quote works</summary>
                  <p className="nb-lede">
                    {quote.registryFeeKas} KAS is a one-time registration fee to destfund. You get {quote.lockedKas} KAS back when you release the name. The live registry receives the posted tier in full.
                  </p>
                  <ul className="nb-bullets">
                    <li>Registering takes two steps in your wallet: reserve, then activate.</li>
                    <li>First come, first served. Whichever reservation the network accepts first wins.</li>
                    <li>No expiry and no renewal fee. The name is yours until you choose to release it.</li>
                    <li>You can hand it to anyone with a single signature.</li>
                  </ul>
                  <ul className="nb-quote">
                    {quote.lines.map((line) => <li key={line}>{line}</li>)}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : (
            <p className="nb-lede nb-empty">Type a name. A taken name stays taken. A free name shows the length fee here.</p>
          )}

          {step >= 0 ? (
            <ol className="nb-steps" aria-label="Inscription steps">
              {['Commit', 'Land', 'Reveal'].map((label, i) => (
                <li key={label} className={i <= step ? 'is-on' : ''}>
                  <b>{i + 1}</b>
                  <span>{label}</span>
                </li>
              ))}
            </ol>
          ) : null}

          {mine ? (
            <>
              <div className="nb-card">
                <h3>Transfer</h3>
                <p>Hand this name to another Kaspa address. Live listings stay on the original venue. This board moves the deed.</p>
                <form
                  className="nb-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    run('Transfer this name', async (registrar) => {
                      const plan = await registrar.planTransfer(name, transferTo.trim());
                      setNote(`Sending to ${plan.recipient}.`);
                      const txid = await registrar.submit(plan);
                      setNote(`Transferred. ${txid}`);
                      await reload(name);
                    });
                  }}
                >
                  <label>
                    Recipient address
                    <input value={transferTo} onChange={(event) => setTransferTo(event.target.value)} placeholder="kaspa:q..." autoComplete="off" spellCheck={false} />
                  </label>
                  <button type="submit" className="nb-btn" disabled={busy || !transferTo.trim()}>Transfer</button>
                </form>
              </div>

              <div className="nb-card">
                <h3>Records and subnames</h3>
                <form
                  className="nb-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    run('Save records', async (registrar) => {
                      const next = {};
                      if (url.trim()) next.url = url.trim();
                      if (subLabel.trim() && subPayee.trim()) {
                        const target = accountFromAddress(readClient(), subPayee.trim());
                        next[subnameKey(subLabel.trim())] = subnameValue(target.ownerType, fromHex(target.owner));
                      }
                      const plan = await registrar.planRecords(name, Object.keys(next).length ? next : null);
                      const txid = await registrar.submit(plan);
                      setNote(`Records saved. ${txid}`);
                      await reload(name);
                    });
                  }}
                >
                  <label>
                    URL
                    <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://" autoComplete="off" />
                  </label>
                  <label>
                    Subname label
                    <input value={subLabel} onChange={(event) => setSubLabel(event.target.value)} placeholder="bob" autoComplete="off" spellCheck={false} />
                  </label>
                  <label>
                    Subname payee
                    <input value={subPayee} onChange={(event) => setSubPayee(event.target.value)} placeholder="kaspa:q..." autoComplete="off" spellCheck={false} />
                  </label>
                  <div className="nb-actions">
                    <button type="submit" className="nb-btn" disabled={busy}>Save records</button>
                    <button
                      type="button"
                      className="nb-btn nb-btn-ghost"
                      disabled={busy}
                      onClick={() => run('Clear records', async (registrar) => {
                        const plan = await registrar.planRecords(name, null);
                        const txid = await registrar.submit(plan);
                        setNote(`Records cleared. ${txid}`);
                        await reload(name);
                      })}
                    >
                      Clear records
                    </button>
                  </div>
                </form>
              </div>

              <div className="nb-card">
                <h3>Release</h3>
                <p>End this registration. The bond and the gap value come back, less the network fee. The name becomes free.</p>
                <button
                  type="button"
                  className="nb-btn nb-btn-ghost"
                  disabled={busy}
                  onClick={() => run('Release this name', async (registrar) => {
                    const plan = await registrar.planRelease(name);
                    setNote('Returning the bond.');
                    const txid = await registrar.submit(plan);
                    setNote(`Released. ${txid}`);
                    await reload(name);
                  })}
                >
                  Release
                </button>
              </div>
            </>
          ) : null}

          {history?.entries?.length ? (
            <div className="nb-card">
              <h3>History</h3>
              <ul className="nb-history">
                {history.entries.map((entry, i) => (
                  <li key={entry.txid || i} className="nb-mono">{entry.kind || 'event'} {entry.txid}</li>
                ))}
              </ul>
            </div>
          ) : null}

        </div>
      ) : null}

      {tab === 'directory' ? (
        <div className="nb-panel">
          <h3 className="nb-section-title">Names</h3>
          <p className="nb-lede">Every name in the registry. Your browser proves them, and each one is unique.</p>
          <div className="nb-stats" aria-label="Registry counts">
            <div className="nb-stat">
              <b>{stats?.registered != null ? stats.registered.toLocaleString() : '-'}</b>
              <span>Registered</span>
            </div>
            <div className="nb-stat">
              <b>{census[2].toLocaleString()}</b>
              <span>2 characters</span>
            </div>
            <div className="nb-stat">
              <b>{census[3].toLocaleString()}</b>
              <span>3 characters</span>
            </div>
            <div className="nb-stat">
              <b>{census[4].toLocaleString()}</b>
              <span>4 characters</span>
            </div>
            <div className="nb-stat">
              <b>{census[5].toLocaleString()}</b>
              <span>5 characters</span>
            </div>
            <div className="nb-stat">
              <b>{census.owners.toLocaleString()}</b>
              <span>Owners</span>
            </div>
          </div>
          <div className="nb-letters" aria-label="Filter by first character">
            <button type="button" className={!letter ? 'is-on' : ''} onClick={() => { setLetter(''); setPage(0); }}>All</button>
            {LETTERS.map((ch) => (
              <button
                key={ch}
                type="button"
                className={letter === ch ? 'is-on' : ''}
                onClick={() => { setLetter(ch); setPage(0); }}
              >
                {ch}
              </button>
            ))}
          </div>
          {dirError ? <p className="nb-status" data-kind="err">{dirError}</p> : null}
          <div className="nb-table-wrap">
            <table className="nb-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Key</th>
                  <th>Status</th>
                  <th>Owner</th>
                  <th>Age</th>
                </tr>
              </thead>
              <tbody>
                {slice.map((row) => (
                  <tr key={row.key || row.name}>
                    <td>
                      <button type="button" className="nb-name-link" onClick={() => pickName(row.name)}>
                        {row.name}.k
                      </button>
                    </td>
                    <td className="nb-mono">{String(row.key || '').slice(0, 10)}...</td>
                    <td>{nameKindLabel(row.kind) || 'Taken'}</td>
                    <td className="nb-mono">{shortAddr(ownerText(row))}</td>
                    <td>{ageFromDaa(row.acceptedDaa, stats?.tip, stats?.bps) || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="nb-pager">
            <button type="button" className="nb-btn nb-btn-ghost" disabled={page <= 0} onClick={() => setPage((p) => p - 1)}>Previous</button>
            <span>{filtered.length.toLocaleString()} names, page {page + 1} of {pages}</span>
            <button type="button" className="nb-btn nb-btn-ghost" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
          </div>
        </div>
      ) : null}

      {tab === 'mine' ? (
        <div className="nb-panel">
          {wallet.address ? (
            <>
              <p className="nb-lede">Names whose deed pays the connected wallet. Transfer, records, and release open after you look one up.</p>
              {mineRows.length ? (
                <div className="nb-tiles">
                  {mineRows.map((row) => (
                    <button
                      key={row.key || row.name}
                      type="button"
                      className="nb-tile"
                      onClick={() => pickName(row.name)}
                    >
                      <b>{row.name}.k</b>
                      <span className="nb-pill">Yours</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="nb-lede">This wallet does not own a name in the live directory yet.</p>
              )}
            </>
          ) : (
            <>
              <p className="nb-lede">Connect a wallet to see names this wallet owns.</p>
              <button type="button" className="nb-btn" onClick={onConnect} disabled={busy}>Connect Covex Wallet</button>
            </>
          )}
        </div>
      ) : null}

      {tab === 'price' ? (
        <div className="nb-panel">
          <p className="nb-lede">Shorter names cost more. The length fee is paid only when you inscribe a free name. A taken name is not listed at that fee.</p>
          <div className="nb-ladder">
            {priceRows.map((row) => (
              <div className="nb-rung" key={row.length}>
                <b>{row.priceKas.toLocaleString()} KAS</b>
                <span>{row.length}</span>
              </div>
            ))}
          </div>
          <p className="nb-lede">{venueLine(creatorAddress || undefined)} People who register on the original page pay this page nothing.</p>
        </div>
      ) : null}

      {tab === 'how' ? (
        <div className="nb-panel nb-copy">
          <p className="nb-lede">A .k name is a coin on Kaspa. Registering one creates it, transferring it moves it, and releasing it destroys it and frees the name.</p>
          <p>When two people race for the same name, one transaction is accepted and the other is rejected the way a double spend is. Uniqueness is settled by consensus.</p>
          <p>A registration is two transactions. The commit reserves the name. The reveal publishes it, pays the destfund the posted tier, and leaves the deed. This board adds a separate {displayKas(VENUE_SOMPI)} output on the reveal, after those protocol seats, for the wallet that published this page.</p>
          <p>Look up first. Inscribe only a free name. Your wallet opens on the same click as Inscribe. The page lock spend is a separate OpcodeActionBar control.</p>
        </div>
      ) : null}

      {status ? <p className="nb-status" data-kind={kind} data-testid="names-board-status">{status}</p> : null}
      {quote && free ? (
        <p className="nb-hint">Wallet should hold about {quote.walletKas} KAS plus network fees before you press {inscribeLabel}.</p>
      ) : null}
      <footer className="nb-foot">
        <p>
          {venueLine(creatorAddress || undefined)}
          {' '}Covex lists the page and does not take this KAS.
          {creatorAddress ? (
            <>
              {' '}Creator{' '}
              <code data-testid="names-board-creator">{creatorAddress}</code>
              <CopyLine value={creatorAddress} label="Copy" />
            </>
          ) : (
            <strong> This page has no recorded creator, so Inscribe stays closed.</strong>
          )}
        </p>
      </footer>
    </section>
  );
}
