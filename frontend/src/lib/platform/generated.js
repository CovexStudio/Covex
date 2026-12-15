// generated.js (creator platform, D5 merge). Pure helpers for the page Covex generates from a
// project's own code when its creator has not put a site live: one card per coin, readouts from
// its state, and every entry as an action built by the generic call builder that claimed sites
// used. Nothing here knows any game.
import { blake2b } from '@noble/hashes/blake2b';
import { hexToBytes, bytesToHex } from './codec.js';
import { isCompanion } from './companions.js';

export const scriptHash = (redeemHex) => bytesToHex(blake2b(hexToBytes(redeemHex), { dkLen: 32 }));

/** The coins to show for one contract: tracked instances that are unspent, plus roots not yet tracked. */
export function coinsOf(project, contract, instances) {
  const comp = project?.compiled?.[contract];
  if (!comp?.code_prefix_hex && !comp?.script_hex) return [];
  const redeemOf = (stateHex) => (comp.state_len ? `${comp.code_prefix_hex}${stateHex}${comp.code_suffix_hex}` : comp.script_hex);
  const out = [];
  const seen = new Set();
  for (const i of instances || []) {
    if (i.contract !== contract || i.unspent === false) continue;
    const redeem = redeemOf(i.state_hex || '');
    seen.add(i.covenant_id);
    out.push({ covenant_id: i.covenant_id, txid: i.txid, index: i.index, value: String(i.value ?? '0'), redeem, address: i.address || comp.address });
  }
  for (const r of project?.record?.roots || []) {
    if (r.contract !== contract || seen.has(r.covenant_id)) continue;
    out.push({ covenant_id: r.covenant_id, txid: r.txid, index: r.index, value: null, redeem: comp.script_hex, address: comp.address });
  }
  return out;
}

/** The record shape the generic call builder reads, made from a project contract and one coin. */
export function callRecord(contractRow, comp, coin) {
  return {
    source: contractRow.source || '',
    constructor_args: Array.isArray(contractRow.ctor_args) ? contractRow.ctor_args : [],
    source_compile: { state_span: { offset: Number(comp.state_offset || 0), len: Number(comp.state_len || 0) } },
    script_hash: scriptHash(coin.redeem),
    redeem_hex: coin.redeem,
    address: coin.address,
    covenant_id: '',
    site: {},
  };
}

/**
 * After a call: the kept outputs of the transaction whose script this browser remembered, as hint
 * outputs { index, contract, state_hex } for the project's own contracts.
 */
export function hintOutputs(project, txOutputs, recall) {
  const out = [];
  for (const o of txOutputs || []) {
    const spk = String(o.script_public_key || '');
    const m = /^aa20([0-9a-f]{64})87$/.exec(spk);
    if (!m) continue;
    const redeem = recall(m[1]);
    if (!redeem) continue;
    for (const [name, comp] of Object.entries(project?.compiled || {})) {
      if (isCompanion(project?.record, name)) continue;
      const pre = comp.code_prefix_hex || '';
      const suf = comp.code_suffix_hex || '';
      if (!comp.state_len || !redeem.startsWith(pre) || !redeem.endsWith(suf) || redeem.length !== pre.length + suf.length + comp.state_len * 2) continue;
      out.push({ index: Number(o.index), contract: name, state_hex: redeem.slice(pre.length, redeem.length - suf.length) });
      break;
    }
  }
  return out.slice(0, 16);
}
