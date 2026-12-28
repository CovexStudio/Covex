// The event frame cannot grant a spend. The page and the linked wallet must
// independently approve the same single-use intent before the chat key signs.
import { pendingChain, reservationBlocked } from '../../../wallet/core/pendingChain.js';
import { transactionIdFor } from '../../../wallet/core/broadcast.js';
import { verifyPersonalMessage } from '../../../wallet/core/signMessage.js';
import { bytesToHex } from '../codec.js';
import { kas } from '../txSign.js';
import { randomBytes, xonlyOf } from './crypto.js';
import { getKey, saveKey, forgetKey } from './keys.js';
import { chatCoins, chatQuote, messageTx, sweepTx, chatCapacity } from './tx.js';
import { prepareMessage, readRoom, keyOfPlayer } from './messages.js';
import { cleanText } from './format.js';

// Render old room labels without letting invisible direction controls
// reorder the account, amount or other text in a wallet decision.
export const chatLabel=value=>String(value).replace(/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu,
  character=>'\\u'+character.charCodeAt(0).toString(16).padStart(4,'0'));

const WINDOW_MS = 120000;
const HEX32 = /^[a-f0-9]{64}$/;
const CHANGED = 'The event, balance or wallet changed. Review chat again.';
const expired = () => new Error('Chat approval expired. Review it again.');
const busy = new Set();

export async function withChatLock(event, work) {
  const name = 'covex.chat.' + event;
  const blocked = () => new Error('Finish the current chat action before starting another.');
  if (busy.has(name)) throw blocked();
  busy.add(name);
  try {
    if (!globalThis.navigator?.locks?.request) return await work();
    return await navigator.locks.request(name, {ifAvailable:true}, lock => {
      if (!lock) throw blocked();
      return work();
    });
  } finally { busy.delete(name); }
}

// Index reads must not hold the event lock indefinitely. Race even a
// transport that ignores cancellation, and ignore all late results.
export async function chatLookup(session, read) {
  const controller=new AbortController();
  const signal=session ? AbortSignal.any([controller.signal,session]) : controller.signal;
  const timer=setTimeout(()=>controller.abort(new Error('The receipt check timed out. Try again.')),8000);
  let cancel;
  try {
    signal.throwIfAborted();
    const aborted=new Promise((_,reject)=>{
      cancel=()=>reject(signal.reason);
      signal.addEventListener('abort',cancel,{once:true});
    });
    return await Promise.race([aborted,read(signal)]);
  } finally {
    clearTimeout(timer);
    if(cancel)signal.removeEventListener('abort',cancel);
  }
}

// Never use a receipt as a coin. It only records the exact return seen
// during this visit. Opening Details must not change the durable journal.
const observedReturns=new WeakMap();
export function checkChatInputs(deps, coins) {
  if(!coins.length)return;
  try {
    (deps.journal || pendingChain).assertAvailable(coins.map(c=>({transactionId:c.txid,index:c.index})));
  } catch {
    throw new Error('Review account receipts in Activity and refresh the chat balance before signing.');
  }
}

export async function currentCoins(deps, row) {
  const live = chatCoins(await deps.utxos(row.xonly));
  if (live.some(c => c.daa === '0' || BigInt(c.daa) === 0xffffffffffffffffn)) {
    throw new Error('The chat balance is not confirmed. Wait for a fresh reading.');
  }
  // An accepted output can take time to appear. Never convert a missing
  // pending output to zero, spend a local hint, or append it to the node reply.
  for (const hint of row.coins || []) {
    if (hint.daa === '0' && !live.some(c => c.txid === hint.txid && c.index === hint.index && c.amount === hint.amount)) {
      throw new Error('The last chat transfer is still being checked. Keep this key and check again.');
    }
  }
  if (row.returning) {
    // An empty chat address is insufficient evidence of a lost wallet
    // return. Require the exact output at the linked wallet as well.
    const {txid,amount,inputs}=row.returning;
    const seen=live.some(c=>inputs.some(i=>c.txid===i.txid && c.index===i.index));
    const id=JSON.stringify([row.project,row.player,row.xonly,row.room,row.seat,row.returning]);
    const history=deps.store && (observedReturns.get(deps.store) || new Set());
    if (seen) history?.delete(id);
    const received=!seen && (history?.has(id) || chatCoins(await deps.utxos(row.player)).some(c=>
      c.txid===txid && c.index===0 && c.amount===amount && c.daa!=='0' && BigInt(c.daa)!==0xffffffffffffffffn));
    if (received && history) {
      history.add(id);
      if(history.size>64)history.delete(history.values().next().value);
      observedReturns.set(deps.store,history);
    }
    if (!received) throw new Error('The previous return is still being checked. Keep the key and check the wallet.');
  }
  return live;
}

async function recipientFor(deps, room, target, seat) {
  if (!HEX32.test(target)) throw new Error('Choose a recipient for this direct message.');
  const result = await chatLookup(deps.signal?.(),signal=>deps.api.list(room,0,signal));
  const { roster } = await readRoom(result?.binds || [], { event:deps.projectId, room });
  const to = keyOfPlayer(roster, target, seat);
  if (!to) throw new Error('The recipient has not turned chat on yet.');
  return to;
}

function walletDecision(event, row, kind, info, coinHash, expires) {
  return [
    'Covex chat approval for one Kaspa mainnet transaction',
    kind === 'sweep' ? 'Return chat funds to my wallet' : info.open ? 'Publish a public message' : 'Send a direct message',
    'Network fee ' + kas(info.fee_sompi),
    'Chat balance after this transaction ' + kas(info.remaining_sompi),
    kind === 'sweep' ? 'Send ' + kas(info.amount_sompi) + ' to ' + info.to :
      info.open ? 'Anyone can read the message.' : 'Recipient ' + info.to,
    'Event ' + event, 'Room ' + chatLabel(row.room), 'Seat ' + chatLabel(row.seat),
    'Chat key ' + row.xonly,
    'Review ' + coinHash,
    'Expires ' + new Date(expires).toISOString(),
    'Request ' + bytesToHex(randomBytes(16)),
  ].join('\n');
}

// Keep cancellation connected while the relay waits for its durable input
// reservation. Both transport adapters check this again before dispatch.
// A suspended tab can resume inside the pending queue before timeout
// handlers run. Revalidate synchronously at the last transport boundary.
export function dispatchGuard(check) {
  return () => {
    try { check(); }
    catch (error) { throw Object.assign(new Error(error.message),{beforeDispatch:true}); }
  };
}

export function chatSubmissionSignal(session, remainingMs) {
  if (remainingMs<=0) throw expired();
  const timeout=AbortSignal.timeout(Math.ceil(remainingMs));
  return session ? AbortSignal.any([session,timeout]) : timeout;
}

export async function reviewChat(deps, kind, params, session) {
  const {projectId:event, store, api} = deps;
  const now = deps.now || Date.now;
  const started = now();
  const {room,seat} = params;
  const load = () => getKey(store, event, room, seat);
  const row = await load();
  if (!row) {
    if (kind === 'forget') return true;
    throw new Error('Turn chat on first.');
  }
  const wallet = deps.me();
  const check = () => {
    session?.throwIfAborted();
    if (now() < started || now() - started >= WINDOW_MS) throw expired();
    const active = deps.me();
    if (row.room !== room || row.seat !== seat || event !== row.project ||
        !HEX32.test(row.xonly) || xonlyOf(row.priv) !== row.xonly ||
        !HEX32.test(row.player) || wallet.xonly !== row.player ||
        !wallet.address || active.address !== wallet.address || active.xonly !== wallet.xonly) throw new Error(CHANGED);
  };
  check();
  const coins = await currentCoins(deps,row);
  const recheck = async () => {
    check();
    const current = await load();
    if (!current || current.xonly !== row.xonly || current.player !== row.player ||
        current.priv !== row.priv || current.project !== event || current.room !== room || current.seat !== seat ||
        JSON.stringify(await currentCoins(deps,current)) !== JSON.stringify(coins)) throw new Error(CHANGED);
    checkChatInputs(deps,coins);
    check();
  };
  const common = {room:chatLabel(room),seat:chatLabel(seat),from:deps.addressOf(row.xonly)};
  if (kind === 'forget') {
    if (coins.length || row.coins?.length) throw new Error('Check the chat balance and return any funds before removing the key.');
    check();
    if (await deps.confirm(kind, common) !== true) throw new Error('Declined on the Covex page.');
    await recheck();
    await forgetKey(store,event,room,seat);
    return true;
  }
  if (kind === 'sweep' && !coins.length) return {
    ready:false, linked:true, chat_key:row.xonly, balance_sompi:'0', swept_sompi:'0',
  };
  checkChatInputs(deps,coins);
  const sending = kind === 'send';
  if (sending && row.unindexedBind) throw new Error('This chat binding was not indexed. Return funds through Details.');
  const open = params.open === true;
  const text = sending ? cleanText(params.text) : '';
  const target = String(params.to || '').toLowerCase();
  const recipient = sending && !open ? await recipientFor(deps,room,target,params.to_seat) : '';
  const message = sending ? await prepareMessage({event,room,chatPriv:row.priv,open,to:recipient,text,sentAt:started}) : null;
  const quote = chatQuote(coins,message?.bytes || 0);
  const remaining = quote.remaining + (sending ? quote.amount : 0n);
  const info = Object.freeze({
    ...common, balance_sompi:String(quote.balance), fee_sompi:String(quote.fee),
    remaining_sompi:String(remaining), inputs:quote.use.length,
    ...(sending ? {open,text,to:open ? '' : deps.addressOf(target),recipient} :
      {to:deps.addressOf(row.player),amount_sompi:String(quote.amount)}),
  });
  const intent = JSON.stringify([event,kind,info,quote.use,message ? bytesToHex(message.unsigned) : '']);
  const digest = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(intent))));
  const request = walletDecision(event,row,kind,info,digest,started + WINDOW_MS);
  check();
  if (await deps.confirm(kind,info) !== true) throw new Error('Declined on the Covex page.');
  await recheck();
  const answer = await deps.signText(request);
  const signed = typeof answer === 'string' ? answer : answer?.signatureHex ?? answer?.signature ?? answer?.sig;
  const sig = String(signed ?? '').trim().toLowerCase().replace(/^0x/,'');
  if (!/^[a-f0-9]{128}$/.test(sig) || !verifyPersonalMessage(sig,request,row.player)) {
    throw new Error('The linked wallet did not approve this chat transaction.');
  }
  if (recipient && await recipientFor(deps,room,target,params.to_seat) !== recipient) throw new Error(CHANGED);
  await recheck();
  const tx = sending ? messageTx({coins,chatPriv:row.priv,payloadHex:message.finish()}) :
    sweepTx({coins,chatPriv:row.priv,toXonly:row.player});
  if (tx.fee !== quote.fee || (sending ? tx.change.amount : tx.amount) !== quote.amount) throw new Error(CHANGED);
  check();
  if (!sending) tx.body.source_addresses=quote.use.map(()=>common.from);
  const txid=transactionIdFor({transaction:tx.body.transaction});
  const next = [...quote.rest];
  if (sending) next.push({txid,index:0,amount:String(quote.amount),daa:'0'});
  const returning=sending ? undefined : {
    txid,amount:String(quote.amount),inputs:quote.use.map(({txid,index})=>({txid,index})),
  };
  // Replace any confirmed predecessor before the first possible dispatch.
  // An unknown result never restores inputs that might already be spent.
  const journal={...row,coins:next,coinsAt:now(),returning};
  await saveKey(store,journal);
  let result,dispatched=false;
  try {
    check();
    const options={accountAddress:wallet.address,beforeDispatch:dispatchGuard(check),
      signal:chatSubmissionSignal(session,started+WINDOW_MS-now())};
    dispatched=true;
    result=await (sending ? api.send(tx.body,options) : api.relay(tx.body,options));
  } catch (error) {
    if (!dispatched || error?.beforeDispatch || error?.nodeVerdict || reservationBlocked(error,txid)) {
      await saveKey(store,row);
      throw error;
    }
    throw new Error('The chat result is uncertain. Check transaction '+txid+' before retrying.',{cause:error});
  }
  if (result?.txid!==txid) throw new Error('Check the original chat transaction '+txid+' before retrying.');
  if (result.indexed===false) deps.indexWarning?.(txid);
  if (returning) {
    try { await saveKey(store,{...journal,returning:undefined}); }
    catch { throw new Error('The node accepted '+txid+'. Check the wallet before retrying.'); }
  }
  return {
    txid:result.txid, fee_sompi:info.fee_sompi, balance_sompi:info.remaining_sompi,
    messages_left:chatCapacity(next),
    ...(sending ? {seq:result.seq ?? null,...(result.indexed===false?{indexed:false}:{})} : {
      linked:true, ready:chatCapacity(next) > 0, chat_key:row.xonly, swept_sompi:info.amount_sompi,
    }),
  };
}

// Only the public key and display fields can reach the component state.
// An interrupted read leaves the balance unknown and the key untouched.
export async function chatKeySummaries(projectId,store,api,viewer) {
  const out=[];
  for(const key of await store.keys()){
    if(!String(key).startsWith(projectId+'|k|'))continue;
    const row=await store.get(key);
    if(!row || row.project!==projectId || !viewer || row.player!==viewer)continue;
    const {xonly,room,seat,player}=row;
    let balance=null,blocked=false;
    try {
      const coins=await currentCoins({store,utxos:x=>api.utxos(x)},row);
      try { checkChatInputs({},coins); } catch { blocked=true; }
      balance=coins.reduce((sum,c)=>sum+BigInt(c.amount),0n);
    } catch { /* No confirmed reading. */ }
    out.push({xonly,room,seat,linked:!!player,balance,...(blocked?{blocked:true}:{}),...(row.returning && balance===null ? {returnId:row.returning.txid}:{}),...(row.unindexedBind?{unindexedBind:row.unindexedBind}:{})});
  }
  return out;
}
