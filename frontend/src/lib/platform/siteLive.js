// siteLive.js (runtime stream, gap audit 2026-12-10 G11). Live updates for one event page, so the
// creator's site never has to poll. The Covex page opens one WebSocket to /api/ws/site/<event id>
// and forwards every message into the site's frame as a bridge event; the site listens with
// Covex.live.on(type, fn) (or Covex.on(fn) for every event).
//
// Event types are generic and documented in docs (Site kit, Live updates):
//   tip     { daa, at }                    the Kaspa virtual DAA score, about every two seconds
//   coin    { covenant_id, txid, index, value, contract, state_hex, unspent }
//                                          a coin of this event appeared, changed or was spent
// live { state: 'open' | 'polling' | 'closed' }
//                                          how updates arrive right now
//   lagged  null                           some events were dropped; read the state again
// Any later type (for example a chat message carried on chain) arrives the same way: the
// forwarder passes every { type, data } it gets, with a type of 1 to 40 letters, digits, dot,
// dash or underscore. When the socket cannot open, the page reads the tip and the event's coins
// itself every few seconds and sends the same tip and coin events, so a site sees one stream.

export const LIVE_TYPE = /^[a-z][a-z0-9._-]{0,39}$/i;
export const LIVE_MAX_BYTES = 64 * 1024;

/** One socket message as { type, data }, or null when it is not one to forward. */
export function parseLive(text) {
  if (typeof text !== 'string' || text.length > LIVE_MAX_BYTES) return null;
  let m;
  try { m = JSON.parse(text); } catch { return null; }
  if (!m || typeof m !== 'object' || typeof m.type !== 'string' || !LIVE_TYPE.test(m.type)) return null;
  if (m.type === 'hello') return null;
  return { type: m.type, data: m.data ?? null };
}

/** The coin events between two sets of rows (polling fallback; same shape as the socket's). */
export function coinDiff(before, now) {
  const key = (r) => String(r.covenant_id || `${r.txid}:${r.index}`);
  const b = new Map((before || []).filter((r) => r.unspent !== false).map((r) => [key(r), r]));
  const n = new Map((now || []).filter((r) => r.unspent !== false).map((r) => [key(r), r]));
  const ev = (r, unspent) => ({ covenant_id: r.covenant_id || null, txid: String(r.txid || ''), index: Number(r.index || 0), value: String(r.value ?? '0'), contract: r.contract ?? null, state_hex: r.state_hex ?? null, unspent });
  const out = [];
  for (const [k, r] of n) { const o = b.get(k); if (!o || o.txid !== r.txid || Number(o.index) !== Number(r.index) || String(o.value) !== String(r.value) || o.state_hex !== r.state_hex) out.push(ev(r, true)); }
  for (const [k, r] of b) if (!n.has(k)) out.push(ev(r, false));
  return out;
}

/**
 * Starts live updates for an event. send(type, data) gets every event. readTip() and readCoins()
 * are the page's own reads, used only while the socket is down. Returns stop().
 */
export function startLive({ url, send, readTip, readCoins, WS = globalThis.WebSocket, pollMs = 4000, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (t) => clearTimeout(t) }) {
  let stopped = false;
  let ws = null;
  let retry = 0;
  let timer = null;
  let poller = null;
  let rows = null;
  let lastTip = '';
  let state = '';
  let generation = 0;
  const say = (s) => { if (s !== state) { state = s; send('live', { state: s }); } };
  const poll = async () => {
    if (stopped || state !== 'polling') return;
    const current = generation;
    if (globalThis.document?.hidden) { poller = setTimer(poll, pollMs); return; }
    try {
      const t = await readTip();
      if (stopped || current !== generation) return;
      if (t && String(t.daa) !== lastTip) { lastTip = String(t.daa); send('tip', { daa: lastTip, at: t.at ?? Date.now() }); }
    } catch { /* next round */ }
    try {
      if (stopped || current !== generation) return;
      const now = await readCoins();
      if (stopped || current !== generation) return;
      if (rows) for (const c of coinDiff(rows, now)) send('coin', c);
      rows = now;
    } catch { /* next round */ }
    if (!stopped && current === generation && state === 'polling') poller = setTimer(poll, pollMs);
  };
  const startPolling = () => { if (state === 'polling' || stopped) return; say('polling'); rows = null; poll(); };
  const open = () => {
    if (stopped) return;
    if (typeof WS !== 'function' || !url) { startPolling(); return; }
    try { ws = new WS(url); } catch { startPolling(); return; }
    const socket = ws;
    ws.onopen = () => { if (stopped || ws !== socket) return; generation++; retry = 0; if (poller) { clearTimer(poller); poller = null; } say('open'); };
    ws.onmessage = (e) => {
      if (stopped || ws !== socket) return;
      const m = parseLive(typeof e.data === 'string' ? e.data : '');
      if (!m) return;
      if (m.type === 'tip' && m.data && m.data.daa !== undefined) lastTip = String(m.data.daa);
      send(m.type, m.data);
    };
    ws.onclose = () => {
      if (ws !== socket) return;
      ws = null;
      if (stopped) return;
      startPolling();
      retry += 1;
      timer = setTimer(() => { if (!stopped) { open(); } }, Math.min(60000, 2000 * 2 ** Math.min(retry, 5)));
    };
    ws.onerror = () => { try { socket.close(); } catch { /* closing */ } };
  };
  open();
  return () => {
    stopped = true;
    if (timer) clearTimer(timer);
    if (poller) clearTimer(poller);
    try { ws?.close(); } catch { /* gone */ }
    send('live', { state: 'closed' });
  };
}
