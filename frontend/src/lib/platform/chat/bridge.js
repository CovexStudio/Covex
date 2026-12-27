// chat/bridge.js (chat stream, t303u). The Covex page side of Covex.chat. The site
// asks; the Covex page holds the chat key, asks the person before anything leaves their wallet,
// encrypts, signs, sends and reads. A site only ever reaches the chat of its own event, because the
// event id comes from the page, never from the site. Generic: no game words, no widget.
import { verifyPersonalMessage } from '../../../wallet/core/signMessage.js';
import { bindingText, cleanName, cleanText, MAX_ROOM_BYTES, MAX_SEAT_BYTES, MAX_TEXT_BYTES } from './format.js';
import { makeBind, makeSealed, makeOpen, readRoom, keyOfPlayer } from './messages.js';
import { messageTx, sweepTx, chatFee, messagesLeft, DEFAULT_FUND_SOMPI, MIN_CHAT_COIN_SOMPI } from './tx.js';
import { getKey, makeKey, saveKey, forgetKey, eventSecrets, mutedPlayers, setMuted } from './keys.js';

const HEX32 = /^[0-9a-f]{64}$/;
export const SEND_GAP_MS = 1500;
export const MAX_FUND_SOMPI = 500_000_000n; // 5 KAS: a chat key only ever holds dust
export const LOCAL_COIN_TRUST_MS = 120_000;

/** Typical and largest message costs, measured with the relay rule in tx.js. */
export function chatCost() {
  const typical = chatFee(1, [34], 39 + 64 + 32 + 6 + 32 + 12 + 2 + 64 + 16 + 64); // a 60 byte message in a 64 character room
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

  async function coinsOf(row) {
    let node = [];
    try { node = await deps.utxos(row.xonly); } catch { node = null; }
    const local = Array.isArray(row.coins) ? row.coins : [];
    const fresh = row.coinsAt && now() - row.coinsAt < LOCAL_COIN_TRUST_MS;
    if (fresh && local.length) return local;
    if (node === null) return local;
    return node.map((c) => ({ txid: String(c.txid), index: Number(c.index), amount: String(c.amount), daa: String(c.daa ?? '0') }));
  }

  async function status(row) {
    if (!row) return { ready: false, linked: false };
    const coins = await coinsOf(row);
    const bal = coins.reduce((s, c) => s + BigInt(c.amount), 0n);
    return {
      ready: !!row.player && bal >= MIN_CHAT_COIN_SOMPI, linked: !!row.player, chat_key: row.xonly, address: deps.addressOf(row.xonly),
      player: row.player, seat: row.seat, room: row.room, balance_sompi: bal.toString(), messages_left: messagesLeft(bal),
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

  return {
    'chat.cost': async () => chatCost(),
    'chat.key': async (p) => status(await ownRow(p)),
    'chat.setup': async (p) => {
      const { room, seat } = names(p);
      const sompi = sompiOf(p?.fund_sompi, DEFAULT_FUND_SOMPI.toString());
      const w = deps.me();
      const have = await getKey(store, projectId, room, seat);
      if (have?.player && have.player !== w.xonly) throw new Error('This device keeps a chat key for another wallet in this seat. Sweep and forget it first.');
      if (have?.player) return status(have);
      const yes = await deps.confirm('setup', { room, seat, fund_sompi: sompi.toString(), cost: chatCost() });
      if (!yes) throw new Error('Declined on the Covex page.');
      const row = await makeKey(store, projectId, room, seat);
      const text = bindingText({ event: projectId, room, seat, chat: row.xonly });
      const sig = sigHexOf(await deps.signText(text));
      if (!verifyPersonalMessage(sig, text, w.xonly)) throw new Error('The wallet signature does not match the connected wallet.');
      const bindPayload = makeBind({ event: projectId, room, seat, chatPriv: row.priv, player: w.xonly, playerSig: sig, sentAt: now() });
      const body = await deps.fund({ accountAddress: w.address, chatXonly: row.xonly, sompi, payloadHex: bindPayload });
      const sent = await api.send(body, { accountAddress: w.address });
      if (!sent?.txid) throw new Error(sent?.error || 'Kaspa did not take the chat key funding.');
      const out = body.transaction.outputs.findIndex((o) => o.scriptPublicKey.scriptPublicKey === `20${row.xonly}ac`);
      const next = { ...row, player: w.xonly, playerSig: sig, bindPayload, coins: [{ txid: sent.txid, index: out < 0 ? 0 : out, amount: sompi.toString(), daa: '0' }], coinsAt: now() };
      await saveKey(store, next);
      return { ...(await status(next)), txid: sent.txid };
    },
    'chat.topup': async (p) => {
      const row = await ownRow(p);
      if (!row?.player) throw new Error('Turn chat on first.');
      const w = deps.me();
      if (w.xonly !== row.player) throw new Error('Top up from the wallet that turned this chat key on.');
      const sompi = sompiOf(p?.sompi, DEFAULT_FUND_SOMPI.toString());
      const yes = await deps.confirm('topup', { room: row.room, seat: row.seat, fund_sompi: sompi.toString(), cost: chatCost() });
      if (!yes) throw new Error('Declined on the Covex page.');
      const body = await deps.fund({ accountAddress: w.address, chatXonly: row.xonly, sompi, payloadHex: '' });
      const sent = await api.relay(body, { accountAddress: w.address });
      if (!sent?.txid) throw new Error(sent?.error || 'Kaspa did not take the top up.');
      const out = body.transaction.outputs.findIndex((o) => o.scriptPublicKey.scriptPublicKey === `20${row.xonly}ac`);
      const coins = [...(await coinsOf(row)), { txid: sent.txid, index: out < 0 ? 0 : out, amount: sompi.toString(), daa: '0' }];
      await saveKey(store, { ...row, coins, coinsAt: now() });
      return { ...(await status({ ...row, coins, coinsAt: now() })), txid: sent.txid };
    },
    'chat.sweep': async (p) => {
      const row = await ownRow(p);
      if (!row?.player) throw new Error('This device has no chat key for that seat.');
      const coins = await coinsOf(row);
      if (!coins.length) return { ...(await status(row)), swept_sompi: '0' };
      const yes = await deps.confirm('sweep', { room: row.room, seat: row.seat, balance_sompi: coins.reduce((s, c) => s + BigInt(c.amount), 0n).toString(), to: deps.addressOf(row.player) });
      if (!yes) throw new Error('Declined on the Covex page.');
      const { body, amount } = sweepTx({ coins, chatPriv: row.priv, toXonly: row.player });
      const sent = await api.relay(body);
      if (!sent?.txid) throw new Error(sent?.error || 'Kaspa did not take the sweep.');
      await saveKey(store, { ...row, coins: [], coinsAt: now() });
      return { ready: false, linked: true, chat_key: row.xonly, swept_sompi: amount.toString(), txid: sent.txid };
    },
    'chat.forget': async (p) => {
      const row = await ownRow(p);
      if (!row) return true;
      const coins = await coinsOf(row);
      if (coins.length && coins.reduce((s, c) => s + BigInt(c.amount), 0n) > 0n) throw new Error('This chat key still holds KAS. Sweep it to your wallet first.');
      const { room, seat } = names(p);
      await forgetKey(store, projectId, room, seat);
      return true;
    },
    'chat.send': async (p) => {
      const row = await ownRow(p);
      if (!row?.player) throw new Error('Turn chat on first.');
      const key = `${row.room}|${row.seat}`;
      const t = now();
      if (t - (lastSend.get(key) || 0) < SEND_GAP_MS) throw new Error('One message every 1.5 seconds.');
      const text = cleanText(p?.text);
      let payloadHex;
      if (p?.open === true) payloadHex = makeOpen({ event: projectId, room: row.room, chatPriv: row.priv, text, sentAt: t });
      else {
        const target = String(p?.to || '').toLowerCase();
        if (!HEX32.test(target)) throw new Error('Name the player to write to by their wallet key, or send it open.');
        const { rows } = await roomRows(row.room, 0);
        const { roster } = await readRoom(rows, { event: projectId, room: row.room });
        const to = keyOfPlayer(roster, target, p?.to_seat ? String(p.to_seat) : '');
        if (!to) throw new Error('The other player has not turned chat on yet.');
        payloadHex = await makeSealed({ event: projectId, room: row.room, chatPriv: row.priv, to, text, sentAt: t });
      }
      lastSend.set(key, t);
      const coins = await coinsOf(row);
      const { body, fee, change } = messageTx({ coins, chatPriv: row.priv, payloadHex });
      const sent = await api.send(body);
      if (!sent?.txid) {
        // A coin the node already saw spent: forget the local view and read the node next time.
        await saveKey(store, { ...row, coinsAt: 0 });
        throw new Error(sent?.error || 'Kaspa did not take the message.');
      }
      const coinsNext = [{ txid: sent.txid, index: 0, amount: change.amount.toString(), daa: '0' }];
      await saveKey(store, { ...row, coins: coinsNext, coinsAt: now() });
      return { txid: sent.txid, seq: sent.seq ?? null, fee_sompi: fee.toString(), balance_sompi: change.amount.toString(), messages_left: messagesLeft(change.amount) };
    },
    'chat.read': async (p) => {
      const { room } = names({ room: p?.room, seat: 'x' });
      const after = Number.isInteger(p?.after) && p.after >= 0 ? p.after : 0;
      const { rows, next } = await roomRows(room, after);
      const mine = await eventSecrets(store, projectId, room);
      const muted = await mutedPlayers(store, projectId);
      const r = await readRoom(rows, { event: projectId, room, mine, muted });
      const messages = r.messages.filter((m) => (m.seq ?? 0) > after && (p?.include_muted === true || !m.muted));
      return { room, roster: r.roster.map((x) => ({ player: x.player, seat: x.seat, chat_key: x.chat, mine: mine.has(x.chat) })), messages, next };
    },
    'chat.mute': async (p) => {
      const player = String(p?.player || '').toLowerCase();
      if (!HEX32.test(player)) throw new Error('Name the player by their wallet key.');
      return { muted: await setMuted(store, projectId, player, p?.on !== false) };
    },
    'chat.muted': async () => ({ muted: [...(await mutedPlayers(store, projectId))] }),
  };
}
