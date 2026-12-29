// Offline adapter for Co-sign JSON files. No provider, storage, network or
// private signing inputs. Trust in a coin record must come from outside the file.
import { readSpendJson } from './spendJson.js';
import { assertOpcodeOperation } from './opcodePolicy.js';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, p2shSpkHex, push } from './platform/codec.js';
import { readPushes } from './platform/covenantKit.js';
import {
  readPartial, isContractInput, mergePartials, requestFor, addSignatures, finalBody, toPortable,
} from './platform/partialSpend.js';
import { addressFromScriptHex } from '../wallet/core/txReview.js';
import { callFeeMass, tightCallFee } from './claim/claimCall.js';
import { storageMass, MAX_STORAGE_MASS } from './storageMass.js';

export const FILE_LIMIT = 512 * 1024;
export const OBSERVATION_MS = 15 * 60 * 1000;
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const integer = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const exact = n => typeof n === 'string' && /^(?:0|[1-9]\d{0,15})$/.test(n) && Number.isSafeInteger(Number(n));
const amount = n => typeof n === 'string' && /^[1-9]\d{0,18}$/.test(n) && BigInt(n) <= 2100000000000000000n;
const point = (txid, index) => txid + ':' + index;
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const fields = (obj, allowed) => record(obj) && Object.keys(obj).every(k => allowed.includes(k));
const check = (condition, message) => { if (!condition) throw new Error(message); };

function file(text) {
  check(typeof text === 'string' && text.length <= FILE_LIMIT, 'Choose a JSON file of at most 512 KiB.');
  try { return readSpendJson(text,FILE_LIMIT); }
  catch { throw new Error('Unreadable file. Choose an original JSON export.'); }
}

function verifyFile(data) {
  check(fields(data, ['covex_partial', 'id', 'unsigned', 'sigs']) &&
    data.covex_partial === 1 && hash(data.id) && typeof data.unsigned === 'string' && record(data.sigs),
  'Choose a version 1 Co-sign file with its original spend ID.');
  const sigs = Object.entries(data.sigs);
  check(sigs.length <= 200 && sigs.every(([k, v]) => /^(0|[1-9]\d{0,2})$/.test(k) && typeof v === 'string' && /^[a-f0-9]{128}$/.test(v)),
    'Invalid signature list. Use the original slot numbers and signatures.');
  let read;
  try { read = readPartial(data); }
  catch { throw new Error('The spend ID, transaction or signing slots failed verification.'); }
  check(fields(read.u, ['v','network','tx','plan_inputs','contract_inputs','slots','need','meta']) &&
    Array.isArray(read.u.need) && read.u.need.every(c => fields(c, ['input','min'])) &&
    read.u.slots.every(s => fields(s, ['input','offset','signer','param','sighash','scheme','by','optional'])) &&
    fields(read.u.meta, ['entry','project_id','project','note','made_by','source_address','genesis_ids','created_ms']) &&
    Object.keys(read.u.meta.genesis_ids ?? {}).length === 0,
    'Unknown Co-sign fields or a new covenant binding. Use an original supported export.');
  check(!read.dropped.length, 'At least one signature is invalid. No signatures were imported.');
  return read;
}

function checkWitness(input, slots) {
  const script = input.signatureScript;
  check(typeof script === 'string' && /^(?:[0-9a-f]{2}){1,1650}$/.test(script),
    'Unsupported covenant witness. Only signature slots and public entry selectors are accepted.');
  let items;
  try { items = readPushes(script); }
  catch { throw new Error('The signature script has an incomplete data push.'); }
  check(items.every(item => item.data) && items.map(item => bytesToHex(push(item.data))).join('') === script,
    'The signature script must contain complete, canonical data pushes.');
  const redeem = items.pop()?.data;
  check(redeem?.length && '0000' + p2shSpkHex(redeem) === input.utxo.scriptPublicKey,
    'The redeem script does not match the previous output lock.');
  assertOpcodeOperation(bytesToHex(redeem), {network:'mainnet',operation:'recover'});
  const places = new Set(slots.map(s => s.offset));
  for (const item of items) {
    if (item.op === 65 && places.delete(item.at + 1)) continue;
    check(item.data.length <= 4, 'Unsupported witness arguments. Use a public signature-only path.');
  }
  check(slots.length && !places.size, 'A signer slot does not identify a complete signature push.');
  check(new Set(slots.map(s => s.signer)).size === slots.length, 'A participant is counted twice on one input.');
  // A referenced constant is a consistency check. It cannot prove the
  // semantics or execution of the path, which require an independent node.
  let constants;
  try { constants = new Set(readPushes(redeem).flatMap(x => x.data?.length === 32 ? [bytesToHex(x.data)] : [])); }
  catch { throw new Error('The redeem script has an invalid data push.'); }
  check(slots.every(s => constants.has(s.signer)), 'A signer key is absent from the redeem script.');
}

function verifyCoins(read, evidence) {
  const { tx, plan_inputs:contracts } = read.u;
  check(fields(evidence, ['network','spendId','coins','payloadHex']) && evidence.network === 'mainnet' && evidence.spendId === read.id,
    'The independent record must name this spend ID on Kaspa mainnet.');
  check(fields(tx, ['version','inputs','outputs','subnetworkId','gas','lockTime','payload']) &&
    tx.version === 1 && tx.subnetworkId === '00'.repeat(20) && tx.gas === '0' && exact(tx.lockTime),
    'Only native version 1 transactions with an exact lock time are supported.');
  check(typeof tx.payload === 'string' && /^(?:[0-9a-f]{2}){0,8192}$/.test(tx.payload) &&
    tx.payload === (evidence.payloadHex === undefined ? '' : evidence.payloadHex),
    'Public payload mismatch. Confirm the exact payloadHex independently before reviewing.');
  check(integer(contracts, 48) && contracts > 0 && tx.inputs.length <= 60 && tx.outputs.length <= 49,
    'Select a spend with 1 to 48 contract inputs and at most 60 total inputs and 49 outputs.');
  check(Array.isArray(evidence.coins) && evidence.coins.length === tx.inputs.length,
    'Supply exactly one independent coin record for every input.');
  const coins = new Map();
  for (const c of evidence.coins) {
    check(fields(c, ['txid','index','amountSompi','scriptHex','version','isCoinbase','covenantId']) &&
      hash(c.txid) && integer(c.index, 0xffffffff) && c.version === 0 && c.isCoinbase === false &&
      amount(c.amountSompi) && typeof c.scriptHex === 'string' && (c.covenantId === null || hash(c.covenantId)),
      'Use complete version 0 coin records, exact decimal sompi and an explicit binding or null.');
    const key = point(c.txid, c.index);
    check(!coins.has(key), 'The independent record repeats a coin.');
    coins.set(key, c);
  }
  for (const s of read.slots) {
    check(s.by === 'key' && s.sighash === 1 && s.scheme === 'schnorr', 'Only key slots using Schnorr SIGHASH_ALL are supported.');
    try { schnorr.utils.lift_x(BigInt('0x' + s.signer)); }
    catch { throw new Error('A participant has an invalid Schnorr public key.'); }
  }
  const inputs = tx.inputs.map((i, n) => {
    check(fields(i, ['transactionId','index','sequence','sigOpCount','computeBudget','signatureScript','utxo']) &&
      hash(i.transactionId) && integer(i.index, 0xffffffff) && exact(i.sequence) && i.sigOpCount === 0 &&
      integer(i.computeBudget, 65535) && fields(i.utxo, ['address','amount','scriptPublicKey','blockDaaScore','isCoinbase','covenantId']),
      'Unsupported or ambiguous input fields.');
    const key = point(i.transactionId, i.index);
    const c = coins.get(key);
    check(c && exact(i.utxo.blockDaaScore) && i.utxo.isCoinbase === false && c.amountSompi === i.utxo.amount &&
      '0000' + c.scriptHex === i.utxo.scriptPublicKey && c.covenantId === i.utxo.covenantId,
      'An outpoint, amount, lock or covenant binding differs from the independent record.');
    coins.delete(key);
    const address = addressFromScriptHex(c.scriptHex);
    check(address && (i.utxo.address === null || i.utxo.address === address), 'The input address differs from its script.');
    const slots = read.slots.filter(s => s.input === n);
    const contract = isContractInput(read.u, n);
    if (contract) checkWitness(i, slots);
    else check(!c.covenantId && i.signatureScript === '' && slots.length === 1 && !slots[0].optional,
      'Each fee coin must be unbound and require one signature.');
    return { point:key, contract, address, value:c.amountSompi, scriptHex:c.scriptHex, covenant:c.covenantId, sequence:i.sequence, budget:i.computeBudget, unsignedWitness:i.signatureScript };
  });
  const outputs = tx.outputs.map(o => {
    check(fields(o, ['value','scriptPublicKey','covenant']) && amount(o.value) &&
      typeof o.scriptPublicKey === 'string' && o.scriptPublicKey.startsWith('0000'), 'Unsupported output amount or script version.');
    const scriptHex = o.scriptPublicKey.slice(4);
    assertOpcodeOperation(scriptHex, {network:'mainnet',operation:'construct'});
    const address = addressFromScriptHex(scriptHex);
    check(address, 'An output cannot be decoded into a standard Kaspa address.');
    const c = o.covenant;
    if (c !== undefined) {
      check(fields(c, ['authorizingInput','covenantId']) && integer(c.authorizingInput, inputs.length - 1) &&
        inputs[c.authorizingInput].contract &&
        hash(c.covenantId) && inputs[c.authorizingInput].covenant === c.covenantId,
        'Only continuing bindings to the matching contract input are supported.');
    }
    return { address, scriptHex, value:o.value, covenant:c?.covenantId, from:c?.authorizingInput };
  });
  const total = rows => rows.reduce((a, x) => a + BigInt(x.value), 0n);
  const inputValue = total(inputs);
  const outputValue = total(outputs);
  check(inputValue <= 2100000000000000000n, 'Input total exceeds the supported amount.');
  const fee = inputValue - outputValue;
  const model = {
    payload_hex:tx.payload,
    inputs:tx.inputs.map((i, n) => ({ signature_script_hex:inputs[n].contract ? i.signatureScript : '00'.repeat(66), compute_budget:i.computeBudget })),
    outputs:outputs.map(o => ({ script_public_key_hex:o.scriptHex, covenant:o.covenant })),
  };
  const mass = callFeeMass(model).mass;
  const storage = storageMass(inputs, outputs);
  check(mass <= 100000n && storage <= MAX_STORAGE_MASS, 'Estimated mass exceeds the offline tool limit.');
  check(fee >= tightCallFee(model) && fee <= 5000000n && fee * 10n <= inputValue,
    'Fee outside the offline review limits. Check inputs, outputs and the estimated relay fee.');
  return { inputs, outputs, inputValue:String(inputValue), outputValue:String(outputValue), fee:String(fee), mass:String(mass), storage:String(storage), lockTime:tx.lockTime, payloadHex:tx.payload };
}

function join(read, incoming) {
  check(incoming?.id === read.id, 'The return file belongs to a different spend.');
  const before = Object.keys(read.sigs).length;
  let next;
  if (incoming.covex_partial === 1) {
    const other = verifyFile(incoming);
    check(other.unsigned === read.unsigned, 'The unsigned transaction changed.');
    for (const [k, sig] of Object.entries(other.sigs)) {
      check(!read.sigs[k] || read.sigs[k] === sig, 'The return file conflicts with a verified signature.');
    }
    next = mergePartials(read, other);
  } else {
    check(fields(incoming, ['id','signatures']) && Array.isArray(incoming.signatures) &&
      incoming.signatures.length > 0 && incoming.signatures.length <= read.slots.length &&
      incoming.signatures.every(s => fields(s, ['index','pubkeyHex','signatureHex','scheme','sighashType']) &&
        integer(s.index, read.u.tx.inputs.length - 1) && hash(s.pubkeyHex) &&
        typeof s.signatureHex === 'string' && /^[a-f0-9]{128}$/.test(s.signatureHex) &&
        (s.scheme === undefined || s.scheme === 'schnorr') && (s.sighashType === undefined || s.sighashType === 1)),
      'Choose a Co-sign file or matching external Schnorr SIGHASH_ALL signatures.');
    next = addSignatures(read, incoming.signatures);
  }
  check(Object.keys(next.sigs).length > before, 'No new valid signatures. Keep the current copy.');
  return verifyFile(toPortable(next));
}

// The online planner only cross-checks its own intended inputs and amounts.
// This surface has no signature requests, merges or final transaction export.
export function inspectPartialStructure(spendText, evidenceText) {
  return verifyCoins(verifyFile(file(spendText)),file(evidenceText));
}

// The offline checker cannot discover the current UTXO set. Require a recent
// independent observation for every outpoint and recheck time at each action.
function checkSnapshot(read, evidence) {
  const {observation, coins, ...rest} = evidence ?? {};
  check(fields(observation,['schema','tipHash','tipDaaScore','observedAtMs','synced']) &&
    observation.schema === 'covex.unspent.v1' && observation.synced === true &&
    hash(observation.tipHash) && !/^0+$/.test(observation.tipHash) &&
    exact(observation.tipDaaScore) && observation.tipDaaScore !== '0' &&
    Number.isSafeInteger(observation.observedAtMs) && observation.observedAtMs > 0,
    'Obtain a current independent unspent record from a synchronized mainnet node.');
  const byPoint = new Map(read.u.tx.inputs.map(i=>[point(i.transactionId,i.index),i.utxo.blockDaaScore]));
  check(Array.isArray(coins) && coins.length === byPoint.size, 'Obtain current evidence for every input.');
  const observedScores = new Map();
  const rows = coins.map(row=>{
    check(record(row) && row.unspent === true, 'An input is spent or its status is missing. Check the original outpoint and any successor.');
    const {unspent, blockDaaScore, ...coin} = row;
    const planned = byPoint.get(point(coin.txid,coin.index));
    // Some original plans omit the previous score by writing zero. Require a
    // real score from the independent source and compare known plan scores.
    check(exact(blockDaaScore) && blockDaaScore !== '0' && BigInt(blockDaaScore) <= BigInt(observation.tipDaaScore) &&
      (planned === '0' || planned === blockDaaScore), 'An outpoint or DAA score differs from the independent observation.');
    observedScores.set(point(coin.txid,coin.index),blockDaaScore);
    return coin;
  });
  const overview = verifyCoins(read,{...rest,coins:rows});
  for (const input of overview.inputs) input.blockDaaScore = observedScores.get(input.point);
  const expiresAt = observation.observedAtMs + OBSERVATION_MS;
  let previous = observation.observedAtMs;
  let stale = false;
  function assertCurrent() {
    const current = Date.now();
    stale ||= !Number.isSafeInteger(current) || current < previous || current >= expiresAt;
    previous = current;
    check(!stale,'The independent check expired or the clock changed. Save your copy and obtain a fresh unspent record.');
  }
  assertCurrent();
  return { ...overview, observation:Object.freeze({...observation,expiresAt}), assertCurrent };
}

export function reviewPartial(spendText, evidenceText) {
  const read = verifyFile(file(spendText));
  const overview = checkSnapshot(read, file(evidenceText));
  const signers = [...new Set(read.missing.map(s => s.signer))];
  return {
    ...overview, id:read.id, contracts:read.u.plan_inputs, signers,
    slots:read.slots.map(({ input, signer, signed, optional }) => ({ input, signer, signed, optional:!!optional })),
    counts:read.counts.map(c => ({ ...c })), needed:read.stillNeeded,
    merge(text) {
      overview.assertCurrent();
      const updated = join(read, file(text));
      const merged = reviewPartial(JSON.stringify(toPortable(updated)), evidenceText);
      overview.assertCurrent();
      return merged;
    },
    request(signer) {
      overview.assertCurrent();
      check(!read.complete && read.missing.some(s => s.signer === signer), 'Select a participant still needed for this spend.');
      // The same public key may also occur on a different input whose
      // threshold has already been met. Ask only for outstanding inputs.
      return { id:read.id, ...requestFor({ ...read, slots:read.missing }, signer) };
    },
    partial() { return toPortable(read); },
    checkBody() {
      overview.assertCurrent();
      check(read.complete, 'Additional signatures are required before assembly.');
      const body = finalBody(read, { checkOnly:true });
      // Never pass a source-address hint from untrusted metadata.
      delete body.source_addresses;
      if (read.u.tx.inputs.length > read.u.plan_inputs) {
        body.source_addresses = read.u.tx.inputs.map((i,n) => isContractInput(read.u,n) ? '' : addressFromScriptHex(i.utxo.scriptPublicKey.slice(4)));
      }
      overview.assertCurrent();
      return body;
    },
  };
}
