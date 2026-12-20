import { safeUint, uint64 } from '../exactUint.js';
import { p2shSpkHex, hexToBytes } from './codec.js';

const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const incomplete = () => new Error('Some current output details are missing. Check the node and try again.');

/** Parse without rounding large amounts, guessing output zero or treating
 * unavailable timing as an old coin. The empty list must be explicit. */
export function addressOutputs(list) {
  if (!Array.isArray(list)) throw incomplete();
  const seen = new Set();
  return list.map(row => {
    const txid = row?.outpoint?.transactionId;
    const index = safeUint(row?.outpoint?.index);
    const entry = row?.utxoEntry;
    const value = uint64(entry?.amount);
    const score = safeUint(entry?.blockDaaScore);
    const script = entry?.scriptPublicKey?.scriptPublicKey;
    const cid = entry?.covenantId ?? entry?.covenant_id ?? null;
    if (!isHash(txid) || index === null || index > 0xffffffff || !value ||
        !/^(?:[0-9a-f]{2})+$/i.test(script) || entry.scriptPublicKey.version !== 0 ||
        (cid !== null && !isHash(cid))) throw incomplete();
    const key = txid.toLowerCase() + ':' + index;
    if (seen.has(key)) throw incomplete();
    seen.add(key);
    return {
      txid: txid.toLowerCase(), index, amount: String(value), daa: score ? String(score) : null,
      script: script.toLowerCase(), covenant_id: cid?.toLowerCase() ?? null,
    };
  });
}

/** A registry entry is a reference. Fresh output data establishes amount,
 * lock, binding and timing. Only that combination can drive a live step. */
export function bindCurrentCoin(claim, outputs) {
  if (!claim || claim.unspent !== true || !claim.redeem_hex || !isHash(claim.covenant_id) ||
      !Array.isArray(outputs)) return null;
  const id = claim.tx_id ?? claim.txid;
  const amount = uint64(claim.value_sompi);
  if (!isHash(id) || !amount) return null;
  const exact = outputs.filter(o => o.txid === id.toLowerCase() && o.index === safeUint(claim.index));
  const [coin] = exact;
  if (exact.length !== 1 || coin.covenant_id !== claim.covenant_id.toLowerCase() ||
      uint64(coin.amount) !== amount) return null;
  if (coin.script !== p2shSpkHex(hexToBytes(claim.redeem_hex))) return null;
  return { ...claim, tx_id: coin.txid, index: coin.index, value_sompi: coin.amount, daa_score: coin.daa, observed: true };
}

export function instanceAmount(coin) {
  if (!coin?.observation) return uint64(coin?.value);
  const proof = coin.observation;
  const amount = uint64(proof.value_sompi);
  if (coin.txid !== proof.txid || coin.index !== proof.index || !amount) return null;
  if (typeof coin.value === 'number' && !Number.isSafeInteger(coin.value)) {
    return Number(amount) === coin.value ? amount : null;
  }
  return uint64(coin.value) === amount ? amount : null;
}

export function readEventHoldings(response, now = Date.now(), project) {
  const unknown = { complete: false, value: null, coins: [] };
  if (!Array.isArray(response?.instances) || response.node_read === false || response.truncated) return unknown;
  if (project && response.project !== project.id) return unknown;
  const boundRoots = (project?.record?.roots || []).filter(r => r.covenant_id);
  if (boundRoots.some(root => !response.instances.some(coin => coin?.covenant_id === root.covenant_id))) return unknown;
  const result = [];
  const seen = new Set();
  const add = coin => {
    const id = coin?.txid;
    const amount = instanceAmount(coin);
    const index = safeUint(coin?.index);
    if (!isHash(id) || !amount || index == null || index > 0xffffffff) return false;
    const k = id.toLowerCase() + ':' + index;
    if (seen.has(k)) return false;
    seen.add(k);
    result.push({ ...coin, txid: id.toLowerCase(), index, value: String(amount) });
    return true;
  };
  let bound = false;
  for (const row of response.instances) {
    if (typeof row?.unspent !== 'boolean' || row.unspent_from) return unknown;
    if (row.covenant_id) {
      if (!isHash(row.covenant_id)) return unknown;
      bound = true;
    }
    if (row.unspent && !add(row)) return unknown;
  }
  const main = result.length;
  const children = response.children;
  if (children || bound) {
    const at = safeUint(children?.checked_at);
    if (!at || at * 1000 > now + 5000 || now - at * 1000 > 45000 || children.complete !== true ||
        !Array.isArray(children.coins) || children.coins.length !== children.count) return unknown;
    for (const child of children.coins) {
      if (!add({ ...child, child: true, unspent: true })) return unknown;
    }
    const extra = result.slice(main).reduce((sum, item) => sum + BigInt(item.value), 0n);
    if (extra !== uint64(children.sompi)) return unknown;
  }
  return { complete: true, coins: result, value: result.reduce((sum, item) => sum + BigInt(item.value), 0n) };
}

/** The index may omit outputs or return them in a different order. */
export function rootLockMatch(transaction, root, script) {
  if (!script || !isHash(root?.txid) || transaction?.is_accepted !== true ||
      transaction.transaction_id?.toLowerCase() !== root.txid.toLowerCase() ||
      !Array.isArray(transaction.outputs)) return null;
  const index = safeUint(root.index);
  if (index === null || index > 0xffffffff) return null;
  const matches = transaction.outputs.filter(o => safeUint(o?.index) === index);
  if (matches.length !== 1) return null;
  const output = matches[0];
  const cid = root.covenant_id || root.covenantId;
  if (cid && (!isHash(cid) || !isHash(output.covenant_id))) return null;
  if (cid && cid.toLowerCase() !== output.covenant_id.toLowerCase()) return false;
  if (!cid && output.covenant_id) return false;
  const lock = output.script_public_key;
  if (typeof lock !== 'string' || !/^(?:[a-f0-9]{2})+$/i.test(lock)) return null;
  return lock.toLowerCase() === script.toLowerCase();
}

// Preserve historical spent rows for readers of registry.instances. Refuse
// incomplete reads rather than reporting them as an empty event.
export function registryInstances(response, project, contract) {
  if (contract) {
    if (response?.project !== project.id || response.node_read === false || response.truncated ||
        !Array.isArray(response.instances) || response.instances.some(coin =>
          coin?.contract !== contract || typeof coin.unspent !== 'boolean' || coin.unspent_from ||
          (coin.unspent && !instanceAmount(coin)))) throw incomplete();
    return response.instances;
  }
  const holdings = readEventHoldings(response, Date.now(), project);
  if (!holdings.complete) throw incomplete();
  const children = holdings.coins.filter(coin => coin.child).map(coin => ({...coin, covenant_id:null, contract:null}));
  return [...response.instances, ...children];
}
