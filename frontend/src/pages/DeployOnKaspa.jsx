import { useCallback, useEffect, useMemo, useState } from 'react';
import { walletSignEntries } from '../lib/p2shSignInputs.js';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useWallet } from '../components/WalletContext';
import { ChainId } from '../components/ChainId.jsx';
import { apiUrl } from '../lib/apiBase.js';
import { explorerTxUrl, explorerAddressUrl } from '../lib/explorer.js';
import { cleanPlan, chooseFunding, summarize, walletRequest, broadcastBody, kas } from '../lib/platform/txSign.js';
import { compileFacts, rootPlan, kasToSompi, ctorParams } from '../lib/platform/workbench.js';
import { readBuildForDeploy } from '../lib/claim/publishHandoff.js';
import { getClaim } from '../lib/claim/claimApi.js';
import { fetchWalletCoins, verdictOf } from '../lib/gamePlay.js';
import { xonlyOfAddress } from '../lib/claim/claimModel.js';
import { saveMine, studioPathOf, factsBody } from '../lib/platform/myCovenants.js';
import './deployOnKaspa.css';

const openWallet = () => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); };

function argText(a) {
  if (a == null) return '';
  if (typeof a === 'object') {
    const v = a.value ?? a.hex ?? a.data ?? a;
    if (Array.isArray(v) && v.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) return v.map((n) => n.toString(16).padStart(2, '0')).join('');
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  return String(a);
}

function shortText(t, keep = 14) {
  const s = String(t || '');
  return s.length > keep * 2 + 3 ? `${s.slice(0, keep)}…${s.slice(-keep)}` : s;
}

async function postCompile(source, args) {
  const r = await fetch(apiUrl('/compile'), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ source, constructor_args: args }) });
  return r.json().catch(() => ({ success: false, error: `The compiler answered ${r.status}.` }));
}

async function loadFromBuild() {
  const h = readBuildForDeploy();
  if (!h) return { empty: true };
  const contract = h.contract || h.artifact?.contract_name || ctorParams(h.source).contract || 'Covenant';
  const base = { source: h.source, constructor_args: h.constructor_args || [], contract, artifact: h.artifact || null };
  const funded = h.covenant_id || h.coin?.tx_id || h.genesis_tx_id;
  if (funded) {
    return { ...base, done: { covenant_id: h.covenant_id || '', txid: h.coin?.tx_id || h.genesis_tx_id || '', index: h.coin?.index || 0, address: h.address || '', sompi: '', claimed: !!h.claimed } };
  }
  if (h.artifact?.template) return { ...base, problem: 'This source still has open parameters. Set them in Build before it can hold a coin.' };
  if (h.artifact?.script_hex) return { ...base, facts: compileFacts(factsBody(h.artifact)) };
  const body = await postCompile(h.source, h.constructor_args || []);
  try {
    return { ...base, facts: compileFacts(body), artifact: null };
  } catch (e) {
    return { ...base, problem: String(e.message || e).slice(0, 400) };
  }
}

async function loadFromClaim(hash) {
  const b = await getClaim(hash);
  const c = b?.claim;
  if (!c) return { problem: 'No claim has that hash.' };
  const coin = c.latest_coin || null;
  return {
    source: c.source || '',
    constructor_args: c.constructor_args || [],
    contract: c.source_compile?.contract || ctorParams(c.source).contract || 'Covenant',
    artifact: null,
    done: { covenant_id: b.covenant_id || c.covenant_id || '', txid: coin?.tx_id || coin?.txid || '', index: coin?.index || 0, address: c.address || b.address || '', sompi: coin?.value_sompi ? String(coin.value_sompi) : '', claimed: true },
  };
}

function Done({ item, done }) {
  const navigate = useNavigate();
  const to = studioPathOf(done);
  const amount = done.sompi ? kas(BigInt(done.sompi)) : '';
  return (
    <section className="dk-card dk-done" data-testid="deploy-done" aria-labelledby="dk-done-title">
      <h2 id="dk-done-title" className="dk-h2" data-title-plain>{item.contract}</h2>
      <p className="dk-line">{done.claimed ? 'You claimed it. It is saved under My covenants.' : 'The funding transaction is in. It is saved under My covenants.'}</p>
      <dl className="dk-facts">
        {done.address ? <div className="dk-fact"><dt>Address</dt><dd><ChainId value={done.address} kind="address" /> <a className="dk-link" href={explorerAddressUrl(done.address)} target="_blank" rel="noreferrer">Explorer</a></dd></div> : null}
        {done.txid ? <div className="dk-fact"><dt>Transaction</dt><dd><ChainId value={done.txid} /> <a className="dk-link" href={explorerTxUrl(done.txid)} target="_blank" rel="noreferrer">Explorer</a></dd></div> : null}
        <div className="dk-fact"><dt>Coin</dt><dd>{amount ? `${amount} at output ${done.index}` : `Output ${done.index}`}</dd></div>
        {done.covenant_id ? <div className="dk-fact"><dt>Covenant id</dt><dd><ChainId value={done.covenant_id} /></dd></div> : null}
      </dl>
      <div className="dk-choice">
        <button type="button" className="cs-btn cs-btn-solid dk-primary" onClick={() => navigate(to)} data-testid="deploy-open-studio">Build its interface in Studio</button>
        <Link className="cs-btn cs-btn-ghost" to="/studio/my-covenants" data-testid="deploy-later">Later</Link>
      </div>
    </section>
  );
}

export default function DeployOnKaspa() {
  const wallet = useWallet();
  const me = wallet.address || '';
  const meX = xonlyOfAddress(me);
  const [params] = useSearchParams();
  const claimHash = String(params.get('claim') || '').toLowerCase();
  const [item, setItem] = useState(null);
  const [amount, setAmount] = useState('1');
  const [review, setReview] = useState(null);
  const [stage, setStage] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState(null);
  const [balance, setBalance] = useState(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const got = /^[0-9a-f]{64}$/.test(claimHash) ? await loadFromClaim(claimHash) : await loadFromBuild();
        if (!live) return;
        setItem(got);
        if (got.done) {
          setDone(got.done);
          saveMine({ ...got.done, contract: got.contract, source: got.source, constructor_args: got.constructor_args, artifact: got.artifact, owner: me });
        }
      } catch (e) {
        if (live) setItem({ problem: String(e.message || e).slice(0, 400) });
      }
    })();
    return () => { live = false; };
  }, [claimHash]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!me || !meX) { setBalance(null); return; }
    let live = true;
    fetchWalletCoins(me, meX).then((cs) => { if (live) setBalance(cs.reduce((s, c) => s + c.amount, 0n)); }).catch(() => { if (live) setBalance(null); });
    return () => { live = false; };
  }, [me, meX, done]);

  const params0 = useMemo(() => ctorParams(item?.source || '').params, [item]);
  const args = item?.constructor_args || [];

  const amountProblem = useMemo(() => {
    try { const v = kasToSompi(amount); return v < 20_000_000n ? 'The first coin holds at least 0.2 KAS.' : ''; } catch (e) { return String(e.message || e); }
  }, [amount]);

  const prepare = useCallback(async () => {
    setErr('');
    if (!me || !meX) { openWallet(); setErr('Connect your wallet first.'); return; }
    if (wallet.canSignCovenant === false) { setErr(String(wallet.covenantSignReason || 'This wallet cannot sign covenant coins here. Connect one that can.').slice(0, 300)); return; }
    try {
      setStage('preparing');
      const plan = cleanPlan(rootPlan(item.facts, 0, kasToSompi(amount)), meX);
      const coins = await fetchWalletCoins(me, meX);
      const funding = chooseFunding(plan, coins);
      setBalance(coins.reduce((s, c) => s + c.amount, 0n));
      setReview({ plan, funding, summary: summarize(plan, funding, meX) });
    } catch (e) {
      setErr(String(e.message || e).slice(0, 400));
    } finally { setStage(''); }
  }, [me, meX, wallet, item, amount]);

  const sign = useCallback(async () => {
    if (!review) return;
    setErr('');
    try {
      setStage('wallet');
      const req = walletRequest(review.plan, review.funding, meX, { project: item.contract });
      const signed = await wallet.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview });
      setStage('sending');
      const body = broadcastBody(review.plan, req, signed, { walletAddress: me });
      const post = async (b) => { const r = await fetch(apiUrl('/covenant/broadcast'), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(b) }); return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) }; };
      const check = await post({ ...body, check_only: true });
      const v = verdictOf(check);
      if (!v.accepted) throw new Error(v.reason);
      const sent = await post(body);
      const txid = sent.body?.tx_id || sent.body?.transactionId;
      if (!sent.ok || !txid) throw new Error(sent.body?.error || 'The network did not take the transaction.');
      const d = { covenant_id: req.genesisId || '', txid: String(txid).split(':')[0], index: 0, address: item.facts.address, sompi: String(review.plan.outputs[0].value_sompi), claimed: false };
      saveMine({ ...d, contract: item.contract, source: item.source, constructor_args: args, artifact: item.artifact || { language: 'silverscript', contract_name: item.facts.contract, script_hex: item.facts.scriptHex, abi: null, entries: item.facts.entries }, owner: me });
      setReview(null);
      setDone(d);
    } catch (e) {
      setErr(String(e.message || e).slice(0, 400));
    } finally { setStage(''); }
  }, [review, meX, me, wallet, item, args]);

  const busy = stage === 'preparing' ? 'Getting your coins' : stage === 'wallet' ? 'Sign in your wallet' : stage === 'sending' ? 'Sending to Kaspa' : '';

  return (
    <main className="dk-page" data-testid="deploy-on-kaspa">
      <div className="dk-wrap">
        <ol className="dk-steps" aria-label="Steps">
          <li className="is-done"><Link to="/sandbox">Build</Link></li>
          <li className={done ? 'is-done' : 'is-now'} aria-current={done ? undefined : 'step'}>Deploy on Kaspa</li>
          <li className={done ? 'is-now' : ''}>Studio</li>
        </ol>
        <h1 className="dk-h1" data-title-plain>{done ? 'Deployed on Kaspa' : 'Deploy on Kaspa'}</h1>
        <p className="dk-lead">{done ? 'Next, build its interface in Studio, or come back to it later.' : 'Fund the first coin of your compiled covenant. Your wallet signs it. The interface comes after, in Studio.'}</p>

        {!item ? <p className="dk-line" role="status">Loading</p> : null}

        {item?.empty ? (
          <section className="dk-card">
            <p className="dk-line">Nothing compiled in this tab yet.</p>
            <Link className="cs-btn cs-btn-solid dk-primary" to="/sandbox">Open Build</Link>
          </section>
        ) : null}

        {item && !item.empty && item.problem && !done ? (
          <section className="dk-card" role="alert">
            <p className="dk-err">{item.problem}</p>
            <Link className="cs-btn cs-btn-solid dk-primary" to="/sandbox">Back to Build</Link>
          </section>
        ) : null}

        {done ? <Done item={item} done={done} /> : null}

        {item?.facts && !done ? (
          <>
            <section className="dk-card" aria-labelledby="dk-cov">
              <div className="dk-row">
                <h2 id="dk-cov" className="dk-h2" data-title-plain>{item.contract}</h2>
                <Link className="dk-link" to="/sandbox">Change in Build</Link>
              </div>
              <dl className="dk-facts">
                <div className="dk-fact"><dt>Size</dt><dd>{item.facts.size} {item.facts.size === 1 ? 'byte' : 'bytes'}</dd></div>
                <div className="dk-fact"><dt>Address</dt><dd><ChainId value={item.facts.address} kind="address" /></dd></div>
                {params0.length ? params0.map((p, i) => (
                  <div className="dk-fact" key={p.name}><dt>{p.name}</dt><dd className="dk-mono" title={argText(args[i])}>{shortText(argText(args[i])) || 'Not set'}</dd></div>
                )) : <div className="dk-fact"><dt>Values</dt><dd>None</dd></div>}
              </dl>
            </section>

            <section className="dk-card" aria-labelledby="dk-amt">
              <h2 id="dk-amt" className="dk-h2" data-title-plain>First coin</h2>
              <label className="dk-field" htmlFor="dk-amount"><span>Amount in KAS</span>
                <input id="dk-amount" className="dk-input" inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value.trim()); setReview(null); }} aria-invalid={!!amountProblem} aria-describedby="dk-amount-note" />
              </label>
              <p id="dk-amount-note" className={amountProblem ? 'dk-err' : 'dk-note'}>{amountProblem || 'At least 0.2 KAS. It stays in the covenant until its own rules move it.'}</p>
              {me ? (
                <p className="dk-note">Wallet balance {balance == null ? 'loading' : kas(balance)}</p>
              ) : null}

              {review ? (
                <div className="dk-review" data-testid="deploy-review">
                  <dl className="dk-totals">
                    <div><dt>Coin</dt><dd>{kas(BigInt(review.plan.outputs[0].value_sompi))}</dd></div>
                    <div><dt>Network fee</dt><dd>{kas(review.summary.networkFee)}</dd></div>
                    <div className="dk-total"><dt>Total from your wallet</dt><dd>{kas(review.summary.fromWallet)}</dd></div>
                  </dl>
                  <div className="dk-actions">
                    <button type="button" className="cs-btn cs-btn-solid dk-primary" disabled={!!stage} onClick={sign} data-testid="deploy-sign">{busy || 'Sign in your wallet'}</button>
                    <button type="button" className="cs-btn cs-btn-ghost" disabled={!!stage} onClick={() => setReview(null)}>Back</button>
                  </div>
                </div>
              ) : (
                <div className="dk-actions">
                  {me ? (
                    <button type="button" className="cs-btn cs-btn-solid dk-primary" disabled={!!stage || !!amountProblem} onClick={prepare} data-testid="deploy-go">{busy || 'Deploy on Kaspa'}</button>
                  ) : (
                    <button type="button" className="cs-btn cs-btn-solid dk-primary" onClick={openWallet} data-testid="deploy-connect">Connect wallet</button>
                  )}
                </div>
              )}
              {err ? <p className="dk-err" role="alert">{err}</p> : null}
            </section>
          </>
        ) : null}
      </div>
    </main>
  );
}
