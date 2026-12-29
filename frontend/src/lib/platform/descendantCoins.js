// descendantCoins.js: live coins of an event's own contracts that the registry lists only as child
// coins (no contract, no state), for Covex.registry.instances(contract).
//
// The server follows a descendant only when the spending transaction's CVX1 payload names the
// contract. An event that writes its payload as "CVX1" | u8 1 | u8 count | per entry (u16 output,
// u16 state length, state) leaves its later coins in "children", so a site that lists tables from
// registry.instances('DriftIsles') sees only the spent root.
//
// Each child is matched to a contract only when the redeem rebuilt from a payload state locks to
// exactly the output's script, so a coin is never labelled with a contract it does not belong to.
import { decodeCvx1, redeemFor, p2shSpkHex, hexToBytes, bytesToHex } from './codec.js';
import { addressOutputs } from './eventCoins.js';
import { uint64 } from '../exactUint.js';

function standardCvx1Exact(payloadHex) {
  const p = hexToBytes(payloadHex || '');
  if (p.length < 5 || new TextDecoder().decode(p.slice(0, 4)) !== 'CVX1') return false;
  let at = 5;
  for (let i = 0; i < p[4]; i += 1) {
    if (at + 6 > p.length) return false;
    at += 6 + (p[at + 4] | (p[at + 5] << 8));
  }
  return at === p.length;
}

/** Payload states per output: the standard CVX1 (with contract index) and the versioned form. */
export function payloadStates(payloadHex) {
  const out = [];
  // The standard reader does not require the payload to end with its last entry, so a versioned
  // payload can misread as one bogus standard entry. Trust it only when its entries fill the payload.
  const std = (() => { try { return standardCvx1Exact(payloadHex) ? decodeCvx1(payloadHex) : null; } catch { return null; } })();
  if (std) for (const e of std) out.push({ output: e.output, contract: e.contract, stateHex: e.stateHex });
  try {
    const p = hexToBytes(payloadHex || '');
    if (p.length >= 6 && new TextDecoder().decode(p.slice(0, 4)) === 'CVX1' && p[4] === 1) {
      const n = p[5];
      let at = 6;
      const v = [];
      for (let i = 0; i < n; i += 1) {
        if (at + 4 > p.length) throw new Error('short');
        const output = p[at] | (p[at + 1] << 8);
        const len = p[at + 2] | (p[at + 3] << 8);
        at += 4;
        if (at + len > p.length) throw new Error('short');
        v.push({ output, contract: null, stateHex: bytesToHex(p.slice(at, at + len)) });
        at += len;
      }
      if (at === p.length) out.push(...v);
    }
  } catch { /* not the versioned form */ }
  return out;
}

function locksTo(compiled, stateHex, spk) {
  try { return p2shSpkHex(redeemFor(compiled, stateHex)) === String(spk || '').toLowerCase(); } catch { return false; }
}

/**
 * Instance rows for the live child coins of "contract".
 * full: the unfiltered instances answer (with children). readTx: txid -> { payload, outputs:[{script, covenant_id}] }.
 */
export async function descendantInstances(full, project, contract, readTx) {
  const kids = full?.children;
  if (!contract || !kids || kids.complete !== true || !Array.isArray(kids.coins) || !kids.coins.length) return [];
  const compiled = project?.compiled || {};
  const names = (project?.record?.contracts || []).map((c) => c?.name).filter(Boolean);
  const companions = new Set((project?.record?.contracts || []).filter((c) => c?.companion_of).map((c) => c.name));
  if (!compiled[contract] || companions.has(contract)) return [];
  const known = new Set((full.instances || []).map((c) => String(c.txid || '').toLowerCase() + ':' + Number(c.index)));
  const txs = new Map();
  const rows = [];
  for (const kid of kids.coins) {
    const txid = String(kid?.txid || '').toLowerCase();
    const index = Number(kid?.index);
    if (!/^[a-f0-9]{64}$/.test(txid) || known.has(txid + ':' + index)) continue;
    if (!txs.has(txid)) txs.set(txid, Promise.resolve().then(() => readTx(txid)).catch(() => null));
    const tx = await txs.get(txid);
    const output = tx?.outputs?.[index];
    if (!tx || !output) continue;
    let found = null;
    for (const e of payloadStates(tx.payload)) {
      if (e.output !== index) continue;
      const candidates = e.contract === null ? names : [names[e.contract]].filter(Boolean);
      for (const name of candidates) {
        if (companions.has(name) || !compiled[name]) continue;
        if (locksTo(compiled[name], e.stateHex, output.script)) { found = { name, stateHex: e.stateHex }; break; }
      }
      if (found) break;
    }
    if (!found || found.name !== contract) continue;
    let redeem = '';
    try { redeem = bytesToHex(redeemFor(compiled[contract], found.stateHex)); } catch { redeem = ''; }
    rows.push({
      project_id: project.id,
      contract,
      covenant_id: output.covenant_id || null,
      txid,
      index,
      address: kid.address || '',
      value: kid.value,
      unspent: true,
      state_hex: found.stateHex,
      ...(redeem ? { redeem_hex: redeem } : {}),
      descendant: true,
    });
  }
  return rows;
}

// The creation DAA of one outpoint does not change between reads. Keep only verified observations.
const observed = new Map();

/** Add the node's timing and output data to verified descendant rows, as for followed instances.
 * A failed or mismatched read leaves the coin visible but never invents a DAA score. */
export async function withDescendantObservations(rows, readUtxos, { timeoutMs = 10000 } = {}) {
  const out = rows.slice();
  const addresses = new Map();
  let next = 0;
  let stopped = false;
  const cacheKey = (r) => [r.address, r.txid, r.index, String(r.value), r.covenant_id || '', r.redeem_hex || ''].join('|');
  function attach(i, observation) {
    out[i] = { ...rows[i], daa: Number(observation.block_daa_score), daa_score: observation.block_daa_score, observation: { ...observation } };
  }
  async function worker() {
    while (!stopped && next < rows.length) {
      const i = next++;
      const r = rows[i];
      if (!r?.address || !r.redeem_hex) continue;
      const key = cacheKey(r);
      if (observed.has(key)) { attach(i, observed.get(key)); continue; }
      try {
        if (!addresses.has(r.address)) {
          addresses.set(r.address, Promise.resolve().then(() => readUtxos(r.address)).then(addressOutputs).catch(() => null));
        }
        const list = await addresses.get(r.address);
        if (stopped || !list) continue;
        const matches = list.filter((u) => u.txid === r.txid && u.index === r.index);
        if (matches.length !== 1) continue;
        const u = matches[0];
        const script = p2shSpkHex(hexToBytes(r.redeem_hex));
        const amount = uint64(r.value);
        if (!u.daa || !amount || uint64(u.amount) !== amount || u.script !== script ||
            u.covenant_id !== (r.covenant_id || null)) continue;
        const observation = {
          txid: r.txid, index: r.index, value_sompi: String(amount),
          block_daa_score: u.daa, script_public_key_hex: script,
        };
        if (observed.size >= 500) observed.delete(observed.keys().next().value);
        observed.set(key, observation);
        attach(i, observation);
      } catch { /* Keep the verified coin visible; a later read can try again. */ }
    }
  }
  if (!rows.length) return out;
  let timer;
  try {
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(4, rows.length) }, worker)),
      new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
    ]);
  } finally {
    stopped = true;
    clearTimeout(timer);
  }
  return out.slice();
}
