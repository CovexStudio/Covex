import { quietErr, sourceWithState } from './ideTx.js';
import { usePick } from './ideBus.js';
import { benchCompile } from '../../lib/platform/testBench.js';
import { contractOf, stateOfRedeem } from '../../lib/platform/covenantKit.js';
import IdeNeedSource from './IdeNeedSource.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArgField } from './IdeArgs.jsx';
import { entryList, coinOf, stateRows, stateFields, buildPlan, planFee, planMass, sendBody, walletSpend, sompiKas, kasSompi, MASS_LIMIT } from './ideTx.js';
import { runTest } from '../../lib/platform/testBench.js';
import { xonlyOfAddress } from '../../lib/claim/claimModel.js';
import { kasText } from './ideChain.js';

const KINDS = [['state', 'Next state'], ['same', 'Same state'], ['address', 'Kaspa address'], ['script', 'Script']];
const short = (h) => (h && h.length > 16 ? h.slice(0, 8) + '…' + h.slice(-6) : h || '');

export function StateView({ facts, redeem, title = 'State now' }) {
  const v = useMemo(() => stateRows(facts, redeem), [facts, redeem]);
  if (!v.ok) return <p className="ide-fine">{v.reason}</p>;
  return (
    <div className="ide-state" aria-label={title}>
      <h3 className="ide-h3">{title}</h3>
      <dl className="ide-state-grid">
        {v.rows.map((r) => (
          <div key={r.name} className="ide-state-row">
            <dt><span className="ide-state-name">{r.name}</span><span className="ide-state-type">{r.type}</span></dt>
            <dd className="ide-mono" title={r.value}>{r.value === '' ? 'empty' : r.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function SpendSheet({ ask, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(false); } };
    window.addEventListener('keydown', k, true);
    ref.current?.focus();
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  if (!ask) return null;
  const s = ask.summary;
  return (
    <div className="ide-palette-back ide-sheet-back" role="dialog" aria-modal="true" aria-labelledby="ide-spend-title" onMouseDown={() => onClose(false)}>
      <div className="ide-sheet" onMouseDown={(e) => e.stopPropagation()} tabIndex={-1} ref={ref}>
        <div className="ide-sheet-head">
          <h2 id="ide-spend-title" className="ide-sheet-title">{s.keyless ? 'Send this spend' : 'Sign with Covex Wallet'}</h2>
          <button type="button" className="ide-icon-btn ide-sheet-x" aria-label="Close" onClick={() => onClose(false)}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
        </div>
        <ul className="ide-sheet-rows">
          {s.rows.map((r) => <li key={r.n}><span>Output {r.n}, to {r.to}</span><strong className="ide-mono">{kasText(r.sompi)}</strong></li>)}
        </ul>
        <dl className="ide-kv ide-sheet-kv">
          <dt className="ide-k">From your wallet</dt><dd className="ide-v ide-mono">{kasText(s.fromWallet || 0n)}</dd>
          <dt className="ide-k">Network fee</dt><dd className="ide-v ide-mono">{kasText(s.networkFee || 0n)}</dd>
        </dl>
        <p className="ide-fine">{s.keyless ? 'No signature is needed. The covenant itself pays the fee.' : 'Covex Wallet shows the same transaction before it signs.'}</p>
        <div className="ide-row ide-sheet-act">
          <button type="button" className="ide-btn" onClick={() => onClose(false)}>Cancel</button>
          <button type="button" className="ide-btn ide-btn-mint" onClick={() => onClose(true)}>{s.keyless ? 'Send' : 'Open Covex Wallet'}</button>
        </div>
      </div>
    </div>
  );
}

function blankOutput(coin, fee) {
  let amount = '0.1';
  try { const v = BigInt(coin?.value_sompi || 0) - BigInt(fee || 300000); if (v > 0n) amount = sompiKas(v); } catch { amount = '0.1'; }
  return { kind: 'state', amount, state: {}, to: '' };
}

export default function IdeTx({ factsBusy, factsErr, facts, entry: saved, coin: liveCoin, root, cid, wallet, me, covexWallet, log, setToast, tip, meta, incoming, onIncoming, bench, sim }) {
  const entries = useMemo(() => entryList(facts), [facts]);
  const coin = useMemo(() => (sim?.coin ? sim.coin : coinOf(liveCoin, root, facts, cid)), [sim, liveCoin, root, facts, cid]);
  const fields = useMemo(() => stateFields(facts), [facts]);
  const myKey = me ? xonlyOfAddress(me) : '';
  const [view, setView] = useState('build');
  usePick('tx', setView);
  const [pick, setPick] = useState('');
  const [args, setArgs] = useState({});
  const [outs, setOuts] = useState(() => [blankOutput(coin)]);
  const [adv, setAdv] = useState({ lockTime: '0', sequence: '0', payload: '', budget: '10' });
  const [test, setTest] = useState(false);
  const [busy, setBusy] = useState('');
  const [runFrom, setRunFrom] = useState('live');
  const [result, setResult] = useState(null);
  const [ask, setAsk] = useState(null);
  const [sent, setSent] = useState([]);

  useEffect(() => { if (!pick && entries.length) setPick(entries[0].raw); }, [entries, pick]);
  useEffect(() => { if (incoming) setView('page'); }, [incoming]);
  const cur = entries.find((e) => e.raw === pick);
  const live = useMemo(() => stateRows(facts, coin?.redeem_hex), [facts, coin]);

  const built = useMemo(() => {
    if (!facts || !coin || !cur) return { err: !facts ? 'The covenant does not compile yet.' : !coin ? 'No coin to spend yet. Fund it, or make one in Simulate.' : 'Pick an entry.' };
    try {
      const plan = buildPlan({ facts, coin, entry: cur.raw, args, outputs: outs, lockTime: adv.lockTime, sequence: adv.sequence, payload: adv.payload, budget: adv.budget, signer: myKey });
      const fee = planFee(plan, myKey);
      const mass = planMass(plan);
      return { plan, fee, mass };
    } catch (e) { return { err: String(e.message || e) }; }
  }, [facts, coin, cur, args, outs, adv, myKey]);

  const confirm = (summary) => new Promise((resolve) => setAsk({ summary, resolve }));
  const closeAsk = (ok) => { ask?.resolve(ok); setAsk(null); };

  const setOut = (i, patch) => setOuts((list) => list.map((o, k) => (k === i ? { ...o, ...patch } : o)));
  const rest = (i) => {
    if (!built.fee) return;
    const others = outs.reduce((s, o, k) => { if (k === i) return s; try { return s + kasSompi(o.amount); } catch { return s; } }, 0n);
    const v = built.fee.inSum - others - built.fee.fee;
    if (v > 0n) setOut(i, { amount: sompiKas(v) });
  };

  const canLive = !!(liveCoin?.redeem_hex && facts?.fields?.length && !coin?.simulated);
  const runEngine = async () => {
    setBusy('test'); setResult(null);
    try {
      const b = await bench();
      let source = saved?.source; let compiled = b.compiled; let where = 'the starting state';
      if (canLive && runFrom === 'live') {
        try {
          const c = contractOf(b.compiled);
          const st = stateOfRedeem(c, liveCoin.redeem_hex);
          const s2 = sourceWithState(saved.source, c.fields, st);
          const c2 = s2 ? await benchCompile(s2, b.ctor) : null;
          if (c2 && String(c2.script_hex || '').toLowerCase() === String(liveCoin.redeem_hex).toLowerCase()) { source = s2; compiled = c2; where = 'the live state of the coin on chain'; }
          else where = 'the starting state, because the live state could not be rebuilt exactly';
        } catch { where = 'the starting state, because the live state could not be read'; }
      }
      const t = { entry: cur.raw, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v])), input: sompiKas(coin.value_sompi), lockTime: adv.lockTime || '0', outputs: outs.filter((o) => o.kind === 'same' || o.kind === 'state').map((o) => ({ kind: o.kind, amount: o.amount, state: o.state || {} })), expect: 'pass' };
      if (!t.outputs.length) t.outputs = [{ kind: 'same', amount: sompiKas(BigInt(coin.value_sompi) - 300000n) }];
      const r = await runTest(t, { source, ctor: b.ctor, compiled });
      setResult({ kind: r.accepted ? 'ok' : 'err', title: r.accepted ? 'The engine accepts this spend' : 'The engine refuses this spend', text: r.text, extra: 'Ran from ' + where + ' with test keys. Nothing was sent. ' + r.scriptBytes + ' byte script, fee about ' + kasText(r.fee) });
      log(r.accepted ? 'ok' : 'error', 'Test run of ' + cur.label + ' from ' + where + ': ' + r.text);
    } catch (e) { setResult({ kind: 'err', title: 'Test run did not finish', text: String(e.message || e) }); } finally { setBusy(''); }
  };

  const spend = async (checkOnly, plan = built.plan) => {
    setBusy(checkOnly ? 'check' : 'send'); setResult(null);
    try {
      if (!me) { window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); throw new Error('Connect Covex Wallet first.'); }
      if (!covexWallet) throw new Error('Covenant spends use Covex Wallet. Connect Covex Wallet.');
      const { body } = await walletSpend({ plan, wallet, project: meta?.name || facts?.contract, confirm: checkOnly ? null : confirm, checkOnly });
      const r = await sendBody(body, checkOnly);
      if (checkOnly) {
        setResult({ kind: r.refused ? 'err' : 'ok', title: r.refused ? 'Kaspa would refuse this spend' : 'Kaspa would accept this spend', text: r.refused ? r.message : 'Checked against the live chain. Nothing was sent.' });
        log(r.refused ? 'error' : 'ok', 'Check of ' + (plan.entry || 'spend') + ': ' + (r.refused ? r.message : 'accepted'));
      } else if (r.txid && !r.refused) {
        setSent((x) => [{ txid: r.txid, entry: plan.entry, at: Date.now() }, ...x].slice(0, 20));
        setResult({ kind: 'ok', title: 'Sent', text: 'Transaction ' + r.txid });
        log('ok', 'Sent ' + (plan.entry || 'spend') + '. Transaction ' + r.txid);
        return { body, txid: r.txid };
      } else {
        throw new Error(r.message);
      }
      return { body };
    } catch (e) {
      const m = String(e.message || e);
      if (!quietErr(e)) { setResult({ kind: 'err', title: checkOnly ? 'Check did not finish' : e?.outcomeUnknown ? 'Submission status unknown' : 'Not sent', text: m }); log('error', (checkOnly ? 'Check: ' : 'Send: ') + m); }
      throw e;
    } finally { setBusy(''); }
  };

  const tryRun = (fn) => () => { fn().catch(() => {}); };

  const signIncoming = async () => {
    setBusy('sign'); setResult(null);
    try {
      if (!covexWallet) throw new Error('Covenant spends use Covex Wallet. Connect Covex Wallet.');
      const { body, signedBy } = await walletSpend({ plan: incoming.plan, wallet, project: meta?.name || facts?.contract, confirm, checkOnly: false });
      setResult({ kind: 'ok', title: 'Signed', text: 'Your page now sends it with Covex.tx.send.' });
      log('ok', 'Signed the plan from your page.');
      onIncoming?.({ ok: true, value: { body, signed_by: signedBy === 'nobody' ? 'session' : 'wallet' } });
    } catch (e) {
      const m = String(e.message || e);
      if (!quietErr(e)) setResult({ kind: 'err', title: 'Not signed', text: m });
    } finally { setBusy(''); }
  };

  if (!facts) return <IdeNeedSource tool="Transactions" coin={coin} cid={cid} busy={factsBusy} err={factsErr} />;

  return (
    <div className="ide-tx ide-pad ide-stack">
      <div className="ide-seg" role="tablist" aria-label="Transactions">
        <button type="button" role="tab" aria-selected={view === 'build'} className={'ide-seg-btn' + (view === 'build' ? ' is-on' : '')} onClick={() => setView('build')}>Build</button>
        <button type="button" role="tab" aria-selected={view === 'page'} className={'ide-seg-btn' + (view === 'page' ? ' is-on' : '')} onClick={() => setView('page')}>From your page{incoming ? ' (1)' : ''}</button>
        <button type="button" role="tab" aria-selected={view === 'sent'} className={'ide-seg-btn' + (view === 'sent' ? ' is-on' : '')} onClick={() => setView('sent')}>Sent{sent.length ? ' (' + sent.length + ')' : ''}</button>
      </div>

      {view === 'page' ? (
        incoming ? (
          <div className="ide-card ide-stack">
            <h3 className="ide-h3">Your page asks to sign</h3>
            <p className="ide-fine">{incoming.plan?.entry || 'A spend'}: {(incoming.plan?.inputs || []).length} covenant coins in, {(incoming.plan?.outputs || []).length} outputs.</p>
            <ul className="ide-sheet-rows">{(incoming.plan?.outputs || []).map((o, n) => <li key={n}><span className="ide-mono">{short(o.script_public_key_hex)}</span><strong className="ide-mono">{kasText(o.value_sompi)}</strong></li>)}</ul>
            <div className="ide-row">
              <button type="button" className="ide-btn" disabled={!!busy} onClick={tryRun(() => spend(true, incoming.plan))}>{busy === 'check' ? 'Checking' : 'Check with Kaspa'}</button>
              <button type="button" className="ide-btn ide-btn-mint" disabled={!!busy || !covexWallet} onClick={signIncoming}>{busy === 'sign' ? 'Waiting for the wallet' : 'Sign'}</button>
              <button type="button" className="ide-btn ide-btn-quiet" onClick={() => onIncoming?.({ ok: false, error: 'Declined in Studio.' })}>Decline</button>
            </div>
          </div>
        ) : <p className="ide-fine">When your page calls Covex.tx.sign in the preview, the plan opens here so you can check it and sign it with Covex Wallet.</p>
      ) : null}

      {view === 'sent' ? (
        sent.length ? <ul className="ide-vlist">{sent.map((x) => <li key={x.txid} className="ide-sent"><span className="ide-vname">{x.entry}</span><button type="button" className="ide-chip ide-mono" onClick={() => { navigator.clipboard?.writeText(x.txid); setToast('Copied the transaction id.'); }}>{short(x.txid)}</button></li>)}</ul> : <p className="ide-fine">Nothing sent from Studio yet.</p>
      ) : null}

      {view === 'build' ? (<>
        <section className="ide-card">
          <div className="ide-row ide-between">
            <h3 className="ide-h3">{sim?.coin ? 'Simulated coin' : 'Coin'}</h3>
            <span className="ide-mono ide-fine">{coin ? kasText(coin.value_sompi) : 'none'}</span>
          </div>
          {coin ? <p className="ide-fine ide-mono">{short(coin.txid)}:{coin.index}</p> : <p className="ide-fine">No coin yet. Fund the covenant when you deploy, or make a simulated coin in Simulate.</p>}
          {coin && live.ok ? <StateView facts={facts} redeem={coin.redeem_hex} /> : null}
        </section>

        <section className="ide-stack ide-gap-s" aria-label="Entry">
          <h3 className="ide-h3">Entry</h3>
          <div className="ide-entries">
            {entries.map((e) => (
              <button key={e.raw} type="button" className={'ide-entry' + (pick === e.raw ? ' is-on' : '')} aria-pressed={pick === e.raw} onClick={() => { setPick(e.raw); setArgs({}); setResult(null); }}>
                <span className="ide-entry-label">{e.label}</span>
                <span className="ide-entry-meta"><code>{e.raw}</code>{e.signs ? <span className="ide-pill">Signs</span> : null}{e.role === 'delegate' ? <span className="ide-pill">Companion</span> : null}</span>
              </button>
            ))}
          </div>
          {cur?.note ? <p className="ide-fine">{cur.note}</p> : null}
          {cur ? <p className="ide-fine">Button text on your page: <strong>{cur.button}</strong></p> : null}
        </section>

        {cur?.params.length ? (
          <section className="ide-stack ide-gap-s" aria-label="Arguments">
            <div className="ide-row ide-between">
              <h3 className="ide-h3">Arguments</h3>
              <label className="ide-toggle"><input type="checkbox" checked={test} onChange={(e) => setTest(e.target.checked)} /><span>Test keys</span></label>
            </div>
            {cur.params.map((p) => <ArgField key={p.name} param={p} value={args[p.name]} onChange={(v) => setArgs((a) => ({ ...a, [p.name]: v }))} stateFields={fields} myKey={myKey} testMode={test} idBase={'tx-' + cur.raw} />)}
          </section>
        ) : cur ? <p className="ide-fine">This entry takes no arguments.</p> : null}

        <section className="ide-stack ide-gap-s" aria-label="Outputs">
          <div className="ide-row ide-between"><h3 className="ide-h3">Outputs</h3><button type="button" className="ide-btn ide-btn-sm" onClick={() => setOuts((o) => [...o, { kind: 'address', amount: '0.2', state: {}, to: me || '' }])}>Add an output</button></div>
          {outs.map((o, i) => (
            <div key={i} className="ide-card ide-out">
              <div className="ide-row ide-between">
                <span className="ide-out-n">Output {i + 1}</span>
                {outs.length > 1 ? <button type="button" className="ide-chip" onClick={() => setOuts((l) => l.filter((_, k) => k !== i))}>Remove</button> : null}
              </div>
              <div className="ide-seg ide-seg-scroll" role="radiogroup" aria-label={'Output ' + (i + 1) + ' goes to'}>
                {KINDS.map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={o.kind === k} className={'ide-seg-btn' + (o.kind === k ? ' is-on' : '')} onClick={() => setOut(i, { kind: k })}>{l}</button>)}
              </div>
              <label className="ide-field"><span>Amount in KAS</span>
                <div className="ide-row ide-nowrap-row"><input className="ide-input ide-mono ide-grow" inputMode="decimal" value={o.amount} onChange={(e) => setOut(i, { amount: e.target.value })} /><button type="button" className="ide-chip" onClick={() => rest(i)}>The rest</button></div>
              </label>
              {o.kind === 'address' ? <label className="ide-field"><span>Kaspa address or key</span><div className="ide-row ide-nowrap-row"><input className="ide-input ide-mono ide-grow" value={o.to} spellCheck="false" onChange={(e) => setOut(i, { to: e.target.value.trim() })} placeholder="kaspa:..." />{me ? <button type="button" className="ide-chip" onClick={() => setOut(i, { to: me })}>Mine</button> : null}</div></label> : null}
              {o.kind === 'script' ? <label className="ide-field"><span>Script in hex</span><input className="ide-input ide-mono" value={o.to} spellCheck="false" onChange={(e) => setOut(i, { to: e.target.value.trim() })} /></label> : null}
              {o.kind === 'state' ? (
                fields.length ? (
                  <div className="ide-stack ide-gap-s">
                    {fields.map((f) => (
                      <ArgField key={f.name} param={{ name: f.name, text: f.type }} value={o.state?.[f.name] ?? (live.values ? String(live.values[f.name] ?? '') : '')} onChange={(v) => setOut(i, { state: { ...(o.state || {}), [f.name]: v } })} myKey={myKey} idBase={'out' + i} />
                    ))}
                  </div>
                ) : <p className="ide-fine">This covenant keeps no state fields, so the next coin is the same script.</p>
              ) : null}
            </div>
          ))}
        </section>

        <details className="ide-details">
          <summary>Time, payload and budget</summary>
          <div className="ide-stack ide-gap-s">
            <label className="ide-field"><span>Lock time, DAA score</span><div className="ide-row ide-nowrap-row"><input className="ide-input ide-mono ide-grow" inputMode="numeric" value={adv.lockTime} onChange={(e) => setAdv({ ...adv, lockTime: e.target.value.replace(/\D/g, '') })} />{tip ? <button type="button" className="ide-chip" onClick={() => setAdv({ ...adv, lockTime: String(tip.daa) })}>Now</button> : null}</div></label>
            <label className="ide-field"><span>Sequence</span><input className="ide-input ide-mono" inputMode="numeric" value={adv.sequence} onChange={(e) => setAdv({ ...adv, sequence: e.target.value.replace(/\D/g, '') })} /></label>
            <label className="ide-field"><span>Payload in hex</span><input className="ide-input ide-mono" value={adv.payload} spellCheck="false" onChange={(e) => setAdv({ ...adv, payload: e.target.value.trim() })} /></label>
            <label className="ide-field"><span>Compute budget</span><input className="ide-input ide-mono" inputMode="numeric" value={adv.budget} onChange={(e) => setAdv({ ...adv, budget: e.target.value.replace(/\D/g, '') })} /></label>
          </div>
        </details>

        <section className="ide-meter-card" aria-label="Fee and mass">
          {built.err ? <p className="ide-warn">{built.err}</p> : (<>
            <div className="ide-tx-sum">
              <span><small>In</small><strong className="ide-mono">{kasText(built.fee.inSum)}</strong></span>
              <span><small>Out</small><strong className="ide-mono">{kasText(built.fee.outSum)}</strong></span>
              <span><small>Fee</small><strong className="ide-mono">{kasText(built.fee.fee)}</strong></span>
            </div>
            <div className={'ide-mass' + (built.mass.over ? ' is-over' : built.mass.warn ? ' is-warn' : '')}>
              <div className="ide-mass-bar"><span style={{ width: Math.min(100, (built.mass.mass / MASS_LIMIT) * 100) + '%' }} /></div>
              <span className="ide-fine">Mass {built.mass.mass.toLocaleString('en-US')} of {MASS_LIMIT.toLocaleString('en-US')}, {built.mass.size.toLocaleString('en-US')} bytes{built.mass.over ? '. Too heavy for Kaspa.' : built.mass.warn ? '. Close to the limit.' : ''}</span>
            </div>
            {built.fee.needsWallet ? <p className="ide-fine">Your wallet adds {kasText(-built.fee.left > 0n ? -built.fee.left : 0n)} or more to cover the outputs and the fee.</p> : null}
          </>)}
        </section>

        {canLive ? (
          <div className="ide-seg ide-seg-wrap" role="radiogroup" aria-label="Test run starts from">
            <button type="button" role="radio" aria-checked={runFrom === 'live'} className={'ide-seg-btn' + (runFrom === 'live' ? ' is-on' : '')} onClick={() => setRunFrom('live')}>Live state</button>
            <button type="button" role="radio" aria-checked={runFrom === 'start'} className={'ide-seg-btn' + (runFrom === 'start' ? ' is-on' : '')} onClick={() => setRunFrom('start')}>Starting state</button>
          </div>
        ) : null}
        <p className="ide-fine" data-testid="ide-test-from">{canLive && runFrom === 'live' ? 'Test run uses the state of the coin on chain now, the amount it holds and test keys in place of real signatures. Nothing is sent.' : 'Test run uses the starting state from the source, the coin amount above and test keys in place of real signatures. Nothing is sent.'}</p>
        <div className="ide-tx-act">
          <button type="button" className="ide-btn" disabled={!!busy || !cur || !coin || !saved?.source} onClick={runEngine} title={saved?.source ? 'Runs the entry in the Kaspa engine from the starting state, with test keys. Nothing is sent.' : 'Needs the SilverScript source'}>{busy === 'test' ? 'Running' : 'Test run'}</button>
          <button type="button" className="ide-btn" disabled={!!busy || !!built.err || coin?.simulated} onClick={tryRun(() => spend(true))}>{busy === 'check' ? 'Checking' : 'Check with Kaspa'}</button>
          <button type="button" className="ide-btn ide-btn-mint" disabled={!!busy || !!built.err || coin?.simulated || !covexWallet} onClick={tryRun(() => spend(false))}>{busy === 'send' ? 'Waiting for the wallet' : 'Sign and send'}</button>
        </div>
        {!covexWallet ? <p className="ide-fine">Signing uses Covex Wallet. Test runs work without a wallet.</p> : null}
      </>) : null}

      {result ? (
        <div className={'ide-result is-' + result.kind} role="status">
          <strong>{result.title}</strong>
          <p className="ide-fine">{result.text}</p>
          {result.extra ? <p className="ide-fine">{result.extra}</p> : null}
        </div>
      ) : null}
      <SpendSheet ask={ask} onClose={closeAsk} />
    </div>
  );
}
