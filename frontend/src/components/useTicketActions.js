import { useState } from 'react';
import { transactionIdFor } from '../wallet/core/broadcast.js';
import { readTx } from '../lib/platform/api.js';
import { boundedApproval } from '../lib/signingRequest.js';
import { isNowDaaUsable } from '../lib/composer/nowDaa.js';
import { holdingKas } from '../lib/explorerResponse.js';
import { boardCoin, drawFeeRequest, rememberSettlement } from '../lib/ticketBoard.js';
import { drawReveals, freshDrawSecret, recoveryRecord, readDrawRecords, rememberBoard } from '../lib/ticketRecovery.js';
import { useTicketApproval } from './useTicketApproval.js';

export function useTicketActions({
  rules, wallet, parsed, coin, pageId, visitor, creatorAddr,
  tipReading, tipNow, setKitText, setStatus, offerBoard, canRestart, receipt, setReceipt,
}) {
  const {
    family, codec, payerFor, xonlyOf, waitForWalletUtxos, fetchAddressUtxos,
    blake2b256, termsFrom, emptyBoard, drawIndex, filledCount, nextRoundKit,
    planSeedSend, planTicket10Buy, planTicket10Draw, planTicket10Refund,
    signaturesFromWallet, walletTxJson, restTransaction, broadcastTransaction,
    TICKETS, TICKET_SOMPI, SEED_SOMPI, publicKit, kitAddress,
  }=rules;
  const [secret,setSecret]=useState('');
  const [ticketSecret,setTicketSecret]=useState('');
  const [busy,setBusy]=useState(false);
  const [checking,setChecking]=useState(false);
  const [spinning,setSpinning]=useState(false);
  const [posting,setPosting]=useState(false);
  const approval=useTicketApproval(wallet);
  const filled=parsed ? filledCount(parsed.board) : 0;
  const settlement=receipt && ['draw','refund'].includes(receipt.kind);
  const locked=receipt?.unknown || (settlement && !receipt.confirmed);
  const address=wallet?.address;
  const checkCoins=(run,owner)=>boundedApproval(()=>fetchAddressUtxos(owner,'mainnet',run.signal),
    15000,'Coin lookup timed out. Check your connection and retry.',run.signal);

  function publishBoard(next) {
    if (!next.kit) return;
    const text=JSON.stringify(next.kit,null,2);
    setKitText(text);
    rememberBoard({family,page:pageId,text,codec});
    offerBoard(next.kit,kitAddress(next.kit),next.id,next.payer,next.kind);
  }
  async function checkReceipt() {
    if (busy || checking || !receipt) return;
    setChecking(true);
    try {
      const row=await boundedApproval(()=>readTx(receipt.id),13000,'Confirmation check timed out.');
      if (!row.accepted || row.txid !== receipt.id) {
        setStatus('No confirmation yet. Check again later. Do not send it again.');
        return;
      }
      if (receipt.previous && !row.inputs.some(i=>i.txid===receipt.previous.txid && i.index===receipt.previous.index))
        throw new Error();
      if (receipt.restored) {
        const previous=await boundedApproval(()=>readTx(receipt.previous.txid),13000,'Coin check timed out.');
        const output=previous.outputs?.[receipt.previous.index];
        if (!previous.accepted || previous.txid!==receipt.previous.txid || !output ||
            output.script.replace(/^0000/,'')!==parsed.scriptHex || BigInt(output.amount)!==parsed.value) throw new Error();
      }
      const next={ ...receipt, confirmed:true, unknown:false };
      if (receipt.unknown) publishBoard(next);
      setReceipt(next);
      setStatus('The Kaspa index confirms this transaction.');
    } catch { setStatus('Could not confirm this transaction. Check again later. Do not send it again.'); }
    finally { setChecking(false); }
  }
  async function act(kind,count=0) {
    const nextRound=kind==='next';
    const seed=kind==='seed' || nextRound;
    const draw=kind==='draw';
    if (busy || checking || locked || (nextRound && !canRestart)) return;
    if (seed && (!tipNow || !isNowDaaUsable(tipReading))) return setStatus('Wait for the live DAA tip before starting a draw.');
    if (seed && !nextRound && visitor) return;
    if (!seed && (!parsed || !coin)) return setStatus('Refresh the board and check its coin first.');
    if (draw && filled!==TICKETS) return setStatus('Every seat must be filled before drawing.');
    if (kind==='refund' && (!isNowDaaUsable(tipReading) || BigInt(tipNow) < parsed.terms.refundAfter))
      return setStatus('Wait for the live refund DAA score.');
    const run=approval.start(count);
    if (!run) return;
    setBusy(true);
    let completed=0, currentReceipt;
    try {
      setStatus('Checking your account and the available coins.');
      const payer=address || await boundedApproval(()=>payerFor(wallet.connect),
        155000,'Wallet connection timed out. Reconnect and retry.',run.signal);
      run.payer=payer;
      run.walletId=address ? wallet.activeWalletId : null;
      run.signal.throwIfAborted();
      if (nextRound && visitor && creatorAddr && creatorAddr!==payer)
        throw new Error('The creator wallet must start the next round on this page.');
      let board=parsed?.board;
      let previous=seed ? null : coin;
      for (let i=0; i<(count||1); i++) {
        run.submitting=false;
        setPosting(false);
        run.signal.throwIfAborted();
        run.position=i+1;
        if (count) approval.show({ count, position:run.position, phase:'preparing' });
        const utxos=nextRound
          ? await boundedApproval(()=>waitForWalletUtxos(payer,SEED_SOMPI+50000n,{
            fetchUtxos:()=>{run.signal.throwIfAborted();return checkCoins(run,payer);},
          }),25000,'The returned seed is not available yet. Check your wallet.',run.signal)
          : await checkCoins(run,payer);
        approval.check(run);
        let plan, nextKit, backup, heading, explanation, winner;
        if (seed) {
          const raw=nextRound ? freshDrawSecret() : secret.trim() || freshDrawSecret();
          const creator=xonlyOf(payer);
          if (nextRound && !parsed.terms.creator.every((b,index)=>b===creator[index]))
            throw new Error('Connect the original creator wallet to start this round.');
          nextKit=nextRound ? nextRoundKit(parsed.terms,tipNow,raw)
            : publicKit(termsFrom(creator,creator,blake2b256(raw),BigInt(tipNow)+100000n,SEED_SOMPI),emptyBoard());
          plan=planSeedSend({ utxos,fromAddress:payer,toScriptHex:kitAddress(nextKit).scriptHex });
          backup=recoveryRecord(family,nextKit,0,raw);
          heading=nextRound ? 'Back up the next round' : 'Back up this draw';
          explanation='You will lock 2 KAS as the seed. Drawing requires this creator reveal.';
        } else if (count) {
          const raw=(i===0 && ticketSecret.trim()) || freshDrawSecret();
          plan=planTicket10Buy({ board,terms:parsed.terms,covenant:previous,utxos,buyerAddress:payer,secretHash:blake2b256(raw) });
          nextKit=publicKit(parsed.terms,plan.next);
          backup=recoveryRecord(family,nextKit,filled+i+1,raw);
          heading='Back up seat '+(filled+i+1);
          explanation='The draw needs this ticket reveal. Share it privately with the organizer at draw time only.';
        } else if (draw) {
          const kit=publicKit(parsed.terms,board);
          const records=[...readDrawRecords(family,kit),...approval.records];
          const reveals=drawReveals(family,kit,records,secret.trim());
          winner=drawIndex(board,reveals.creatorSecret,reveals.ticketSecrets);
          plan=planTicket10Draw({ board, terms:parsed.terms, covenant:previous,utxos,payerAddress:payer,...reveals,winner:board.slots[winner].owner });
          heading='Review the draw for seat '+(winner+1);
          explanation='Submitting pays the winning seat and publishes the creator and ticket reveals on Kaspa. The wallet signs the fee inputs only. Check the recipients before approving.';
        } else {
          plan=planTicket10Refund({ board,terms:parsed.terms,covenant:previous,utxos,payerAddress:payer });
          heading='Review ticket refunds';
          explanation='Each sold seat receives the ticket price. The seed returns to its creator. A new round needs a separate approval.';
        }
        await approval.protect(run,backup,heading,explanation+' Network fee '+holdingKas(plan.fee)+' KAS.');
        setStatus('Review the transaction in Covex Wallet.');
        const reply=count ? await approval.review(run,plan,TICKET_SOMPI)
          : await approval.signAction(run,draw ? drawFeeRequest(plan,walletTxJson) : walletTxJson(plan),plan.buyerIndexes);
        approval.check(run);
        const transaction=restTransaction(plan,signaturesFromWallet(reply,plan));
        if (previous) {
          setStatus('Checking the signed board against the current coin.');
          const expected=kitAddress(publicKit(parsed.terms,board));
          const rows=await checkCoins(run,expected.address);
          const actual=boardCoin(rows,expected.scriptHex,expected.value);
          if (!actual || actual.txid!==previous.txid || actual.index!==previous.index)
            throw new Error('The board changed. Nothing sent for this seat. Check the latest board.');
        }
        approval.check(run);
        run.submitting=true;
        setPosting(true);
        if (draw) setSpinning(true);
        approval.show(null);
        setStatus('Submitting the signed transaction. Keep this page open.');
        currentReceipt={kind,kit:nextKit,winner,payer,previous,id:transactionIdFor(transaction)};
        const id=await broadcastTransaction(transaction, { accountAddress: payer });
        if (id!==currentReceipt.id) throw Object.assign(new Error('Unconfirmed transaction ID.'),{outcomeUnknown:true});
        const submitted=currentReceipt;
        rememberSettlement(family,pageId,parsed?.scriptHex,submitted);
        setReceipt(submitted);
        completed++;
        publishBoard(submitted);
        if (seed) setSecret('');
        if (count) {
          board=plan.next;
          previous={txid:id,index:0,amount:previous.amount+TICKET_SOMPI,scriptHex:plan.outputs[0].scriptHex};
          setTicketSecret('');
        }
      }
      if (!approval.finish(run)) return;
      setBusy(false);
      setPosting(false);
      setSpinning(false);
      setStatus(count ? `${completed} ticket${completed===1?'':'s'} submitted. Confirmation pending.`
        : 'Submitted. Check confirmation before continuing.');
    } catch (error) {
      // A reservation may report a different transaction using the same
      // input. Never attribute that ID or its confirmation to our board.
      const unknown=!!error?.outcomeUnknown;
      if (unknown && currentReceipt) {
        rememberSettlement(family,pageId,parsed?.scriptHex,currentReceipt);
        setReceipt({ ...currentReceipt,unknown:true });
      }
      const reason=unknown ? 'Submission uncertain. Check the transaction before continuing. Do not send it again.'
        : run.submitting ? 'Submission was refused. Check the coin and your wallet history before retrying.'
        : error?.message || 'The wallet request stopped.';
      const retry=count && !run.submitting && completed===0 && !unknown && !run.signal.aborted;
      if (!approval.finish(run,retry ? {count,error:reason} : null)) return;
      setBusy(false);
      setPosting(false);
      setSpinning(false);
      setStatus(completed ? `${completed} already submitted. ${reason}` : reason);
    }
  }
  function buyTicket(count=1,{ approved=false }={}) {
    if (!Number.isSafeInteger(count) || count<1 || count>TICKETS-filled)
      return setStatus('Choose a whole number of available seats.');
    if (!address && !approved) return approval.show({count});
    return act('ticket',count);
  }
  function cancel() {
    const sent=approval.cancel();
    if (sent!=null) {
      setBusy(false);
      setPosting(false);
      setSpinning(false);
      setStatus(sent ? sent+' submitted. Remaining actions cancelled.' : 'Request cancelled.');
    }
  }
  return {
    approval, spinning, cancelable:busy && !posting, secret, ticketSecret, setSecret, setTicketSecret, receipt, checkReceipt, cancel,
    busy:busy || checking, blocksSpend:!!(busy || checking || locked || settlement),
    clearReceipt:()=>setReceipt(null), buyTicket, startDraw:()=>act('seed'), startNextRound:()=>act('next'),
    refundDraw:()=>act('refund'), runDraw:()=>act('draw'),
  };
}
