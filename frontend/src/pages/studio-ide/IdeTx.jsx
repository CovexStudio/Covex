import { quietErr, sourceWithState, engineRun } from './ideTx.js';
import { usePick } from './ideBus.js';
import { benchCompile } from '../../lib/platform/testBench.js';
import { contractOf, stateOfRedeem } from '../../lib/platform/covenantKit.js';
import IdeNeedSource from './IdeNeedSource.jsx';
import { useDialog } from '../../lib/useDialog.js';
import { createEventReviews } from '../../lib/platform/eventReviews.js';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArgField } from './IdeArgs.jsx';
import { entryList, coinOf, stateRows, stateFields, buildPlan, planFee, planMass, sendBody, walletSpend, sompiKas, kasSompi, MASS_LIMIT } from './ideTx.js';
import { xonlyOfAddress } from '../../lib/claim/claimModel.js';
import { kasText } from './ideChain.js';
import { useStudioCopy } from './ideCanvasColor.js';
import ManualCopy from './ManualCopy.jsx';

const KINDS = [['state', 'Next state'], ['same', 'Same state'], ['address', 'Kaspa address'], ['script', 'Script']];
const short = (h) => (h && h.length > 16 ? h.slice(0, 8) + '…' + h.slice(-6) : h || '');

export function SentTransaction({ txid, entry, setToast }) {
  const { copy, pending, blocked } = useStudioCopy(txid);
  const copyId = async () => {
    if (await copy()) setToast('Transaction ID copied.');
  };
  return (
    <li>
      <div className="ide-sent">
        <span className="ide-vname">{entry}</span>
        <button type="button" className="ide-chip ide-mono" aria-busy={pending}
          aria-label={'Copy transaction ID ending in ' + txid.slice(-6)} onClick={copyId}>{short(txid)}</button>
      </div>
      {blocked && <ManualCopy text={txid} label="Full transaction ID" />}
    </li>
  );
}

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
  const ref = useDialog({ open: !!ask, onClose: () => onClose(false) });
  if (!ask) return null;
  const s = ask.summary;
  return (
    <div className="ide-palette-back ide-sheet-back" role="dialog" aria-modal="true" aria-labelledby="ide-spend-title" onMouseDown={() => onClose(false)}>
      <div className="ide-sheet" aria-describedby="ide-spend-scope" onMouseDown={(e) => e.stopPropagation()} tabIndex={-1} ref={ref}>
        <div className="ide-sheet-head">
          <h2 id="ide-spend-title" className="ide-sheet-title">{s.checkOnly ? 'Check transaction' : s.fromPage ? 'Review preview request' : 'Review transaction'}</h2>
          <button type="button" className="ide-icon-btn ide-sheet-x" aria-label="Close" onClick={() => onClose(false)}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
        </div>
        <p className="ide-fine" id="ide-spend-scope">Kaspa mainnet, {s.checkOnly ? 'No broadcast' : s.fromPage ? 'Your page can submit this transaction once.' : 'Submit after review'}</p>
        <div className="ide-step-effects">
          {s.address && <div><span>Account</span><code>{s.address}</code></div>}
          {s.sources?.length > 0 && <details><summary>Inputs ({s.sources.length})</summary>
            {s.sources.map(c => <div key={c.point}><strong>{kasText(c.amount)}</strong><code>{c.point}</code>
              {c.covenant && <><span>Covenant ID</span><code>{c.covenant}</code></>}</div>)}
          </details>}
        </div>
        <ul className="ide-sheet-rows">
          {s.rows.map((r) => <li key={r.n} className="ide-spend-destination">
            <div><span>Output {r.n}, {r.to}</span><strong className="ide-mono">{kasText(r.sompi)}</strong></div>
            {r.address && <code>{r.address}</code>}
            {r.spk && <details><summary>Locking script</summary><code>{r.spk}</code></details>}
          </li>)}
        </ul>
        <dl className="ide-kv ide-sheet-kv">
          <dt className="ide-k">From your wallet</dt><dd className="ide-v ide-mono">{kasText(s.fromWallet || 0n)}</dd>
          <dt className="ide-k">Network fee</dt><dd className="ide-v ide-mono">{kasText(s.networkFee || 0n)}</dd>
        </dl>
        {s.coverage?.map(text => <p key={text} className="ide-fine">{text}</p>)}
        <p className="ide-fine">{s.keyless ? 'No signature is needed. The covenant itself pays the fee.' : 'Covex Wallet shows the same transaction before it signs.'}</p>
        <div className="ide-row ide-sheet-act">
          <button type="button" className="ide-btn" onClick={() => onClose(false)}>Cancel</button>
          <button type="button" className="ide-btn ide-btn-mint" onClick={() => onClose(true)}>{s.keyless ? (s.checkOnly ? 'Check' : s.fromPage ? 'Allow submission' : 'Submit') : 'Open Covex Wallet'}</button>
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

function TransitionResult({ run }) {
  return (
    <div className="ide-step-effects">
      <ol aria-label="Test destinations">
        {run.outputs.map((output, i) => <li key={i}>
          <div><strong>{kasText(output.value)}</strong>, {output.bound ? 'Successor' : 'Unbound output'}</div>
          <code>{output.output}</code>
        </li>)}
      </ol>
      <dl>
        <div><dt>Fee</dt><dd>{kasText(run.fee)}</dd></div>
        <div><dt>Estimated relay minimum</dt><dd>{kasText(run.feeFloor)}</dd></div>
        <div><dt>Compute mass</dt><dd>{run.compute}</dd></div>
        <div><dt>Storage mass</dt><dd>{run.storage}</dd></div>
        <div><dt>Normalized transient mass</dt><dd>{run.transient}</dd></div>
      </dl>
      {run.relay ? <p className="ide-warn">Relay estimate {run.relay}</p> : <p className="ide-fine">The node still checks timing, inputs and relay policy.</p>}
      <details><summary>Replay digest</summary><code>{run.trace}</code></details>
    </div>
  );
}

export default function IdeTx({ factsBusy, factsErr, facts, entry: saved, coin: liveCoin, root, cid, wallet, me, covexWallet, log, setToast, tip, meta, incoming, onIncoming, bench, sim }) {
  const entries = useMemo(() => entryList(facts), [facts]);
  const coin = useMemo(() => (sim?.coin ? sim.coin : coinOf(liveCoin, root, facts, cid)), [sim, liveCoin, root, facts, cid]);
  const fields = useMemo(() => stateFields(facts), [facts]);
  const myKey = me ? xonlyOfAddress(me) : '';
  const [selectedView, setView] = useState('build');
  const view = incoming ? 'page' : selectedView;
  usePick('tx', setView);
  const [selected, setPick] = useState('');
  const pick = selected || entries[0]?.raw || '';
  const [args, setArgs] = useState({});
  const [outs, setOuts] = useState(() => [blankOutput(coin)]);
  const [adv, setAdv] = useState({ lockTime: '0', sequence: '0', payload: '', budget: '10' });
  const [test, setTest] = useState(false);
  const [busy, setBusy] = useState('');
  const [runFrom, setRunFrom] = useState('live');
  const [result, setResult] = useState(null);
  const [ask, setAsk] = useState(null);
  const [sent, setSent] = useState([]);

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

  const setOut = (i, patch) => setOuts((list) => list.map((o, k) => (k === i ? { ...o, ...patch } : o)));
  const rest = (i) => {
    if (!built.fee) return;
    const others = outs.reduce((s, o, k) => { if (k === i) return s; try { return s + kasSompi(o.amount); } catch { return s; } }, 0n);
    const v = built.fee.inSum - others - built.fee.fee;
    if (v > 0n) setOut(i, { amount: sompiKas(v) });
  };

  const sampleMode = !!(test || sim?.coin || sim?.wallet !== undefined || sim?.daa ||
    Object.values(args).some(v => typeof v === 'string' && v.startsWith('key:')));
  const canLive = !!(coin?.observed && coin?.redeem_hex && facts?.fields?.length && !coin.simulated);
  const scope = JSON.stringify([saved?.source, saved?.constructor_args, pick, args, adv, outs, coin, test, runFrom, me]);
  const reviews = useMemo(() => createEventReviews(setAsk), []);
  useLayoutEffect(() => reviews.start(), [reviews, incoming, scope, wallet?.activeWalletId, wallet?.appNetwork,
    wallet?.networkMismatch, sampleMode, cid, covexWallet]);
  const closeAsk = ok => ask?.answer(ok);
  const activeTest = useRef(null);
  useLayoutEffect(() => () => activeTest.current?.abort(), [scope]);

  const runEngine = async () => {
    if (busy || activeTest.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    activeTest.current = controller;
    setBusy('test'); setResult(null);
    try {
      const b = await bench();
      signal.throwIfAborted();
      let compiled = b.compiled;
      let where = 'Starting state';
      const target = coin.simulated || (canLive && runFrom === 'live');
      if (target) {
        where = coin.simulated ? 'Simulated state' : 'Observed state';
        if (String(compiled.script_hex).toLowerCase() !== coin.redeem_hex) {
          const c = contractOf(compiled);
          const st = stateOfRedeem(c, coin.redeem_hex);
          const s2 = sourceWithState(saved.source, c.fields, st);
          const c2 = s2 ? await benchCompile(s2, b.ctor) : null;
          signal.throwIfAborted();
          if (!c2 || String(c2.script_hex || '').toLowerCase() !== coin.redeem_hex) {
            throw new Error('The selected state could not be rebuilt byte for byte. Check the source and state fields.');
          }
          compiled = c2;
        }
      }
      const stateCoin = { ...coin, redeem_hex: compiled.script_hex.toLowerCase() };
      const r = await engineRun({ compiled, entry: cur.raw, args, coin: stateCoin, outputs: outs, ...adv }, { signal });
      signal.throwIfAborted();
      setResult({ scope, kind: r.accepted && !r.relay ? 'ok' : 'err', run: r,
        title: r.accepted ? 'Script accepted' : 'Script rejected', text: r.text,
        extra: where + ' with synthetic input, DAA ' + (coin.daa_score ?? '1') + ', ' + r.scriptBytes + ' witness bytes. No broadcast.' });
      log(r.accepted ? 'ok' : 'error', 'Test of ' + cur.label + ', ' + where + ', ' + r.text);
    } catch (e) {
      if (!signal.aborted) setResult({ scope, kind: 'err', title: 'Test did not finish', text: String(e.message || e) });
    } finally {
      if (activeTest.current === controller) { activeTest.current = null; setBusy(''); }
    }
  };

  const spend = (checkOnly, plan = built.plan) => reviews.run(async signal => {
    setBusy(checkOnly ? 'check' : 'send'); setResult(null);
    try {
      if (plan === built.plan && sampleMode) {
        throw new Error('Clear simulation and test identities before using a wallet.');
      }
      if (plan === built.plan && plan?.inputs?.length && (!coin?.observed || coin.simulated)) {
        throw new Error('Refresh the current unspent output before requesting a wallet signature.');
      }
      if (!me) { window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); throw new Error('Connect Covex Wallet first.'); }
      if (!covexWallet) throw new Error('Covenant spends use Covex Wallet. Connect Covex Wallet.');
      const { body, signedBy } = await walletSpend({ plan, wallet, project: meta?.name || facts?.contract, confirm: summary => reviews.ask('spend', { summary }, signal), checkOnly, signal });
      const accountAddress = signedBy === 'wallet' ? me : undefined;
      if (!checkOnly) await sendBody(body, true, signal, accountAddress);
      signal.throwIfAborted();
      const r = await sendBody(body, checkOnly, signal, accountAddress);
      if (checkOnly) {
        setResult({ kind: r.refused ? 'err' : 'ok', title: r.refused ? 'Execution rejected' : 'Execution check passed', text: r.refused ? r.message : 'The engine checked this transaction against current outputs. Nothing was submitted.' });
        log(r.refused ? 'error' : 'ok', 'Check of ' + (plan.entry || 'spend') + ': ' + (r.refused ? r.message : 'accepted'));
      } else if (r.txid && !r.refused) {
        setSent((x) => [{ txid: r.txid, entry: plan.entry, at: Date.now() }, ...x].slice(0, 20));
        setResult({ kind: 'ok', title: 'Submitted', text: 'Waiting for confirmation, ' + r.txid });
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
  });

  const tryRun = (fn) => () => { fn().catch(() => {}); };

  const signIncoming = async () => {
    setBusy('sign'); setResult(null);
    try {
      if (!covexWallet) throw new Error('Covenant spends use Covex Wallet. Connect Covex Wallet.');
      const { body, signedBy, genesisId } = await reviews.run(signal => walletSpend({
        plan: incoming.raw, wallet, project: meta?.name || facts?.contract, fromPage: true,
        confirm: summary => reviews.ask('spend', { summary }, signal), checkOnly: false, signal,
      }));
      onIncoming?.(incoming, { ok: true, value: { body, signed_by: signedBy, genesis_covenant_id: genesisId } });
      setResult({ kind: 'ok', title: 'Reviewed', text: 'Your page can now submit this exact transaction once.' });
      log('ok', 'Reviewed the plan from your page.');
    } catch (e) {
      const m = String(e.message || e);
      onIncoming?.(incoming, { ok: false, error: m });
      if (!quietErr(e)) setResult({ kind: 'err', title: 'Not signed', text: m });
    } finally { setBusy(''); }
  };

  if (!facts) return <IdeNeedSource tool="Transactions" coin={coin} cid={cid} busy={factsBusy} err={factsErr} />;

  return (
    <div className="ide-tx ide-pad ide-stack">
      <div className="ide-seg" role="tablist" aria-label="Transactions">
        <button type="button" role="tab" aria-selected={view === 'build'} className={'ide-seg-btn' + (view === 'build' ? ' is-on' : '')} disabled={!!incoming} onClick={() => setView('build')}>Build</button>
        <button type="button" role="tab" aria-selected={view === 'page'} className={'ide-seg-btn' + (view === 'page' ? ' is-on' : '')} onClick={() => setView('page')}>From your page{incoming ? ' (1)' : ''}</button>
        <button type="button" role="tab" aria-selected={view === 'sent'} className={'ide-seg-btn' + (view === 'sent' ? ' is-on' : '')} disabled={!!incoming} onClick={() => setView('sent')}>Sent{sent.length ? ' (' + sent.length + ')' : ''}</button>
      </div>

      {view === 'page' ? (
        incoming ? (
          <div className="ide-card ide-stack">
            <h3 className="ide-h3">Your page asks to sign</h3>
            <p className="ide-fine">{incoming.plan?.entry || 'A spend'}: {(incoming.plan?.inputs || []).length} covenant coins in, {(incoming.plan?.outputs || []).length} outputs.</p>
            <ul className="ide-sheet-rows">{(incoming.plan?.outputs || []).map((o, n) => <li key={n}><span className="ide-mono">{short(o.script_public_key_hex)}</span><strong className="ide-mono">{kasText(o.value_sompi)}</strong></li>)}</ul>
            <div className="ide-row">
              <button type="button" className="ide-btn" disabled={!!busy} onClick={tryRun(() => spend(true, incoming.raw))}>{busy === 'check' ? 'Checking' : 'Check with Kaspa'}</button>
              <button type="button" className="ide-btn ide-btn-mint" disabled={!!busy || !covexWallet} onClick={signIncoming}>{busy === 'sign' ? 'Waiting for the wallet' : 'Review'}</button>
              <button type="button" className="ide-btn ide-btn-quiet" onClick={() => onIncoming?.(incoming, { ok: false, error: 'Declined in Studio.' })}>Decline</button>
            </div>
          </div>
        ) : <p className="ide-fine">When your page calls Covex.tx.sign in the preview, the plan opens here so you can check it and sign it with Covex Wallet.</p>
      ) : null}

      {view === 'sent' ? (
        sent.length ? <ul className="ide-vlist">{sent.map(x => <SentTransaction key={x.txid} txid={x.txid} entry={x.entry} setToast={setToast} />)}</ul> : <p className="ide-fine">Nothing sent from Studio yet.</p>
      ) : null}

      {view === 'build' ? (<>
        <section className="ide-card">
          <div className="ide-row ide-between">
            <h3 className="ide-h3">{sim?.coin ? 'Simulated coin' : 'Coin'}</h3>
            <span className="ide-mono ide-fine">{coin ? kasText(coin.value_sompi) : 'none'}</span>
          </div>
          {coin ? <p className="ide-fine ide-mono">{short(coin.txid)}:{coin.index}</p> : <p className="ide-fine">No coin yet. Fund the covenant when you deploy, or make a simulated coin in Simulate.</p>}
          {built.plan?.inputs?.length && !coin?.observed && !coin?.simulated ? <p className="ide-warn">Waiting for the current unspent output, locking script and covenant ID. Refresh in Covenant before signing.</p> : null}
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
            <label className="ide-field"><span>Lock time (DAA score or Unix milliseconds)</span><div className="ide-row ide-nowrap-row"><input className="ide-input ide-mono ide-grow" inputMode="numeric" value={adv.lockTime} onChange={(e) => setAdv({ ...adv, lockTime: e.target.value })} />{tip ? <button type="button" className="ide-chip" onClick={() => setAdv({ ...adv, lockTime: String(tip.daa) })}>Now</button> : null}</div></label>
            <label className="ide-field"><span>Sequence</span><input className="ide-input ide-mono" inputMode="numeric" value={adv.sequence} onChange={(e) => setAdv({ ...adv, sequence: e.target.value })} /></label>
            <label className="ide-field"><span>Payload in hex</span><input className="ide-input ide-mono" value={adv.payload} spellCheck="false" onChange={(e) => setAdv({ ...adv, payload: e.target.value.trim() })} /></label>
            <label className="ide-field"><span>Compute budget</span><input className="ide-input ide-mono" inputMode="numeric" value={adv.budget} onChange={(e) => setAdv({ ...adv, budget: e.target.value })} /></label>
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
        <p className="ide-fine" data-testid="ide-test-from">
          {coin?.simulated ? 'Simulated state' : canLive && runFrom === 'live' ? 'Observed state' : 'Starting state'}, one synthetic input.
          Use public samples only. Test witnesses, script and outputs go to the server for replay.
        </p>
        <div className="ide-tx-act">
          <button type="button" className="ide-btn" disabled={!!busy || !cur || !coin || !saved?.source} onClick={runEngine}
            title={saved?.source ? 'Replay the selected transaction with test values.' : 'Open the compiled source first.'}>{busy === 'test' ? 'Running' : 'Test run'}</button>
          {busy === 'test' ? <button className="ide-btn" type="button" onClick={() => activeTest.current?.abort()}>Cancel test</button> : null}
          <button type="button" className="ide-btn" disabled={!!busy || !!built.err || sampleMode || coin?.simulated || (!!built.plan?.inputs?.length && !coin?.observed)} onClick={tryRun(() => spend(true))}>{busy === 'check' ? 'Checking' : 'Check with Kaspa'}</button>
          <button type="button" className="ide-btn ide-btn-mint" disabled={!!busy || !!built.err || sampleMode || coin?.simulated || (!!built.plan?.inputs?.length && !coin?.observed) || !covexWallet} onClick={tryRun(() => spend(false))}>{busy === 'send' ? 'Waiting for the wallet' : 'Sign and send'}</button>
        </div>
        {sampleMode ? <p className="ide-fine">Clear simulation and test keys before using your wallet.</p> : !covexWallet ? <p className="ide-fine">Signing uses Covex Wallet. Test runs work without a wallet.</p> : null}
      </>) : null}

      {busy && busy !== 'test' && !ask && <div className="ide-row" role="status">
        <span className="ide-fine">{busy === 'check' ? 'Checking transaction' : 'Waiting for transaction review'}</span>
        <button type="button" className="ide-btn" onClick={() => reviews.start()}>Cancel request</button>
      </div>}
      {result && (!result.scope || result.scope === scope) ? (
        <div className={'ide-result is-' + result.kind} role="status">
          <strong>{result.title}</strong>
          <p className="ide-fine">{result.text}</p>
          {result.run && <TransitionResult run={result.run} />}
          {result.extra ? <p className="ide-fine">{result.extra}</p> : null}
        </div>
      ) : null}
      <SpendSheet ask={ask} onClose={closeAsk} />
    </div>
  );
}
