// v8 third party publish: any creator publishes their own event of a kind. They pick
// the event fee once (1% to 2%); a 0.2 KAS listing coin goes on Kaspa (it stays locked as the
// event's on-chain open/closed marker) and the creator gets their own fee vault covenant.
import { useEffect, useState } from 'react';
import { useWallet } from './WalletContext';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import { fetchWalletCoins, pickCoin, postJson, genesisBroadcastBody, genesisCovenantId } from '../lib/gamePlay.js';
import { kasText, shortId } from '../lib/covenantGames.js';
import { recordGenesisDeploy, recordMessage } from '../lib/genesisDeployRecord.js';

const NEED = 42000000; // listing coin 0.2 KAS + network fee + change floor

// source gate: the creator sends the SilverScript source of their listing coin. It is compiled
// here first (pinned silverc via /api/compile) and must give the exact lock of the coin about to be
// signed; the server compiles it again and lists the event only when it gives the coin's lock on Kaspa.
const bytesArg = (hex) => ({ kind: 'bytes', value: (String(hex).match(/../g) || []).map((x) => parseInt(x, 16)) });
export async function precheckSource(source, plan, xonly) {
  const lock = String(plan.outputs?.[0]?.script_public_key_hex || '').toLowerCase();
  const r = await postJson('/compile', { language: 'silverscript', source, constructor_args: [bytesArg(xonly), bytesArg(plan.listing_id_hex), { kind: 'int', value: Number(plan.fee_bps) }, { kind: 'int', value: 0 }] });
  if (!r.ok || !r.body?.success) throw new Error(`Your source does not compile on the pinned silverc: ${String(r.body?.compiler_message || r.body?.error || 'compile error').slice(0, 200)}. Nothing was signed.`);
  const got = String(r.body.p2sh_script_hex || '').toLowerCase();
  if (!got || got !== lock) throw new Error(`Your source compiles to lock ${got.slice(0, 16)}… but the listing coin is locked to ${lock.slice(0, 16)}…. Nothing was signed.`);
  return { lock: got, compiler: r.body.compiler_sha256, redeem: String(r.body.script_hex || '').toLowerCase() };
}

/** The unsigned listing genesis from the publish plan, checked here before the wallet signs. */
export function publishRequest(plan, coin, xonly) {
  const out0 = plan.outputs?.[0];
  if (!out0?.covenant || out0.covenant.authorizing_input !== 0) throw new Error('The listing output is not a covenant genesis.');
  const id = genesisCovenantId(coin.txid, coin.index, [[0, out0.value_sompi, out0.script_public_key_hex]]);
  if (id !== String(plan.listing_cid_hex).toLowerCase() || id !== String(out0.covenant.covenant_id).toLowerCase()) throw new Error('The listing covenant id does not match. Nothing was signed.');
  const own = `20${xonly}ac`;
  if (plan.outputs.slice(1).some((o) => o.script_public_key_hex !== own)) throw new Error('The change does not return to your wallet. Nothing was signed.');
  const tx = {
    version: 1,
    inputs: [{ transactionId: coin.txid, index: coin.index, sequence: '0', sigOpCount: 0, computeBudget: Number(plan.inputs[0].compute_budget || 11), signatureScript: '', utxo: { address: coin.address, amount: coin.amount.toString(), scriptPublicKey: `0000${own}`, blockDaaScore: coin.daa, isCoinbase: false, covenantId: null } }],
    outputs: plan.outputs.map((o) => ({ value: String(o.value_sompi), scriptPublicKey: `0000${o.script_public_key_hex}`, ...(o.covenant ? { covenant: { authorizingInput: o.covenant.authorizing_input, covenantId: o.covenant.covenant_id } } : {}) })),
    subnetworkId: '0000000000000000000000000000000000000000', lockTime: '0', gas: '0', payload: '',
  };
  return { txJsonString: JSON.stringify(tx), options: { signInputs: [{ index: 0, sighashType: 1 }], covexReview: { entry: 'publish_event', game: String(plan.kind), covenantId: id, feeBps: Number(plan.fee_bps) } } };
}

export default function PublishEvent({ kind, title }) {
  const { address, signTransactionInputs } = useWallet();
  const [fee, setFee] = useState('2');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [done, setDone] = useState(null);
  const [recording, setRecording] = useState(false);
  const [src, setSrc] = useState('');
  const [srcInfo, setSrcInfo] = useState(null);
  useEffect(() => {
    let live = true;
    fetch('/covenant-spec/_listing.json').then((r) => (r.ok ? r.json() : null)).then((j) => {
      const v = j?.versions?.[0];
      if (!live || !v?.source_url) return;
      setSrcInfo({ sha: v.source_sha256, url: v.source_url, verified: v.verified });
      return fetch(v.source_url).then((r) => (r.ok ? r.text() : '')).then((t) => { if (live && t) setSrc((cur) => cur || t); });
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  const bps = Math.round(Number(fee) * 100);
  const ok = Number.isInteger(bps) && bps >= 100 && bps <= 200;
  const publish = async () => {
    setMsg(''); setBusy(true);
    try {
      if (!address) throw new Error('Connect Covex Wallet first.');
      const xonly = schnorrXonlyHexFromAddress(address).toLowerCase();
      const coins = await fetchWalletCoins(address, xonly);
      const coin = pickCoin(coins, NEED);
      if (!coin) throw new Error(`Your wallet needs one coin of at least ${kasText(NEED)}.`);
      const r = await postJson('/events/publish/prepare', { kind, owner_pk_hex: xonly, fee_bps: bps, title: name || undefined, funding: { outpoint_hex: coin.txid, outpoint_index: coin.index, input_amount: Number(coin.amount) } });
      if (!r.ok || !r.body?.success) throw new Error(r.body?.error || 'The server did not build the event.');
      const plan = r.body;
      const req = publishRequest(plan, coin, xonly);
      if (!src.trim()) throw new Error('Paste the SilverScript source of your listing coin. Nothing was signed.');
      setMsg('Compiling your source on the pinned silverc');
      const pre = await precheckSource(src, plan, xonly);
      setMsg('Source matches the coin. Sign in your wallet');
      const signed = await signTransactionInputs(req.txJsonString, [0], { covexReview: req.options.covexReview });
      const check = genesisBroadcastBody(req.txJsonString, signed, { checkOnly: true, address });
      const c = await postJson('/covenant/broadcast', check, undefined, { accountAddress: address });
      if (!(c.body?.checked === true && c.body?.may_submit === true)) throw new Error(c.body?.error || 'The engine check refused the event.');
      const s = await postJson('/covenant/broadcast', { ...check, check_only: undefined }, undefined, { accountAddress: address });
      const txid = s.body?.transaction_id || s.body?.tx_id || s.body?.txid;
      if (!txid) throw new Error(s.body?.error || 'The network did not accept the event.');
      setMsg('Sent. Registering the event');
      // The deploy record is saved while the event registers. It never blocks or undoes the publish.
      const recording = recordGenesisDeploy({ genesisTxId: txid, outpointIndex: 0, redeemHex: pre.redeem });
      let reg = null;
      for (let i = 0; i < 15; i += 1) {
        reg = await postJson('/events/publish/register', { kind, owner_pk_hex: xonly, fee_bps: bps, listing_id_hex: plan.listing_id_hex, genesis_tx_id: txid, funding_outpoint_hex: coin.txid, funding_outpoint_index: coin.index, title: name || undefined, source: src });
        if (reg.ok && reg.body?.success) break;
        if (/Source not verified|does not compile/.test(String(reg.body?.error || ''))) break;
        await new Promise((z) => setTimeout(z, 3000));
      }
      if (!reg?.ok) throw new Error(reg?.body?.error || 'The event is on chain but not registered yet. Try again in a minute.');
      const rec = await recording;
      setDone({ lid: plan.listing_id_hex, txid, redeem: pre.redeem, record: rec });
      setMsg('');
    } catch (e) {
      setMsg(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };
  const retryRecord = async () => {
    if (!done || recording) return;
    setRecording(true);
    const rec = await recordGenesisDeploy({ genesisTxId: done.txid, outpointIndex: 0, redeemHex: done.redeem });
    setDone((d) => (d ? { ...d, record: rec } : d));
    setRecording(false);
  };
  return (
    <section className="cs-panel" aria-label="Publish your own event" data-publish-event="1">
      <p className="cs-label">Publish your own {title || 'event'}</p>
      <p className="cs-fine">You choose the event fee once, from 1% to 2%. Everything started in your event pays it into your own fee vault, and only you can withdraw: up to 99.9% at any time, or 100% after you close the event on Kaspa. Publishing puts a 0.2 KAS listing coin on chain that stays locked as the event's open or closed marker.</p>
      <label className="cs-field"><span className="cs-field-label">Event fee, % (1 to 2)</span>
        <input className="cs-input cs-mono" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value.replace(/[^0-9.]/g, ''))} />
      </label>
      <label className="cs-field"><span className="cs-field-label">Name (optional)</span>
        <input className="cs-input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="cs-field"><span className="cs-field-label">SilverScript source of your listing coin</span>
        <textarea className="cs-input cs-mono" data-publish-source="1" rows={8} spellCheck={false} value={src} onChange={(e) => setSrc(e.target.value)} style={{ width: '100%', minHeight: '9rem', fontSize: '12px', lineHeight: 1.4, whiteSpace: 'pre', overflowX: 'auto', boxSizing: 'border-box', resize: 'vertical' }} />
      </label>
      <p className="cs-fine">Your event lists only when this source, compiled on the pinned silverc with your key, the listing id and your fee, gives exactly the lock of the coin you put on Kaspa. It is checked before you sign and again on the server, then shown to every player under Details with a Verified source badge.{srcInfo ? <> Prefilled with the published source (sha256 <span className="cs-mono">{String(srcInfo.sha).slice(0, 12)}</span>, <a href={srcInfo.url} target="_blank" rel="noreferrer">view</a>). You can paste your own.</> : null}</p>
      <button type="button" className="cs-btn cs-btn-solid cs-btn-wide" disabled={busy || !ok || !src.trim()} onClick={publish}>{busy ? 'Publishing' : `Publish with a ${ok ? fee : '?'}% fee`}</button>
      {msg ? <p className="cs-fine" role="status">{msg}</p> : null}
      {done ? <p className="cs-fine" role="status">Published. Your event: <a href={`?event=${done.lid}`}>{shortId(done.lid)}</a>. Share that link; everything started there pays your vault. Source verified on chain; players see it under Details.</p> : null}
      {done?.record ? (
        <p className="cs-fine" role="status" data-deploy-record={done.record.ok ? 'saved' : 'pending'}>
          {recordMessage(done.record)}
          {done.record.ok ? null : <> <button type="button" className="cs-btn" disabled={recording} onClick={retryRecord}>{recording ? 'Trying' : 'Try the deploy record again'}</button></>}
        </p>
      ) : null}
    </section>
  );
}
