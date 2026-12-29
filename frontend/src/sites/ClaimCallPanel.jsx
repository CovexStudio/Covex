// ClaimCallPanel.jsx (owner 2026-11-26). Send one call of a claimed covenant:
// build the exact version 1 transaction here, sign it in the connected wallet, ask the
// server engine with check_only, and send only after the engine accepts and the visitor taps
// Send. The covenant's own script checks every rule; this page never holds a key.
import { walletSignEntries } from '../lib/p2shSignInputs.js';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { buildClaimPath } from '../lib/claim/publishHandoff.js';
import { apiUrl } from '../lib/apiBase';
import { advanceClaimWithRetry, compileSource } from '../lib/claim/claimApi.js';
import { deriveCall, encodedValues, tryEncodedValues } from '../lib/claim/callForm.js';
import { rememberRedeem } from '../lib/claim/liveRedeem.js';
import { buildCallPlan, encodeState, redeemWithState, tightCallFee } from '../lib/claim/claimCall.js';
import { addressOfXonly, fieldLabel, p2shAddressOf, scriptHashOf, typeLabel, xonlyOfAddress } from '../lib/claim/claimModel.js';
import { fetchWalletCoins, pickCoin, plainBroadcastBody, planNeedsSignature, postJson, spendBroadcastBody, spendRequest, verdictOf } from '../lib/gamePlay.js';
import { ChainId } from '../components/ChainId.jsx';

const toSompi = (kas) => {
  const t = String(kas ?? '').trim();
  if (!/^\d+(\.\d{1,8})?$/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  return BigInt(w) * 100000000n + BigInt((f + '00000000').slice(0, 8));
};
const kasText = (sompi) => { const s = BigInt(sompi); const w = s / 100000000n; const f = (s % 100000000n).toString().padStart(8, '0').replace(/0+$/, ''); return f ? `${w}.${f}` : `${w}`; };
const txIdOf = (b) => String(b?.transaction_id || b?.transactionId || b?.tx_id || b?.txid || b?.submitted_tx_id || '');
const openWallet = () => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); };

async function liveCoin(address) {
  const r = await fetch(apiUrl(`/address/${encodeURIComponent(address)}/utxos`), { headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!r.ok) throw new Error('The index did not return this covenant coin. Try again in a moment.');
  const rows = await r.json();
  const row = (Array.isArray(rows) ? rows : []).sort((a, b) => Number(b?.utxoEntry?.amount || 0) - Number(a?.utxoEntry?.amount || 0))[0];
  if (!row) throw new Error('This covenant holds no coin right now, so there is nothing to call.');
  return { tx_id: String(row.outpoint.transactionId).toLowerCase(), index: Number(row.outpoint.index || 0), value_sompi: Number(row.utxoEntry.amount), daa: String(row.utxoEntry.blockDaaScore || '0'), covenant_id: row.utxoEntry.covenantId ? String(row.utxoEntry.covenantId).toLowerCase() : '' };
}

/**
 * a: the action from siteModel; vals: its argument values; claim: the claim record;
 * fields: state fields [{name, type}] with `state` their current values; wallet: useWallet().
 */
export default function ClaimCallPanel({ a, vals, claim, fields, state, coinValue, wallet, onSent, live, constants = {} }) {
  const me = wallet.address || '';
  const meX = xonlyOfAddress(me);
  const liveAddress = live?.address || claim.address;
  const liveHash = live?.hash || claim.script_hash;
  const liveRedeem = live ? live.redeemHex : claim.redeem_hex;
  // The outputs come from the covenant's own rules. Only "Advanced" lets a visitor write them by hand.
  const auto = useMemo(() => deriveCall({ action: a, state, fields, coinValue, vals: tryEncodedValues(a.args, vals), constants, me }), [a, state, fields, coinValue, vals, constants, me]);
  const [manualOuts, setManualOuts] = useState(null);
  const [feeKas, setFeeKas] = useState('');
  const [feeWallet, setFeeWallet] = useState(null);
  const outs = manualOuts || auto.outs;
  const setOuts = (fn) => setManualOuts((cur) => fn(cur || auto.outs));
  const feeFromWallet = feeWallet === null ? auto.feeFromWallet : feeWallet;
  const setFeeFromWallet = (v) => setFeeWallet(v);
  const [lockTime, setLockTime] = useState('');
  const [sequence, setSequence] = useState('');
  const [run, setRun] = useState({ stage: 'idle', msg: '', pending: null, txid: '', next: '' });
  const busy = ['building', 'signing', 'checking', 'sending'].includes(run.stage);
  const signerKeys = a.signerKeys.map((k) => k.xonly).filter(Boolean);
  const needsSig = a.args.some((p) => p.control === 'sig');
  const walletMatches = !needsSig || !signerKeys.length || signerKeys.includes(meX);
  const setOut = (i, patch) => setOuts((o) => o.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const stale = !liveRedeem;
  const fillMine = (i) => setOut(i, { address: me });
  // "Rest of the coin" marks the output: on check it takes exactly what is left after the other
  // outputs and the network fee for this transaction (or all of it when the wallet pays the fee).
  const fillRest = (i) => {
    const fee = feeFromWallet ? 0n : (toSompi(feeKas || '0.02') || 0n);
    const others = outs.reduce((s, o, j) => (j === i ? s : s + (toSompi(o.kas) || 0n)), 0n);
    const rest = BigInt(coinValue || 0) - others - fee;
    setOuts((o) => o.map((x, j) => (j === i ? { ...x, rest: true, kas: rest > 0n ? kasText(rest) : x.kas } : { ...x, rest: false })));
  };

  const check = async () => {
    setRun({ stage: 'building', msg: 'Building the transaction from this covenant\'s code', pending: null, txid: '', next: '' });
    try {
      if (needsSig && !me) throw new Error('Connect Covex Wallet first. This call needs a signature.');
      if (!walletMatches) throw new Error(`This call needs the key ${signerKeys.map((k) => addressOfXonly(k)).join(' or ')}. The connected wallet holds a different key, so the covenant would refuse it.`);
      if (!claim.source || !Array.isArray(claim.constructor_args)) throw new Error('This covenant has no verified source on Covex yet, so its calls cannot be built here.');
      if (!liveRedeem) throw new Error('This covenant has moved on since it was claimed and its newest script is not on file in this browser yet. Open the page from the browser that sent its last call, or look it up under Claim.');
      if (scriptHashOf(liveRedeem) !== liveHash) throw new Error('The script on file does not match this covenant. Nothing was built.');
      if (!manualOuts && auto.manual.length) throw new Error(`The code does not say what ${auto.manual.join(', ')} becomes. Open Advanced and write the outputs.`);
      const comp = await compileSource(claim.source, claim.constructor_args);
      const entry = (comp.entries || []).find((e) => e.name === a.name);
      if (!entry) throw new Error('This entry is not in the compiled script.');
      const coin = await liveCoin(liveAddress);
      const encVals = encodedValues(a.args, vals, fieldLabel);
      const outputs = outs.map((o, i) => {
        const sompi = o.rest ? 1n : toSompi(o.kas);
        if (sompi == null || sompi <= 0n) throw new Error(`Output ${i + 1} needs an amount in KAS.`);
        if (o.keep) {
          const st = encodeState(fields, { ...state, ...(o.values || {}) }, fieldLabel);
          return { keep: true, rest: !!o.rest, sompi, redeemHex: redeemWithState(liveRedeem, comp.span || claim.source_compile?.state_span, st) };
        }
        if (!/^kaspa:[a-z0-9]{40,}$/.test(String(o.address || '').trim())) throw new Error(`Output ${i + 1} needs a kaspa: address.`);
        return { address: o.address.trim(), rest: !!o.rest, sompi };
      });
      const planOf = () => buildCallPlan({ entry, redeemHex: liveRedeem, coin, values: encVals, outputs, covenantId: coin.covenant_id, lockTime: Number(lockTime || auto.lockTime || 0), sequence: Number(sequence || auto.sequence || 0), label: fieldLabel });
      let plan = planOf();
      // The node's relay minimum for this exact transaction (with the wallet coin and its change
      // when the wallet pays), plus a small margin. A typed fee below it is refused here.
      const est = tightCallFee(plan, { walletInputs: feeFromWallet ? 1 : 0, changeOutputs: feeFromWallet ? 1 : 0 });
      const fee = feeKas ? toSompi(feeKas) : est;
      if (fee == null) throw new Error('The network fee must be an amount in KAS.');
      if (feeKas && fee < est) throw new Error(`The network needs about ${kasText(est)} KAS for this call. Raise the fee or leave it empty.`);
      // The fee depends on the shape, not on the amounts, so the rest output is sized after it.
      const ri = outputs.findIndex((o) => o.rest);
      if (ri >= 0) {
        const others = outputs.reduce((s, o, j) => (j === ri ? s : s + o.sompi), 0n);
        const rest = BigInt(coin.value_sompi) - others - (feeFromWallet ? 0n : fee);
        if (rest <= 0n) throw new Error(`Nothing is left for output ${ri + 1} after the other outputs and the network fee of ${kasText(fee)} KAS.`);
        outputs[ri] = { ...outputs[ri], sompi: rest };
        if (manualOuts) setOut(ri, { kas: kasText(rest) });
        plan = planOf();
      }
      const outTotal = outputs.reduce((s, o) => s + o.sompi, 0n);
      let check; let req = null;
      if (feeFromWallet) {
        if (!me || !meX) throw new Error('Connect Covex Wallet to pay the network fee.');
        if (outTotal > BigInt(coin.value_sompi)) throw new Error('The outputs hold more than this covenant coin. Lower them.');
        const coins = await fetchWalletCoins(me, meX);
        // The change of the fee coin is an output too; the network refuses very small outputs
        // (storage mass), so the coin must leave at least 0.05 KAS of change.
        const feeCoin = pickCoin(coins, fee + 5000000n);
        if (!feeCoin) throw new Error(`Your wallet needs one coin of at least ${kasText(fee + 5000000n)} KAS to pay the network fee and keep its change.`);
        const extraBack = BigInt(coin.value_sompi) - outTotal;
        req = spendRequest(plan, { coins: [feeCoin], xonly: meX, coinCovenantId: coin.covenant_id || undefined, coinDaaScore: coin.daa, game: claim.site?.name || 'Claimed covenant', networkFee: Number(fee) });
        if (extraBack < 0n) throw new Error('The outputs hold more than this covenant coin.');
      } else {
        const left = BigInt(coin.value_sompi) - outTotal;
        if (left < 0n) throw new Error('The outputs hold more than this covenant coin. Lower them or pay the fee from your wallet.');
        // What the outputs leave in the coin is the fee; it must cover the node's minimum for this transaction.
        if (left < est) throw new Error(`The outputs leave ${kasText(left)} KAS for the network fee; this call needs about ${kasText(est)} KAS. Lower an output.`);
        if (planNeedsSignature(plan)) req = spendRequest(plan, { coins: [], xonly: meX, coinCovenantId: coin.covenant_id || undefined, coinDaaScore: coin.daa, game: claim.site?.name || 'Claimed covenant' });
      }
      if (req) {
        setRun((r) => ({ ...r, stage: 'signing', msg: 'Confirm in your wallet. It shows every output before it signs.' }));
        const signed = await wallet.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview });
        setRun((r) => ({ ...r, stage: 'checking', msg: 'The server engine is replaying the signed transaction' }));
        check = spendBroadcastBody(plan, signed, { txJsonString: req.txJsonString, xonly: meX, address: me, checkOnly: true });
      } else {
        setRun((r) => ({ ...r, stage: 'checking', msg: 'The server engine is replaying the transaction' }));
        check = plainBroadcastBody(plan, { checkOnly: true });
      }
      const accountAddress = req ? me : undefined;
      const reply = await postJson('/covenant/broadcast', check, undefined, { accountAddress });
      const v = verdictOf(reply);
      if (!v.accepted) {
        const rules = /VerifyError|script|EvalFalse|verify/i.test(v.reason) ? ' The covenant\'s own rules said no to this call with these values and outputs, so check them against what it needs.' : '';
        setRun({ stage: 'refused', msg: `The engine refused it, so nothing was sent.${rules} Engine answer: ${v.reason}`, pending: null, txid: '', next: '' });
        return;
      }
      const keep = plan.outputs.find((o) => o.covenant && o.redeem_hex);
      const paid = feeFromWallet ? fee : BigInt(coin.value_sompi) - outTotal;
      setRun({ stage: 'ready', msg: `The engine accepted it. Network fee ${kasText(paid)} KAS${feeFromWallet ? ', from your wallet' : ''}. Nothing is sent until you tap Send.`, pending: { body: { ...check, check_only: undefined }, accountAddress }, txid: '', next: keep ? p2shAddressOf(scriptHashOf(keep.redeem_hex)) : '', nextRedeem: keep ? keep.redeem_hex : '' });
    } catch (e) {
      setRun({ stage: 'error', msg: String(e?.message || e), pending: null, txid: '', next: '' });
    }
  };

  const send = async () => {
    if (!run.pending) return;
    const next = run.next;
    const nextRedeem = run.nextRedeem;
    setRun((r) => ({ ...r, stage: 'sending', msg: 'Sending to the Kaspa network' }));
    try {
      const reply = await postJson('/covenant/broadcast', run.pending.body, undefined, { accountAddress: run.pending.accountAddress });
      if (!reply.ok || reply.body?.submitted === false || reply.body?.error) throw new Error(reply.body?.reason || reply.body?.error || 'The node did not take it.');
      const id = txIdOf(reply.body);
      setRun({ stage: 'sent', msg: 'Sent. The page updates when the network confirms it.', pending: null, txid: id, next });
      // The coin now sits under a new script. Keep that script for the next call and tell Covex where the covenant went.
      if (nextRedeem) {
        rememberRedeem(nextRedeem);
        if (claim.covenant_id) advanceClaimWithRetry(claim.covenant_id, { address: next, scriptHex: nextRedeem }).finally(() => onSent?.(id));
        else onSent?.(id);
      } else onSent?.(id);
    } catch (e) {
      setRun({ stage: 'error', msg: `Not sent. ${String(e?.message || e)}`, pending: null, txid: '', next: '' });
    }
  };

  return (
    <div className="cx-call" aria-label={`Send ${a.label}`}>
      <p className="cs-label">What this call does</p>
      {manualOuts ? (
        <>
          <p className="cs-fine">Advanced. You write the outputs. The covenant decides whether they are allowed; the engine shows its answer before anything is sent.</p>
          {outs.map((o, i) => (
            <div key={i} className="cx-out">
              <div className="cl-row">
                <select className="cl-input cx-out-kind" aria-label={`Output ${i + 1} kind`} value={o.keep ? 'keep' : 'pay'} onChange={(e) => setOut(i, { keep: e.target.value === 'keep' })}>
                  <option value="pay">Pay to an address</option>
                  {fields.length ? <option value="keep">Keep in this covenant</option> : null}
                </select>
                <input className="cl-input cs-mono cx-out-kas" inputMode="decimal" aria-label={`Output ${i + 1} amount in KAS`} placeholder="KAS" value={o.kas} onChange={(e) => setOut(i, { kas: e.target.value, rest: false })} />
                <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => fillRest(i)}>Rest of the coin</button>
                {outs.length > 1 ? <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" aria-label={`Remove output ${i + 1}`} onClick={() => setOuts((x) => x.filter((_, j) => j !== i))}>Remove</button> : null}
              </div>
              {o.keep ? (
                <div className="cx-keep">
                  <p className="cs-fine">The coin stays locked by this covenant with these values. Change only what this call changes.</p>
                  {fields.map((f) => (
                    <label key={f.name} className="cl-field">
                      <span className="cl-field-label">{fieldLabel(f.name)} <span className="cl-type">{typeLabel(f.type)}</span></span>
                      {f.type === 'bool' ? (
                        <select className="cl-input" value={String((o.values || {})[f.name] ?? state[f.name] ?? '')} onChange={(e) => setOut(i, { values: { ...(o.values || {}), [f.name]: e.target.value } })}><option value="">Choose</option><option value="true">Yes</option><option value="false">No</option></select>
                      ) : (
                        <input className="cl-input cs-mono" value={(o.values || {})[f.name] ?? state[f.name] ?? ''} onChange={(e) => setOut(i, { values: { ...(o.values || {}), [f.name]: e.target.value } })} autoComplete="off" spellCheck={false} />
                      )}
                    </label>
                  ))}
                </div>
              ) : (
                <div className="cl-row">
                  <input className="cl-input cs-mono" style={{ flex: '1 1 220px' }} aria-label={`Output ${i + 1} address`} placeholder="kaspa:..." value={o.address} onChange={(e) => setOut(i, { address: e.target.value })} autoComplete="off" spellCheck={false} />
                  {me ? <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => fillMine(i)}>My wallet</button> : null}
                </div>
              )}
            </div>
          ))}
          <div className="cl-row">
            <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setOuts((x) => [...x, { keep: false, address: '', kas: '' }])}>Add an output</button>
            <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setManualOuts(null)}>Back to automatic</button>
          </div>
        </>
      ) : (
        <>
          <ul className="cl-list" aria-label="Outputs, worked out from the code">{auto.explain.map((l) => <li key={l}>{l}</li>)}</ul>
          {auto.manual.length ? <p className="cs-error" role="status">The code does not say what {auto.manual.join(', ')} becomes. Use Advanced to write the outputs.</p> : null}
          <div className="cl-row"><button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setManualOuts(auto.outs.map((o) => ({ ...o })))}>Advanced: set outputs by hand</button></div>
        </>
      )}
      <details className="cx-more">
        <summary>Network fee and timing</summary>
        <label className="cl-check"><input type="checkbox" checked={feeFromWallet} onChange={(e) => setFeeFromWallet(e.target.checked)} /> Pay the network fee from my wallet (adds one of my coins and its change)</label>
        <label className="cl-field"><span className="cl-field-label">Network fee in KAS</span><input className="cl-input cs-mono" inputMode="decimal" placeholder="Estimated when you check" value={feeKas} onChange={(e) => setFeeKas(e.target.value)} /></label>
        <label className="cl-field"><span className="cl-field-label">Lock time, a DAA score (only when the rules check time)</span><input className="cl-input cs-mono" inputMode="numeric" placeholder="0" value={lockTime} onChange={(e) => setLockTime(e.target.value)} /></label>
        <label className="cl-field"><span className="cl-field-label">Input age in DAA (only when the rules check coin age)</span><input className="cl-input cs-mono" inputMode="numeric" placeholder="0" value={sequence} onChange={(e) => setSequence(e.target.value)} /></label>
      </details>
      {stale ? <p className="cs-error" role="status">This covenant has moved on since it was claimed. Its newest script is not on file in this browser, so calls are paused here.</p> : null}
      {needsSig && !me ? <p className="cs-fine">This call is signed by the key holder. <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={openWallet}>Connect Covex Wallet</button></p> : null}
      {!walletMatches && me ? <p className="cs-error" role="status">The connected wallet does not hold the key this call needs.</p> : null}
      <div className="cl-row">
        <button type="button" className="cs-btn cs-btn-solid cs-btn-sm" data-testid="call-check" aria-label={needsSig ? 'Sign and check this call' : 'Check this call with the engine'} onClick={check} disabled={busy || stale}>{needsSig ? 'Sign and check' : 'Check with the engine'}</button>
        {run.stage === 'ready' ? <button type="button" className="cs-btn cs-btn-solid cs-btn-sm" data-testid="call-send" aria-label="Broadcast this call" onClick={send}>Send</button> : null}
      </div>
      {run.stage !== 'idle' ? (
        <div className={`cx-run cx-run-${run.stage}`} role={run.stage === 'error' || run.stage === 'refused' ? 'alert' : 'status'} aria-live="polite">
          <p>{busy ? <span className="cl-spin" aria-hidden="true" /> : null}{run.msg}</p>
          {run.txid ? <p className="cs-fine">Transaction <ChainId value={run.txid} kind="txid" /></p> : null}
          {run.stage === 'sent' && run.next ? <p className="cs-fine">The covenant now lives at a new address with its new values. <Link to={buildClaimPath(run.next)} style={{ color: 'var(--cs-accent)' }}>Look it up</Link></p> : null}
        </div>
      ) : null}
    </div>
  );
}
