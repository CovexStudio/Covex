// Covenants on this device. One site is a list of covenant records and one
// presentation. Each row reads its own coin. Selecting a row runs the steps for
// that id only: read, decode, list the open entrypoints, build the next output,
// and hand it to the wallet through handNextOutput. This panel does not sign
// and does not send KAS. There is no transaction id until a node answers.

import { useMemo, useState } from 'react';
import { readIndexedCoin } from '../lib/readLiveCoin.js';
import {
  allowedEntrypoints,
  broadcastRoute,
  decodeRecordState,
  driveRecord,
  encodeArg,
  exportStore,
  importStore,
  loadStore,
  nextStateHex,
  normalizeRecord,
  planMatchesCoin,
  presentationFor,
  presentationsAllowed,
  recordFromCompile,
  recordMass,
  saveStore,
} from '../lib/covenantDriver.js';

const LABELS = { terminal: 'Terminal', fields: 'Fields', board: 'Board', bars: 'Bars', lobby: 'Lobby' };

function short(id) {
  return id ? `${id.slice(0, 10)}…${id.slice(-6)}` : 'No covenant id yet';
}

function Board({ value }) {
  const cells = value.cells || [];
  const side = Math.round(Math.sqrt(cells.length));
  const cols = side * side === cells.length ? side : Math.min(cells.length, 8);
  return (
    <div className="driver-board" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }} role="grid" aria-label={`${value.name}, ${cells.length} cells`}>
      {cells.map((c, i) => (
        // eslint-disable-next-line react/no-array-index-key
        <span key={i} role="gridcell" className="driver-cell" data-empty={c === 0 ? '1' : '0'}>{c === 0 ? '' : c}</span>
      ))}
    </div>
  );
}

function Bars({ value }) {
  const pools = (value.pools || []).map((p) => BigInt(p));
  const max = pools.reduce((m, p) => (p > m ? p : m), 0n);
  return (
    <div className="driver-bars">
      {pools.map((p, i) => {
        const pct = max > 0n ? Number((p * 1000n) / max) / 10 : 0;
        return (
          // eslint-disable-next-line react/no-array-index-key
          <div key={i} className="driver-bar-row">
            <span className="driver-bar-label">{value.name} {i}</span>
            <span className="driver-bar-track"><span className="driver-bar-fill" style={{ width: `${pct}%` }} /></span>
            <span className="driver-bar-value">{p.toString(10)} sompi</span>
          </div>
        );
      })}
    </div>
  );
}

export default function CovenantDriverPanel({ compiled = null, readCoin = readIndexedCoin, storage = globalThis.localStorage }) {
  const [store, setStore] = useState(() => loadStore(storage));
  const [siteIndex, setSiteIndex] = useState(0);
  const [selected, setSelected] = useState(-1);
  const [reads, setReads] = useState({});
  const [note, setNote] = useState('');
  const [newId, setNewId] = useState('');
  const [importText, setImportText] = useState('');
  const [entry, setEntry] = useState('');
  const [args, setArgs] = useState({});
  const [edits, setEdits] = useState({});
  const [rawNext, setRawNext] = useState('');
  const [fee, setFee] = useState('');
  const [drive, setDrive] = useState(null);

  const site = store.sites[Math.min(siteIndex, store.sites.length - 1)];
  const record = selected >= 0 ? site.records[selected] : null;
  const rowKey = (r) => r.covenantId || `redeem:${r.redeemHex}`;
  const read = record ? reads[rowKey(record)] : null;
  const coin = read?.coin?.live ? read.coin : null;
  const decoded = useMemo(() => {
    if (!record) return null;
    return coin ? decodeRecordState(record, coin.revealedScript, 'on-chain') : decodeRecordState(record, record.redeemHex, 'metadata');
  }, [record, coin]);
  const open = record ? allowedEntrypoints(record, decoded) : null;
  const shown = record ? presentationFor(site, record) : 'terminal';
  const mass = record ? recordMass(record) : null;
  const compileReady = compiled?.success && compiled?.script_hex && compiled?.language === 'silverscript';

  function commit(next, message) {
    const saved = saveStore(next, storage);
    if (saved.ok) setStore(saved.store);
    else setStore(next);
    setNote(saved.ok ? message : saved.reason);
  }

  function updateSite(patch) {
    const next = { ...store, sites: store.sites.map((s, i) => (i === siteIndex ? { ...s, ...patch } : s)) };
    commit(next, 'Kept on this device.');
  }

  function keepCompile() {
    const made = recordFromCompile({ result: compiled, covenantId: newId.trim() });
    if (!made.ok) { setNote(made.reason); return; }
    if (site.records.some((r) => rowKey(r) === rowKey(made.record))) { setNote('That covenant is already in Covex.'); return; }
    updateSite({ records: [...site.records, made.record] });
    setNote(`${made.layoutNote} Kept on this device.`);
    setNewId('');
  }

  function setRecordId(index, id) {
    const made = normalizeRecord({ ...site.records[index], covenantId: id });
    if (!made.ok) { setNote(made.reason); return; }
    updateSite({ records: site.records.map((r, i) => (i === index ? made.record : r)) });
  }

  function removeRecord(index) {
    updateSite({ records: site.records.filter((_, i) => i !== index) });
    setSelected(-1);
    setDrive(null);
  }

  async function readRow(r) {
    const key = rowKey(r);
    if (!r.covenantId) { setReads((m) => ({ ...m, [key]: { at: new Date(), coin: null, reason: 'This record has no covenant id. A record is not a coin.' } })); return; }
    setReads((m) => ({ ...m, [key]: { ...(m[key] || {}), reading: true } }));
    let result;
    try {
      result = await readCoin({ covenantId: r.covenantId });
    } catch (error) {
      result = { live: false, reason: error?.message || 'The index did not return that covenant.' };
    }
    setReads((m) => ({ ...m, [key]: { at: new Date(), coin: result, reason: result?.reason || '', reading: false } }));
    // Contention: a plan built on the old read is refused once the coin moved.
    if (drive?.plan && record && rowKey(record) === key) {
      const fresh = planMatchesCoin(drive.plan, result);
      if (!fresh.ok) setDrive({ plan: null, handoff: null, reason: fresh.reason });
    }
  }

  function build() {
    let hex = rawNext.trim();
    if (decoded?.layout) {
      const made = nextStateHex(record, decoded, edits);
      if (!made.ok) { setDrive({ plan: null, handoff: null, reason: made.reason }); return; }
      hex = made.hex;
    }
    const chosen = open?.entries.find((e) => e.name === entry);
    if (chosen) {
      for (const a of chosen.args) {
        if (a.type === 'sig') continue;
        const enc = encodeArg(a.type, args[a.name]);
        if (!enc.ok) { setDrive({ plan: null, handoff: null, reason: `${a.name}: ${enc.reason}` }); return; }
      }
    }
    setDrive(driveRecord({ record, coin, nextHex: hex, feeSompi: fee.trim() }));
  }

  function download() {
    try {
      const text = exportStore(store);
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'covex-sites.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNote('The JSON file holds every interface on this device. Keep it somewhere other than this browser.');
    } catch (error) {
      setNote(error?.message || 'The export did not finish.');
    }
  }

  function loadImport(text) {
    const made = importStore(text);
    if (!made.ok) { setNote(made.reason); return; }
    commit(made.store, 'Imported. Records from a file are not engine-tested unless their bytes are the tested probe.');
    setSiteIndex(0);
    setSelected(-1);
    setImportText('');
  }

  const allowed = presentationsAllowed(site);

  return (
    <div id="covex-driver" data-testid="covenant-driver" data-sends-kas="0" data-transaction-id="">
      <p className="driver-lead">
        An interface here is a list of covenant ids. Kaspa has no shared contract that holds them, so each row reads its own coin, and an action targets one id. Records stay in this browser, about 5 MB with no account. Export the JSON to keep a copy.
      </p>

      <div className="driver-bar">
        <label className="driver-field">
          <span>Interface</span>
          <input value={site.name} onChange={(e) => updateSite({ name: e.target.value })} spellCheck="false" />
        </label>
        <div className="driver-tabs" role="radiogroup" aria-label="Presentation">
          {['terminal', 'fields', 'board', 'bars', 'lobby'].map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={site.presentation === p}
              disabled={!allowed.includes(p)}
              title={allowed.includes(p) ? undefined : (p === 'board' ? 'No record declares cells.' : 'No record declares pools.')}
              data-on={site.presentation === p ? '1' : '0'}
              onClick={() => updateSite({ presentation: p })}
            >
              {LABELS[p]}
            </button>
          ))}
        </div>
      </div>

      <div className="driver-add">
        <label className="driver-field driver-grow">
          <span>Covenant id from the funding outpoint (optional)</span>
          <input value={newId} onChange={(e) => setNewId(e.target.value)} spellCheck="false" autoComplete="off" placeholder="64 hex characters" />
        </label>
        <button type="button" className="driver-btn" disabled={!compileReady} onClick={keepCompile} title={compileReady ? undefined : 'Compile SilverScript above first.'}>
          Keep this compile
        </button>
      </div>

      <div className="driver-lobby" role="list" aria-label="Covenants in Covex">
        {site.records.length === 0 ? (
          <p className="driver-empty">No covenants on this device yet. Compile SilverScript above and keep it here, or import a JSON file.</p>
        ) : site.records.map((r, i) => {
          const rd = reads[rowKey(r)];
          return (
            <div key={rowKey(r)} role="listitem" className="driver-row" data-selected={i === selected ? '1' : '0'}>
              <button type="button" className="driver-row-main" onClick={() => { setSelected(i); setDrive(null); setEntry(''); setArgs({}); setEdits({}); setRawNext(''); }}>
                <span className="driver-row-label">{r.label}</span>
                <span className="driver-row-id">{short(r.covenantId)}</span>
                <span className="driver-row-meta">
                  layout {r.layoutHash.slice(0, 8)}, {r.engineTested ? 'engine-tested bytes' : 'not engine-tested'}
                </span>
                <span className="driver-row-state" data-live={rd?.coin?.live ? '1' : '0'}>
                  {rd?.reading ? 'Reading' : rd ? `${rd.coin?.live ? 'Live' : 'Not live'}, read ${rd.at.toLocaleTimeString()}` : 'Not read'}
                </span>
              </button>
              <div className="driver-row-actions">
                <button type="button" className="driver-btn" onClick={() => readRow(r)} disabled={rd?.reading}>Read this coin</button>
                <button type="button" className="driver-btn driver-quiet" onClick={() => removeRecord(i)}>Remove</button>
              </div>
            </div>
          );
        })}
      </div>

      {record ? (
        <div className="driver-terminal" data-presentation={shown} data-testid="covenant-driver-terminal">
          <div className="driver-terminal-title">
            <span>{record.label}</span>
            <span className="driver-dim">{shown}</span>
          </div>
          <div className="driver-terminal-body">
            {!record.covenantId ? (
              <label className="driver-field">
                <span>Covenant id</span>
                <input defaultValue="" onBlur={(e) => e.target.value.trim() && setRecordId(selected, e.target.value.trim())} spellCheck="false" placeholder="64 hex characters" />
              </label>
            ) : <p className="driver-line"><span className="driver-dim">id</span> {record.covenantId}</p>}
            <p className="driver-line driver-wrap"><span className="driver-dim">redeem</span> {record.redeemHex}</p>
            <p className="driver-line" data-testid="driver-mass"><span className="driver-dim">mass</span> {mass.reason}</p>
            <p className="driver-line"><span className="driver-dim">read</span> {read?.reason || 'This coin has not been read on this page.'}</p>
            <p className="driver-line"><span className="driver-dim">state</span> {decoded?.reason}</p>
            {decoded?.layout ? decoded.values.map((v) => (
              <div key={v.name} className="driver-value">
                <p className="driver-line"><span className="driver-dim">{v.name}</span> {v.type === 'cells' || v.type === 'pools' ? v.hex : v.text} <span className="driver-source" data-source={v.source}>{v.source}</span></p>
                {shown === 'board' && v.type === 'cells' ? <Board value={v} /> : null}
                {shown === 'bars' && v.type === 'pools' ? <Bars value={v} /> : null}
              </div>
            )) : decoded?.stateHex ? <p className="driver-line driver-wrap"><span className="driver-dim">hex</span> {decoded.stateHex} <span className="driver-source" data-source={decoded.source}>{decoded.source}</span></p> : null}

            <p className="driver-line"><span className="driver-dim">entrypoints</span> {open.note}</p>
            {open.entries.length ? (
              <div className="driver-tabs" role="radiogroup" aria-label="Entrypoint">
                {open.entries.map((e) => (
                  <button key={e.name} type="button" role="radio" aria-checked={entry === e.name} data-on={entry === e.name ? '1' : '0'} onClick={() => { setEntry(e.name); setArgs({}); setDrive(null); }}>
                    {e.name}({e.args.map((a) => a.name).join(', ')})
                  </button>
                ))}
              </div>
            ) : null}

            {coin && (shown === 'fields' || entry) ? (
              <div className="driver-form">
                {(open.entries.find((e) => e.name === entry)?.args || []).map((a) => (
                  <label key={a.name} className="driver-field">
                    <span>{a.name} <span className="driver-dim">{a.type}</span></span>
                    {a.type === 'sig'
                      ? <input disabled value="" placeholder="The wallet supplies this signature." />
                      : <input value={args[a.name] ?? ''} onChange={(ev) => { setArgs((m) => ({ ...m, [a.name]: ev.target.value })); setDrive(null); }} spellCheck="false" autoComplete="off" />}
                  </label>
                ))}
                {decoded?.layout ? record.layout.map((f) => (
                  <label key={f.name} className="driver-field">
                    <span>next {f.name} <span className="driver-dim">{f.type}, {f.size} bytes</span></span>
                    <input
                      value={edits[f.name] ?? decoded.values.find((v) => v.name === f.name)?.text ?? ''}
                      onChange={(ev) => { setEdits((m) => ({ ...m, [f.name]: ev.target.value })); setDrive(null); }}
                      spellCheck="false"
                      autoComplete="off"
                    />
                  </label>
                )) : (
                  <label className="driver-field">
                    <span>Next state <span className="driver-dim">hex between 0x6b and 0x6c</span></span>
                    <input value={rawNext} onChange={(ev) => { setRawNext(ev.target.value); setDrive(null); }} spellCheck="false" autoComplete="off" />
                  </label>
                )}
                <label className="driver-field">
                  <span>Fee in sompi</span>
                  <input value={fee} onChange={(ev) => { setFee(ev.target.value); setDrive(null); }} inputMode="numeric" spellCheck="false" autoComplete="off" />
                </label>
                <div className="driver-actions">
                  <button type="button" className="driver-btn" onClick={build}>Build the next output</button>
                </div>
              </div>
            ) : record.covenantId && !coin ? <p className="driver-line driver-dim">Read this coin to build its next output.</p> : null}

            {drive ? (
              <div className="driver-result" data-handed={drive.handoff?.handed ? '1' : '0'} data-signed="0" data-sends-kas="0" data-transaction-id="">
                <p className="driver-line" data-ok={drive.handoff?.handed ? '1' : '0'}><span className="driver-dim">{drive.handoff?.handed ? 'wallet request' : 'refused'}</span> {drive.reason}</p>
                {drive.handoff?.handed ? (
                  <>
                    <p className="driver-line driver-wrap"><span className="driver-dim">sighash</span> {drive.handoff.sighashHex}</p>
                    <pre className="driver-pre">{JSON.stringify(drive.handoff.request, null, 2)}</pre>
                    <p className="driver-line"><span className="driver-dim">broadcast</span> {broadcastRoute(drive.handoff).reason}</p>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="driver-io">
        <button type="button" className="driver-btn" onClick={download}>Export JSON</button>
        <label className="driver-field driver-grow">
          <span>Import JSON</span>
          <textarea rows={3} value={importText} onChange={(e) => setImportText(e.target.value)} spellCheck="false" placeholder="Paste a covex-sites.json file" />
        </label>
        <button type="button" className="driver-btn" disabled={!importText.trim()} onClick={() => loadImport(importText)}>Import JSON</button>
      </div>
      {note ? <p className="driver-note" role="status">{note}</p> : null}
    </div>
  );
}
