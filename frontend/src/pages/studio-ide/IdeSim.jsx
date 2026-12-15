import IdeNeedSource from './IdeNeedSource.jsx';
import { useEffect, useMemo, useState } from 'react';
import { ArgField } from './IdeArgs.jsx';
import { coinOf, stateRows, stateFields, simCoinFrom, kasSompi, sompiKas } from './ideTx.js';
import { StateView } from './IdeTx.jsx';
import { kasText } from './ideChain.js';

const JUMPS = [['+1 minute', 600], ['+1 hour', 36000], ['+1 day', 864000], ['+1 week', 6048000]];
const keyOf = (cid) => 'covex:studio-sim:' + String(cid || '').slice(0, 64);

function loadMoments(cid) { try { const v = JSON.parse(localStorage.getItem(keyOf(cid)) || '[]'); return Array.isArray(v) ? v.slice(0, 24) : []; } catch { return []; } }
function saveMoments(cid, list) { try { localStorage.setItem(keyOf(cid), JSON.stringify(list.slice(0, 24))); } catch { /* storage off */ } }

export default function IdeSim({ factsBusy, factsErr, coin, facts, coin: liveCoin, root, cid, tip, sim, setSim, emit, log, me, simDraft }) {
  const base = useMemo(() => coinOf(liveCoin, root, facts, cid) || (simDraft ? coinOf({ tx_id: simDraft.tx_id || '00'.repeat(32), index: 0, value_sompi: simDraft.sompi, covenant_id: cid, simulated: true }, null, facts, cid) : null), [liveCoin, root, facts, cid, simDraft]);
  const fields = useMemo(() => stateFields(facts), [facts]);
  const start = useMemo(() => stateRows(facts, base?.redeem_hex), [facts, base]);
  const [vals, setVals] = useState({});
  const [kas, setKas] = useState('');
  const [daa, setDaa] = useState(sim?.daa || '');
  const [walletMode, setWalletMode] = useState(sim?.wallet === undefined ? 'live' : sim.wallet ? 'other' : 'none');
  const [other, setOther] = useState(typeof sim?.wallet === 'string' ? sim.wallet : '');
  const [moments, setMoments] = useState(() => loadMoments(cid));
  const [name, setName] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => { if (start.ok && !Object.keys(vals).length) setVals(Object.fromEntries(start.rows.map((r) => [r.name, r.value]))); }, [start]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (base && !kas) setKas(sompiKas(base.value_sompi)); }, [base]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!facts) return <IdeNeedSource tool="Simulate" coin={coin} cid={cid} busy={factsBusy} err={factsErr} />;

  const liveDaa = tip?.daa ? BigInt(tip.daa) : 0n;
  const curDaa = daa ? BigInt(daa) : liveDaa;

  const apply = () => {
    setErr('');
    try {
      const sompi = kasSompi(kas);
      const c = base ? simCoinFrom(facts, base, vals, sompi) : null;
      const wallet = walletMode === 'live' ? undefined : walletMode === 'none' ? '' : other.trim();
      setSim({ coin: c, daa: daa || '', wallet });
      if (c) emit?.('coin', { covenant_id: c.covenant_id, txid: c.txid, index: c.index, value: c.value_sompi, state_hex: c.state_hex, simulated: true });
      if (daa) emit?.('tip', { daa: String(daa), at: Date.now() });
      log('info', 'Simulation sent to the preview' + (c ? ': coin ' + kasText(c.value_sompi) : '') + (daa ? ', DAA ' + daa : '') + '.');
    } catch (e) { setErr(String(e.message || e)); }
  };
  const reset = () => {
    setSim({ coin: null, daa: '', wallet: undefined });
    setDaa(''); setWalletMode('live');
    if (start.ok) setVals(Object.fromEntries(start.rows.map((r) => [r.name, r.value])));
    if (base) setKas(sompiKas(base.value_sompi));
    emit?.('tip', { daa: String(tip?.daa || ''), at: Date.now() });
    log('info', 'Simulation off. The preview reads the live chain again.');
  };
  const keep = () => {
    const m = { name: name.trim() || 'Moment ' + (moments.length + 1), vals, kas, daa, walletMode, other };
    const next = [m, ...moments].slice(0, 24);
    setMoments(next); saveMoments(cid, next); setName('');
  };
  const load = (m) => { setVals(m.vals || {}); setKas(m.kas || kas); setDaa(m.daa || ''); setWalletMode(m.walletMode || 'live'); setOther(m.other || ''); };

  return (
    <div className="ide-pad ide-stack ide-sim">
      <div className={'ide-sim-on' + (sim?.coin || sim?.daa || sim?.wallet !== undefined ? ' is-on' : '')} role="status">
        <span className="ide-dot-mint" aria-hidden="true" />
        {sim?.coin || sim?.daa || sim?.wallet !== undefined ? 'The preview runs on simulated values.' : 'The preview runs on the live chain.'}
      </div>

      <section className="ide-card ide-stack ide-gap-s" aria-label="Chain time">
        <div className="ide-row ide-between"><h3 className="ide-h3">Chain time</h3><span className="ide-fine ide-mono">DAA {curDaa.toLocaleString('en-US')}</span></div>
        <input className="ide-input ide-mono" inputMode="numeric" aria-label="DAA score" placeholder={tip?.daa ? 'Live, ' + Number(tip.daa).toLocaleString('en-US') : 'Live'} value={daa} onChange={(e) => setDaa(e.target.value.replace(/\D/g, ''))} />
        <div className="ide-row">
          {JUMPS.map(([l, n]) => <button key={l} type="button" className="ide-chip" onClick={() => setDaa(String(curDaa + BigInt(n)))}>{l}</button>)}
          <button type="button" className="ide-chip" onClick={() => setDaa('')}>Live</button>
        </div>
        <p className="ide-fine">Kaspa adds about ten DAA a second. Jump ahead to see deadlines and timers on your page.</p>
      </section>

      <section className="ide-card ide-stack ide-gap-s" aria-label="Coin">
        <h3 className="ide-h3">Coin</h3>
        {base ? (<>
          <label className="ide-field"><span>Value in KAS</span><input className="ide-input ide-mono" inputMode="decimal" value={kas} onChange={(e) => setKas(e.target.value)} /></label>
          {fields.length ? fields.map((f) => (
            <ArgField key={f.name} param={{ name: f.name, text: f.type }} value={vals[f.name] ?? ''} onChange={(v) => setVals((x) => ({ ...x, [f.name]: v }))} myKey={me ? undefined : ''} idBase="sim" />
          )) : <p className="ide-fine">This covenant keeps no state fields.</p>}
        </>) : <p className="ide-fine">There is no coin yet. Deploy funds the first one.</p>}
      </section>

      <section className="ide-card ide-stack ide-gap-s" aria-label="Visitor wallet">
        <h3 className="ide-h3">Visitor wallet</h3>
        <div className="ide-seg" role="radiogroup" aria-label="Visitor wallet">
          {[['live', 'Mine'], ['none', 'None'], ['other', 'Another']].map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={walletMode === k} className={'ide-seg-btn' + (walletMode === k ? ' is-on' : '')} onClick={() => setWalletMode(k)}>{l}</button>)}
        </div>
        {walletMode === 'other' ? <input className="ide-input ide-mono" aria-label="Visitor address" placeholder="kaspa:..." value={other} onChange={(e) => setOther(e.target.value.trim())} /> : null}
      </section>

      {err ? <p className="ide-warn" role="alert">{err}</p> : null}
      <div className="ide-row">
        <button type="button" className="ide-btn ide-btn-mint" onClick={apply}>Send to preview</button>
        <button type="button" className="ide-btn" onClick={reset}>Back to live</button>
      </div>

      {sim?.coin ? <StateView facts={facts} redeem={sim.coin.redeem_hex} title="Simulated state" /> : null}

      <section className="ide-stack ide-gap-s" aria-label="Moments">
        <h3 className="ide-h3">Moments</h3>
        <div className="ide-row ide-nowrap-row"><input className="ide-input ide-grow" aria-label="Moment name" placeholder="Round two, last minute" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /><button type="button" className="ide-btn ide-btn-sm" onClick={keep}>Keep</button></div>
        {moments.length ? (
          <ul className="ide-vlist">{moments.map((m, i) => (
            <li key={i} className="ide-row ide-nowrap-row">
              <button type="button" className="ide-option ide-grow" onClick={() => load(m)}><strong>{m.name}</strong><span className="ide-fine">{m.daa ? 'DAA ' + m.daa : 'Live time'}, {m.kas} KAS</span></button>
              <button type="button" className="ide-chip" aria-label={'Delete ' + m.name} onClick={() => { const next = moments.filter((_, k) => k !== i); setMoments(next); saveMoments(cid, next); }}>Delete</button>
            </li>
          ))}</ul>
        ) : <p className="ide-fine">Keep a moment to come back to the same values later.</p>}
      </section>
    </div>
  );
}
