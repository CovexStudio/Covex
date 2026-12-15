import { Fragment, useMemo, useState } from 'react';
import { useWallet } from './WalletContext';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import { fetchWalletCoins, postJson, verdictOf } from '../lib/gamePlay.js';
import { buildGenesisPlan, genesisBroadcastBodyFor, genesisSignRequest, kasText, kasToSompi, MIN_GENESIS_SOMPI } from '../lib/claim/genesisPlan.js';
import { recordGenesisDeploy } from '../lib/genesisDeployRecord.js';
import { autoClaim } from '../lib/claim/autoClaim.js';
import { handoffFrom, saveHandoff, readHandoff } from '../lib/claim/publishHandoff.js';
import { previewModel } from '../lib/claim/previewModel.js';
import { fieldLabel } from '../lib/claim/claimModel.js';
import { ctorParams } from '../lib/platform/workbench.js';
import { saveMine, artifactFrom } from '../lib/platform/myCovenants.js';
import CopyValue from './CopyValue.jsx';
import DeployLaunch from './DeployLaunch.jsx';
import { listCompiles, compileLabel } from '../lib/platform/compileHistory.js';
import ConnectedAccount from './ConnectedAccount.jsx';
import './buildDeploy.css';

const openWallet = () => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); };
const txIdOf = (b) => String(b?.transaction_id || b?.transactionId || b?.tx_id || b?.txid || b?.submitted_tx_id || '');

export const STAGE_LINES = Object.freeze({
  idle: '',
  building: 'Reading your coins and sizing the fee',
  review: '',
  signing: 'Confirm in your wallet. It shows every output before it signs.',
  checking: 'The server engine is replaying the signed transaction',
  ready: 'The engine accepted it, but sending to Kaspa did not finish. Send it again.',
  sending: 'Sending to the Kaspa network',
});

export function argText(a) {
  if (a == null) return '';
  const v = typeof a === 'object' ? (a.value ?? a.hex ?? a.data ?? a) : a;
  if (Array.isArray(v) && v.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) return v.map((n) => n.toString(16).padStart(2, '0')).join('');
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

export default function BuildCustomFund({ compiled, source: editorSource = '', onFunded }) {
  const wallet = useWallet();
  const { address, signTransactionInputs } = wallet;
  const signMessage = wallet.signClaimMessage || wallet.signMessage;
  const current = compiled?.result?.success && !compiled?.stale ? compiled.result : null;
  // Every contract compiled in this tab can be funded here; the editor's own compile comes first.
  const [pickKey, setPickKey] = useState('');
  const history = useMemo(() => listCompiles(), [current]);
  const currentKey = current ? history.find((h) => h.result?.script_hex === current.script_hex)?.key || '' : '';
  const picked = pickKey && pickKey !== currentKey ? history.find((h) => h.key === pickKey) || null : (!current ? history[0] || null : null);
  const result = picked ? picked.result : current;
  const source = picked ? picked.source : editorSource;
  const view = useMemo(() => {
    if (!result) return null;
    try { return previewModel({ source, result }); } catch { return null; }
  }, [result, source]);
  const params = useMemo(() => ctorParams(source).params, [source]);
  const [amount, setAmount] = useState('1');
  const [run, setRun] = useState({ stage: 'idle', msg: '', error: '', plan: null, pending: null, txid: '', handoff: null });
  const [rec, setRec] = useState({ state: '', txid: '', redeemHex: '', msg: '' });
  const [save, setSave] = useState({ state: 'idle', msg: '' });
  const busy = ['building', 'signing', 'checking', 'sending'].includes(run.stage);
  const sompi = kasToSompi(amount);
  const say = (stage, extra = {}) => setRun((r) => ({ ...r, stage, msg: STAGE_LINES[stage] || '', error: '', ...extra }));
  const fail = (e, extra = {}) => {
    const m = String(e?.message || e);
    setRun((r) => ({ ...r, stage: 'error', msg: '', error: /reject|denied|cancel/i.test(m) ? 'You cancelled in the wallet. Nothing was sent.' : m, ...extra }));
  };

  if (!result) {
    return <div role="region" className="bd-card" aria-label="Deploy on Kaspa" data-testid="build-fund-empty"><p className="bd-kicker">Deploy on Kaspa</p><p className="bd-note">Compile your covenant first. Deploying opens after a clean compile.</p></div>;
  }
  if (!result.script_hex) {
    return <div role="region" className="bd-card" aria-label="Deploy on Kaspa" data-testid="build-fund-rulesblock"><p className="bd-kicker">Deploy on Kaspa</p><p className="bd-note">This source compiles to a rule block, not a contract, so it cannot hold a coin by itself.</p></div>;
  }

  const name = view?.name || fieldLabel(result.contract_name || ctorParams(source).contract || 'Covenant');
  const args = result.constructor_args || [];

  const keepOnServer = async (handoff) => {
    if (!address || typeof signMessage !== 'function') { setSave({ state: 'error', msg: 'Connect your wallet to save it to your list.' }); return; }
    setSave({ state: 'busy', msg: 'Confirm the message in your wallet. It moves no KAS and saves this covenant to your wallet, on any device.' });
    try {
      const r = await autoClaim({ handoff, address, signMessage, onStage: () => {} });
      if (r.ok) setSave({ state: 'done', msg: 'Saved to your wallet. Open it from My covenants on any device.' });
      else setSave({ state: 'error', msg: r.error || 'It was not saved to your wallet yet.' });
    } catch (e) {
      setSave({ state: 'error', msg: String(e?.message || e) });
    }
  };

  // The deploy record trails the broadcast while the node and index catch up. It is retried with a
  // growing wait and its state shows on the page, with a way to try again.
  const recordNow = ({ txid, redeemHex }) => {
    setRec({ state: 'busy', txid, redeemHex, msg: 'Recording the deploy with Covex while Kaspa confirms it.' });
    recordGenesisDeploy({ genesisTxId: txid, outpointIndex: 0, redeemHex, onTry: ({ attempt }) => setRec((r) => ({ ...r, msg: `Recording the deploy with Covex while Kaspa confirms it (try ${attempt}).` })) })
      .then((r) => setRec((x) => ({ ...x, state: r.ok ? 'done' : 'error', msg: r.ok ? 'Covex recorded the deploy.' : `Covex has not recorded the deploy yet: ${r.error || `answer ${r.status}`}. The coin is on Kaspa either way.` })))
      .catch(() => setRec((x) => ({ ...x, state: 'error', msg: 'Covex has not recorded the deploy yet. The coin is on Kaspa either way.' })));
  };

  // One action after the review: Covex Wallet signs, the server engine checks the signed
  // transaction, and only if it accepts does it go to Kaspa. The wallet review is the confirmation.
  const signAndSend = async () => {
    const { plan } = run;
    if (!plan) return;
    let body = null;
    try {
      const req = genesisSignRequest(plan, { game: name });
      say('signing', { plan });
      const signed = await signTransactionInputs(req.txJsonString, req.inputIndexes, { covexReview: req.options.covexReview });
      say('checking', { plan });
      const check = genesisBroadcastBodyFor(plan, signed, { checkOnly: true, address });
      const v = verdictOf(await postJson('/covenant/broadcast', check));
      if (!v.accepted) throw new Error(`The engine refused it, so nothing was sent. Engine answer: ${v.reason}`);
      body = { ...check, check_only: undefined };
    } catch (e) { fail(e, { plan }); return; }
    setRun((r) => ({ ...r, pending: body }));
    await sendBody(plan, body);
  };

  const review = async () => {
    say('building', { plan: null, pending: null, txid: '', handoff: null });
    try {
      if (!address) throw new Error('Connect Covex Wallet first. It pays for this and receives the change.');
      if (view?.missingValues?.length) throw new Error(`Set ${view.missingValues.join(', ')} under the editor and compile again.`);
      if (sompi == null) throw new Error('Write the amount in KAS, such as 1.5.');
      if (sompi < MIN_GENESIS_SOMPI) throw new Error(`A covenant coin holds at least ${kasText(MIN_GENESIS_SOMPI)} KAS, because the network refuses very small coins.`);
      const xonly = schnorrXonlyHexFromAddress(address).toLowerCase();
      const coins = await fetchWalletCoins(address, xonly);
      const plan = buildGenesisPlan({ compile: result, source, amountSompi: sompi, coins, xonly });
      say('review', { plan });
    } catch (e) { fail(e); }
  };

  const sign = async () => {
    const { plan } = run;
    if (!plan) return;
    try {
      const req = genesisSignRequest(plan, { game: name });
      say('signing', { plan });
      const signed = await signTransactionInputs(req.txJsonString, req.inputIndexes, { covexReview: req.options.covexReview });
      say('checking', { plan });
      const body = genesisBroadcastBodyFor(plan, signed, { checkOnly: true, address });
      const reply = await postJson('/covenant/broadcast', body);
      const v = verdictOf(reply);
      if (!v.accepted) throw new Error(`The engine refused it, so nothing was sent. Engine answer: ${v.reason}`);
      say('ready', { plan, pending: { ...body, check_only: undefined } });
    } catch (e) { fail(e, { plan }); }
  };

  const send = async () => {
    const { plan, pending } = run;
    if (!plan || !pending) return;
    await sendBody(plan, pending);
  };

  const sendBody = async (plan, pending) => {
    say('sending', { plan, pending });
    try {
      const reply = await postJson('/covenant/broadcast', pending);
      if (!reply.ok || reply.body?.submitted === false || reply.body?.error) throw new Error(reply.body?.reason || reply.body?.error || 'The node did not take it.');
      const txid = txIdOf(reply.body).split(':')[0];
      if (!txid) throw new Error('The network took it but gave no transaction id. Look for it in your wallet.');
      const handoff = handoffFrom({ source, constructorArgs: args, redeemHex: plan.redeemHex, scriptHash: plan.scriptHash, address: plan.p2shAddress, covenantId: plan.covenantId, genesisTxId: txid, contract: plan.contract });
      saveHandoff(handoff);
      saveMine({ covenant_id: plan.covenantId || plan.scriptHash, txid, index: 0, address: plan.p2shAddress, contract: plan.contract || result.contract_name || ctorParams(source).contract || name, source, constructor_args: args, artifact: artifactFrom(result, plan.contract), sompi: String(plan.amountSompi), owner: address });
      setRun((r) => ({ ...r, stage: 'done', msg: '', txid, handoff }));
      onFunded?.(txid);
      if (plan.bound) recordNow({ txid, redeemHex: plan.redeemHex });
      keepOnServer(handoff);
    } catch (e) { fail(e, { plan, pending, stage: 'ready' }); }
  };

  const saved = run.stage === 'idle' ? readHandoff() : null;
  const already = saved && (saved.covenant_id || saved.genesis_tx_id || saved.coin?.tx_id) && String(saved.redeem_hex || '') === String(result.script_hex || '').toLowerCase() ? saved : null;
  if (already || (run.stage === 'done' && run.handoff)) {
    const h = already || run.handoff;
    return (
      <div data-testid="build-custom-fund" data-claimed={already?.claimed ? '1' : undefined} id="build-fund-custom">
        <DeployLaunch name={name} address={h.address} txid={h.coin?.tx_id || h.genesis_tx_id || run.txid} covenantId={h.covenant_id} scriptHash={h.script_hash} sompi={run.plan ? String(run.plan.amountSompi) : ''} claimed={!!already?.claimed} saved={save.msg} />
        {rec.state ? <p className="bd-note" role="status" data-testid="build-fund-record">{rec.msg}</p> : null}
        {rec.state === 'error' ? <div className="bd-actions" style={{ marginTop: 12 }}><button type="button" className="bd-btn bd-btn-alt" onClick={() => recordNow(rec)}>Record the deploy again</button></div> : null}
        {save.state === 'error' && run.handoff ? <div className="bd-actions" style={{ marginTop: 12 }}><button type="button" className="bd-btn bd-btn-alt" onClick={() => keepOnServer(run.handoff)}>Save to my wallet</button></div> : null}
      </div>
    );
  }

  const plan = run.plan;
  const stepOf = (i) => {
    const at = run.stage === 'ready' || run.stage === 'sending' ? 2 : ['signing', 'checking'].includes(run.stage) || (run.stage === 'review' && plan) ? 1 : 0;
    return i < at ? 'done' : i === at ? 'now' : 'next';
  };
  const picks = ['0.2', '1', '5'];
  const locked = busy || run.stage === 'ready';
  const setAmt = (v) => { setAmount(v); if (plan) say('idle', { plan: null, pending: null }); };
  const steps = ['Review', 'Sign', 'Create'];
  return (
    <div role="region" className="bd-card bd-deploy" aria-label="Deploy on Kaspa" data-testid="build-custom-fund" id="build-fund-custom">
      <div className="bd-head">
        <h2 className="bd-title">Deploy on <span className="text-kaspa-green light:text-teal-700">Kaspa</span></h2>
        <p className="bd-name">{name}</p>
        <p className="bd-lead">Fund its first coin from your wallet. Only the rules you compiled can move it.</p>
      </div>
      <ConnectedAccount />

      <div role="group" className="bd-block" aria-label="Compiled covenant">
        <p className="bd-sec-k">Compiled covenant</p>
        {history.length > 1 ? (
          <label className="bd-pick">
            <span>Contract to fund</span>
            <select data-testid="build-fund-pick" value={picked ? picked.key : currentKey} disabled={locked} onChange={(e) => { setPickKey(e.target.value); say('idle', { plan: null, pending: null }); }}>
              {history.map((h) => <option key={h.key} value={h.key}>{compileLabel(h, history)}{h.key === currentKey ? ' (in the editor)' : ''}</option>)}
            </select>
          </label>
        ) : null}
        <dl className="bd-kv">
          <dt>Size</dt><dd className="bd-mono">{Math.floor(String(result.script_hex).length / 2)} bytes{view?.facts?.stateful ? ', keeps state' : ''}</dd>
          {params.length ? params.map((p, i) => (
            <Fragment key={p.name}>
              <dt>{fieldLabel(p.name)}<small>{p.type}</small></dt>
              <dd>{argText(args[i]) ? <CopyValue value={argText(args[i])} /> : <span className="bd-err">Not set</span>}</dd>
            </Fragment>
          )) : <><dt>Values</dt><dd className="bd-mono">None</dd></>}
        </dl>
      </div>

      <div role="group" className="bd-block" aria-label="First coin">
        <label className="bd-sec-k" htmlFor="bld-amount">First coin</label>
        <div className="bd-amt-row">
          <div className="bd-amount">
            <input id="bld-amount" data-testid="build-fund-amount" aria-label="Amount to lock in KAS" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ''))} disabled={locked} />
            <span aria-hidden="true">KAS</span>
          </div>
          <div className="bd-seg" role="group" aria-label="Quick amounts">
            {picks.map((p) => <button key={p} type="button" className="bd-seg-b" aria-pressed={amount === p} disabled={locked} onClick={() => setAmt(p)}>{p}</button>)}
          </div>
        </div>
        <p className="bd-help">At least {kasText(MIN_GENESIS_SOMPI)} KAS. It stays locked until the covenant's own rules release it.</p>
        {view?.missingValues?.length ? <p className="bd-err" role="status">Values not set yet: {view.missingValues.join(', ')}. Set them under the editor and compile again.</p> : null}
      </div>

      {plan ? (
        <dl className="bd-totals" data-testid="deploy-review">
          <div><dt>Coin</dt><dd>{kasText(plan.amountSompi)} KAS</dd></div>
          <div><dt>Network fee</dt><dd>{kasText(plan.feeSompi)} KAS</dd></div>
          <div className="bd-total"><dt>Total from your wallet</dt><dd>{kasText(BigInt(plan.amountSompi) + BigInt(plan.feeSompi))} KAS</dd></div>
        </dl>
      ) : null}

      <ol className="bd-prog" aria-label="Deploy progress">
        {steps.map((label, i) => <li key={label} data-s={stepOf(i)} aria-current={stepOf(i) === 'now' ? 'step' : undefined}><i aria-hidden="true" />{label}</li>)}
      </ol>

      <div className="bd-actions">
        {!address ? <button type="button" className="bd-btn bd-btn-main" onClick={openWallet}>Connect Covex Wallet</button> : null}
        {address && (!plan || run.stage === 'error' && !run.pending) && run.stage !== 'review' ? <button type="button" className="bd-btn bd-btn-main" onClick={review} disabled={busy} data-testid="build-fund-check">{run.stage === 'building' ? 'Reading your coins' : 'Review'}</button> : null}
        {address && plan && (run.stage === 'review' || ['signing', 'checking'].includes(run.stage)) ? <button type="button" className="bd-btn bd-btn-main" onClick={signAndSend} disabled={busy} data-testid="build-fund-sign">{run.stage === 'signing' ? 'Waiting for your wallet' : run.stage === 'checking' ? 'Checking' : 'Sign and create on Kaspa'}</button> : null}
        {run.stage === 'ready' || run.stage === 'sending' ? <button type="button" className="bd-btn bd-btn-main" onClick={send} disabled={busy} data-testid="build-fund-send">{run.stage === 'sending' ? 'Sending' : 'Send to Kaspa again'}</button> : null}
        {plan && !busy ? <button type="button" className="bd-btn bd-btn-alt" onClick={() => say('idle', { plan: null, pending: null })}>Change amount</button> : null}
      </div>
      {run.msg ? <p className="bd-help" role="status" aria-live="polite">{run.msg}</p> : null}
      {run.error ? <p className="bd-err" role="alert">{run.error}</p> : null}
    </div>
  );
}
