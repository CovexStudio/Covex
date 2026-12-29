import { explorePageKey } from './explorePageKey.js';
import { uint64 } from './exactUint.js';
import { readRoomProgram } from './covenantProfile.js';
import { pagePoint, p2shScript, samePoint } from './pageOutpoint.js';
import {
  assertSignerForBranch, canonicalKindBase, expectedP2shScriptHex, hexToBytes,
} from './redeemer/covenantRedeemer.js';

export function pointOfLock(row) {
  return pagePoint(row?.tx_id, row?.outpoint_index);
}

export function checkedPageLock(row) {
  const point = pointOfLock(row);
  const address = row?.address || row?.p2sh_address;
  const redeemHex = String(row?.redeem_script_hex || '').toLowerCase();
  const kind = canonicalKindBase(row?.redeem_kind);
  if (!point || !kind || !/^(?:[a-f0-9]{2}){1,10000}$/.test(redeemHex) ||
      (row.network != null && row.network !== 'mainnet') ||
      (row.p2sh_address && row.p2sh_address !== address) ||
      expectedP2shScriptHex(hexToBytes(redeemHex)) !== p2shScript(address)) {
    throw new Error('The recorded output, address and redeem script do not match. Check the original lock in Recover.');
  }
  const parsed = readRoomProgram(redeemHex);
  if ((parsed && parsed.kind !== kind) ||
      (['htlc', 'deadman', 'channel'].includes(kind) && !parsed)) {
    throw new Error('The recorded lock type does not match the script.');
  }
  const recorded = [row.locked_sompi, row.amount_sompi].filter(v => v != null);
  const amountSompi = recorded.length ? uint64(recorded[0]) : undefined;
  if (recorded.length && (!amountSompi || recorded.some(v => uint64(v) !== amountSompi))) {
    throw new Error('The saved amount for this lock is inconsistent. Check the original payment.');
  }
  return { ...point, address, amountSompi, redeemHex, kind, redeemKind: row.redeem_kind, program: parsed };
}

// A source ID is routing data. Resolve all other fields from that specific
// record. Never fill a successor's missing fields from its predecessor.
export function pageSourceFor({ txid, reference, page, linked, followed, armed, suppliedRedeem, signerXonly, branch }) {
  const request = explorePageKey(reference === undefined ? txid : reference);
  const mismatch = () => new Error('The selected output changed. Refresh this page before continuing.');
  if (!request || request.hash !== txid) throw mismatch();
  const sources = [page, linked, followed];
  if (armed) sources.push({
    tx_id:armed.txId, address:armed.p2sh, redeem_script_hex:armed.redeemHex, redeem_kind:armed.kind,
  });
  // A bare request can name only one recorded output. For an explicit
  // request, ignore siblings but require all records of that coin to agree.
  let out;
  let amount;
  let qualified = request.explicit || reference === undefined;
  for (const row of sources) {
    if (!row) continue;
    const id = explorePageKey(row.tx_id);
    if (!id) {
      if (String(row.tx_id || '').trim().toLowerCase().startsWith(txid)) throw mismatch();
      continue;
    }
    if (id.hash !== txid) continue;
    const point = explorePageKey(row.tx_id, row.outpoint_index);
    if (!point) throw mismatch();
    if (request.explicit && point.key !== request.key) continue;
    if (!id.explicit || point.key === point.hash) qualified = true;
    const candidate = checkedPageLock(row);
    if (out && (!samePoint(out, candidate) || out.address !== candidate.address ||
        out.redeemHex !== candidate.redeemHex || out.kind !== candidate.kind)) throw mismatch();
    if (candidate.amountSompi !== undefined) {
      if (amount !== undefined && amount !== candidate.amountSompi) throw mismatch();
      amount = candidate.amountSompi;
    }
    out = candidate;
  }
  if (!qualified || !out || out.txid !== txid || (suppliedRedeem && out.redeemHex !== suppliedRedeem)) throw mismatch();
  if (amount !== undefined) out.amountSompi = amount;
  try {
    assertSignerForBranch(out.redeemHex, out.kind, branch, signerXonly);
  } catch {
    throw new Error('This wallet key cannot sign the selected branch. Check the lock and the connected account.');
  }
  return out;
}

export function confirmedFollow(previous, candidate, hop) {
  try {
    const next = checkedPageLock(candidate);
    if (!samePoint(next, pagePoint(hop.txId, hop.index)) || next.address !== hop.address || !uint64(hop.amountSompi)) return null;
    if (next.amountSompi !== undefined && next.amountSompi !== hop.amountSompi) return null;
    // A transfer to a different P2SH address need not be a renewal.
    if (hop.hop > 0) {
      const prior = checkedPageLock(previous);
      if (next.kind !== 'deadman' || prior.kind !== 'deadman' ||
          next.program.params.owner !== prior.program.params.owner) return null;
    }
    return {
      tx_id: next.txid, outpoint_index: next.index, address: next.address, redeem_script_hex: next.redeemHex,
      redeem_kind: next.redeemKind, amount_sompi: String(hop.amountSompi), current_balance_sompi: String(hop.amountSompi),
    };
  } catch { return null; }
}

export function recheckPageCoin(coins, selected) {
  const current = coins.find(coin => samePoint(coin, selected));
  if (!current || current.amountSompi !== selected.amountSompi || current.scriptHex !== selected.scriptHex) {
    throw new Error('This output changed or is no longer available. Review the current lock again.');
  }
}

export function reviewRenewal(d, source, signerXonly) {
  if (!d.nextRedeemHex && !d.nextKind) return null;
  const next = readRoomProgram(d.nextRedeemHex);
  if (source.kind !== 'deadman' || d.branch !== 'owner' || next?.kind !== 'deadman' ||
      next.params.owner !== signerXonly || d.nextKind !== 'deadman:' + next.params.lockDaa ||
      expectedP2shScriptHex(hexToBytes(d.nextRedeemHex)) !== p2shScript(d.destination)) {
    throw new Error('The new switch owner, address or deadline does not match the proposed script.');
  }
  return next.params;
}
