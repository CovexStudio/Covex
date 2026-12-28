// chat/bridge.js (chat stream, t303u). The Covex page side of Covex.chat. The site
// asks; the Covex page holds the chat key, asks the person before anything leaves their wallet,
// encrypts, signs, sends and reads. A site only ever reaches the chat of its own event, because the
// event id comes from the page, never from the site. Generic: no game words, no widget.
import { verifyPersonalMessage } from '../../../wallet/core/signMessage.js';
import { bindingText, cleanName, MAX_ROOM_BYTES, MAX_SEAT_BYTES, MAX_TEXT_BYTES } from './format.js';
import { makeBind, readRoom } from './messages.js';
import { TYPICAL_PAYLOAD_BYTES, chatFee, messagesLeft, chatCapacity, DEFAULT_FUND_SOMPI, MIN_CHAT_COIN_SOMPI } from './tx.js';
import { getKey, makeKey, saveKey, eventSecrets, mutedPlayers, setMuted } from './keys.js';

import { transactionIdFor } from '../../../wallet/core/broadcast.js';
import { currentCoins, reviewChat, withChatLock, chatSubmissionSignal, dispatchGuard } from './review.js';
import { xonlyOf } from './crypto.js';

const HEX32 = /^[0-9a-f]{64}$/;
export const SEND_GAP_MS = 1500;
export const MAX_FUND_SOMPI = 500_000_000n; // 5 KAS: a chat key only ever holds dust


/** Typical and largest message costs, measured with the relay rule in tx.js. */
export function chatCost() {
  const typical = chatFee(1, [34], TYPICAL_PAYLOAD_BYTES); // a 60 byte message in a 64 character room
  const largest = chatFee(1, [34], 39 + 64 + 32 + 6 + 32 + 12 + 2 + 528 + 64);
  return {
    per_message_sompi: typical.fee.toString(), per_message_floor_sompi: typical.floor.toString(),
    largest_message_sompi: largest.fee.toString(), fund_default_sompi: DEFAULT_FUND_SOMPI.toString(),
    min_balance_sompi: MIN_CHAT_COIN_SOMPI.toString(), max_text_bytes: MAX_TEXT_BYTES,
    messages_per_default_fund: messagesLeft(DEFAULT_FUND_SOMPI),
  };
}

function names(p) {
  const room = String(p?.room ?? '');
  const seat = String(p?.seat ?? 'player');
  cleanName(room, MAX_ROOM_BYTES, 'A room');
  cleanName(seat, MAX_SEAT_BYTES, 'A seat');
  if (/[|\u202a-\u202e\u2066-\u2069]/.test(room + seat)) throw new Error('Choose a valid chat room and seat.');
  return { room, seat };
}

function sompiOf(v, fallback) {
  const s = String(v ?? fallback ?? '');
  if (!/^[0-9]{1,12}$/.test(s)) throw new Error('An amount is a whole number of sompi.');
  const n = BigInt(s);
  if (n < MIN_CHAT_COIN_SOMPI * 2n) throw new Error('Fund a chat key with at least 0.06 KAS.');
  if (n > MAX_FUND_SOMPI) throw new Error('A chat key holds at most 5 KAS. It only pays message fees.');
  return n;
}

function sigHexOf(r) {
  const v = typeof r === 'string' ? r : (r?.signature ?? r?.signatureHex ?? r?.sig ?? '');
  const h = String(v).trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{128}$/.test(h)) throw new Error('Covex Wallet did not return a 64 byte signature.');
  return h;
}

/**
 * deps: {
 *   projectId, store,                    the event id from the page and the chat key store
 * me(): { address, xonly }, the connected wallet, or throws
 * signText(text): signature, Covex Wallet personal message signature (only Covex Wallet)
 * confirm(kind, info): boolean, the Covex page sheet
 * fund({ chatXonly, sompi, payloadHex }): body a wallet send to the chat key, approved in Covex Wallet
 * api: { send(body), list(room, after), relay(body) }, utxos(xonly): [{ txid, index, amount, daa }]
 *   addressOf(xonly), now()
 * }
 */
export function chatHandlers(deps) {
  const { projectId, store, api } = deps;
  const now = deps.now || (() => Date.now());
  const lastSend = new Map();
  if (!HEX32.test(String(projectId))) throw new Error('chat needs the event id.');

  async function status(row, accepted) {
    if (!row) return { ready: false, linked: false };
    const coins = accepted ?? await currentCoins(deps,row);
    const available = chatCapacity(coins);
    const bal = coins.reduce((s, c) => s + BigInt(c.amount), 0n);
    return {
      ready: !!row.player && available > 0 && !row.unindexedBind, linked: !!row.player, chat_key: row.xonly, address: deps.addressOf(row.xonly),
      player: row.player, seat: row.seat, room: row.room, balance_sompi: bal.toString(), messages_left: row.unindexedBind ? 0 : available, pending: coins.some(c=>c.daa==='0'),
    };
  }

  async function ownRow(p, { create = false } = {}) {
    const { room, seat } = names(p);
    const row = create ? await makeKey(store, projectId, room, seat) : await getKey(store, projectId, room, seat);
    return row;
  }

  async function roomRows(room, after = 0) {
    const r = await api.list(room, after);
    return { rows: [...(r?.binds || []), ...(r?.items || [])], next: r?.next ?? null, items: r?.items || [] };
  }

  function review(kind,p) {
    const { room,seat } = names(p);
    const key = JSON.stringify([room,seat]);
    const session = deps.signal?.();
    const params = { ...p, room, seat };
    return withChatLock(projectId,async () => {
      if (kind === 'send' && lastSend.has(key) && now() - lastSend.get(key) < SEND_GAP_MS) {
        throw new Error('One message every 1.5 seconds.');
      }
      const result = await reviewChat(deps,kind,params,session);
      if (kind === 'send') lastSend.set(key,now());
      return result;
    });
  }

  // The wallet returns exactly one chat output and optionally its own
  // change. Inspect a detached copy so a later mutation cannot change the
  // transaction between validation, durable handoff and submission.
  function fundingPlan(input,key,owner,amount,payload) {
    const body = structuredClone(input);
    const tx = body?.transaction;
    const invalid = () => new Error('The wallet plan does not match the reviewed chat funding.');
    if (body?.network !== 'mainnet' || tx?.payload !== payload || body.check_only ||
        !Array.isArray(tx.outputs) || tx.outputs.length < 1 || tx.outputs.length > 2) throw invalid();
    let out = -1;
    for (const [index,output] of tx.outputs.entries()) {
      const script = output?.scriptPublicKey;
      if (script?.version !== 0 || output.covenant != null ||
          typeof output.amount !== 'string' || !/^[1-9][0-9]{0,19}$/.test(output.amount)) throw invalid();
      if (script.scriptPublicKey === '20'+key+'ac') {
        if (out !== -1 || output.amount !== String(amount)) throw invalid();
        out = index;
      } else if (script.scriptPublicKey !== '20'+owner+'ac') throw invalid();
    }
    if (out < 0) throw invalid();
    return {body,out};
  }

  // The host sheet, wallet and node reads all belong to the same event
  // session. Changing account, project or seat invalidates an open review.
  function fundingGuard() {
    const session = deps.signal?.();
    const start = now();
    const {address,xonly} = deps.me();
    const check = () => {
      session?.throwIfAborted();
      const elapsed = now()-start;
      const active = deps.me();
      if (elapsed < 0 || elapsed >= 120000 || !address || !HEX32.test(xonly) ||
          address !== active.address || xonly !== active.xonly) {
        throw new Error('Review chat funding again. The wallet changed or the review expired.');
      }
    };
    check();
    const recheck = async (row,coins) => {
      check();
      const current = await getKey(store,projectId,row.room,row.seat);
      if (!current || row.project!==projectId || current.project!==projectId ||
          current.room!==row.room || current.seat!==row.seat || current.player!==row.player ||
          current.xonly!==row.xonly || current.priv!==row.priv || xonlyOf(current.priv)!==row.xonly ||
          (coins && JSON.stringify(await currentCoins(deps,current))!==JSON.stringify(coins))) {
        throw new Error('The chat key or balance changed. Review chat funding again.');
      }
      check();
    };
    return {address,xonly,check,recheck,signal:()=>chatSubmissionSignal(session,start+120000-now())};
  }

  // The key and its wallet binding must survive a lost relay reply, a
  // storage failure after acceptance, and a reload before indexing. A pending
  // output is evidence to wait for, never a spendable coin by itself.
  async function sendFunding(previous,row,coins,wallet,body,index,amount,relay) {
    const txid=transactionIdFor({transaction:body.transaction});
    const pending=[...coins,{txid,index,amount:String(amount),daa:'0'}];
    wallet.check();
    await saveKey(store,{...row,returning:undefined,coins:pending,coinsAt:now()});
    let sent,started=false;
    try {
      wallet.check();
      const options={accountAddress:wallet.address,signal:wallet.signal(),beforeDispatch:dispatchGuard(wallet.check)};
      started=true;
      sent=await relay(body,options);
    } catch (error) {
      if (!started || error?.beforeDispatch || error?.nodeVerdict) {
        await saveKey(store,previous);
        throw error;
      }
      throw new Error('Chat funding is uncertain. Check transaction '+txid+' before retrying.',{cause:error});
    }
    if (sent?.txid!==txid) throw new Error('Check the original chat funding transaction '+txid+' before retrying.');
    if (sent.indexed===false) {
      // The setup transfer is accepted, but this binding cannot be used to
      // resolve a roster. Keep the key available for an independent return.
      deps.indexWarning?.(txid);
      await saveKey(store,{...row,coins:pending,coinsAt:now(),unindexedBind:txid});
      return {...await status(row,pending),txid,indexed:false};
    }
    return { ...(await status(row,pending)), txid };
  }

  function observer() {
    const signal=deps.signal?.();
    const account=deps.viewer?.() || '';
    const assertActive=()=>{
      signal?.throwIfAborted();
      if ((deps.viewer?.() || '')!==account) throw new Error('The active chat account changed.');
    };
    assertActive();
    return {account, assertActive, preferences:projectId+'|viewer|'+(account || 'public')};
  }

  const handlers = {
    'chat.cost': async () => chatCost(),
    'chat.key': async (p) => {
      const view=observer();
      const row=await ownRow(p);
      view.assertActive();
      const result=await status(view.account && row?.player===view.account ? row : null);
      view.assertActive();
      return result;
    },
    'chat.setup': async (p) => {
      const { room, seat } = names(p);
      const sompi = sompiOf(p?.fund_sompi, DEFAULT_FUND_SOMPI.toString());
      const w = fundingGuard();
      const have = await getKey(store, projectId, room, seat);
      if (have?.player && have.player !== w.xonly) throw new Error('This device keeps a chat key for another wallet in this seat. Sweep and forget it first.');
      if (have?.player) return status(have);
      w.check();
      const yes = await deps.confirm('setup', { room, seat, fund_sompi: sompi.toString(), cost: chatCost() });
      if (yes!==true) throw new Error('Declined on the Covex page.');
      w.check();
      const row = await makeKey(store, projectId, room, seat);
      if (row.room!==room || row.seat!==seat || row.player) throw new Error('The chat key changed. Review it again.');
      await w.recheck(row);
      const text = bindingText({ event: projectId, room, seat, chat: row.xonly });
      const sig = sigHexOf(await deps.signText(text));
      if (!verifyPersonalMessage(sig, text, w.xonly)) throw new Error('The wallet signature does not match the connected wallet.');
      await w.recheck(row);
      const bindPayload = makeBind({ event: projectId, room, seat, chatPriv: row.priv, player: w.xonly, playerSig: sig, sentAt: now() });
      const signed = await deps.fund({ accountAddress: w.address, chatXonly: row.xonly, sompi, payloadHex: bindPayload });
      const {body,out} = fundingPlan(signed,row.xonly,w.xonly,sompi,bindPayload);
      await w.recheck(row);
      const next = { ...row, player:w.xonly, playerSig:sig, bindPayload };
      return sendFunding(row,next,[],w,body,out,sompi,api.send);
    },
    'chat.topup': async (p) => {
      const w = fundingGuard();
      const row = await ownRow(p);
      if (!row?.player) throw new Error('Turn chat on first.');
      if (row.unindexedBind) throw new Error('This chat binding was not indexed. Return funds through Details.');
      if (w.xonly !== row.player) throw new Error('Top up from the wallet that turned this chat key on.');
      const sompi = sompiOf(p?.sompi, DEFAULT_FUND_SOMPI.toString());
      const before = await currentCoins(deps,row);
      const balance = before.reduce((total,c)=>total+BigInt(c.amount),0n);
      if (balance+sompi>MAX_FUND_SOMPI) throw new Error('A chat key holds at most 5 KAS.');
      w.check();
      const yes = await deps.confirm('topup', { from:deps.addressOf(row.xonly), room: row.room, seat: row.seat, fund_sompi: sompi.toString(), cost: chatCost() });
      if (yes!==true) throw new Error('Declined on the Covex page.');
      await w.recheck(row,before);
      const signed = await deps.fund({ accountAddress: w.address, chatXonly: row.xonly, sompi, payloadHex: '' });
      const {body,out} = fundingPlan(signed,row.xonly,w.xonly,sompi,'');
      await w.recheck(row,before);
      return sendFunding(row,row,before,w,body,out,sompi,api.relay);
    },
    'chat.sweep': p => review('sweep',p),
    'chat.forget': p => review('forget',p),
    'chat.send': p => review('send',p),
    'chat.read': async (p) => {
      const { room } = names({ room: p?.room, seat: 'x' });
      const after = Number.isInteger(p?.after) && p.after >= 0 ? p.after : 0;
      const view=observer();
      const { rows, next } = await roomRows(room, after);
      view.assertActive();
      const mine = await eventSecrets(store, projectId, room, view.account);
      const muted = await mutedPlayers(store, view.preferences);
      view.assertActive();
      const r = await readRoom(rows, { event: projectId, room, mine, muted });
      view.assertActive();
      const messages = r.messages.filter((m) => (m.seq ?? 0) > after && (p?.include_muted === true || !m.muted));
      return { room, roster: r.roster.map((x) => ({ player: x.player, seat: x.seat, chat_key: x.chat, mine: mine.has(x.chat) })), messages, next };
    },
    'chat.mute': async (p) => {
      const player = String(p?.player || '').toLowerCase();
      if (!HEX32.test(player)) throw new Error('Name the player by their wallet key.');
      const view=observer();
      const muted=await setMuted(store, view.preferences, player, p?.on !== false);
      view.assertActive();
      return {muted};
    },
    'chat.muted': async () => {
      const view=observer();
      const muted=[...await mutedPlayers(store,view.preferences)];
      view.assertActive();
      return {muted};
    },
  };
  for (const action of ['chat.setup','chat.topup']) {
    const run = handlers[action];
    handlers[action] = p => withChatLock(projectId, () => run(p));
  }
  return handlers;
}
