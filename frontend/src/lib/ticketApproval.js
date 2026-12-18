import { checkRafflePlan, exactSompi } from './raffleFunding.js';
import { outputScriptForAddress } from './redeemer/spendSighash.js';
import { isCovenantWallet } from './covenantWalletOnly.js';
import { boundedApproval } from './signingRequest.js';
import { walletTxJson } from './poolBuy.js';
import { hostedWalletUsesFullTab } from '../wallet/hosted/hostedProvider.js';

// This summary covers the two ticket purchase planners only. Other covenant
// shapes need their own review. The signing wallet independently verifies inputs.
export function ticketSummary(plan, payer, price) {
  const {inputs,outputs,fee,buyerIndexes,nextAddress}=plan;
  const changed=()=>{throw new Error('The ticket transaction changed. Refresh the draw and review it again.');};
  if (!payer?.startsWith('kaspa:') || !nextAddress?.startsWith('kaspa:') ||
      inputs.length < 2 || outputs.length < 1 || outputs.length > 2 ||
      buyerIndexes.length !== inputs.length-1 || buyerIndexes.some((n,i)=>n!==i+1)) changed();
  const wallet=outputScriptForAddress(payer).scriptHex;
  const lock=outputScriptForAddress(nextAddress).scriptHex;
  const [contract,change]=outputs;
  if (!/^aa20[0-9a-f]{64}87$/.test(lock) || contract.scriptHex!==lock || contract.scriptVersion!==0 ||
      !/^aa20[0-9a-f]{64}87$/.test(inputs[0].prevSpkHex) || inputs[0].prevSpkVersion!==0 ||
      inputs.slice(1).some(i=>i.prevSpkHex!==wallet || i.prevSpkVersion!==0) ||
      (change && (change.scriptHex!==wallet || change.scriptVersion!==0))) changed();
  checkRafflePlan(inputs,outputs,fee);
  const locked=exactSompi(contract.valueSompi);
  const ticket=locked-exactSompi(inputs[0].amountSompi);
  const back=change ? exactSompi(change.valueSompi) : 0n;
  if (ticket!==price || plan.change!==back) changed();
  return {payer,nextAddress,locked,ticket,fee:exactSompi(fee),back,debit:ticket+fee};
}

export function assertTicketWallet(wallet,payer,id) {
  if (wallet.address!==payer || !wallet.canSignCovenant || !isCovenantWallet(id) || id!==wallet.activeWalletId)
    throw new Error('Wallet or account changed. Connect Covex Wallet and review the ticket again.');
  if (wallet.networkMismatch || !['mainnet','mainnet-1'].includes(wallet.appNetwork))
    throw new Error('Switch Covex and your wallet to Kaspa mainnet before buying a ticket.');
}

// The review grant is valid only for this run, transaction and connected session.
// No wallet call is initiated on focus, restoration, expiry or dismissal.
export async function reviewTicket({run,plan,price,readWallet,show,host=globalThis.window}) {
  const {signal,payer,walletId,position,count}=run;
  const summary=ticketSummary(plan,payer,price);
  const wire=walletTxJson(plan);
  const indexes=[...plan.buyerIndexes];
  function check() {
    signal.throwIfAborted();
    const wallet=readWallet();
    assertTicketWallet(wallet,payer,walletId);
    ticketSummary(plan,payer,price);
    if (walletTxJson(plan)!==wire) throw new Error('The ticket inputs changed. Start a new review.');
    return wallet;
  }
  check();
  await boundedApproval(()=>new Promise(resolve=>{
    show({count,position,summary,phase:'review',requestSignature:resolve});
  }),120000,'Ticket review expired. Check the latest fee and try again.',signal);
  const wallet=check();
  const hosted=walletId==='CovexWeb';
  // A full mobile tab can suspend this page before a ready request exists.
  // Leave tab recovery and request-specific handoff to the hosted provider.
  if (hosted && !hostedWalletUsesFullTab(host) && !wallet.prepareWalletWindow())
    throw new Error('Allow the wallet window, then review the ticket again.');
  show({count,position,phase:'signing',hosted});
  try {
    const signed=await boundedApproval(()=>wallet.signTransactionInputs(wire,indexes,null,signal),
      181000,'Ticket signature expired. Nothing was submitted.',signal);
    check();
    return signed;
  } catch (error) {
    if (error?.name==='TimeoutError') run.abort(error);
    throw error;
  }
}
