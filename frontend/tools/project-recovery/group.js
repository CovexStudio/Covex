// Detached recovery only. Reconstruct from public projects and independent
// prevout records. Never import an arbitrary transaction or retain hash answers.
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { blake2b } from '@noble/hashes/blake2b';
import { hexToBytes as bytes, bytesToHex as hex } from '@noble/hashes/utils';
import { importProject, push } from '../../src/lib/logicProject.js';
import { projectContext, preimageKey } from '../../src/lib/logicSpend.js';
import { memberInputToXonly, encodeKaspaAddress } from '../../src/lib/multiparty/kaspaAddress.js';
import { computeBudgetP2sh, sigopsUpperBound, callFeeMass, tightCallFee } from '../../src/lib/claim/claimCall.js';
import { storageMass, MAX_STORAGE_MASS } from '../../src/lib/storageMass.js';
import { previewSignPskt } from '../../src/wallet/ext/signPskt.js';

export const MAX_GROUP = 8;
export const MAX_RECORD = 32768;
const network = 'mainnet'; // Existing v1 project format and address policy.
const maxSompi = 2100000000000000000n;
const check = (ok, message) => { if (!ok) throw Error(message); };
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const amount = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= maxSompi;
const uint32 = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
const point = row => row.txid + ':' + row.index;
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const freeze = object => {
  if (object && typeof object === 'object' && !Object.isFrozen(object)) {
    Object.values(object).forEach(freeze);
    Object.freeze(object);
  }
  return object;
};
function parse(text) {
  check(typeof text === 'string' && text.length <= MAX_RECORD, 'Select a JSON record of at most 32 KiB.');
  try { return JSON.parse(text); }
  catch { throw Error('Unreadable record. Choose the original JSON file.'); }
}

export function readGroupProject(source) {
  const project = importProject(source, network);
  const { program, keys, address } = projectContext(project, network);
  check(!project.witness.length, 'Only typed projects without raw witness declarations can be combined.');
  check(new Set(Object.values(keys)).size === Object.keys(keys).length, 'Each project participant must have a distinct key.');
  const sigops = sigopsUpperBound(bytes(program.redeem));
  check(sigops !== null && sigops <= 15n, 'This project exceeds the standard 15 signature checks per P2SH input.');
  return { project, program, keys, address, checksum: JSON.parse(source).checksum };
}

function coinsFor(text, count) {
  const data = parse(text);
  check(exact(data, ['network', 'coins']) && data.network === network && Array.isArray(data.coins) &&
    data.coins.length === count, 'Supply one independent Kaspa mainnet coin record per input.');
  const coins = new Map();
  for (const c of data.coins) {
    check(exact(c, ['txid', 'index', 'amountSompi', 'version', 'scriptHex', 'isCoinbase', 'covenantId']) &&
      hash(c.txid) && uint32(c.index) && amount(c.amountSompi) && c.version === 0 && c.isCoinbase === false &&
      c.covenantId === null && typeof c.scriptHex === 'string' && /^aa20[a-f0-9]{64}87$/.test(c.scriptHex),
    'Use unbound v0 P2SH records, lowercase hex, exact decimal sompi, isCoinbase false and covenantId null.');
    check(!coins.has(point(c)), 'The independent record repeats an outpoint.');
    // The intent ID must not depend on key order in an external JSON object.
    coins.set(point(c), {
      txid: c.txid, index: c.index, amountSompi: c.amountSompi, version: 0,
      scriptHex: c.scriptHex, isCoinbase: false, covenantId: null,
    });
  }
  return coins;
}

function readLeg(row, coins, dest, count) {
  check(exact(row, ['source', 'branch', 'txid', 'index', 'amountSompi']) && hash(row.txid) &&
    uint32(row.index) && amount(row.amountSompi), 'Check each transaction ID, output index and whole sompi amount.');
  const { program, keys, address, checksum } = readGroupProject(row.source);
  const path = program.paths[row.branch];
  check(uint32(row.branch) && path?.signers > 0, 'Choose a signed spending path on every input.');
  check(!path.renew && (!path.dest || path.dest === dest), 'All paths must allow the same participant payment. No renewal or successor outputs.');
  check(!path.feeCap || count === 1, 'A fee ceiling in this script requires exactly one input. Recover it separately.');
  const c = coins.get(point(row));
  check(c && c.amountSompi === row.amountSompi && c.scriptHex === program.lock,
    'An outpoint is repeated or its amount or recomputed lock differs from the independent record.');
  coins.delete(point(row));
  const slots = path.stack.map(slot => {
    if (slot.type === 'preimage') return { commitment: preimageKey(slot) };
    check(['signature', 'threshold'].includes(slot.type), 'Unknown witness condition.');
    const ids = slot.type === 'signature' ? [slot.who] : slot.who;
    return { keys: ids.map(id => keys[id]), minimum: slot.required || 1 };
  });
  return { checksum, branch: row.branch, address, coin: c, redeem: program.redeem, slots,
    controls: path.controls, sequence: path.sequence, lock: path.lock,
    exact: path.value, min: path.minOutput, max: path.maxOutput, feeCap: path.feeCap };
}

function answer(commitment, answers) {
  const value = answers[commitment];
  check(typeof value === 'string' && /^(?:[0-9a-f]{2}){0,520}$/i.test(value),
    'Provide the matching preimage as hex, up to 520 bytes.');
  const data = bytes(value);
  const computed = commitment.startsWith('sha256:') ? 'sha256:' + hex(sha256(data)) : hex(blake2b(data, { dkLen: 32 }));
  check(computed === commitment, 'A preimage does not match the selected commitment.');
  return push(data);
}

function witness(leg, answers, signatures) {
  // compileProject already reverses rule order and builds the branch controls.
  // Within each multisig slot the order is the original public-key order.
  const body = leg.slots.map(slot => {
    if (slot.commitment) return answer(slot.commitment, answers);
    if (!signatures) return ('41' + '00'.repeat(64) + '01').repeat(slot.minimum);
    const chosen = slot.keys.filter(key => signatures.has(key)).slice(0, slot.minimum);
    check(chosen.length === slot.minimum, 'An input still needs approvals.');
    return chosen.map(key => push(bytes(signatures.get(key) + '01'))).join('');
  }).join('');
  const script = body + leg.controls.map(item => push(bytes(item))).join('') + push(bytes(leg.redeem));
  check(script.length <= 3300, 'A witness exceeds the 1,650-byte project recovery limit.');
  return script;
}

function terms(legs, dest, scripts) {
  const inputs = scripts.map(script => ({ signature_script_hex: script, compute_budget: computeBudgetP2sh(bytes(script)) }));
  const shape = { inputs, outputs: [{ script_public_key_hex: dest }], payload_hex: '' };
  const mass = callFeeMass(shape);
  const target = tightCallFee(shape);
  const total = legs.reduce((v, leg) => v + BigInt(leg.coin.amountSompi), 0n);
  check(total <= maxSompi && total > target, 'The input total exceeds the supply limit or cannot cover the fee.');
  const output = legs.reduce((n, leg) => {
    const cap = BigInt(leg.exact ?? leg.max ?? maxSompi);
    return cap < n ? cap : n;
  }, total - target);
  const fee = total - output;
  for (const leg of legs) {
    check((!leg.exact || String(output) === leg.exact) && output >= BigInt(leg.min) &&
      (!leg.max || output <= BigInt(leg.max)), 'The single payment cannot meet all selected output conditions.');
    check(!leg.feeCap || fee <= BigInt(leg.feeCap), 'The calculated fee exceeds the path ceiling.');
  }
  check(fee >= target && fee <= target + 1000n && fee <= 5000000n && fee * 10n <= total,
    'The output restrictions would consume too much value as a fee.');
  const storage = storageMass(legs.map(({ coin }) => ({ value: coin.amountSompi, scriptHex: coin.scriptHex })),
    [{ value: output, scriptHex: dest }]);
  check(storage <= MAX_STORAGE_MASS && mass.mass <= 100000n, 'The spend exceeds the offline storage or transaction mass limit.');
  return { total: String(total), fee: String(fee), amount: String(output), mass: String(mass.mass),
    storage, sizes: scripts.map(s => s.length / 2), budgets: inputs.map(i => i.compute_budget) };
}

const inputRequest = index => ({ index, p2sh: true, sighashType: 1 });
function prepare(rows, record, recipient, answers) {
  check(Array.isArray(rows) && rows.length > 0 && rows.length <= MAX_GROUP, 'Select one to eight project inputs.');
  check(typeof recipient === 'string' && /^kaspa:[a-z0-9]{40,90}$/.test(recipient), 'Provide the full Kaspa payment address.');
  const key = memberInputToXonly(recipient, network);
  check(encodeKaspaAddress(bytes(key)) === recipient, 'Verify the exact Kaspa payment address.');
  const dest = '20' + key + 'ac';
  const coins = coinsFor(record, rows.length);
  const legs = rows.map(row => readLeg(row, coins, dest, rows.length));
  const cost = terms(legs, dest, legs.map(leg => witness(leg, answers)));
  const lockTime = legs.reduce((v, leg) => BigInt(leg.lock) > BigInt(v) ? leg.lock : v, '0');
  const tx = {
    version: 1, inputs: legs.map(({ coin, address, sequence }, i) => ({
      transactionId: coin.txid, index: coin.index, sequence,
      sigOpCount: 0, computeBudget: cost.budgets[i], signatureScript: '',
      utxo: { amount: coin.amountSompi, scriptPublicKey: '0000' + coin.scriptHex,
        isCoinbase: false, covenantId: null, address },
    })),
    outputs: [{ value: cost.amount, scriptPublicKey: '0000' + dest }],
    lockTime, gas: '0', subnetworkId: '00'.repeat(20), payload: '',
  };
  const txJsonString = JSON.stringify(tx);
  const { digests } = previewSignPskt({ txJsonString, options: { signInputs: legs.map((_, i) => inputRequest(i)) } });
  const review = { format: 'covex-project-group-v1', network, legs, recipient, cost, tx, digests };
  const id = hex(sha256(new TextEncoder().encode(JSON.stringify(review))));
  return freeze({ review, id, txJsonString });
}

function collect(plan, signatures) {
  check(Array.isArray(signatures) && signatures.length <= MAX_GROUP * 4, 'Invalid number of signatures.');
  const { legs, digests } = plan.review;
  const approvals = legs.map(() => new Map());
  for (const s of signatures) {
    check(exact(s, ['index', 'pubkeyHex', 'signatureHex', 'scheme', 'sighashType']) && uint32(s.index) &&
      legs[s.index]?.slots.some(slot => slot.keys?.includes(s.pubkeyHex)) && hash(s.pubkeyHex) &&
      s.scheme === 'schnorr' && s.sighashType === 1 && typeof s.signatureHex === 'string' &&
      /^[a-f0-9]{128}$/.test(s.signatureHex), 'Expected a Schnorr SIGHASH_ALL signature for a participant on this input.');
    const input = approvals[s.index];
    check(!input.has(s.pubkeyHex), 'Repeated or conflicting approval for the same key and input.');
    check(schnorr.verify(s.signatureHex, digests[s.index].sighashHex, s.pubkeyHex),
      'Invalid signature for this transaction, input or participant.');
    input.set(s.pubkeyHex, s.signatureHex);
  }
  return approvals;
}

function session(plan, signatures) {
  const { review, id, txJsonString } = plan;
  const { legs, tx, cost } = review;
  const approvals = collect(plan, signatures);
  const groups = legs.flatMap((leg, index) => leg.slots.filter(s => s.keys).map(slot => ({
    index, ...slot, signed: slot.keys.filter(key => approvals[index].has(key)),
  })));
  const pending = groups.filter(g => g.signed.length < g.minimum);
  const missing = group => group.keys.filter(k => !group.signed.includes(k));
  const wanted = [...new Set(pending.flatMap(missing))];
  const confirm = consent => check(consent === id, 'Review and confirm this exact spend first.');
  return freeze({
    id, review, groups, wanted, complete: !pending.length, count: signatures.length,
    request(pubkeyHex, consent) {
      confirm(consent);
      check(wanted.includes(pubkeyHex), 'Select a participant still needed on this transaction.');
      const indexes = [...new Set(pending.filter(g => missing(g).includes(pubkeyHex)).map(g => g.index))];
      return { id, pubkeyHex, review, txJsonString, options: { signInputs: indexes.map(inputRequest) } };
    },
    merge(text) {
      const file = parse(text);
      check(exact(file, ['id', 'signatures']) && file.id === id && Array.isArray(file.signatures) &&
        file.signatures.length > 0, 'Use a signature reply for the current review ID.');
      check(file.signatures.every(s => pending.some(g => g.index === s?.index &&
        missing(g).includes(s?.pubkeyHex))), 'Only return approvals for outstanding participant and input pairs.');
      return session(plan, [...signatures, ...file.signatures]);
    },
    partial(consent) {
      confirm(consent);
      return freeze({ id, signatures: [...signatures] });
    },
    assemble(answers, consent) {
      confirm(consent);
      check(!pending.length, 'Each input must independently meet every approval requirement.');
      const signed = collect(plan, signatures);
      const scripts = legs.map((leg, i) => witness(leg, answers, signed[i]));
      const dest = tx.outputs[0].scriptPublicKey.slice(4);
      const checked = terms(legs, dest, scripts);
      check(JSON.stringify(checked) === JSON.stringify(cost) &&
        BigInt(checked.total) === BigInt(tx.outputs[0].value) + BigInt(cost.fee), 'The final payment or fee changed. Start over.');
      return {
        network, check_only: true, transaction: {
          version: 1, inputs: tx.inputs.map((i, index) => ({
            previousOutpoint: { transactionId: i.transactionId, index: i.index },
            signatureScript: scripts[index], sequence: Number(i.sequence), sigOpCount: 0, computeBudget: i.computeBudget,
          })), outputs: [{ amount: cost.amount, scriptPublicKey: { version: 0, scriptPublicKey: dest } }],
          lockTime: Number(tx.lockTime), subnetworkId: tx.subnetworkId, payload: '',
        },
      };
    },
  });
}

export function groupSpend(rows, record, recipient, answers = {}) {
  // The returned closure has no reference to the original files or preimages.
  return session(prepare(rows, record, recipient, answers), []);
}
