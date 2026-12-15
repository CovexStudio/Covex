// Application-level reuse for a hosted covenant page.
//
// Kaspa P2SH coins are one-shot. After a spend the original outpoint is gone.
// Reuse means the SAME page locks a fresh coin under the same visitor UI:
//   raffle  - new empty board, new commitment, same creator/fee keys (seed returns)
//   deadman - Arm / I'm still here writes a new score
//   script  - the same redeem bytes, a new funding transaction
// theme.live_lock and theme.raffle_kit are Studio fields, not opcodes.

import { apiUrl } from './apiBase';
import { signCovenantOwnership } from './ownership';
import { publishedSiteTvl } from './eventOrder.js';

export function reuseFamily(kind) {
  const base = String(kind || '').split(':')[0];
  if (base === 'raffle_ten' || base === 'raffle_lucky') return 'raffle';
  if (base === 'deadman') return 'deadman';
  if (base === 'parimutuel_bid' || base === 'keep' || base === 'whitelist' || base === 'zk_market_escrow') {
    return '';
  }
  if (base) return 'script';
  return '';
}

export function lockIsEmpty(covenant) {
  if (!covenant) return true;
  if (covenant.spent_tx_id) return true;
  if (covenant.current_balance_kas != null && Number(covenant.current_balance_kas) <= 0) return true;
  return false;
}

export function liveLockFromConfig(config) {
  const theme = config?.theme && typeof config.theme === 'object' ? config.theme : {};
  const lock = theme.live_lock || config?.live_lock || null;
  const kit = config?.raffle_kit || theme.raffle_kit || lock?.kit || null;
  return { lock, kit, theme };
}

/** Address that currently holds the hosted page's coin, or the genesis address. */
export function pageLockAddress(covenant) {
  const { lock } = liveLockFromConfig(covenant?.custom_ui_config);
  const hop = String(lock?.address || '').trim();
  if (hop) return hop;
  return String(covenant?.address || '').trim();
}

/** Kit / live_lock figure used on Explore when the genesis UTXO has already hopped. */
export function pageKitLockedKas(covenant) {
  const { lock, kit, theme } = liveLockFromConfig(covenant?.custom_ui_config);
  const catalog = {
    theme: {
      ...(theme && typeof theme === 'object' ? theme : {}),
      raffle_kit: kit || theme?.raffle_kit,
      live_lock: lock,
    },
  };
  const n = publishedSiteTvl(covenant, catalog);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function liveLockId(covenant) {
  const tx = String(
    covenant?.custom_ui_config?.theme?.live_lock?.tx_id
    || covenant?.custom_ui_config?.live_lock?.tx_id
    || '',
  ).split(':')[0].toLowerCase();
  return /^[0-9a-f]{64}$/.test(tx) ? tx : '';
}

export function liveLockRecord({ txId, address, redeemHex, redeemKind, kit, p2sh } = {}) {
  const rec = {
    tx_id: String(txId || '').split(':')[0].toLowerCase(),
    address: String(address || p2sh || ''),
    redeem_script_hex: String(redeemHex || '').toLowerCase().replace(/^0x/, ''),
    redeem_kind: String(redeemKind || ''),
  };
  if (kit && typeof kit === 'object') rec.kit = kit;
  return rec;
}

export function mergeLiveLockTheme(theme, liveLock) {
  const next = theme && typeof theme === 'object' ? { ...theme } : {};
  next.live_lock = liveLock;
  if (liveLock?.kit) next.raffle_kit = liveLock.kit;
  return next;
}

export function kitTextFromPublished(initialKit) {
  if (initialKit && typeof initialKit === 'object') {
    const kit = initialKit.creator && Array.isArray(initialKit.slots)
      ? initialKit
      : (initialKit.kit && initialKit.kit.creator ? initialKit.kit : null);
    if (kit) return JSON.stringify(kit, null, 2);
  }
  if (typeof initialKit === 'string' && initialKit.trim()) return initialKit.trim();
  return '';
}

export function preferNewerKit(currentText, incomingText) {
  const incoming = String(incomingText || '').trim();
  const current = String(currentText || '').trim();
  if (!incoming) return current;
  if (!current) return incoming;
  try {
    const cur = JSON.parse(current);
    const next = JSON.parse(incoming);
    if (next.commitment && String(next.commitment) === String(cur.commitment || '')) {
      const filled = (kit) => (Array.isArray(kit.slots) ? kit.slots : []).filter(Boolean).length;
      return filled(next) > filled(cur) ? incoming : current;
    }
    const curAfter = BigInt(cur.refundAfter || 0);
    const nextAfter = BigInt(next.refundAfter || 0);
    if (nextAfter > curAfter) return incoming;
    return current;
  } catch {
    return incoming;
  }
}

export function nextRoundReady({ live, filled, tickets, refunded, tipNow, pending } = {}) {
  if (pending) return false;
  if (live) return false;
  if (!(Number(tipNow) > 0)) return false;
  if (refunded) return true;
  return Number(filled) === Number(tickets) && Number(tickets) > 0;
}

export async function waitForWalletUtxos(address, minSompi, {
  fetchUtxos,
  attempts = 8,
  delayMs = 1500,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (typeof fetchUtxos !== 'function') throw new Error('A UTXO reader is required.');
  const need = BigInt(minSompi);
  let last = [];
  for (let i = 0; i < attempts; i += 1) {
    try {
      last = await fetchUtxos(address, 'mainnet');
    } catch {
      last = [];
    }
    const rows = Array.isArray(last) ? last : [];
    let total = 0n;
    for (const row of rows) {
      try {
        total += BigInt(row.amountSompi ?? row.amount ?? 0);
      } catch { /* skip a malformed coin */ }
    }
    if (total >= need) return rows;
    if (i < attempts - 1) await sleep(delayMs);
  }
  return Array.isArray(last) ? last : [];
}

export async function publishLiveLock({
  covenantId,
  address,
  signMessage,
  liveLock,
  fetchImpl,
  toUrl,
  prepareWalletWindow,
} = {}) {
  const id = String(covenantId || '').split(':')[0].toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('This page has no covenant id to update.');
  if (!address) throw new Error('Connect the creator wallet to share the next lock on this page.');
  if (typeof signMessage !== 'function') throw new Error('This wallet cannot sign the page update.');
  if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
    throw new Error('Allow pop-ups so your wallet can approve the page update.');
  }
  const get = fetchImpl || fetch;
  const url = toUrl || apiUrl;
  const current = await get(url(`/terminal-config/${encodeURIComponent(id)}`)).then((row) => row.json());
  if (!current || current.success === false) {
    throw new Error(current?.error || 'The page config could not be read.');
  }
  const cfg = current.config || {};
  const revision = Number.isSafeInteger(Number(current.revision)) ? Number(current.revision) : 0;
  const payload = { theme: mergeLiveLockTheme(cfg.theme, liveLock) };
  const proof = await signCovenantOwnership(id, address, signMessage, {
    payload,
    expectedRevision: revision,
  });
  const res = await get(url(`/terminal-config/${encodeURIComponent(id)}`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, ...proof }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !(body.success || body.ok)) {
    throw new Error(body.error || 'The next lock was not saved to this page.');
  }
  return body;
}

export async function recordLiveRaffleCoin({
  pageId,
  liveLock,
  payer,
  creatorAddr,
  signMessage,
  prepareWalletWindow,
  fetchImpl,
  toUrl,
} = {}) {
  const get = fetchImpl || fetch;
  const url = toUrl || apiUrl;
  const txId = String(liveLock?.tx_id || '').split(':')[0].toLowerCase();
  const redeemHex = String(liveLock?.redeem_script_hex || '').toLowerCase().replace(/^0x/, '');
  if (/^[0-9a-f]{64}$/.test(txId) && redeemHex) {
    try {
      await get(url('/covenant/p2sh/claim'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ covenant_id: txId, redeem_script_hex: redeemHex }),
      });
    } catch { /* the hall still holds the kit if claim is later */ }
  }
  const sameCreator = payer && creatorAddr && String(payer).toLowerCase() === String(creatorAddr).toLowerCase();
  if (!sameCreator || typeof signMessage !== 'function') return null;
  return publishLiveLock({
    covenantId: pageId,
    address: payer,
    signMessage,
    prepareWalletWindow,
    liveLock,
    fetchImpl,
    toUrl,
  });
}
