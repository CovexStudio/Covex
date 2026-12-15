// Unsigned version-1 state funding. The covenant id appears after the node
// returns the unspent coin. This panel does not send KAS.

import { useState } from 'react';
import { recordAfterSeenCoin } from '../lib/deployRecord.js';
import { buildStateFunding, stateOutputScriptHex } from '../lib/genesisCovenant.js';
import { fetchAddressUtxos, fetchTransaction } from '../lib/kaspaPublicApi.js';
import { normalizeScriptHex } from '../lib/kaspaScript.js';
import { outputFromTransaction, unspentFundingCoin } from '../lib/readFundingOutpoint.js';

const NOT_SEEN = 'The node did not return that unspent coin. This page does not show a covenant id.';

export function DeployRecordKept({ record }) {
  if (!record || record.submit || record.sendsKas || record.fundable || record.transactionId) return null;
  return (
    <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900" data-testid="deploy-record-kept" data-sends-kas="0" data-covenant-id={record.covenantId || ''}>
      This device keeps the redeem script, the entrypoints, and this covenant id. The node will not return them after pruning. This page does not send KAS.
    </p>
  );
}

export default function StateFundingPanel({
  redeemHex,
  deploy = null,
  onPlan,
  fetchTx = (txid) => fetchTransaction(txid, 'mainnet', undefined, { fallback: false }),
  fetchUtxos = (address) => fetchAddressUtxos(address, 'mainnet', undefined, { fallback: false }),
}) {
  const [txid, setTxid] = useState('');
  const [index, setIndex] = useState('0');
  const [note, setNote] = useState('');
  const [plan, setPlan] = useState(null);
  const [kept, setKept] = useState(null);
  const [keptError, setKeptError] = useState('');
  const [reading, setReading] = useState(false);
  const fits = Boolean(stateOutputScriptHex(redeemHex));
  if (!fits) return null;

  async function readOutpoint(event) {
    event.preventDefault();
    setPlan(null);
    setKept(null);
    setKeptError('');
    if (typeof onPlan === 'function') onPlan(null);
    const id = normalizeScriptHex(txid);
    const at = Number(String(index).trim());
    if (!/^[0-9a-f]{64}$/.test(id) || !Number.isInteger(at) || at < 0) {
      setNote('Enter the funding transaction id and output index. A typed id alone is not a covenant id.');
      return;
    }
    setReading(true);
    try {
      const tx = await fetchTx(id);
      const output = outputFromTransaction(tx, at, id);
      if (!output?.address) {
        setNote(NOT_SEEN);
        return;
      }
      const utxos = await fetchUtxos(output.address);
      const coin = unspentFundingCoin(output, utxos);
      if (!coin) {
        setNote(NOT_SEEN);
        return;
      }
      const next = buildStateFunding({ redeemHex, funding: coin, seenOnNode: true });
      const keptNow = recordAfterSeenCoin({ deploy, funding: coin, covenantId: next.covenantId });
      setPlan(next);
      setKept(keptNow.stored ? keptNow.record : null);
      setKeptError(keptNow.stored ? '' : keptNow.error);
      if (typeof onPlan === 'function') onPlan({ ...coin, covenantId: next.covenantId, seenOnNode: true, submit: false });
      setNote(next.testedSpend
        ? 'The engine accepted a spend of these bytes and a coin came back in that run. That run is not a transaction id. The wallet that holds this coin signs.'
        : 'The engine has not accepted a spend of these exact bytes. The wallet stays closed.');
    } catch (error) {
      setPlan(null);
      setKept(null);
      setKeptError('');
      setNote(error?.message || NOT_SEEN);
    } finally {
      setReading(false);
    }
  }

  return (
    <form className="mt-4 space-y-3" data-testid="state-funding" onSubmit={readOutpoint}>
      <p className="text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900">
        Read the funding outpoint from the node. This page shows the covenant id after that unspent coin comes back. A typed id is not enough. A plain send to the script hash locks KAS and does not create a state coin. The funding outpoint and the covenant binding are one version 1 transaction. The wallet that holds this coin signs it. This page does not send KAS.
      </p>
      <label className="block text-[13px] text-[#f3f5f8] light:text-slate-800">
        Funding transaction id
        <input
          className="mt-1 w-full rounded-lg border border-white/20 bg-transparent px-3 py-2 font-mono text-[13px] text-[#f7f8fa] light:border-slate-300 light:text-slate-900"
          value={txid}
          autoComplete="off"
          spellCheck="false"
          onChange={(event) => { setTxid(event.target.value); setPlan(null); setKept(null); setKeptError(''); }}
          data-testid="state-funding-txid"
        />
      </label>
      <label className="block text-[13px] text-[#f3f5f8] light:text-slate-800">
        Output index
        <input
          className="mt-1 w-32 rounded-lg border border-white/20 bg-transparent px-3 py-2 font-mono text-[13px] text-[#f7f8fa] light:border-slate-300 light:text-slate-900"
          value={index}
          inputMode="numeric"
          onChange={(event) => { setIndex(event.target.value); setPlan(null); setKept(null); setKeptError(''); }}
          data-testid="state-funding-index"
        />
      </label>
      <button
        type="submit"
        className="rounded-full border border-white/30 px-4 py-2 text-[14px] font-semibold text-[#f7f8fa] light:border-slate-400 light:text-slate-900"
        disabled={reading}
        data-testid="state-funding-read"
      >
        {reading ? 'Reading the node' : 'Read this outpoint'}
      </button>
      {note ? <p className="text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900" data-testid="state-funding-note">{note}</p> : null}
      {plan ? (
        <div data-testid="state-funding-plan">
          <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8] light:text-slate-800">Covenant id</p>
          <p className="mt-2 break-all font-mono text-[13px] leading-6 text-[#f7f8fa] light:text-slate-900" data-testid="state-funding-id">{plan.covenantId}</p>
          <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900">
            Version 1. State output {plan.outputValueSompi} sompi. Fee {plan.feeSompi} sompi. The sighash is ready for the wallet that holds this coin.
            {plan.signable ? ' These bytes have an engine spend.' : ' These bytes do not.'}
          </p>
          <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900" data-testid="state-funding-binding">
            Authorizing input {plan.transaction.outputs[0].covenant.authorizingInput}. The binding is on this output.
          </p>
          <p className="mt-2 break-all font-mono text-[12px] leading-5 text-[#c8c8cc] light:text-slate-700" data-testid="state-funding-sighash">{plan.sighashHex}</p>
          <DeployRecordKept record={kept} />
          {keptError ? <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900" data-testid="deploy-record-error">{keptError}</p> : null}
        </div>
      ) : null}
    </form>
  );
}
