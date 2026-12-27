// Validation for the online Co-sign path. A file ID and valid signatures do
// not establish that the referenced coins exist, or describe the right locks.
import { p2shSpkHex, p2pkSpkHex } from './codec.js';
import { readPushes } from './covenantKit.js';
import { canonical, finalBody, isContractInput, keyX, readPartial, requestFor, toPortable } from './partialSpend.js';
import { exactTiming, kas, MAX_INPUTS, MAX_OUTPUTS, MAX_FUNDING_COINS, MIN_CHANGE_SOMPI, NATIVE_SUBNETWORK } from './txSign.js';
import { estimateSpendFee, FEE_SOMPI_PER_GRAM, genesisCovenantId, relayMass } from '../gamePlay.js';
import { MAX_STORAGE_MASS, storageMass } from '../storageMass.js';
import { invalidatedCoin, pendingCoin } from '../redeemer/coinStatus.js';
import { safeUint } from '../exactUint.js';
import { requestJson } from '../submitCovenantSpend.js';
import { sighashWords } from '../../wallet/core/sighash.js';
import { pendingChain } from '../../wallet/core/pendingChain.js';
import { addressFromScriptHex } from '../../wallet/core/txReview.js';

const isHash = h => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h);
const integer = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
const fields = (o, names) => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every(k => names.includes(k));
const requireRule = (ok, message) => { if (!ok) throw new Error(message); };
const MAX_MASS = 100000;
const LIMIT = 2100000000000000000n;

function amount(value, what) {
  requireRule(typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= LIMIT,
    `${what} needs an exact positive amount in sompi.`);
  return BigInt(value);
}

function lock(value, what) {
  requireRule(typeof value === 'string' && /^0000(?:[0-9a-f]{2})+$/.test(value), `${what} needs a version 0 lock.`);
  const scriptHex = value.slice(4);
  const address = addressFromScriptHex(scriptHex);
  requireRule(address, `${what} has an unreadable lock. Ask for the original script.`);
  return { scriptHex, address };
}

function checkWitness(input, slots, what) {
  const script = input.signatureScript;
  requireRule(typeof script === 'string' && script.length <= 500000 && !(script.length % 2) && /^[0-9a-f]+$/.test(script),
    `${what} needs a complete, correctly encoded witness.`);
  const pieces = readPushes(script);
  const redeem = pieces.pop()?.data;
  requireRule(redeem?.length && '0000' + p2shSpkHex(redeem) === input.utxo.scriptPublicKey,
    `${what} has a redeem script that does not match the previous output lock.`);
  // A 0x41 byte inside an argument or inside the redeem is not a signature push.
  // Non-signature arguments and signature-free branches are permitted.
  const positions = new Set();
  for (const piece of pieces) {
    requireRule(piece.data, `${what} must push its arguments before the redeem script.`);
    if (piece.op === 65) positions.add(piece.at + 1);
  }
  for (const slot of slots) {
    requireRule(positions.delete(slot.offset), `${what} must assign each signature to a separate 65-byte push.`);
  }
}

function bindings(inputs, outputs) {
  const groups = new Map();
  outputs.forEach((output, i) => {
    const c = output.covenant;
    if (c === undefined) return;
    requireRule(fields(c, ['authorizingInput','covenantId']) && integer(c.authorizingInput, inputs.length - 1) && isHash(c.covenantId),
      `Output ${i+1} needs a valid authorizing input and covenant ID.`);
    const a = c.authorizingInput;
    if (inputs[a].covenant === c.covenantId) return;
    if (!groups.has(a)) groups.set(a, []);
    groups.get(a).push([i, output.value, output.scriptHex]);
  });
  for (const [a, group] of groups) {
    const genesis = genesisCovenantId(inputs[a].txid, inputs[a].index, group);
    for (const [i] of group) {
      requireRule(outputs[i].covenant.covenantId === genesis,
        `Output ${i+1} neither continues input ${a+1} nor creates the expected covenant. Check the binding.`);
    }
  }
}

export function remainingSlots(r) {
  const optionalNeeded = new Set(r.counts.filter(c => {
    const required = r.missing.filter(s => s.input === c.input && !s.optional).length;
    return c.min > c.have + required;
  }).map(c => c.input));
  return r.missing.filter(s => !s.optional || optionalNeeded.has(s.input));
}

export function signatureCount(r) {
  const thresholds = new Set(r.counts.map(c => c.input));
  return r.slots.filter(s => !thresholds.has(s.input)).length + r.counts.reduce((sum,c) => sum + c.min, 0);
}

export function remainingRequest(r, xonly, options) {
  if (r.complete) return null;
  return requestFor({ ...r, slots:remainingSlots(r) }, xonly, options);
}

// Keep the site's confirmation and the wallet handoff on the same input
// selection. SINGLE without a corresponding output must say so explicitly.
export function signingCoverage(request, outputCount) {
  return (request?.options.signInputs || []).map(({ index, sighashType, scheme, p2sh }) => {
    const words = sighashWords(sighashType, { inputIndex:index, outputCount });
    const details = sighashType === 1 ? '' : ' ' + words.text;
    return `${p2sh ? 'Contract' : 'Wallet'} input ${index + 1}, ${scheme === 'ecdsa' ? 'ECDSA' : 'Schnorr'} ${words.name.toUpperCase()}.${details}`;
  });
}

/** Inspect the transaction and the exact size of its final witnesses. */
export function inspectCosign(r, final = null) {
  const { tx, plan_inputs:contracts } = r.u;
  requireRule(canonical(r.u) === r.unsigned, 'The spend changed during review. Reopen the original copy.');
  requireRule(Object.keys(r.sigs || {}).every(k => String(Number(k)) === k && r.slots[Number(k)]),
    'A signature does not identify a unique slot. Ask for the original copy.');
  requireRule(fields(tx, ['version','inputs','outputs','subnetworkId','gas','lockTime','payload']) &&
    tx.version === 1 && tx.gas === '0' && tx.subnetworkId === NATIVE_SUBNETWORK &&
    typeof tx.payload === 'string' && /^(?:[0-9a-f]{2}){0,8192}$/.test(tx.payload),
    'Co-sign needs a native Kaspa version 1 spend with an unambiguous transaction.');
  requireRule(exactTiming(tx.lockTime, 'Lock time') === tx.lockTime, 'Use an exact decimal lock time.');
  requireRule(integer(contracts, MAX_INPUTS) && integer(tx.inputs.length - contracts, MAX_FUNDING_COINS) &&
    tx.outputs.length <= MAX_OUTPUTS + 1, 'This spend exceeds the Co-sign input or output limits.');
  requireRule(['entry','project','project_id','note'].every(k => r.u.meta?.[k] == null || typeof r.u.meta[k] === 'string') &&
    r.slots.every(s => ['key','session'].includes(s.by) && (s.param == null || typeof s.param === 'string')),
    'The spend has unreadable rule or signer labels.');
  const points = new Set();
  const inputs = tx.inputs.map((input, i) => {
    const what = `Input ${i+1}`;
    const c = input.utxo;
    requireRule(fields(input, ['transactionId','index','sequence','sigOpCount','computeBudget','signatureScript','utxo']) &&
      isHash(input.transactionId) && integer(input.index, 0xffffffff) && integer(input.computeBudget, 65535) &&
      input.sigOpCount === 0 && exactTiming(input.sequence, what + ' sequence') === input.sequence &&
      fields(c, ['address','amount','scriptPublicKey','blockDaaScore','isCoinbase','covenantId']) &&
      typeof c.blockDaaScore === 'string' && /^(?:0|[1-9]\d{0,19})$/.test(c.blockDaaScore) && c.isCoinbase === false && (c.covenantId == null || isHash(c.covenantId)),
      `${what} has ambiguous coin details or a missing budget. Ask for a corrected spend.`);
    const point = input.transactionId + ':' + input.index;
    requireRule(!points.has(point), `${what} uses a coin twice. Rebuild the spend.`);
    points.add(point);
    const prev = lock(c.scriptPublicKey, what);
    requireRule(!c.address || c.address === prev.address, `${what} has a different address from its lock.`);
    const slots = r.slots.filter(s => s.input === i);
    const contract = isContractInput(r.u, i);
    if (contract) {
      checkWitness(input, slots, what);
      const delegated = new Set(slots.filter(s => s.by === 'session').map(s => keyX(s.signer)));
      requireRule(!slots.some(s => s.by === 'key' && delegated.has(keyX(s.signer))),
        `${what} assigns the same key to the wallet and a session. Use separate signers.`);
      if (r.counts.some(q => q.input === i)) {
        requireRule(new Set(slots.map(s => keyX(s.signer))).size === slots.length, `${what} counts a participant twice in its threshold.`);
      }
    } else {
      requireRule(input.signatureScript === '' && !c.covenantId && slots.length === 1 && slots[0].by === 'key' &&
        slots[0].scheme === 'schnorr' && p2pkSpkHex(slots[0].signer) === prev.scriptHex,
        `${what} needs a plain wallet coin owned by its signer.`);
    }
    const witness = contract ? input.signatureScript : '00'.repeat(66);
    const signed = final ? final.inputs[i].signatureScript : witness;
    requireRule(signed.length === witness.length, `${what} changed size after signing. Rebuild the spend.`);
    return { ...prev, contract, txid:input.transactionId, index:input.index, point, value:amount(c.amount, what), daa:c.blockDaaScore,
      covenant:c.covenantId ?? null, signature_script_hex:signed, compute_budget:input.computeBudget };
  });
  const outputs = tx.outputs.map((output, n) => {
    const what = `Output ${n+1}`;
    requireRule(fields(output, ['value','scriptPublicKey','covenant']), `${what} has conflicting fields.`);
    const prev = lock(output.scriptPublicKey, what);
    return { ...prev, value:amount(output.value, what), script_public_key_hex:prev.scriptHex, covenant:output.covenant };
  });
  bindings(inputs, outputs);
  const total = coins => coins.reduce((sum,c) => sum + c.value, 0n);
  const fee = total(inputs) - total(outputs);
  requireRule(total(inputs) <= LIMIT && fee >= 0n, 'The outputs exceed the available inputs or the input total is invalid.');
  const plan = { inputs, outputs, payload_hex:tx.payload };
  const mass = relayMass(plan);
  const storage = storageMass(inputs, outputs);
  requireRule(mass <= MAX_MASS, 'Estimated relay mass exceeds 100,000. Use fewer inputs or a smaller spend.');
  requireRule(storage <= MAX_STORAGE_MASS, 'Storage mass exceeds 500,000. Increase small outputs or combine coins.');
  requireRule(fee >= BigInt(mass) * BigInt(FEE_SOMPI_PER_GRAM),
    'The fee is too low for the final witnesses. Rebuild the spend with enough fee funding.');
  const estimate = BigInt(estimateSpendFee(plan, { extraOutputs:0 }));
  const excess = fee - estimate;
  // Limit folded change on a wallet-funded spend. A historical contract-only
  // path may have a fixed fee up to the relay cost of a full-size transaction.
  requireRule(excess < MIN_CHANGE_SOMPI || (contracts === inputs.length && fee <= BigInt(MAX_MASS * FEE_SOMPI_PER_GRAM)),
    `The fee includes ${kas(excess)} of unallocated value. Allocate it to an output before signing.`);
  return { inputs, outputs, fee, mass, storage, estimate };
}

export function cosignBody(r, options) {
  const read = readPartial(toPortable(r));
  requireRule(!r.dropped?.length && !read.dropped.length, 'A signature no longer verifies. Reopen the original copy.');
  requireRule(canonical(r.u) === read.unsigned, 'The spend changed during review. Reopen the original copy.');
  const body = finalBody(read, options);
  const { inputs } = inspectCosign(read, body.transaction);
  // A note or source-address hint from an imported file is not proof of ownership.
  delete body.source_addresses;
  if (read.u.plan_inputs < inputs.length) {
    body.source_addresses = inputs.map(c => c.contract ? '' : c.address);
  }
  return body;
}

export async function verifyCosignCoins(r, { signal, fetchImpl, timeoutMs = 18000 } = {}) {
  const { inputs } = inspectCosign(r);
  const groups = new Map();
  for (const c of inputs) {
    if (!groups.has(c.address)) groups.set(c.address, []);
    groups.get(c.address).push(c);
  }
  const queue = [...groups];
  const deadline = Date.now() + timeoutMs;
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  const current = () => {
    signal?.throwIfAborted();
    requireRule(Date.now() < deadline, 'Checking the original coins timed out. Review again when the node responds.');
    pendingChain.assertAvailable(r.u.tx.inputs);
  };
  async function checkGroup() {
    while (queue.length) {
      current();
      const [address, coins] = queue.shift();
      const { ok, body } = await requestJson(`/address/${encodeURIComponent(address)}/utxos`,
        { headers:{ accept:'application/json' }, cache:'no-store' },
        { fetchImpl, signal:controller.signal, timeoutMs:Math.max(1, deadline - Date.now()) });
      current();
      requireRule(ok && Array.isArray(body), 'The node could not confirm the original coins. Check again before signing.');
      const rows = new Map();
      for (const row of body) {
        const id = row?.outpoint;
        if (!isHash(id?.transactionId) || !integer(id.index, 0xffffffff)) continue;
        const key = id.transactionId + ':' + id.index;
        rows.set(key, rows.has(key) ? null : row);
      }
      for (const c of coins) {
        const row = rows.get(c.point);
        const actual = row?.utxoEntry;
        const script = actual?.scriptPublicKey;
        requireRule(row && row.address === address && actual?.amount === String(c.value) && actual.isCoinbase === false &&
          !invalidatedCoin(row) && !invalidatedCoin(actual) && !pendingCoin(row) && !pendingCoin(actual) &&
          typeof actual.blockDaaScore === 'string' && /^[1-9]\d*$/.test(actual.blockDaaScore) &&
          safeUint(actual.blockDaaScore) !== null && (c.daa === '0' || actual.blockDaaScore === c.daa) &&
          script?.version === 0 && script.scriptPublicKey === c.scriptHex && (actual.covenantId ?? null) === c.covenant,
          `Could not match input ${inputs.indexOf(c)+1} to an unspent coin. Check its amount, lock, DAA score and covenant ID or wait for the node to index it.`);
      }
    }
  }
  signal?.addEventListener('abort', abort, { once:true });
  try {
    await Promise.all(Array.from({ length:Math.min(3, queue.length) }, () => checkGroup()));
    current();
  } finally {
    controller.abort();
    signal?.removeEventListener('abort', abort);
  }
}
