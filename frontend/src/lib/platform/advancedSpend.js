// Offline preparation only. Every path uses the same canonical document,
// policy checks and later coin checks as the standalone Co-sign page.
import { safeUint, uint64 } from '../exactUint.js';
import { FUNDING_INPUT_COMPUTE_BUDGET } from '../gamePlay.js';
import { addressFromScriptHex } from '../../wallet/core/txReview.js';
import { p2pkSpkHex, p2shSpkHex, hexToBytes } from './codec.js';
import { withCosignWitnesses } from './cosignWitness.js';
import { broadcastBody, cleanPlan, chooseFunding, exactTiming, keylessRequest, walletRequest, MAX_FUNDING_COINS } from './txSign.js';
import { buildPartial, canonical, keyX, partialId, readPartial, toPortable } from './partialSpend.js';
import { cosignBody, inspectCosign, remainingRequest, signingCoverage } from './cosignReview.js';
import { partialSummary } from './cosign.js';

const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fields = (item, allowed) => item && typeof item === 'object' && !Array.isArray(item) &&
  Object.keys(item).every(k => allowed.includes(k));

function explicitCoin(c, index) {
  const point = c?.previous_outpoint;
  const amount = uint64(c?.value_sompi);
  const position = safeUint(point?.index);
  const budget = c?.compute_budget === undefined ? FUNDING_INPUT_COMPUTE_BUDGET : safeUint(c.compute_budget);
  const daa = c?.daa_score === undefined ? 0n : uint64(c.daa_score);
  if (!fields(c, ['previous_outpoint','value_sompi','signer','daa_score','sequence','compute_budget','script_public_key_hex']) ||
      !fields(point, ['transaction_id','index']) || !hash(point.transaction_id) || position === null || position > 0xffffffff ||
      !hash(c.signer) || !amount || budget === null || budget > 65535 || daa === null) {
    throw new Error('Fee input ' + (index + 1) + ' needs a complete outpoint, positive amount, exact budget and public Schnorr owner.');
  }
  const lock = p2pkSpkHex(c.signer);
  if (c.script_public_key_hex !== undefined && c.script_public_key_hex !== lock) {
    throw new Error('Fee input ' + (index + 1) + ' has a lock that does not match the signer.');
  }
  return {
    txid:point.transaction_id, index:position, amount, daa:String(daa),
    address:addressFromScriptHex(lock), signer:c.signer, lock, budget,
    sequence:exactTiming(c.sequence, 'Fee input ' + (index + 1) + ' sequence'),
  };
}

// Exact input mode cannot ignore an alternate amount, version, destination,
// delegation flag or commitment supplied by an incompatible exporter.
function checkFields(plan) {
  for (const [index,input] of plan.inputs.entries()) {
    if (!fields(input, ['previous_outpoint','value_sompi','redeem_hex','script_public_key_hex','daa_score','sequence',
      'compute_budget','covenant_id','sig_slots','min_signatures','unlocking_args','signature_script_hex']) ||
      !fields(input.previous_outpoint, ['transaction_id','index']) ||
      (input.sig_slots !== undefined && (!Array.isArray(input.sig_slots) || input.sig_slots.some(s =>
        !fields(s, ['signer','witness_offset','scheme','sighash','param','optional']) ||
        (s.optional !== undefined && typeof s.optional !== 'boolean'))))) {
      throw new Error('Input ' + (index + 1) + ' has unsupported fields. Check the outpoint, witness and signer slots.');
    }
  }
  if (!Array.isArray(plan.outputs)) throw new Error('Use an ordered array of transaction outputs.');
  for (const [index,out] of plan.outputs.entries()) {
    const binding = out?.covenant;
    if (!fields(out, ['script_public_key_hex','value_sompi','redeem_hex','covenant']) ||
        (binding != null && !fields(binding, binding.genesis === true ?
          ['authorizing_input','genesis'] : ['authorizing_input','covenant_id']))) {
      throw new Error('Output ' + (index + 1) + ' has unsupported fields. Check the lock and binding.');
    }
  }
}

// input_order lists indices in the concatenation of inputs and fee_inputs.
// The public plan always names authorizing inputs by their FINAL position.
// Project those back to the existing planner's order for genesis construction.
function orderedInputs(plan, fees) {
  const order = plan.input_order;
  if (order === undefined) return { plan };
  const count = plan.inputs.length + fees.length;
  if (!fees.length || !Array.isArray(order) || order.length !== count || new Set(order).size !== count ||
      order.some(n => !Number.isInteger(n) || n < 0 || n >= count)) {
    throw new Error('input_order needs each contract and explicit fee input index exactly once.');
  }
  const positions = Array(count);
  order.forEach((old, i) => { positions[old] = i; });
  const outputs = plan.outputs.map((out, n) => {
    const binding = out.covenant;
    if (binding?.authorizing_input == null) return out;
    const i = safeUint(binding.authorizing_input);
    if (i === null || i >= count || order[i] >= plan.inputs.length) {
      throw new Error('Output ' + (n + 1) + ' must reference a contract at its final input position.');
    }
    return { ...out, covenant:{ ...binding, authorizing_input:order[i] } };
  });
  return { plan:{ ...plan, outputs }, order, positions };
}

function applyOrder(unsigned, { order, positions }) {
  const contracts = order.flatMap((source, i) => source < unsigned.plan_inputs ? [i] : []);
  if (contracts.some((i, k) => i !== k)) unsigned.contract_inputs = contracts;
  for (const group of [unsigned.slots, unsigned.need]) {
    for (const item of group) item.input = positions[item.input];
    group.sort((a,b) => a.input - b.input);
  }
}

function reviewed(read, xonly, keyless = null) {
  if (read.dropped.length) throw new Error('The saved copy has invalid signatures. Reopen the original file.');
  const body = keyless || (read.complete ? cosignBody(read, { checkOnly:true }) : null);
  const shape = inspectCosign(read, body?.transaction);
  const request = xonly && !keyless ? remainingRequest(read, xonly) : null;
  const summary = {
    ...partialSummary(read, xonly), mass:shape.mass, storage:shape.storage,
    coverage:signingCoverage(request, read.u.tx.outputs.length),
    sources:shape.inputs.map(c => ({ point:c.point, amount:c.value, covenant:c.covenant })),
  };
  return { read, shape, request, partial:keyless ? null : toPortable(read), summary,
    kind:keyless ? 'keyless' : 'cosign', body };
}

/** Prepare an ordered plan or reopen the exact Co-sign v1 export. No wallet,
 * storage, network, signing or submission. Preserve explicit fee input order
 * and every output. Automatic fee selection needs a connected account. */
export function prepareCosignPlan({ plan, xonly = '', address = '', coins = [] }) {
  if ((xonly && !hash(xonly)) || (address && (!xonly || addressFromScriptHex(p2pkSpkHex(xonly)) !== address))) {
    throw new Error('The wallet address and public signing key do not match.');
  }
  if (plan?.covex_partial !== undefined) {
    if (!fields(plan, ['covex_partial','id','unsigned','sigs']) || !hash(plan.id) ||
        !plan.sigs || Array.isArray(plan.sigs) || typeof plan.sigs !== 'object') {
      throw new Error('Open an original Co-sign v1 file with its spend ID and signatures.');
    }
    return reviewed(readPartial(plan), xonly);
  }
  if (!fields(plan, ['entry','tx_version','network','inputs','outputs','fee_inputs','input_order','funding_sighash','payload_hex','lock_time']) ||
      (plan.tx_version !== undefined && plan.tx_version !== 1) ||
      (plan.network !== undefined && plan.network !== 'mainnet') || !Array.isArray(plan.inputs) || !plan.inputs.length) {
    throw new Error('Use an ordered native mainnet v1 plan with at least one P2SH input, or a full Co-sign file.');
  }
  const explicit = plan.fee_inputs !== undefined;
  if (explicit && (!Array.isArray(plan.fee_inputs) || plan.fee_inputs.length > MAX_FUNDING_COINS)) {
    throw new Error('Use an array of up to 12 explicit fee inputs.');
  }
  const fees = explicit ? plan.fee_inputs.map(explicitCoin) : [];
  checkFields(plan);
  const layout = orderedInputs(plan, fees);
  const normalized = withCosignWitnesses(layout.plan);
  for (const [index,input] of normalized.inputs.entries()) {
    if (input?.script_public_key_hex !== undefined &&
        input.script_public_key_hex !== p2shSpkHex(hexToBytes(input.redeem_hex))) {
      throw new Error('Input ' + (index + 1) + ' redeem script does not match the supplied lock.');
    }
    if (!xonly && input?.sig_slots?.some(s => !s?.signer)) {
      throw new Error('Name each signing key explicitly or connect the intended wallet.');
    }
  }
  const checked = cleanPlan(normalized, xonly, { cosign:true });
  // An external transaction without automatic coin selection already has
  // its fee encoded as the difference. Apply the exact final-witness floor
  // in inspectCosign, without adding the wallet planner's change reserve.
  const funding = explicit || !coins.length ? { coins:fees, change:0n } : chooseFunding(checked, xonly ? coins : []);
  const signingKey = xonly || fees[0]?.signer || keyX(checked.inputs.flatMap(i => i.sig_slots)[0]?.signer || '');
  if (!funding.coins.length && !checked.inputs.some(i => i.sig_slots.length)) {
    // The existing keyless adapter needs a syntactically valid key argument.
    // Its guard rules out wallet inputs, signing slots, change and a wallet
    // genesis. No key is placed into the transaction or public metadata.
    const request = keylessRequest(checked, funding, xonly || '00'.repeat(32));
    const { id, unsigned } = buildPartial({ plan:checked, request, funding, now:0 });
    const read = { id, unsigned, u:JSON.parse(unsigned), slots:[], counts:[], dropped:[], sigs:{}, complete:true };
    const body = broadcastBody(checked, request, null, { checkOnly:true });
    return reviewed(read, xonly, body);
  }
  const request = walletRequest(checked, funding, signingKey, { inputOrder:layout.order });
  const automatic = !explicit && funding.coins.length > 0;
  const initial = buildPartial({ plan:checked, request, funding,
    madeBy:automatic ? xonly : '', walletAddress:automatic ? address : '', now:0 });
  if (!fees.length) return reviewed(readPartial(initial), xonly);

  // walletRequest assumes one owner for auto-selected change. For explicitly
  // provided coins change is always zero. Bind each independent public lock
  // and slot before computing the spend ID or exposing any signing request.
  const unsigned = JSON.parse(initial.unsigned);
  fees.forEach((coin, i) => {
    const n = checked.inputs.length + i;
    const input = unsigned.tx.inputs[layout.positions?.[n] ?? n];
    input.sequence = coin.sequence;
    input.computeBudget = coin.budget;
    input.utxo.scriptPublicKey = '0000' + coin.lock;
    unsigned.slots.find(s => s.input === n).signer = coin.signer;
  });
  if (layout.order) applyOrder(unsigned, layout);
  const text = canonical(unsigned);
  return reviewed(readPartial({ ...initial, unsigned:text, id:partialId(text) }), xonly);
}
