// txSign.js (creator platform, gap 1). Turns an unsigned plan from a creator site into a Covex
// Wallet request, adds the person's own coins when the outputs need more than the covenant inputs
// hold, and puts the wallet's signatures back into a POST /covenant/broadcast body.
//
// Generic: any covenant, any entry, and plain genesis (an output with covenant { genesis: true }
// gets the KIP-20 genesis id of the first funding coin). The host shows summarizePlan before the
// wallet opens, and the wallet shows its own review, so a site cannot hide where coins go.
// Nothing here holds or sees a key.
import { safeUint, uint64 } from '../exactUint.js';
import { hexToBytes, bytesToHex, p2shSpkHex, p2pkSpkHex } from './codec.js';
import { estimateSpendFee, genesisCovenantId, FUNDING_INPUT_COMPUTE_BUDGET } from '../gamePlay.js';
import { sighashOf } from '../../wallet/core/sighash.js';
import { pendingChain } from '../../wallet/core/pendingChain.js';
import { requireFundingOutput } from '../p2shSignInputs.js';

const HEX = /^(?:[0-9a-f]{2})*$/;
const HEX32 = /^[0-9a-f]{64}$/;
export const NATIVE_SUBNETWORK = '00'.repeat(20);
export const MIN_CHANGE_SOMPI = 5_000_000n;
export const MAX_INPUTS = 48;
export const MAX_OUTPUTS = 48;
export const MAX_FUNDING_COINS = 12;

const low = (v) => typeof v === 'string' ? v.trim().toLowerCase() : '';
function hexOf(v, what) {
  const h = low(v);
  if (typeof v !== 'string' || !HEX.test(h)) throw new Error(`${what} is not hex.`);
  return h;
}
// The partial-spend and direct submission adapters both emit JSON numbers
// here. Preserve all exact sequence bits. Reject lossy conversions before signing.
export function exactTiming(value, what) {
  const text = String(value ?? 0);
  if (!/^[0-9]{1,20}$/.test(text) || safeUint(value ?? 0) === null) {
    throw new Error(`${what} must be a nonnegative whole number in the exact JSON range (up to 9007199254740991).`);
  }
  return BigInt(text).toString();
}
function sompi(v, what) {
  if (typeof v === 'number' && !Number.isSafeInteger(v)) throw new Error(`${what} needs an exact integer amount. Send sompi as a decimal string.`);
  const s = String(v ?? '').trim();
  if (uint64(v) === null) throw new Error(`${what} must be a whole number of sompi.`);
  return BigInt(s);
}

/** Validates a plan from a site and returns a clean copy (only the fields the host uses). */
export function cleanPlan(raw, walletXonly, { sessionKeys = new Set(), cosign = false } = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('The plan is empty.');
  const me = low(walletXonly);
  const ins = Array.isArray(raw.inputs) ? raw.inputs : [];
  const outs = Array.isArray(raw.outputs) ? raw.outputs : [];
  if (ins.length > MAX_INPUTS) throw new Error(`A plan may spend at most ${MAX_INPUTS} covenant coins.`);
  if (!outs.length || outs.length > MAX_OUTPUTS) throw new Error(`A plan needs 1 to ${MAX_OUTPUTS} outputs.`);
  const spent = new Set();
  const inputs = ins.map((inp, i) => {
    const op = inp?.previous_outpoint || {};
    const txid = low(op.transaction_id);
    if (!HEX32.test(txid)) throw new Error(`Input ${i + 1} needs the coin's transaction id.`);
    const index = safeUint(op.index);
    if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) throw new Error(`Input ${i + 1} output index is not valid.`);
    const point = `${txid}:${index}`;
    if (spent.has(point)) throw new Error(`Input ${i + 1} repeats a covenant coin. Each coin can only be spent once.`);
    spent.add(point);
    const budget = safeUint(inp.compute_budget);
    if (!Number.isInteger(budget) || budget < 0 || budget > 0xffff) throw new Error(`Input ${i + 1} needs a compute budget from 0 to 65535.`);
    const cid = inp.covenant_id ? low(inp.covenant_id) : null;
    if (inp.covenant_id && !HEX32.test(cid)) throw new Error(`Input ${i + 1} covenant id is not 64 hex characters.`);
    if (inp.daa_score != null && uint64(inp.daa_score) === null) throw new Error(`Input ${i+1} has an invalid DAA score.`);
    const script = hexOf(inp.signature_script_hex, `Input ${i + 1} signature script`);
    const bytes = hexToBytes(script);
    const slots = (Array.isArray(inp.sig_slots) ? inp.sig_slots : []).map((s) => {
      const at = safeUint(s?.witness_offset);
      const signer = s?.signer ? low(s.signer) : '';
      if (s?.signer && !signer) throw new Error(`Input ${i+1} needs an exact signer key.`);
      // Wallet stream G10: a slot may name its signature type and scheme. ECDSA slots name the
      // 33 byte compressed key; the wallet's own slot is the one whose x coordinate is the wallet key.
      const scheme = s?.scheme === undefined || s?.scheme === null || s?.scheme === '' ? 'schnorr' : String(s.scheme).toLowerCase();
      if (scheme !== 'schnorr' && scheme !== 'ecdsa') throw new Error(`Input ${i + 1} signature slot asks for ${scheme}. Use schnorr or ecdsa.`);
      if (signer && scheme === 'schnorr' && !HEX32.test(signer)) throw new Error(`Input ${i + 1} schnorr signer must be a 32 byte key.`);
      if (signer && scheme === 'ecdsa' && !/^0[23][0-9a-f]{64}$/.test(signer)) throw new Error(`Input ${i + 1} ecdsa signer must be a 33 byte compressed key.`);
      let sighash;
      try { sighash = sighashOf(s?.sighash); } catch (e) { throw new Error(`Input ${i + 1}: ${e.message}`, { cause: e }); }
      const keyX = scheme === 'ecdsa' && signer ? signer.slice(2) : signer;
      const mine = !signer || keyX === me;
      const bySession = !!signer && !mine && scheme === 'schnorr' && sessionKeys.has(signer);
      if (!mine && !bySession && !cosign) throw new Error(`Input ${i + 1} needs a signature from another key, so your wallet cannot complete it alone. Pass it on with Covex.tx.partial.`);
      if (!Number.isInteger(at) || at < 1 || at + 65 > bytes.length || bytes[at - 1] !== 0x41 || bytes.slice(at, at + 65).some((b) => b !== 0)) {
        throw new Error(`Input ${i + 1} signature slot is not an empty 65 byte push.`);
      }
      const by = bySession ? 'session' : mine ? 'wallet' : 'other';
      return {
        param: String(s?.param || 'sig').slice(0, 40),
        witness_offset: at,
        signer: by === 'wallet' ? (scheme === 'ecdsa' && signer ? signer : me) : signer,
        by,
        ...(sighash !== 1 ? { sighash } : {}),
        ...(scheme !== 'schnorr' ? { scheme } : {}),
        ...(cosign && s?.optional === true ? { optional: true } : {}),
      };
    });
    if (new Set(slots.map(slot => slot.witness_offset)).size !== slots.length) {
      throw new Error(`Input ${i + 1} assigns the same signature slot more than once.`);
    }
    // Wallet stream G2: an M of N rule. `min_signatures` says how many of this coin's slots must
    // be signed; the slots marked optional may stay empty once that many are in.
    let minSigned = null;
    if (inp.min_signatures !== undefined && inp.min_signatures !== null) {
      minSigned = safeUint(inp.min_signatures);
      if (!cosign) throw new Error(`Input ${i + 1} names min_signatures, which only a co-signed spend (Covex.tx.partial) uses.`);
      if (!Number.isInteger(minSigned) || minSigned < 1 || minSigned > slots.length) throw new Error(`Input ${i + 1} min_signatures must be from 1 to its number of signature slots.`);
      const required = slots.filter((x) => !x.optional).length;
      if (required > minSigned) throw new Error(`Input ${i + 1} has more required slots than min_signatures.`);
    } else if (slots.some((x) => x.optional)) throw new Error(`Input ${i + 1} has optional slots, so it needs min_signatures.`);
    return {
      previous_outpoint: { transaction_id: txid, index },
      redeem_hex: hexOf(inp.redeem_hex, `Input ${i + 1} redeem`),
      signature_script_hex: script,
      value_sompi: sompi(inp.value_sompi, `Input ${i + 1} value`).toString(),
      compute_budget: budget,
      sequence: exactTiming(inp.sequence, `Input ${i + 1} sequence`),
      daa_score: String(uint64(inp.daa_score) ?? 0),
      covenant_id: cid,
      sig_slots: slots,
      ...(minSigned !== null ? { min_signatures: minSigned } : {}),
    };
  });
  let genesis = 0;
  const outputs = outs.map((o, n) => {
    const spk = hexOf(o?.script_public_key_hex, `Output ${n + 1} script`);
    if (!spk) throw new Error(`Output ${n + 1} has no script.`);
    if (o.redeem_hex && p2shSpkHex(hexToBytes(hexOf(o.redeem_hex, `Output ${n + 1} redeem`))) !== spk) throw new Error(`Output ${n + 1} does not lock to the redeem it names.`);
    let covenant = null;
    if (o.covenant && o.covenant.genesis === true) {
      // A new covenant id from one input's outpoint: a plan input (a parent spawning a child)
      // or, when none is named, the first wallet funding coin.
      const a = o.covenant.authorizing_input;
      if (a != null && (safeUint(a) === null || safeUint(a) >= inputs.length)) throw new Error(`Output ${n + 1} genesis input is outside the plan inputs.`);
      covenant = a === undefined || a === null ? { genesis: true } : { genesis: true, authorizing_input: Number(a) };
      if (covenant.authorizing_input === undefined) genesis += 1;
    }
    else if (o.covenant) {
      const a = safeUint(o.covenant.authorizing_input);
      const c = low(o.covenant.covenant_id);
      if (!Number.isInteger(a) || a < 0 || a >= inputs.length || !HEX32.test(c)) throw new Error(`Output ${n + 1} covenant binding is not valid.`);
      covenant = { authorizing_input: a, covenant_id: c };
    }
    return { script_public_key_hex: spk, value_sompi: sompi(o.value_sompi, `Output ${n + 1} value`).toString(), ...(covenant ? { covenant } : {}), ...(o.redeem_hex ? { redeem_hex: low(o.redeem_hex) } : {}) };
  });
  const lock = exactTiming(raw.lock_time, 'The lock time');
  const payload = hexOf(raw.payload_hex || '', 'The payload');
  if (payload.length > 2 * 8192) throw new Error('The payload is larger than 8 KB.');
  let fundingSighash;
  try { fundingSighash = sighashOf(raw.funding_sighash); } catch (e) { throw new Error(`Funding coins: ${e.message}`, { cause: e }); }
  if ((fundingSighash & 0x07) === 0x02) throw new Error('Your own wallet coins are never signed without their outputs.');
  return { tx_version: 1, entry: String(raw.entry || '').slice(0, 60), inputs, outputs, lock_time: lock, payload_hex: payload, genesis, ...(fundingSighash !== 1 ? { funding_sighash: fundingSighash } : {}) };
}

/**
 * True when the plan carries at least one signature slot and every slot belongs to this
 * project's session keys. A plan with no slots at all (for example a join that only adds
 * coins from the wallet) is not session only: the wallet funds it.
 */
export function isSessionOnlyPlan(raw, sessionKeys) {
  const ins = Array.isArray(raw?.inputs) ? raw.inputs : [];
  const slots = ins.flatMap((i) => (Array.isArray(i?.sig_slots) ? i.sig_slots : []));
  return ins.length > 0 && slots.length > 0 && slots.every((x) => sessionKeys.has(String(x?.signer || '').toLowerCase()));
}

/** The network fee for a plan plus `coins` funding inputs and one change output. */
export function feeFor(plan, coins) {
  return BigInt(estimateSpendFee({ ...plan, funding_input_compute_budget: FUNDING_INPUT_COMPUTE_BUDGET }, { extraInputs: coins, extraOutputs: coins ? 1 : 0 }));
}

/**
 * Chooses funding coins (largest first) so that inputs cover outputs plus the fee, with change
 * back when it is at least 0.05 KAS; smaller change goes to the fee. A genesis output always needs
 * at least one funding coin (its id comes from that coin).
 */
export function chooseFunding(plan, coins) {
  const inSum = plan.inputs.reduce((s, i) => s + BigInt(i.value_sompi), 0n);
  const outSum = plan.outputs.reduce((s, o) => s + BigInt(o.value_sompi), 0n);
  const need0 = outSum + feeFor(plan, 0) - inSum;
  if (need0 <= 0n && !plan.genesis) return { coins: [], change: 0n, fee: inSum - outSum, fromWallet: 0n };
  const assigned = new Set(plan.inputs.map(i => i.previous_outpoint.transaction_id + ':' + i.previous_outpoint.index));
  const sorted = [...coins].filter(c => {
    if (!HEX32.test(c?.txid) || !Number.isInteger(c.index) || c.index < 0 || c.index > 0xffffffff ||
        (c.daa != null && safeUint(c.daa) === null)) throw new Error('Refresh the wallet for a valid funding coin.');
    const key = c.txid + ':' + c.index;
    if (assigned.has(key)) throw new Error('Duplicate funding coin. Refresh the wallet before building the transaction.');
    assigned.add(key);
    if (typeof c.amount !== 'bigint' || c.amount <= 0n || c.amount > 2100000000000000000n) {
      throw new Error('Refresh the wallet for an exact funding amount.');
    }
    return true;
  }).sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : 0));
  const set = [];
  let sum = 0n;
  for (const c of sorted) {
    set.push(c); sum += c.amount;
    const fee = feeFor(plan, set.length);
    const left = inSum + sum - outSum - fee;
    if (left >= 0n) {
      const change = left >= MIN_CHANGE_SOMPI ? left : 0n;
      return { coins: set, change, fee: fee + (left - change), fromWallet: sum - change };
    }
    if (set.length >= MAX_FUNDING_COINS) break;
  }
  throw new Error('Your wallet does not hold enough KAS for this step and its network fee.');
}

/** What the person reads before the wallet opens: every output, where it goes, and the totals. */
export function summarize(plan, funding, walletXonly) {
  const mine = p2pkSpkHex(walletXonly);
  const rows = plan.outputs.map((o, n) => {
    const spk = o.script_public_key_hex;
    let to = 'another script';
    if (spk === mine) to = 'your wallet';
    else if (/^aa20[0-9a-f]{64}87$/.test(spk)) to = o.covenant ? (o.covenant.genesis ? 'a new covenant coin' : 'a covenant coin') : 'a script address';
    else if (/^20[0-9a-f]{64}ac$/.test(spk)) to = 'another wallet';
    return { n: n + 1, sompi: BigInt(o.value_sompi), to, spk };
  });
  // Funds that leave the event's coins for wallets (the person's own or others) while the wallet adds nothing
  // of its own: a payout, a cancel, a profit claim. The review says so plainly before Covex Wallet opens.
  const outToWallets = rows.filter((r) => /^20[0-9a-f]{64}ac$/.test(r.spk)).reduce((s, r) => s + r.sompi, 0n);
  if (funding.change > 0n) rows.push({ n: rows.length + 1, sompi: funding.change, to: 'your wallet (change)', spk: mine });
  const toOthers = rows.filter((r) => r.spk !== mine && !/^aa20/.test(r.spk)).reduce((s, r) => s + r.sompi, 0n);
  const movesFunds = plan.inputs.length > 0 && funding.fromWallet === 0n && outToWallets > 0n;
  return { rows, fromWallet: funding.fromWallet, networkFee: funding.fee, toOthers, coinsSpent: plan.inputs.length, outToWallets, movesFunds };
}

/** The signPskt request: { txJsonString, options: { signInputs, covexReview } }. */
export function walletRequest(plan, funding, walletXonly, options) {
  const request = unsignedRequest(plan, funding, walletXonly, options);
  if (!request.needsWallet && !plan.inputs.some(inp => inp.sig_slots.some(x => x.by === 'session' || x.by === 'other'))) {
    throw new Error('This plan has nothing for your wallet to sign. Send it as it is.');
  }
  return request;
}

// A keyless Studio action still needs a complete, checked, human-readable
// transaction. Never prompt for a wallet signature on this path.
export function keylessRequest(plan, funding, walletXonly) {
  if (funding.coins.length || plan.genesis || !plan.inputs.length || plan.inputs.some(i => i.sig_slots.length)) {
    throw new Error('This transaction requires a wallet review.');
  }
  return unsignedRequest(plan, funding, walletXonly);
}

function unsignedRequest(plan, funding, walletXonly, { project = '', note = '', inputOrder } = {}) {
  const me = low(walletXonly);
  if (!HEX32.test(me)) throw new Error('The wallet key is not 32 bytes of hex.');
  const inputs = plan.inputs.map((inp) => ({
    transactionId: inp.previous_outpoint.transaction_id,
    index: inp.previous_outpoint.index,
    sequence: inp.sequence,
    sigOpCount: 0,
    computeBudget: inp.compute_budget,
    signatureScript: inp.signature_script_hex,
    utxo: { address: null, amount: inp.value_sompi, scriptPublicKey: `0000${p2shSpkHex(hexToBytes(inp.redeem_hex))}`, blockDaaScore: inp.daa_score, isCoinbase: false, covenantId: inp.covenant_id },
  }));
  const first = plan.inputs.length;
  for (const c of funding.coins) {
    inputs.push({ transactionId: c.txid, index: c.index, sequence: '0', sigOpCount: 0, computeBudget: FUNDING_INPUT_COMPUTE_BUDGET, signatureScript: '', utxo: { address: c.address || null, amount: c.amount.toString(), scriptPublicKey: `0000${p2pkSpkHex(me)}`, blockDaaScore: String(c.daa ?? '0'), isCoinbase: false, covenantId: null } });
  }
  // The planner may have read the wallet coins before a competing spend.
  // Check all outpoints together, including covenant and session-only ones.
  pendingChain.assertAvailable(inputs);
  // Genesis ids, one per authorizing input: hash of that outpoint and the outputs it authorizes.
  const groups = new Map();
  plan.outputs.forEach((o, n) => {
    if (!o.covenant?.genesis) return;
    const a = o.covenant.authorizing_input ?? first;
    if (!groups.has(a)) groups.set(a, []);
    groups.get(a).push([n, o.value_sompi, o.script_public_key_hex]);
  });
  const ids = new Map();
  for (const [a, bound] of groups) {
    let op;
    if (a < first) op = plan.inputs[a].previous_outpoint;
    else {
      const c = funding.coins[a - first];
      if (!c) throw new Error('A new covenant coin needs a funding coin from your wallet.');
      op = { transaction_id: c.txid, index: c.index };
    }
    ids.set(a, genesisCovenantId(op.transaction_id, op.index, bound));
  }
  const genesisId = ids.get(first) || (ids.size ? [...ids.values()][0] : null);
  const outputs = plan.outputs.map((o) => {
    let cov = null;
    if (o.covenant?.genesis) { const a = o.covenant.authorizing_input ?? first; cov = { authorizingInput: a, covenantId: ids.get(a) }; }
    else if (o.covenant) cov = { authorizingInput: o.covenant.authorizing_input, covenantId: o.covenant.covenant_id };
    return { value: o.value_sompi, scriptPublicKey: `0000${o.script_public_key_hex}`, ...(cov ? { covenant: cov } : {}) };
  });
  if (funding.change > 0n) outputs.push({ value: funding.change.toString(), scriptPublicKey: `0000${p2pkSpkHex(me)}` });
  const signInputs = [];
  plan.inputs.forEach((inp, i) => {
    const mine = inp.sig_slots.filter((x) => x.by === 'wallet');
    if (!mine.length) return;
    const kinds = new Set(mine.map((x) => `${x.sighash || 1}:${x.scheme || 'schnorr'}`));
    if (kinds.size > 1) throw new Error(`Input ${i + 1} asks your wallet for two different kinds of signature. Use one kind per coin.`);
    const t = mine[0].sighash || 1;
    const sc = mine[0].scheme || 'schnorr';
    // Audit W-05: every plan input is a covenant coin locked to the script hash of its redeem
    // (see the inputs above), so the wallet is told to insist on the 35 byte p2sh lock.
    signInputs.push({ index: i, sighashType: t, ...(sc !== 'schnorr' ? { scheme: sc } : {}), p2sh: true });
  });
  const fundingType = sighashOf(plan.funding_sighash);
  funding.coins.forEach((_, k) => {
    signInputs.push({ index: first + k, sighashType: fundingType });
  });
  let ordered = inputs;
  if (inputOrder !== undefined) {
    if (!Array.isArray(inputOrder) || inputOrder.length !== inputs.length || new Set(inputOrder).size !== inputs.length ||
        inputOrder.some(i => !Number.isInteger(i) || i < 0 || i >= inputs.length)) {
      throw new Error('Invalid transaction input order.');
    }
    ordered = inputOrder.map(i => inputs[i]);
    for (const o of outputs) {
      if (o.covenant) o.covenant.authorizingInput = inputOrder.indexOf(o.covenant.authorizingInput);
    }
    for (const entry of signInputs) entry.index = inputOrder.indexOf(entry.index);
    signInputs.sort((a,b) => a.index - b.index);
  }
  // SINGLE coverage is positional. Validate against the same final order the
  // signer will review, including when a fee input comes before a contract.
  for (const entry of signInputs) {
    if (!entry.p2sh) requireFundingOutput(entry.index, entry.sighashType, outputs.length);
  }
  const bound = outputs.find((o) => o.covenant);
  const tx = { version: 1, inputs:ordered, outputs, subnetworkId: NATIVE_SUBNETWORK, lockTime: plan.lock_time, gas: '0', payload: plan.payload_hex };
  return {
    txJsonString: JSON.stringify(tx),
    genesisId,
    genesisIds: Object.fromEntries(inputOrder ? [...ids].map(([i,id]) => [inputOrder.indexOf(i), id]) : ids),
    needsWallet: signInputs.length > 0,
    options: { signInputs, covexReview: { entry: plan.entry || 'creator page step', game: String(project || ''), ...(bound ? { covenantId: bound.covenant.covenantId } : {}), ...(note ? { args: [{ name: 'Purpose', type: 'text', value: String(note) }] } : {}) } },
  };
}

function signaturesFrom(signed) {
  if (Array.isArray(signed?.signatures)) return signed.signatures.map((s) => ({ index: safeUint(s.index), hex: low(s.signatureHex ?? s.signature_hex ?? s.signature) }));
  const wire = typeof signed === 'string' ? JSON.parse(signed) : (signed?.signedJson ? JSON.parse(signed.signedJson) : signed);
  const tx = wire?.transaction || wire?.tx || wire;
  const out = [];
  (tx?.inputs || []).forEach((inp, index) => {
    const sigs = inp && inp.partialSigs ? Object.values(inp.partialSigs) : [];
    if (sigs.length === 1) out.push({ index, hex: low(sigs[0]) });
  });
  return out;
}

/** The POST /covenant/broadcast body. Every slot and funding input must come back signed. */
export function broadcastBody(plan, request, signed, { walletAddress = '', checkOnly = false, sessionSigs = {} } = {}) {
  const tx = JSON.parse(request.txJsonString);
  const sigs = new Map();
  for (const { index, hex } of signed ? signaturesFrom(signed) : []) {
    if (sigs.has(index) || !request.options.signInputs.some(input => input.index === index)) {
      throw new Error('Unexpected or duplicate signature. Review the inputs again.');
    }
    sigs.set(index, hex);
  }
  const inputs = tx.inputs.map((inp, i) => {
    const sig = sigs.get(i);
    let script;
    if (i < plan.inputs.length) {
      const p = plan.inputs[i];
      const bytes = hexToBytes(p.signature_script_hex);
      for (const slot of p.sig_slots) {
        const sg = slot.by === 'session' ? sessionSigs[slot.signer]?.get(i) : sig;
        if (!sg || !/^[0-9a-f]{128}$/.test(sg)) throw new Error(`Input ${i + 1} came back without ${slot.by === 'session' ? 'its session key signature' : 'a wallet signature'}.`);
        bytes.set(hexToBytes(sg), slot.witness_offset);
        bytes[slot.witness_offset + 64] = slot.sighash || 0x01;
      }
      script = bytesToHex(bytes);
    } else {
      if (!sig || !/^[0-9a-f]{128}$/.test(sig)) throw new Error(`Funding input ${i + 1} came back unsigned.`);
      script = `41${sig}${(plan.funding_sighash || 1).toString(16).padStart(2, '0')}`;
    }
    return { previousOutpoint: { transactionId: inp.transactionId, index: Number(inp.index) }, signatureScript: script, sequence: Number(inp.sequence), sigOpCount: 0, computeBudget: Number(inp.computeBudget) };
  });
  const outputs = tx.outputs.map((o) => ({ amount: String(o.value), scriptPublicKey: { version: 0, scriptPublicKey: o.scriptPublicKey.slice(4) }, ...(o.covenant ? { covenant: { authorizingInput: o.covenant.authorizingInput, covenantId: o.covenant.covenantId } } : {}) }));
  const body = { network: 'mainnet', ...(checkOnly ? { check_only: true } : {}), transaction: { version: 1, inputs, outputs, lockTime: Number(tx.lockTime), subnetworkId: NATIVE_SUBNETWORK, payload: tx.payload } };
  if (walletAddress && inputs.length > plan.inputs.length) body.source_addresses = inputs.map((_, i) => (i < plan.inputs.length ? '' : walletAddress));
  return body;
}

/** Plain text for a sompi amount. */
export function kas(s) {
  const v = BigInt(s);
  const f = (v % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return `${v / 100000000n}${f ? `.${f}` : ''} KAS`;
}
