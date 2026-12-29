// An event can return the exact spend released by the trusted host. Keep
// only its digest, locally in this document, until it is consumed or expires.
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { safeUint, uint64 } from '../exactUint.js';
import { addressFromScriptHex } from '../../wallet/core/txReview.js';
import { p2pkSpkHex } from './codec.js';
import { canonical } from './partialSpend.js';
import { submitCovenantSpend } from '../submitCovenantSpend.js';

const HEX = /^(?:[0-9a-f]{2})*$/i;
const HEX_NONEMPTY = /^(?:[0-9a-f]{2})+$/i;
const HEX32 = /^[0-9a-f]{64}$/i;
const NATIVE_SUBNETWORK = '00'.repeat(20);
const MAX_KEYLESS_INPUTS = 48;
const MAX_KEYLESS_OUTPUTS = 48;

function snapshot(body) {
  if (!body?.transaction || body.network !== 'mainnet' ||
      (body.check_only !== undefined && typeof body.check_only !== 'boolean')) {
    throw new Error('Review a complete Kaspa mainnet transaction first.');
  }
  const wire = JSON.stringify(body);
  if (!wire || wire.length > 512 * 1024) throw new Error('The event transaction is too large.');
  const copy = JSON.parse(wire);
  if (canonical(copy) !== canonical(body)) throw new Error('The transaction must contain plain JSON data.');
  const check = copy.check_only === true;
  delete copy.check_only;
  const id = bytesToHex(sha256(new TextEncoder().encode(canonical(copy))));
  return { copy, id, check };
}

/**
 * Validates a direct keyless covenant-only transaction submitted via tx.send
 * (no wallet inputs, no wallet signature, spending only this event's unspent
 * covenant coins). Returns { summary } for the trusted host's review sheet, or
 * null when the spend is not a valid keyless covenant spend of this event.
 */
export function prepareKeylessSpend(body, coins, walletXonly = '') {
  if (!body || typeof body !== 'object' || body.network !== 'mainnet' || body.check_only === true) return null;
  const tx = body.transaction;
  if (!tx || typeof tx !== 'object' || tx.version !== 1 || tx.subnetworkId !== NATIVE_SUBNETWORK) return null;
  if (!Array.isArray(tx.inputs) || !tx.inputs.length || tx.inputs.length > MAX_KEYLESS_INPUTS) return null;
  if (!Array.isArray(tx.outputs) || !tx.outputs.length || tx.outputs.length > MAX_KEYLESS_OUTPUTS) return null;
  if (!Array.isArray(coins) || !coins.length) return null;

  const byPoint = new Map();
  for (const c of coins) {
    if (c?.unspent !== true) continue;
    const txid = typeof c?.txid === 'string' ? c.txid.toLowerCase() : '';
    const idx = safeUint(c?.index);
    const val = uint64(c?.value);
    if (!HEX32.test(txid) || idx === null || idx > 0xffffffff || !val) continue;
    const key = txid + ':' + idx;
    if (byPoint.has(key)) return null;
    byPoint.set(key, { txid, index: idx, value: val, covenant_id: c.covenant_id || '',
      redeem: c.redeem_hex || '', script: c.script || c.script_public_key_hex || '' });
  }
  if (!byPoint.size) return null;

  const seen = new Set();
  const matched = [];
  let inSum = 0n;
  for (const inp of tx.inputs) {
    if (!inp || typeof inp !== 'object') return null;
    if (inp.sigOpCount !== undefined && inp.sigOpCount !== 0) return null;
    if (typeof inp.signatureScript !== 'string' || !HEX.test(inp.signatureScript)) return null;
    const txid = typeof inp.previousOutpoint?.transactionId === 'string' ? inp.previousOutpoint.transactionId.toLowerCase() : '';
    const idx = safeUint(inp.previousOutpoint?.index);
    if (!HEX32.test(txid) || idx === null || idx > 0xffffffff) return null;
    const key = `${txid}:${idx}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const coin = byPoint.get(key);
    if (!coin) return null;
    matched.push(coin);
    inSum += coin.value;
  }

  const mine = HEX32.test(walletXonly) ? p2pkSpkHex(walletXonly.toLowerCase()) : '';
  const rows = [];
  let outSum = 0n;
  for (let n = 0; n < tx.outputs.length; n += 1) {
    const o = tx.outputs[n];
    const sompi = uint64(o?.amount);
    const spkObj = o?.scriptPublicKey;
    const spk = typeof spkObj?.scriptPublicKey === 'string' ? spkObj.scriptPublicKey.toLowerCase() : '';
    if (!sompi || spkObj?.version !== 0 || !HEX_NONEMPTY.test(spk)) return null;
    outSum += sompi;
    let to = 'another script';
    if (mine && spk === mine) to = 'your wallet';
    else if (/^aa20[0-9a-f]{64}87$/.test(spk)) to = o.covenant ? 'a covenant coin' : 'a script address';
    else if (/^20[0-9a-f]{64}ac$/.test(spk)) to = 'another wallet';
    let address = '';
    try { address = addressFromScriptHex(spk) || ''; } catch { address = ''; }
    rows.push({ n: n + 1, sompi, to, spk, address });
  }
  if (outSum > inSum) return null;

  const networkFee = inSum - outSum;
  const outToWallets = rows.filter((r) => /^20[0-9a-f]{64}ac$/.test(r.spk)).reduce((s, r) => s + r.sompi, 0n);
  const toOthers = rows.filter((r) => (!mine || r.spk !== mine) && !/^aa20/.test(r.spk)).reduce((s, r) => s + r.sompi, 0n);
  const movesFunds = outToWallets > 0n;
  const sources = matched.map((c) => ({ point: `${c.txid}:${c.index}`, amount: c.value, covenant: c.covenant_id }));
  let approved;
  try { approved = snapshot(body).id; } catch { return null; }
  const inputs = matched.map(c => ({ ...c, value: String(c.value) }));
  const binding = canonical({ approved, inputs, walletXonly });
  return {
    binding,
    recheck(nextBody, freshCoins, currentWallet) {
      const current = prepareKeylessSpend(nextBody, freshCoins, currentWallet);
      if (!current || current.binding !== binding) {
        throw new Error('The event inputs or transaction changed. Start a new review.');
      }
    },
    summary: {
      rows, sources, fromWallet: 0n, networkFee, toOthers,
      coinsSpent: matched.length, outToWallets, movesFunds, keyless: true,
    },
  };
}

export function createEventDispatch({ now = Date.now, timeout = 120000, submit = submitCovenantSpend } = {}) {
  const permits = new Map();
  function valid(permit, signal) {
    const age = now() - permit.started;
    return permit.signal === signal && !signal.aborted && age >= 0 && age < timeout;
  }
  function hasPermit(body, signal) {
    if (!signal || signal.aborted) return false;
    try {
      const { id, check } = snapshot(body);
      if (check) return false;
      const permit = permits.get(id);
      return !!permit && valid(permit, signal);
    } catch { return false; }
  }
  function release(body, signal, accountAddress) {
    signal.throwIfAborted();
    const { id, check } = snapshot(body);
    if (check) return;
    for (const [key, permit] of permits) if (!valid(permit, signal)) permits.delete(key);
    if (permits.size >= 8) permits.delete(permits.keys().next().value);
    permits.set(id, { signal, started: now(), accountAddress });
  }
  async function send({ body, check_only: checkOnly = false }, signal) {
    signal.throwIfAborted();
    if (typeof checkOnly !== 'boolean') throw new Error('Select whether to test or submit.');
    const { id, copy, check } = snapshot(body);
    const permit = permits.get(id);
    // Only the top-level review can bind a receipt, never the frame's data.
    const options = { signal, accountAddress: permit && valid(permit, signal) ? permit.accountAddress : undefined };
    if (checkOnly) return submit({ ...copy, check_only: true }, options);
    if (check || !permit || !valid(permit, signal)) {
      throw new Error('No current approval matches this transaction. Review it again before submitting.');
    }
    // Consume before the first await. Repeating send cannot race the check.
    permits.delete(id);
    await submit({ ...copy, check_only: true }, options);
    signal.throwIfAborted();
    if (!valid(permit, signal)) throw new Error('Approval expired during the check. Review the transaction again.');
    return submit(copy, options);
  }
  return { release, hasPermit, send, clear: () => permits.clear() };
}
