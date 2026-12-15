// Follow a tic-tac-toe SEEKING coin across hops so a Studio page on the origin
// tx can still sit, mark, and claim after the lock moves to a new P2SH.

import { apiUrl } from './apiBase.js';
import { bytesToHex, hexToBytes } from './redeemer/covenantRedeemer.js';
import { encodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { dataPushesHex, pickContinuationOutput } from './liveP2shFollow.js';
import { decodeTttRedeem, redeemTtt, p2shAddress, p2shScriptHex } from './tttMachine.js';
import { PHASE, emptyKey, keyEq } from './tttPacked.js';

const STATE_HEX_LEN = 192;

function asHex(value) {
  if (value instanceof Uint8Array) return bytesToHex(value);
  return String(value || '').toLowerCase().replace(/^0x/, '');
}

export function addrFromXonly(key) {
  const x = key instanceof Uint8Array ? key : (key ? hexToBytes(key) : emptyKey());
  if (!(x instanceof Uint8Array) || x.length !== 32 || keyEq(x, emptyKey())) return '';
  try {
    return encodeKaspaAddress(x, { version: ADDRESS_VERSION.PUBKEY });
  } catch {
    return '';
  }
}

export function statusFromPhase(phase) {
  if (phase === PHASE.LIVE) return 'live';
  if (phase === PHASE.HOUSE) return 'house';
  return 'seeking';
}

export function nextTttRedeemHex(signatureScriptHex) {
  const pushes = dataPushesHex(asHex(signatureScriptHex));
  const stateHex = pushes.find((row) => row.length === STATE_HEX_LEN);
  if (!stateHex) return '';
  try {
    return bytesToHex(redeemTtt(hexToBytes(stateHex)));
  } catch {
    return '';
  }
}

export function tttMatchFromRedeem({ originTxId, redeemHex, address, deployTx } = {}) {
  const decoded = decodeTttRedeem(asHex(redeemHex) || redeemHex);
  const { state, stateBytes, redeem } = decoded;
  const host = addrFromXonly(state.xKey);
  const o = addrFromXonly(state.oKey);
  const status = statusFromPhase(state.phase);
  return {
    hostTx: String(originTxId || '').split(':')[0].toLowerCase(),
    hostP2sh: address || p2shAddress(redeem),
    redeemHex: bytesToHex(redeem),
    scriptHex: p2shScriptHex(redeem),
    redeemKind: 'tictactoe_grid',
    stakeKas: Number(state.stakeSompi) / 1e8,
    rakeKas: Number(state.rakeSompi) / 1e8,
    host,
    x: host,
    o: o || null,
    status,
    feeBps: 200,
    deployTx: String(deployTx || originTxId || '').split(':')[0].toLowerCase(),
    stateHex: bytesToHex(stateBytes),
    marks: [],
    houseSompi: status === 'house' ? String(state.rakeSompi) : undefined,
  };
}

export async function fetchTttOrigin(txid, fetcher = fetch) {
  const id = String(txid || '').split(':')[0].toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id)) return null;
  const res = await fetcher(apiUrl(`/covenants/${id}`), { cache: 'no-store' });
  if (!res?.ok) return null;
  const body = await res.json().catch(() => null);
  const row = body?.covenant && typeof body.covenant === 'object' ? body.covenant : body;
  const redeemHex = String(row?.redeem_script_hex || '').toLowerCase().replace(/^0x/, '');
  if (!redeemHex) return null;
  return {
    originTxId: id,
    originAddress: String(row.p2sh_address || row.address || ''),
    originRedeemHex: redeemHex,
  };
}

function sigOf(tx) {
  const input = Array.isArray(tx?.inputs) ? tx.inputs[0] : null;
  return String(input?.signature_script || input?.signatureScript || input?.script_sig || '');
}

export async function walkTttMatch({
  originTxId,
  originAddress,
  originRedeemHex,
  fetchUtxos,
  fetchTxs,
} = {}) {
  const origin = String(originTxId || '').split(':')[0].toLowerCase();
  let redeemHex = asHex(originRedeemHex);
  if (!origin || !redeemHex) return null;
  let address = String(originAddress || '').trim();
  if (!address) address = p2shAddress(hexToBytes(redeemHex));
  let txId = origin;

  for (let hop = 0; hop <= 64; hop += 1) {
    let rows = [];
    if (typeof fetchUtxos === 'function') {
      try {
        const utxos = await fetchUtxos(address);
        rows = Array.isArray(utxos) ? utxos : [];
      } catch { rows = []; }
    }
    let total = 0n;
    for (const row of rows) {
      try { total += BigInt(row.amountSompi ?? row.amount ?? 0); } catch { /* skip */ }
    }
    if (total > 0n) {
      return tttMatchFromRedeem({
        originTxId: origin,
        redeemHex,
        address,
        deployTx: String(rows[0]?.txid || txId).toLowerCase(),
      });
    }
    if (typeof fetchTxs !== 'function') break;
    let txs = [];
    try {
      txs = await fetchTxs(address);
    } catch {
      break;
    }
    let next = null;
    for (const tx of (Array.isArray(txs) ? txs : [])) {
      const hopOut = pickContinuationOutput(tx, txId);
      if (!hopOut) continue;
      const nextHex = nextTttRedeemHex(sigOf(tx));
      if (!nextHex) continue;
      next = { txId: hopOut.txId, address: hopOut.address, redeemHex: nextHex };
      break;
    }
    if (!next) {
      return hop === 0
        ? tttMatchFromRedeem({
          originTxId: origin,
          redeemHex: originRedeemHex,
          address: originAddress || address,
          deployTx: origin,
        })
        : null;
    }
    txId = next.txId;
    address = next.address;
    redeemHex = next.redeemHex;
  }
  return null;
}
