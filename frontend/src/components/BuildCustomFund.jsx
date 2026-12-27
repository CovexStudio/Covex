import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useWallet } from './WalletContext';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import { fetchWalletCoins } from '../lib/gamePlay.js';
import { buildGenesisPlan, compileFacts, kasText, kasToSompi, MIN_GENESIS_SOMPI } from '../lib/claim/genesisPlan.js';
import { argText, assertFundingOpen, checkGenesis, fundGenesis, fundingReceipt, STAGE_LINES } from '../lib/buildFunding.js';
import { assertStorageMass } from '../lib/storageMass.js';
import { boundedApproval } from '../lib/signingRequest.js';
import { explorerTxUrl } from '../lib/explorer.js';
import { recordGenesisDeploy } from '../lib/genesisDeployRecord.js';
import { autoClaim } from '../lib/claim/autoClaim.js';
import { readHandoff } from '../lib/claim/publishHandoff.js';
import { previewModel } from '../lib/claim/previewModel.js';
import { fieldLabel } from '../lib/claim/claimModel.js';
import { ctorParams } from '../lib/platform/workbench.js';
import { studioPathOf } from '../lib/platform/myCovenants.js';
import CopyValue from './CopyValue.jsx';
import { acceptWorkspace, acceptedWorkspace, assertDraftCurrent, fundingWorkspace, verifyFundingSource } from '../lib/genesisWorkspace.js';
import ConnectedAccount from './ConnectedAccount.jsx';
import './buildDeploy.css';

const openWallet = () => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); };

export default function BuildCustomFund({ compiled, source = '', sourceProject, draftId, resumeOnly, onFunded }) {
  const wallet = useWallet();
  const matches = compiled?.compiledFor == null || compiled.compiledFor === source;
  const result = matches && compiled?.result?.success && !compiled?.stale ? compiled.result : null;
  // Never substitute a previous compile for the current editor.
  const key = JSON.stringify([wallet.address, wallet.activeWalletId, wallet.appNetwork, wallet.networkMismatch,
    source, result?.script_hex, result?.constructor_args, draftId, sourceProject?.id, sourceProject?.active, sourceProject?.buffers?.argent]);
  return <FundingSession key={key} {...{ wallet, result, source, sourceProject, draftId, resumeOnly, onFunded }} />;
}

function FundingSession({ wallet, result, source, sourceProject, draftId, resumeOnly, onFunded }) {
  const navigate = useNavigate();
  const opened = useRef(false);
  const recordedTx = useRef('');
  const snapshot = () => fundingWorkspace({ result, source, sourceProject, draftId });
  const { address, signTransactionInputs } = wallet;
  const signMessage = wallet.signClaimMessage || wallet.signMessage;
  const task = useRef(null);
  useLayoutEffect(() => {
    const cancel = () => task.current?.abort(new Error('Page or wallet changed. Review again.'));
    window.addEventListener('pagehide', cancel);
    window.addEventListener('hashchange', cancel);
    window.addEventListener('popstate', cancel);
    return () => {
      window.removeEventListener('pagehide', cancel);
      window.removeEventListener('hashchange', cancel);
      window.removeEventListener('popstate', cancel);
      cancel();
      task.current = null;
    };
  }, []);
  const view = useMemo(() => {
    if (!result) return null;
    try { return previewModel({ source, result }); } catch { return null; }
  }, [result, source]);
  const params = useMemo(() => ctorParams(source).params, [source]);
  const [amount, setAmount] = useState('1');
  const [run, setRun] = useState(() => {
    if (address && result?.script_hex) {
      try {
        const hash = compileFacts(result).p2shHex.slice(4, 68);
        const receipt = fundingReceipt(address, hash);
        if (receipt) return { stage:'saved', receipt, saved:acceptedWorkspace(receipt, address, hash), msg:STAGE_LINES.saved };
      } catch { /* review will report invalid compilation or unavailable storage */ }
    }
    return { stage:'idle' };
  });
  const [rec, setRec] = useState({ state: '', txid: '', redeemHex: '', msg: '' });
  const [save, setSave] = useState({ state: 'idle', msg: '' });
  const busy = ['building', 'signing', 'checking', 'sending'].includes(run.stage);
  const sompi = kasToSompi(amount);
  const say = (stage, extra = {}) => setRun((r) => ({ ...r, stage, msg: STAGE_LINES[stage] || '', error: '', ...extra }));
  const perform = async (execute) => {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    const { signal } = controller;
    const route = window.location.href;
    const current = () => {
      signal.throwIfAborted();
      if (route !== window.location.href || task.current !== controller) throw new Error('Page changed. Review again.');
      if (wallet.networkMismatch || wallet.appNetwork !== 'mainnet') throw new Error('Connect a Kaspa mainnet wallet before funding.');
    };
    try {
      current();
      await execute({ signal, current });
    } catch (e) {
      if (task.current !== controller) return;
      // A suspended page can return after the POST left the browser but
      // before its response. Always recover a receipt before offering review.
      if (!run.receipt && run.plan) {
        try {
          const receipt = fundingReceipt(address, run.plan.scriptHash);
          if (receipt) { say('uncertain', { receipt }); return; }
        } catch { /* the original failure is still visible below */ }
      }
      const message = e?.message || 'Could not complete the request. Review again.';
      if (run.saved) setSave({ state:'error', msg:message });
      else setRun(r => ({ ...r, stage:'error', plan:null, msg:'', error:message }));
    } finally {
      if (task.current === controller) task.current = null;
      controller.abort();
    }
  };

  if (!result) {
    return <div role="region" className="bd-card" aria-label="Deploy on Kaspa" data-testid="build-fund-empty"><p className="bd-kicker">Deploy on Kaspa</p><p className="bd-note">Compile your covenant first. Deploying opens after a clean compile.</p></div>;
  }
  if (!result.script_hex) {
    return <div role="region" className="bd-card" aria-label="Deploy on Kaspa" data-testid="build-fund-rulesblock"><p className="bd-kicker">Deploy on Kaspa</p><p className="bd-note">This source compiles to a rule block, not a contract, so it cannot hold a coin by itself.</p></div>;
  }

  const name = view?.name || fieldLabel(result.contract_name || ctorParams(source).contract || 'Covenant');
  const args = result.constructor_args || [];

  const keepOnServer = (handoff) => perform(async ({ signal, current }) => {
    if (!address || typeof signMessage !== 'function') { setSave({ state: 'error', msg: 'Connect your wallet to save it to your list.' }); return; }
    setSave({ state: 'busy', msg: 'Confirm the message in your wallet. It moves no KAS and saves this covenant to your wallet, on any device.' });
    try {
      if (wallet.prepareWalletWindow?.() === false) throw new Error('Allow the wallet window and try saving again.');
      const r = await boundedApproval(() => autoClaim({ handoff, address, onStage:current,
        signMessage:async (message, options) => {
          current();
          const signature = await signMessage(message, options, signal);
          current();
          return signature;
        },
      }), 180000, 'Save expired. Check your wallet before trying again.', signal);
      current();
      if (r.ok) setSave({ state: 'done', msg: 'Saved to your wallet. Open it from My covenants on any device.' });
      else setSave({ state: 'error', msg: r.error || 'It was not saved to your wallet yet.' });
    } catch (e) {
      setSave({ state: 'error', msg: String(e?.message || e) });
    }
  });

  // The deploy record trails the broadcast while the node and index catch up. It is retried with a
  // growing wait and its state shows on the page, with a way to try again.
  const recordNow = ({ txid, redeemHex }) => {
    if (!txid || !redeemHex || recordedTx.current === txid) return;
    recordedTx.current = txid;
    setRec({ state: 'busy', txid, redeemHex, msg: 'Recording the deploy with Covex while Kaspa confirms it.' });
    recordGenesisDeploy({ genesisTxId: txid, outpointIndex: 0, redeemHex, onTry: ({ attempt }) => setRec((r) => ({ ...r, msg: `Recording the deploy with Covex while Kaspa confirms it (try ${attempt}).` })) })
      .then((r) => setRec((x) => ({ ...x, state: r.ok ? 'done' : 'error', msg: r.ok ? 'Covex recorded the deploy.' : `Covex has not recorded the deploy yet: ${r.error || `answer ${r.status}`}. This does not change the confirmed transaction.` })))
      .catch(() => setRec((x) => ({ ...x, state: 'error', msg: 'Covex has not recorded the deploy yet. This does not change the confirmed transaction.' })));
  };

  const review = () => perform(async ({ signal, current }) => {
    say('building', { plan:null });
    if (!address) throw new Error('Connect Covex Wallet first. It pays for this and receives the change.');
    if (view?.missingValues?.length) throw new Error(`Set ${view.missingValues.join(', ')} under the editor and compile again.`);
    if (sompi == null) throw new Error('Write the amount in KAS, such as 1.5.');
    if (sompi < MIN_GENESIS_SOMPI) throw new Error(`A covenant coin holds at least ${kasText(MIN_GENESIS_SOMPI)} KAS in Build.`);
    const workspace = snapshot();
    assertDraftCurrent(workspace, globalThis.localStorage);
    await verifyFundingSource(workspace, signal);
    current();
    const xonly = schnorrXonlyHexFromAddress(address).toLowerCase();
    const coins = await boundedApproval(() => fetchWalletCoins(address, xonly), 20000, 'Reading coins timed out. Review again.', signal);
    current();
    const plan = buildGenesisPlan({ compile:result, source, amountSompi:sompi, coins, xonly });
    const receipt = fundingReceipt(address, plan.scriptHash);
    if (receipt) { say('saved', { receipt }); return; }
    assertFundingOpen(plan, address);
    say('review', { plan, workspace, storageMass:assertStorageMass(plan.tx) });
  });

  const enterStudio = (receipt, workspace) => {
    if (opened.current) return;
    opened.current = true;
    const { entry, path } = workspace;
    say('submitted', { receipt, saved:workspace });
    if (entry.covenant_id) recordNow({ txid:receipt.txid, redeemHex:entry.artifact.script_hex });
    // The local coin and source are already durable. A routing failure may
    // never turn this accepted transaction back into a send button.
    try { onFunded?.(receipt.txid, entry); } catch { /* Studio can recover the original draft. */ }
    try {
      navigate(path, { replace:true });
    } catch {
      say('submitted', { receipt, saved:workspace, msg:'Your coin was funded. Open the saved project to resume.' });
    }
  };

  const signAndSend = () => perform(async ({ signal, current }) => {
    if (run.stage !== 'review' || !run.plan || sompi !== run.plan.amountSompi ||
        JSON.stringify(snapshot()) !== JSON.stringify(run.workspace)) throw new Error('Review the current source, parameters and amount first.');
    assertFundingOpen(run.plan, address);
    assertDraftCurrent(run.workspace, globalThis.localStorage);
    if (wallet.prepareWalletWindow?.() === false) throw new Error('Allow the wallet window and review the spend again.');
    const { stage, receipt, opened:workspace } = await fundGenesis({ plan:run.plan, workspace:run.workspace,
      address, name, signal, current, onStage:say, sign:signTransactionInputs });
    current();
    if (stage === 'submitted' && receipt?.binding && run.plan?.redeemHex) {
      recordNow({ txid: receipt.txid, redeemHex: run.plan.redeemHex });
    }
    if (stage === 'submitted' && workspace) enterStudio(receipt, workspace);
    else say(stage, { receipt });
  });

  const confirm = () => perform(async ({ signal, current }) => {
    const { receipt } = run;
    const facts = compileFacts(result);
    say('confirming', { msg:'Checking the first coin on the public Kaspa index' });
    await boundedApproval(() => checkGenesis(receipt, facts.p2shHex), 15000, 'The index did not respond. Do not send it again.', signal);
    current();
    if (receipt?.binding && facts.redeemHex) {
      recordNow({ txid: receipt.txid, redeemHex: facts.redeemHex });
    }
    const workspace = acceptWorkspace({ receipt, hash:facts.p2shHex.slice(4, 68), owner:address, confirmed:true, legacySnapshot:snapshot() });
    enterStudio(receipt, workspace);
  });

  if (run.receipt) {
    return <section className="bd-card" aria-label="Funding status" data-testid="build-funding-status">
      <h2 className="bd-title">{name}</h2>
      <p className="bd-note">First coin {kasText(BigInt(run.receipt.amount))} KAS</p>
      {run.receipt.debitSompi != null && <dl className="bd-totals">
        <div><dt>Network fee</dt><dd>{kasText(run.receipt.feeSompi)} KAS</dd></div>
        <div><dt>Platform charge</dt><dd>{kasText(run.receipt.platformSompi)} KAS</dd></div>
        <div><dt>Change to your wallet</dt><dd>{kasText(run.receipt.changeSompi)} KAS</dd></div>
        <div><dt>Total from your wallet</dt><dd>{kasText(run.receipt.debitSompi)} KAS</dd></div>
      </dl>}
      <p role={run.stage === 'uncertain' || run.error ? 'alert' : 'status'} className={run.stage === 'uncertain' || run.error ? 'bd-err' : 'bd-note'}>{run.error || run.msg}</p>
      <CopyValue value={run.receipt.txid} href={explorerTxUrl(run.receipt.txid, run.receipt.network ?? wallet.appNetwork)} />
      {run.saved ? <>
        <Link className="bd-btn bd-btn-main" data-testid="deploy-open-studio" to={run.saved.path}>Resume in Studio</Link>
        {save.msg && <p role="status">{save.msg}</p>}
        {readHandoff()?.genesis_tx_id === run.receipt.txid && save.state !== 'done' &&
          <button type="button" className="bd-btn bd-btn-alt" disabled={save.state==='busy'} onClick={() => keepOnServer(readHandoff())}>Save to my wallet</button>}
        {rec.msg && <p role="status">{rec.msg}</p>}
      </> : <button type="button" className="bd-btn bd-btn-main" data-testid="build-fund-send" onClick={confirm} disabled={run.stage === 'confirming'}>Check confirmation</button>}
    </section>;
  }

  if (resumeOnly) return <p role="alert">No matching receipt for this account and script. Check your wallet history and My covenants.</p>;

  const saved = run.stage === 'idle' ? readHandoff() : null;
  const already = saved && (saved.covenant_id || saved.genesis_tx_id || saved.coin?.tx_id) && String(saved.redeem_hex || '') === String(result.script_hex || '').toLowerCase() ? saved : null;
  if (already) {
    // Older session handoffs were saved at broadcast time, before confirmation.
    const txid = already.coin?.tx_id || already.genesis_tx_id;
    const id = already.covenant_id || txid;
    return <section className="bd-card" data-testid="build-custom-fund" aria-label="Previous covenant">
      <h2 className="bd-title">{name}</h2>
      <p className="bd-note">This tab has a previous covenant record. Check its current status before continuing.</p>
      {/^[a-f0-9]{64}$/.test(txid) && <CopyValue value={txid} href={explorerTxUrl(txid, already.network ?? wallet.appNetwork)} />}
      <div className="bd-actions">
        {/^[a-f0-9]{64}$/.test(id) && <Link className="bd-btn bd-btn-main" to={studioPathOf({ covenant_id:id })} data-testid="deploy-open-studio">Open Studio</Link>}
        <Link className="bd-btn bd-btn-alt" to="/studio/my-covenants" data-testid="deploy-later">My covenants</Link>
      </div>
    </section>;
  }
  const plan = run.plan;
  const picks = ['0.2', '1', '5'];
  const locked = busy;
  const setAmt = (v) => { setAmount(v); if (plan) say('idle', { plan: null }); };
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
            <input id="bld-amount" data-testid="build-fund-amount" aria-label="Amount to lock in KAS" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmt(e.target.value)} disabled={locked} />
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
          <div><dt>Network</dt><dd>Kaspa mainnet</dd></div>
          <div><dt>Funding account</dt><dd><CopyValue value={address} /></dd></div>
          {plan.coins.map((coin, i) => <div key={coin.txid + ':' + coin.index}>
            <dt>Input {i + 1}</dt>
            <dd>{kasText(coin.amount)} KAS <CopyValue value={coin.txid + ':' + coin.index} /></dd>
          </div>)}
          <div><dt>Coin</dt><dd>{kasText(plan.amountSompi)} KAS</dd></div>
          <div><dt>Estimated storage mass</dt><dd>{run.storageMass.toLocaleString('en-US')}</dd></div>
          <div><dt>Network fee</dt><dd>{kasText(plan.feeSompi)} KAS</dd></div>
          <div><dt>Platform charge</dt><dd>{kasText(plan.platformSompi)} KAS</dd></div>
          <div><dt>Change to your wallet</dt><dd>{kasText(plan.changeSompi)} KAS</dd></div>
          <div><dt>Output type</dt><dd>{plan.bound?'Covenant-bound P2SH':'Plain P2SH'}</dd></div>
          {plan.bound && <div><dt>Planned covenant ID</dt><dd><CopyValue value={plan.covenantId} /></dd></div>}
          <div><dt>Script hash</dt><dd><CopyValue value={plan.scriptHash} /></dd></div>
          <div><dt>Contract address</dt><dd><CopyValue value={plan.p2shAddress} /></dd></div>
          <div className="bd-total"><dt>Total from your wallet</dt><dd>{kasText(plan.debitSompi)} KAS</dd></div>
        </dl>
      ) : null}

      <div className="bd-actions">
        {!address ? <button type="button" className="bd-btn bd-btn-main" onClick={openWallet}>Connect Covex Wallet</button> : null}
        {address && (!plan || run.stage === 'error') && run.stage !== 'review' ? <button type="button" className="bd-btn bd-btn-main" onClick={review} disabled={busy} data-testid="build-fund-check">{run.stage === 'building' ? 'Reading your coins' : 'Review'}</button> : null}
        {address && plan && (run.stage === 'review' || ['signing', 'checking'].includes(run.stage)) ? <button type="button" className="bd-btn bd-btn-main" onClick={signAndSend} disabled={busy} data-testid="build-fund-sign">{run.stage === 'signing' ? 'Waiting for your wallet' : run.stage === 'checking' ? 'Checking' : 'Sign and create on Kaspa'}</button> : null}
        {busy && run.stage !== 'sending' ? <button type="button" className="bd-btn bd-btn-alt" onClick={() => task.current?.abort(new Error('Cancelled. Nothing was submitted.'))}>Cancel</button> : null}
        {plan && !busy ? <button type="button" className="bd-btn bd-btn-alt" onClick={() => say('idle', { plan: null })}>Change amount</button> : null}
      </div>
      {plan && <details className="bd-help">
        <summary>Spending conditions and recovery</summary>
        {view?.lines?.length ? view.lines.map((line,i) => <p key={i}>{line}</p>) :
          <p>Check all conditions in the script. Covex cannot determine every spending path.</p>}
        <p>Check signatures, deadlines and any required external evidence. Missing proofs can leave the funds locked.</p>
        <CopyValue value={plan.redeemHex} />
      </details>}
      {plan && <p className="bd-help">Keep a copy of the exact source, arguments and spending instructions. Anyone spending this coin still needs every proof required by its script.</p>}
      {run.msg ? <p className="bd-help" role="status" aria-live="polite">{run.msg}</p> : null}
      {run.error ? <p className="bd-err" role="alert">{run.error}</p> : null}
    </div>
  );
}
