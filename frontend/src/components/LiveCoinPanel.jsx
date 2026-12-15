// Read an indexed coin. The form does not sign, fund, or broadcast.

import { useState } from 'react';
import { decodeStatePrefix } from '../lib/decodeStatePrefix.js';
import { handNextOutput } from '../lib/handNextOutput.js';
import { buildNextOutput } from '../lib/nextOutput.js';
import { readIndexedCoin } from '../lib/readLiveCoin.js';

const IDLE = 'Enter the covenant id from the index. This page reads that row, then the transaction output, then the address coins. The coin is live only when the second read names the same output, the same index, and the same amount, and the index revealed the script. An amount above 2^53 stays a decimal string. A deploy-time amount is not the balance. A 35-byte lock does not show the state. When that state is on the page, the next output can be built here. The visitor wallet can take that transaction. This page does not sign and does not send KAS.';

export default function LiveCoinPanel({
  readCoin = readIndexedCoin,
}) {
  const [covenantId, setCovenantId] = useState('');
  const [note, setNote] = useState('');
  const [result, setResult] = useState(null);
  const [reading, setReading] = useState(false);
  const [nextState, setNextState] = useState('');
  const [fee, setFee] = useState('');
  const [plan, setPlan] = useState(null);
  const [handoff, setHandoff] = useState(null);

  async function onRead(event) {
    event.preventDefault();
    setResult(null);
    setReading(true);
    try {
      const next = await readCoin({ covenantId });
      setResult(next);
      setPlan(null);
      setHandoff(null);
      setNote(next?.reason || 'The index did not return that covenant.');
    } catch (error) {
      setResult(null);
      setNote(error?.message || 'The index did not return that covenant.');
    } finally {
      setReading(false);
    }
  }

  const live = result?.live === true && result.transactionId === '' && result.sendsKas === false && result.submit === false && result.broadcast === false;
  const prefix = live ? decodeStatePrefix({ redeemHex: result.revealedScript }) : null;
  return (
    <form className="mt-4 space-y-3" data-testid="live-coin" data-sends-kas="0" data-transaction-id="" onSubmit={onRead}>
      <p className="text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900">{IDLE}</p>
      <label className="block text-[13px] text-[#f3f5f8] light:text-slate-800">
        Covenant id
        <input
          className="mt-1 w-full rounded-lg border border-white/20 bg-transparent px-3 py-2 font-mono text-[13px] text-[#f7f8fa] light:border-slate-300 light:text-slate-900"
          value={covenantId}
          autoComplete="off"
          spellCheck="false"
          onChange={(event) => { setCovenantId(event.target.value); setResult(null); setNote(''); setPlan(null); setHandoff(null); }}
          data-testid="live-coin-covenant"
        />
      </label>
      <button
        type="submit"
        className="rounded-full border border-white/30 px-4 py-2 text-[14px] font-semibold text-[#f7f8fa] light:border-slate-400 light:text-slate-900"
        disabled={reading}
        data-testid="live-coin-read"
      >
        {reading ? 'Reading the coin' : 'Read this coin'}
      </button>
      {note ? (
        <p className="text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-note" data-live={live ? '1' : '0'} data-sends-kas="0" data-transaction-id="">{note}</p>
      ) : null}
      {live ? (
        <div data-testid="live-coin-facts" data-live="1" data-sends-kas="0" data-transaction-id="">
          <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8] light:text-slate-800">Covenant id</p>
          <p className="mt-2 break-all font-mono text-[13px] leading-6 text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-id">{result.covenantId}</p>
          <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-amount">
            Output {result.utxo.txid} index {result.utxo.index}. Amount {result.amountSompi} sompi.
          </p>
          <p className="mt-2 text-[11px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8] light:text-slate-800">Revealed script</p>
          <p className="mt-2 break-all font-mono text-[13px] leading-6 text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-script">{result.revealedScript}</p>
          {prefix ? (
            <div data-testid="live-coin-state" data-decoded={prefix.decoded ? '1' : '0'} data-sends-kas="0" data-transaction-id="">
              <p className="mt-2 text-[11px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8] light:text-slate-800">State prefix</p>
              <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900">{prefix.reason}</p>
              {prefix.decoded ? (
                <p className="mt-2 break-all font-mono text-[13px] leading-6 text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-state-hex">{prefix.stateHex}</p>
              ) : null}
              {prefix.fields.map((field) => (
                <p key={`${field.kind}-${field.name}-${field.text}`} className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-state-field">
                  {field.name ? `${field.name} ` : ''}{field.kind === 'int' ? `Integer ${field.text}` : `${field.text.length / 2} bytes ${field.text}`}
                </p>
              ))}
              {prefix.decoded ? (
                <div className="mt-3 space-y-3" data-testid="live-coin-next" data-sends-kas="0" data-transaction-id="">
                  <p className="text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900">The next state replaces the bytes between 0x6b and 0x6c. The code after 0x6c stays. The covenant id stays. Name the fee in sompi.</p>
                  <label className="block text-[13px] text-[#f3f5f8] light:text-slate-800">
                    Next state
                    <input
                      className="mt-1 w-full rounded-lg border border-white/20 bg-transparent px-3 py-2 font-mono text-[13px] text-[#f7f8fa] light:border-slate-300 light:text-slate-900"
                      value={nextState}
                      autoComplete="off"
                      spellCheck="false"
                      onChange={(event) => { setNextState(event.target.value); setPlan(null); setHandoff(null); }}
                      data-testid="live-coin-next-state"
                    />
                  </label>
                  <label className="block text-[13px] text-[#f3f5f8] light:text-slate-800">
                    Fee in sompi
                    <input
                      className="mt-1 w-full rounded-lg border border-white/20 bg-transparent px-3 py-2 font-mono text-[13px] text-[#f7f8fa] light:border-slate-300 light:text-slate-900"
                      value={fee}
                      autoComplete="off"
                      spellCheck="false"
                      inputMode="decimal"
                      onChange={(event) => { setFee(event.target.value); setPlan(null); setHandoff(null); }}
                      data-testid="live-coin-next-fee"
                    />
                  </label>
                  <button
                    type="button"
                    className="rounded-full border border-white/30 px-4 py-2 text-[14px] font-semibold text-[#f7f8fa] light:border-slate-400 light:text-slate-900"
                    data-testid="live-coin-next-build"
                    onClick={() => {
                      setHandoff(null);
                      setPlan(buildNextOutput({
                        live: true,
                        covenantId: result.covenantId,
                        txid: result.utxo.txid,
                        index: result.utxo.index,
                        amountSompi: result.amountSompi,
                        lockHex: result.utxo.scriptHex,
                        redeemHex: result.revealedScript,
                        nextStateHex: nextState,
                        feeSompi: fee,
                      }));
                    }}
                  >
                    Build the next output
                  </button>
                  {plan?.built ? (
                    <button
                      type="button"
                      className="rounded-full border border-white/30 px-4 py-2 text-[14px] font-semibold text-[#f7f8fa] light:border-slate-400 light:text-slate-900"
                      data-testid="live-coin-hand"
                      onClick={() => setHandoff(handNextOutput(plan))}
                    >
                      Hand this to your wallet
                    </button>
                  ) : null}
                  {handoff ? (
                    <div data-testid="live-coin-handoff" data-handed={handoff.handed ? '1' : '0'} data-signed="0" data-page-signs="0" data-cosigned="0" data-holds-stake="0" data-sends-kas="0" data-transaction-id="">
                      <p className="text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900">{handoff.reason}</p>
                      {handoff.handed ? (
                        <p className="mt-2 break-all font-mono text-[13px] leading-6 text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-hand-sighash">{handoff.sighashHex}</p>
                      ) : null}
                    </div>
                  ) : null}
                  {plan ? (
                    <div data-testid="live-coin-next-output" data-built={plan.built ? '1' : '0'} data-sends-kas="0" data-transaction-id="" data-signable="0">
                      <p className="text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900">{plan.reason}</p>
                      {plan.built ? (
                        <>
                          <p className="mt-2 break-all font-mono text-[13px] leading-6 text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-next-id">{plan.covenantId}</p>
                          <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-next-amounts">Input {plan.inputAmountSompi} sompi. Output {plan.outputAmountSompi} sompi. Fee {plan.feeSompi} sompi.</p>
                          <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-next-budget" data-sigop-count="0">Version 1 input sigop count is 0. Sigop budget is {plan.sigopBudget}.</p>
                          <p className="mt-2 break-all font-mono text-[13px] leading-6 text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-next-sighash">{plan.sighashHex}</p>
                          <p className="mt-2 break-all font-mono text-[13px] leading-6 text-[#f7f8fa] light:text-slate-900" data-testid="live-coin-next-redeem">{plan.redeemHex}</p>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-900">This read is not a spend.</p>
        </div>
      ) : null}
    </form>
  );
}
