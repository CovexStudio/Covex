import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { assertOpcodeOperation, OPCODE_POLICY } from '../opcodePolicy.js';
import { PINNED_SILVERC_SHA256 } from '../scriptDeploy.js';
import { listOpcodes } from "../opcodeListing.js";
// genesisPlan.js (/pt151u). Build the version 1 genesis transaction that
// creates ANY compiled SilverScript covenant on Kaspa: the output pays the compiled P2SH lock
// (a stateless lock as a plain P2SH output, a stateful or covenant-introspecting script bound to a
// KIP-20 covenant id), the rest of the wallet coin(s) return as change, the network fee is the
// node's relay minimum for this exact shape. Pure: no I/O, no keys, no signing. The wallet signs
// the exact transaction built here, the server engine replays it with check_only, and only an
// explicit Send broadcasts it. Covex only lists what the script itself enforces.
import { expectedP2shScriptHex, hexToBytes } from '../redeemer/covenantRedeemer.js';
import { genesisCovenantId, genesisPayloadHex, p2pkScript } from '../gamePlay.js';
import { p2shAddressOf } from './claimModel.js';
import { tightCallFee } from './claimCall.js';
import { uint64, safeUint } from '../exactUint.js';
import { lockedSompiFromKas } from '../deployQuote.js';

const HEX32 = /^[0-9a-f]{64}$/;
const NATIVE_SUBNETWORK = '00'.repeat(20);
const FUNDING_BUDGET = 11;

/** 0.2 KAS: the smallest amount one covenant coin may hold here (the network refuses tiny outputs). */
export const MIN_GENESIS_SOMPI = 20_000_000n;
/** 0.05 KAS: change below this would be refused by the network (storage mass), so it is never made. */
export const MIN_CHANGE_SOMPI = 5_000_000n;
export const MAX_FUNDING_COINS = 8;

const COVENANT_OPS = /\b(OpInputCovenantId|OpCov\w+|OpAuth\w+|validateOutputState\w*|OpOutputCovenantId)\b/;

export const kasText = (sompi) => {
  const s = BigInt(sompi); const w = s / 100000000n; const f = (s % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return f ? `${w}.${f}` : `${w}`;
};

/** KAS text ("1.5") to sompi, or null when it is not an amount with at most 8 decimals. */
export const kasToSompi = lockedSompiFromKas;

/** What a /api/compile answer says about its covenant, in one place. */
export function compileFacts(result) {
  if (result?.language === 'covex-dsl') throw new Error('Covex DSL produces a preview only. Compile a redeem script with explicit spending conditions before funding.');
  if (!result || result.success === false) throw new Error('Compile the covenant first. There is no compiled script to create.');
  const redeemHex = String(result.script_hex || result.redeem_hex || result.contract?.redeem_hex || '').trim().toLowerCase();
  if (!redeemHex || redeemHex.length % 2 || !/^[0-9a-f]+$/.test(redeemHex)) throw new Error('The compile did not return a script to lock coins to.');
  const name = result.contract_name || result.contract?.name || '';
  const span = result.abi?.contracts?.[name]?.compiled?.state_span || result.contract?.state_layout?.state_span || null;
  const stateful = !!(span && Number(span.len) > 0);
  const p2shHex = expectedP2shScriptHex(hexToBytes(redeemHex));
  const given = String(result.p2sh_script_hex || '').toLowerCase();
  if (given && given !== p2shHex) throw new Error('The compiled lock does not match its script. Compile again. Nothing was built.');
  return { redeemHex, p2shHex, contract: name || 'Covenant', stateful, stateSpan: stateful ? { offset: Number(span.offset), len: Number(span.len) } : null, constructorArgs: result.constructor_args || null };
}

/** True when the script must be a KIP-20 covenant output: it keeps state or reads covenant ids. */
export function needsCovenantBinding(facts, source = '') {
  return !!(facts?.stateful || COVENANT_OPS.test(String(source || '')) ||
    listOpcodes(facts?.redeemHex)?.rows.some(row => [0xcb,0xcc,0xcf,0xd0,0xd1,0xd2,0xd3,0xd5,0xd6].includes(row.byte)));
}

const sortDesc = (a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0);

function planShape(facts, bound, nIn, outSompi) {
  const out0 = { script_public_key_hex: facts.p2shHex, value_sompi: String(outSompi), ...(bound ? { covenant: true } : {}) };
  return { inputs: [], outputs: [out0], payload_hex: bound ? genesisPayloadHex(facts.redeemHex) : '', walletInputs: nIn };
}

/**
 * Pick wallet coins and size the fee and change for `amountSompi`.
 * Returns { coins, feeSompi, changeSompi } or throws a sentence the person can act on.
 */
export function pickFunding(coins, amountSompi, facts, bound) {
  const amount = uint64(amountSompi);
  if (amount === null) throw new Error('Enter a whole number of sompi in range.');
  const sorted = (coins || []).map(coin => {
    const value = uint64(coin?.amount);
    if (!value) throw new Error('The wallet returned an invalid funding amount.');
    return { ...coin, amount: value };
  }).sort(sortDesc);
  if (!sorted.length) throw new Error('Your wallet holds no coin that can pay for this. Add KAS to the connected wallet.');
  const total = sorted.reduce((s, c) => s + c.amount, 0n);
  // Smallest single coin that covers it with a clean change first, then the largest coins together.
  const singles = [...sorted].reverse();
  const tries = [];
  for (const c of singles) tries.push([c]);
  for (let n = 2; n <= Math.min(MAX_FUNDING_COINS, sorted.length); n += 1) tries.push(sorted.slice(0, n));
  let best = null;
  for (const set of tries) {
    const plan = planShape(facts, bound, set.length, amount);
    const have = set.reduce((s, c) => s + c.amount, 0n);
    if (uint64(have) === null) continue;
    const oneOutputFee = tightCallFee(plan, { walletInputs: set.length, changeOutputs: 0 });
    if (have === amount + oneOutputFee) {
      best = { coins: set, feeSompi: oneOutputFee, changeSompi: 0n };
      break;
    }
    const fee = tightCallFee(plan, { walletInputs: set.length, changeOutputs: 1 });
    const change = have - amount - fee;
    if (change >= MIN_CHANGE_SOMPI) { best = { coins: set, feeSompi: fee, changeSompi: change }; break; }
  }
  if (!best) {
    const fee = tightCallFee(planShape(facts, bound, 1, amount), { walletInputs: 1, changeOutputs: 1 });
    const need = amount + fee + MIN_CHANGE_SOMPI;
    throw new Error(total < amount + fee
      ? `Your wallet holds ${kasText(total)} KAS. This needs ${kasText(amount + fee)} KAS, which is ${kasText(amount)} locked plus about ${kasText(fee)} for the network. Add KAS or lock less.`
      : `The coins in your wallet cannot make clean change. Add a coin of at least ${kasText(need)} KAS, or lock a different amount.`);
  }
  return best;
}

// Decode the serialized request the wallet will receive. Genesis has one
// funding key, one lock and optional change. No other payee is permitted.
export function reviewGenesisAmounts(json, { coins, xonly, p2shHex, amountSompi, changeSompi, feeSompi }) {
  const fail = () => { throw new Error('Review the funding coins, lock, change and network fee again.'); };
  const tx = JSON.parse(json);
  const own = '0000' + p2pkScript(xonly);
  if (!Array.isArray(tx?.inputs) || !coins.length || tx.inputs.length !== coins.length ||
      !Array.isArray(tx.outputs) || tx.outputs.length !== (changeSompi === 0n ? 1 : 2)) fail();
  let total = 0n;
  const seen = new Set();
  for (const [i, input] of tx.inputs.entries()) {
    const coin = coins[i];
    const id = coin.txid + ':' + coin.index;
    if (seen.has(id) || input?.transactionId !== coin.txid || input.index !== coin.index ||
        input.utxo?.scriptPublicKey !== own || input.utxo.amount !== String(coin.amount) ||
        !uint64(input.utxo.amount)) fail();
    seen.add(id);
    total += BigInt(input.utxo.amount);
  }
  const [lock, change] = tx.outputs;
  if (lock?.scriptPublicKey !== '0000' + p2shHex || lock.value !== String(amountSompi) ||
      !uint64(lock.value) || uint64(total) === null) fail();
  if (tx.outputs.length === 2 && (change?.scriptPublicKey !== own || change.covenant != null ||
      !uint64(change.value) || change.value !== String(changeSompi))) fail();
  const returned = change ? BigInt(change.value) : 0n;
  const fee = total - BigInt(lock.value) - returned;
  if (fee <= 0n || fee !== feeSompi) fail();
  return { debitSompi: total - returned, changeSompi: returned, feeSompi: fee, platformSompi: 0n };
}

// This digest identifies the reviewed incumbent VM, SDK, compiler and byte
// policy. scripts/check-opcode-policy.py verifies it against the release file.
const PROFILE_SHA256 = 'fdd97053b0e0b5b49a59630a831d71d3472fb29f85c3994e4a30074092a54a3b';

export function genesisCompilerIdentity(compile) {
  if (compile.network !== undefined && compile.network !== 'mainnet') {
    throw new Error('Review the network before funding a mainnet lock.');
  }
  const id = compile.compiler_id ?? compile.compiler;
  const sha = compile.compiler_sha256;
  if (id === undefined && sha === undefined && compile.compiler_release === undefined) return 'raw';
  if ((id !== undefined && id !== 'argent' && id !== 'silverscript') ||
      (compile.compiler_release !== undefined && compile.compiler_release !== 'pinned') ||
      sha !== PINNED_SILVERC_SHA256) {
    throw new Error('Recompile with the pinned compiler and review the resulting program before funding.');
  }
  return (id ?? 'silverscript') + '/' + sha;
}

// Detect in-memory changes between review, wallet handoff, check and send.
// Signatures and fresh input checks remain separate requirements.
function genesisReviewBinding(plan) {
  const values = [PROFILE_SHA256, plan.policy, plan.network, plan.operation, plan.compilerIdentity,
    plan.contract, plan.redeemHex, plan.scriptHash, plan.p2shHex, plan.p2shAddress, plan.covenantId,
    plan.stateful, plan.bound, plan.payloadHex, plan.amountSompi, plan.feeSompi, plan.debitSompi,
    plan.changeSompi, plan.platformSompi, plan.coins.length, plan.outputs, plan.txJsonString];
  const wire = JSON.stringify(values, (_, value) => typeof value === 'bigint' ? String(value) : value);
  return bytesToHex(sha256(new TextEncoder().encode(wire)));
}

export function assertGenesisReview(plan) {
  if (plan.policy !== OPCODE_POLICY || plan.network !== 'mainnet' || plan.operation !== 'fund' ||
      plan.reviewBinding !== genesisReviewBinding(plan) || JSON.stringify(plan.tx) !== plan.txJsonString) {
    throw new Error('The funding review changed. Review the current program and fees before approving.');
  }
}

/**
 * The unsigned genesis plan.
 * compile: the /api/compile answer; coins: [{ txid, index, amount: bigint, daa, address }] of the wallet;
 * xonly: the wallet key (32 bytes hex); amountSompi: what the covenant coin holds.
 */
export function buildGenesisPlan({ compile, source = '', amountSompi, coins, xonly, bind = 'auto' }) {
  const facts = compileFacts(compile);
  assertOpcodeOperation(facts.redeemHex, { network: 'mainnet', operation: 'fund' });
  const compilerIdentity = genesisCompilerIdentity(compile);
  const amount = uint64(amountSompi);
  if (amount === null) throw new Error('Enter a whole number of sompi in range.');
  if (amount < MIN_GENESIS_SOMPI) throw new Error(`A covenant coin holds at least ${kasText(MIN_GENESIS_SOMPI)} KAS here, because the network refuses very small coins.`);
  if (!HEX32.test(String(xonly || '').toLowerCase())) throw new Error('Connect a wallet first. It pays for this and receives the change.');
  const key = String(xonly).toLowerCase();
  const bound = bind === 'bound' ? true : bind === 'plain' ? false : needsCovenantBinding(facts, source);
  if (facts.stateful && !bound) throw new Error('A script that keeps state has to be created as a covenant.');
  const pick = pickFunding(coins, amount, facts, bound);
  const first = pick.coins[0];
  const covenantId = bound ? genesisCovenantId(first.txid, first.index, [[0, amount.toString(), facts.p2shHex]]) : '';
  const change = pick.changeSompi;
  const outputs = [{ value_sompi: amount.toString(), script_public_key_hex: facts.p2shHex, ...(bound ? { covenant: { authorizing_input: 0, covenant_id: covenantId } } : {}) }];
  if (change > 0n) outputs.push({ value_sompi: change.toString(), script_public_key_hex: p2pkScript(key) });
  const payloadHex = bound ? genesisPayloadHex(facts.redeemHex) : '';
  const tx = {
    version: 1,
    inputs: pick.coins.map((c) => ({
      transactionId: c.txid, index: c.index, sequence: '0', sigOpCount: 0, computeBudget: FUNDING_BUDGET, signatureScript: '',
      utxo: { address: c.address || null, amount: c.amount.toString(), scriptPublicKey: `0000${p2pkScript(key)}`, blockDaaScore: String(c.daa ?? '0'), isCoinbase: false, covenantId: null },
    })),
    outputs: outputs.map((o) => ({ value: o.value_sompi, scriptPublicKey: `0000${o.script_public_key_hex}`, ...(o.covenant ? { covenant: { authorizingInput: o.covenant.authorizing_input, covenantId: o.covenant.covenant_id } } : {}) })),
    subnetworkId: NATIVE_SUBNETWORK, lockTime: '0', gas: '0', payload: payloadHex,
  };
  const txJsonString = JSON.stringify(tx);
  const amounts = reviewGenesisAmounts(txJsonString, {
    ...pick, xonly: key, p2shHex: facts.p2shHex, amountSompi: amount,
  });
  const p2shAddress = p2shAddressOf(facts.p2shHex.slice(4, 68));
  const plan = {
    policy: OPCODE_POLICY, network: 'mainnet', operation: 'fund', compilerIdentity,
    ok: true, stateful: facts.stateful, bound, covenantId, contract: facts.contract,
    redeemHex: facts.redeemHex, p2shHex: facts.p2shHex, p2shAddress, scriptHash: facts.p2shHex.slice(4, 68),
    amountSompi: amount, ...amounts, coins: pick.coins, outputs, payloadHex,
    tx, txJsonString,
  };
  return { ...plan, reviewBinding: genesisReviewBinding(plan) };
}

/** The wallet request: sign every wallet input, and tell the wallet screen what this is. */
export function genesisSignRequest(plan, { game } = {}) {
  assertOpcodeOperation(plan?.redeemHex, { network: 'mainnet', operation: 'sign' });
  assertGenesisReview(plan);
  return {
    txJsonString: plan.txJsonString,
    inputIndexes: plan.coins.map((_, i) => i),
    options: { signInputs: plan.coins.map((_, i) => ({ index: i, sighashType: 1 })), covexReview: { entry: 'create', game: String(game || plan.contract || ''), ...(plan.covenantId ? { covenantId: plan.covenantId } : {}) } },
  };
}

function signatureAt(signed, index) {
  if (Array.isArray(signed?.signatures)) {
    const s = signed.signatures.find((x) => Number(x.index) === index);
    return s ? String(s.signatureHex ?? s.signature_hex ?? '').toLowerCase() : '';
  }
  const wire = typeof signed === 'string' ? JSON.parse(signed) : signed?.signedJson ? JSON.parse(signed.signedJson) : signed;
  const tx = wire?.transaction || wire?.tx || wire;
  const sigs = Object.values(tx?.inputs?.[index]?.partialSigs || {});
  return sigs.length === 1 ? String(sigs[0]).toLowerCase() : '';
}

/** POST /covenant/broadcast body for the signed genesis (check_only first, then the same body to send). */
export function genesisBroadcastBodyFor(plan, signed, { checkOnly = true, address } = {}) {
  assertGenesisReview(plan);
  const scripts = plan.coins.map((_, i) => {
    const sig = signatureAt(signed, i);
    if (!/^[0-9a-f]{128}$/.test(sig)) throw new Error('The wallet did not return a signature for each of your coins.');
    return `41${sig}01`;
  });
  const req = JSON.parse(plan.txJsonString);
  const transaction = {
    version: 1,
    inputs: req.inputs.map((inp, i) => ({
      previousOutpoint: { transactionId: inp.transactionId, index: Number(inp.index) },
      signatureScript: scripts[i], sequence: Number(inp.sequence ?? 0), sigOpCount: Number(inp.sigOpCount ?? 0), computeBudget: Number(inp.computeBudget),
    })),
    outputs: req.outputs.map((o) => {
      const spk = String(o.scriptPublicKey);
      return { amount: String(o.value), scriptPublicKey: { version: parseInt(spk.slice(0, 4), 16), scriptPublicKey: spk.slice(4) }, ...(o.covenant ? { covenant: { ...o.covenant } } : {}) };
    }),
    lockTime: 0, subnetworkId: NATIVE_SUBNETWORK, payload: req.payload || '',
  };
  return { network: 'mainnet', ...(checkOnly ? { check_only: true } : {}), transaction, ...(address ? { source_addresses: plan.coins.map(() => address) } : {}) };
}

/** The coin a created covenant starts as, for the claim and for the first call. */
export function genesisCoinOf(plan, txid) {
  const amount = uint64(plan.amountSompi);
  if (!amount) throw new Error('Invalid first coin amount.');
  return { tx_id: String(txid || '').toLowerCase(), index: 0,
    value_sompi: safeUint(amount) ?? amount.toString(), covenant_id: plan.covenantId || '' };
}
