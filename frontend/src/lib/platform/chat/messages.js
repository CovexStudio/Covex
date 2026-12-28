// chat/messages.js (chat stream). Composes CVXC payloads with a chat key and reads a room's
// payloads into plain messages. Every check happens here, in the reader's own browser: the chat
// key signature on every message, the player's wallet signature on every link from chat key to
// player, and the decryption. A server only stores and forwards bytes, so it cannot say who is
// who and cannot read or forge a message.
import { verifyPersonalMessage } from '../../../wallet/core/signMessage.js';
import { encodeUnsigned, encodePayload, decodePayload, bindingText, bytesToHex, cleanText } from './format.js';
import { pairKey, seal, open as openSealed, signUnsigned, verifyUnsigned, xonlyOf } from './crypto.js';

const now = () => Date.now();

function finish(m, priv) {
  const unsigned = encodeUnsigned(m);
  return bytesToHex(encodePayload(m, signUnsigned(priv, unsigned)));
}

/** A bind record: the chat key, the seat and the player's Covex Wallet signature of bindingText. */
export function makeBind({ event, room, seat, chatPriv, player, playerSig, sentAt = now() }) {
  const from = xonlyOf(chatPriv);
  const text = bindingText({ event, room, seat, chat: from });
  if (!verifyPersonalMessage(playerSig, text, player)) throw new Error('The wallet signature does not match this chat key and seat.');
  return finish({ kind: 'bind', event, room, from, sentAt, seat, player, playerSig }, chatPriv);
}

/** Freeze the exact bytes for the fee and the wallet decision. */
export async function prepareMessage({ event, room, chatPriv, to, text, open, sentAt = now() }) {
  const from = xonlyOf(chatPriv);
  const header = { event, room, from, sentAt };
  if (!open && !to) throw new Error('A direct message needs a recipient.');
  const message = open
    ? { kind:'open', ...header, text:cleanText(text) }
    : { kind:'sealed', ...header, to, ...await seal(pairKey(chatPriv, to, { event, room }), cleanText(text), { ...header, to }) };
  const unsigned = encodeUnsigned(message);
  return { unsigned, bytes: unsigned.length + 64, finish: () => finish(message, chatPriv) };
}

export async function makeSealed(fields) {
  return (await prepareMessage({ ...fields, open:false })).finish();
}

/** A signed message anyone can read (table talk, creator announcements). */
export function makeOpen({ event, room, chatPriv, text, sentAt = now() }) {
  return finish({ kind: 'open', event, room, from: xonlyOf(chatPriv), sentAt, text: cleanText(text) }, chatPriv);
}

/**
 * Reads stored rows ({ payload_hex, txid, seq, at }) of one room into messages.
 * mine: Map chat xonly -> secret hex of the chat keys this device holds.
 * Returns { roster: [{ chat, player, seat, txid }], messages: [...] } with messages in order.
 */
export async function readRoom(rows, { event, room, mine = new Map(), muted = new Set() }) {
  const ev = String(event).toLowerCase();
  const decoded = [];
  for (const r of rows || []) {
    let m;
    try { m = decodePayload(String(r.payload_hex || '')); } catch { continue; }
    if (m.event !== ev || m.room !== room) continue;
    if (!verifyUnsigned(m.from, m.unsigned, m.sig)) continue;
    decoded.push({ m, r });
  }
  // Links from chat keys to players: only a valid wallet signature counts. A key may be linked once.
  const byChat = new Map();
  for (const { m, r } of decoded) {
    if (m.kind !== 'bind' || byChat.has(m.from)) continue;
    let ok = false;
    try { ok = verifyPersonalMessage(m.playerSig, bindingText({ event: ev, room, seat: m.seat, chat: m.from }), m.player); } catch { ok = false; }
    if (ok) byChat.set(m.from, { chat: m.from, player: m.player, seat: m.seat, txid: r.txid || '', at: m.sentAt });
  }
  const out = [];
  for (const { m, r } of decoded) {
    if (m.kind === 'bind') continue;
    const who = byChat.get(m.from) || null;
    const base = {
      id: r.txid || `${m.from}:${m.sentAt}`, txid: r.txid || '', seq: r.seq ?? null, kind: m.kind, sent_at: m.sentAt, seen_at: r.at ?? null,
      from_key: m.from, from_player: who?.player || '', from_seat: who?.seat || '', linked: !!who, mine: mine.has(m.from),
      muted: !!who && muted.has(who.player),
    };
    if (m.kind === 'open') { out.push({ ...base, text: m.text, readable: true }); continue; }
    const to = byChat.get(m.to) || null;
    const msg = { ...base, to_key: m.to, to_player: to?.player || '', to_seat: to?.seat || '', text: null, readable: false };
    const myPriv = mine.get(m.from) || mine.get(m.to);
    if (myPriv) {
      const peer = mine.has(m.from) ? m.to : m.from;
      try {
        msg.text = await openSealed(pairKey(myPriv, peer, { event: ev, room }), { iv: m.iv, ciphertext: m.ciphertext }, { event: ev, room, from: m.from, to: m.to, sentAt: m.sentAt });
        msg.readable = true;
      } catch { msg.text = null; }
    }
    out.push(msg);
  }
  out.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || a.sent_at - b.sent_at);
  return { roster: [...byChat.values()], messages: out };
}

/** The newest linked chat key of a player in a room (the key a sealed message goes to). */
export function keyOfPlayer(roster, player, seat) {
  const p = String(player || '').toLowerCase();
  const list = roster.filter((x) => x.player === p && (!seat || x.seat === seat));
  return list.length ? list[list.length - 1].chat : '';
}
