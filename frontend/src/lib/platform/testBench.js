// testBench.js. Runs a creator's own test cases on the Kaspa engine
// through POST /api/covenant/exec: any entry, typed arguments, signatures from named test keys that
// really sign the simulated transaction, the coin amount, the lock time and the outputs (the same
// covenant, the same covenant with new state, or any redeem). Nothing is broadcast. Knows no kind.
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { inRequestWindow } from '../approvalWindow.js';
import { apiUrl } from '../apiBase.js';
import { estimateSpendFee } from '../gamePlay.js';
import {
  contractOf, witness, fillSig, redeemWithState, stateOfRedeem, p2shLock, push, hexToBytes, bytesToHex, typeOf,
} from './covenantKit.js';
import { encodeValue, shapeOf, sourceContext, listFromText } from '../ctorValues.js';

export const SOMPI = 100_000_000n;
export const DEFAULT_KEYS = ['alice', 'bob', 'carol'];

/** A test key from its name. Test keys are public knowledge and only ever sign simulations. */
export function testKey(label) {
  const name = String(label || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,24}$/.test(name)) throw new Error('A test key name is 1 to 24 letters, digits, dash or underscore.');
  const sk = sha256(new TextEncoder().encode(`covex test key:${name}`));
  return { name, secret: sk, pubkey: bytesToHex(schnorr.getPublicKey(sk)) };
}

export function signWith(label, sighashHex) {
  const k = testKey(label);
  return `${bytesToHex(schnorr.sign(hexToBytes(sighashHex), k.secret, new Uint8Array(32)))}01`;
}

export function kasToSompi(text) {
  const t = String(text ?? '').trim();
  if (!/^[0-9]{1,9}(\.[0-9]{1,8})?$/.test(t)) throw new Error(`Write an amount like 1.5, not "${t}".`);
  const [w, f = ''] = t.split('.');
  return BigInt(w) * SOMPI + BigInt((f + '00000000').slice(0, 8));
}

export function kasText(sompi) {
  const v = BigInt(sompi);
  const w = v / SOMPI;
  const f = (v % SOMPI).toString().padStart(8, '0').replace(/0+$/, '');
  return f ? `${w}.${f}` : `${w}`;
}

/** The constructor parameters of `contract Name(type a,...)`, each with its shape resolved
 *  against the same source (structs, constant sizes) for the shared encoder (buildform G1). */
export function ctorParamsOf(source) {
  const s = String(source || '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  const m = s.match(/\bcontract\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/);
  if (!m) return [];
  const ctx = sourceContext(source);
  return m[2].split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const parts = x.split(/\s+/);
    const name = parts.pop();
    const param = { name, type: parts.join('') };
    Object.defineProperty(param, 'shape', { value: shapeOf(param.type, ctx), enumerable: false });
    return param;
  });
}

/** A compile argument back to text for a form, so the bench starts from Build's own values.
 *  Flat lists read as "a, b"; nested lists and structs as JSON, which the bench reads back. */
export function ctorText(arg) {
  if (!arg || typeof arg !== 'object') return '';
  const v = arg.value !== undefined ? arg.value : arg.data;
  if (arg.kind === 'bytes' && Array.isArray(v)) return bytesToHex(Uint8Array.from(v));
  if (arg.kind === 'array' && Array.isArray(v)) {
    const flat = v.every((x) => !x || typeof x !== 'object' || x.kind === 'bytes' || x.kind === 'int' || x.kind === 'byte' || x.kind === 'bool' || x.kind === 'text');
    if (flat) return v.map((x) => ctorText(x && typeof x === 'object' ? x : { kind: 'int', value: x })).join(', ');
    return JSON.stringify(plainOf(arg));
  }
  if (arg.kind === 'object') return JSON.stringify(plainOf(arg));
  return v === undefined || v === null ? '' : String(v);
}

function plainOf(arg) {
  if (!arg || typeof arg !== 'object' || typeof arg.kind !== 'string') return arg;
  const v = arg.value !== undefined ? arg.value : arg.data;
  if (arg.kind === 'bytes' && Array.isArray(v)) return bytesToHex(Uint8Array.from(v));
  if (arg.kind === 'array' && Array.isArray(v)) return v.map(plainOf);
  if (arg.kind === 'object' && v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plainOf(x)]));
  return v;
}

/** Replaces every "key:alice" wherever a public key goes (also inside lists and structs) with the key. */
function withTestKeys(shape, raw, keyFor) {
  if (shape?.k === 'bytes' && typeof raw === 'string' && raw.trim().startsWith('key:')) return keyFor(raw.trim().slice(4));
  if (shape?.k === 'array') {
    const list = Array.isArray(raw) ? raw : listFromText(raw);
    return list.map((x) => withTestKeys(shape.of, typeof x === 'string' ? x.trim() : x, keyFor));
  }
  if (shape?.k === 'struct') {
    let obj = raw;
    if (typeof obj === 'string') { try { obj = JSON.parse(obj || '{}'); } catch { return raw; } }
    if (!obj || typeof obj !== 'object') return raw;
    return Object.fromEntries(shape.fields.map((f) => [f.name, withTestKeys(f.shape, obj[f.name], keyFor)]));
  }
  return raw;
}

/** Text values to silverc constructor arguments, every type through the shared encoder.
 * `keyFor` turns a "key:alice" value into a pubkey, at any depth. */
export function ctorArgs(params, values, keyFor = (n) => testKey(n).pubkey) {
  return params.map((p) => {
    const shape = p.shape || shapeOf(p.type);
    let raw = values?.[p.name];
    if (typeof raw === 'string') raw = raw.trim();
    raw = withTestKeys(shape, raw, keyFor);
    const r = encodeValue(shape, raw, { path: p.name });
    if (r.error) throw new Error(`${r.error}.`);
    return r.arg;
  });
}

/** What the engine said, in plain words. */
export function reasonText(reason) {
  const r = String(reason || '');
  if (/^VerifyError/.test(r)) return 'A require in this entry failed.';
  if (/^EarlyReturn/.test(r)) return 'The script stopped early: an argument has the wrong size or type, or the entry tag does not match.';
  if (/InvalidSigHashType|InvalidSignature|SigLength|NullFail|CheckSig/i.test(r)) return 'A signature is missing or does not sign this transaction.';
  if (/NotPushOnly/.test(r)) return 'The witness is not made of pushes only.';
  if (/UnsatisfiedLockTime|LockTime/i.test(r)) return 'The lock time does not satisfy the time rule.';
  if (/covenant|Covenant/.test(r) && /output/i.test(r)) return r;
  if (r === 'accepted') return 'The engine accepted this spend.';
  return r || 'The engine gave no reason.';
}

export function newTest(entry = '', n = 1) {
  return {
    id: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: entry ? `${entry} ${n}` : `Test ${n}`,
    entry,
    args: {},
    input: '1',
    lockTime: '0',
    outputs: [{ kind: 'same', amount: '0.999', state: {}, redeem: '' }],
    expect: 'pass',
  };
}

/** Resolves one argument value: "key:alice" for a pubkey, a key name for a sig, else the typed text. */
export function testArgValue(type, raw, sighash) {
  const t = typeOf(type);
  const v = String(raw ?? '').trim();
  if (t.kind === 'sig') {
    if (!v) return undefined;
    if (v.startsWith('key:')) return sighash ? signWith(v.slice(4), sighash) : undefined;
    return v;
  }
  if (t.kind === 'pubkey' && v.startsWith('key:')) return testKey(v.slice(4)).pubkey;
  if (t.kind === 'datasig' && v.startsWith('msg:')) {
    const [, key, ...rest] = v.split(':');
    const msg = sha256(new TextEncoder().encode(rest.join(':')));
    return bytesToHex(schnorr.sign(msg, testKey(key).secret, new Uint8Array(32)));
  }
  return v;
}

async function post(path, body, fetchImpl) {
  return inRequestWindow(async signal => {
    const r = await fetchImpl(apiUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json' },
      cache: 'no-store', credentials: 'omit', signal, body: JSON.stringify(body) });
    let data;
    try { data = await r.json(); } catch { data = null; }
    if (r.status === 429) throw new Error('The engine is busy. Wait a moment and retry.');
    if (r.ok === false || r.status >= 400 || !data) throw new Error('The engine did not answer (HTTP ' + r.status + ').');
    return data;
  }, 30000, 'The engine did not finish in 30 seconds. Retry this test.');
}

/** Compiles once with the bench's starting values. */
export async function benchCompile(source, args, { fetchImpl = globalThis.fetch } = {}) {
  const d = await post('/compile', { source, constructor_args: args }, fetchImpl);
  if (d.success !== true) throw new Error(String(d.compiler_message || d.error || 'The source did not compile with these starting values.').replace(/^COMPILE_FAILED_DIAG:/, ''));
  return d;
}

// This older JSON interface accepts numbers. The transaction editor also
// supports larger values through the decimal-string v1 replay interface.
function engineAmount(kas) {
  const value = kasToSompi(kas);
  if (value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('Use a positive amount up to 90,071,992.54740991 KAS in this test bench.');
  }
  return Number(value);
}

function verdict(d, redeem) {
  if (typeof d.engineAccepted !== 'boolean' || d.broadcast === true || d.submitted === true ||
      (d.redeemHex && String(d.redeemHex).toLowerCase() !== redeem.toLowerCase())) {
    throw new Error('The engine response did not match this compiled script.');
  }
  if (!d.engineAccepted) {
    const reason = String(d.reason || d.error || '');
    if (!/^(?:VerifyError|EvalFalse|EarlyReturn|InvalidSignature|InvalidSigHashType|InvalidPubkey|NullFail|CheckSigVerify|CheckMultiSigVerify|UnsatisfiedLockTime|NotPushOnly|EmptyStack|CleanStack|InvalidStackOperation|InvalidState|OpcodeDisabled|NotMinimalData|TooManyOperations|StackSizeExceeded|UnbalancedConditional|ScriptTooBig|ElementTooBig)\b/.test(reason)) {
      throw new Error(reason || 'The engine did not return a script verdict.');
    }
  }
  return d.engineAccepted;
}

/** The outputs of a test as engine pairs { amount, redeem_hex }. */
export function testOutputs(test, contract, redeem) {
  return (test.outputs || []).map((o, i) => {
    const amount = engineAmount(o.amount);
    if (o.kind === 'redeem') {
      const h = String(o.redeem || '').trim().toLowerCase();
      if (!h || h.length % 2 || /[^0-9a-f]/.test(h)) throw new Error(`Output ${i + 1} needs a redeem script in hex.`);
      return { amount, redeem_hex: h };
    }
    if (o.kind === 'state') {
      const vals = {};
      for (const [k, v] of Object.entries(o.state || {})) if (String(v ?? '').trim() !== '') vals[k] = v;
      return { amount, redeem_hex: redeemWithState(contract, redeem, vals) };
    }
    if (o.kind !== 'same') throw new Error('Choose a supported covenant output. Use Transactions for a plain payment or script.');
    return { amount, redeem_hex: redeem };
  });
}

/** The estimated network fee of the spend this test describes, from its real sizes. */
export function testFee(witnessHex, redeem, outputs) {
  const sig = witnessHex + bytesToHex(push(hexToBytes(redeem)));
  const plan = {
    inputs: [{ signature_script_hex: sig, compute_budget: 10, sig_slots: [] }],
    outputs: outputs.map((o) => ({ script_public_key_hex: p2shLock(o.redeem_hex), covenant: {} })),
  };
  return { scriptBytes: sig.length / 2, fee: estimateSpendFee(plan, { extraInputs: 0, extraOutputs: 0 }) };
}

/** buildform G7: one more covenant input of a joined test (2 to 8 inputs in all). */
export function newLeg(entry = '') {
  return { kind: 'same', entry, args: {}, amount: '1', covenantId: '', state: {}, source: '', ctor: '', redeem: '', witness: '' };
}

const HEX = /^[0-9a-f]*$/;
const SIM_ID = '04'.repeat(32);

function cleanId(raw, i) {
  const v = String(raw || '').trim().toLowerCase();
  if (!v) return SIM_ID;
  if (!/^[0-9a-f]{64}$/.test(v)) throw new Error(`Input ${i}: the covenant id is 64 hex characters, or empty for the simulation id.`);
  return v;
}

// One input's witness. A signature argument written as "key:name" is signed over `sighash`; with no
// sighash yet it is a placeholder of the right size, which is all the first pass needs because a
// signature hash does not cover the signatures. `info.signs` is set when any argument needs a key.
function legWitness(c, entryName, rawArgs, where, sighash = '', info = null) {
  const entry = c.entries[entryName];
  if (!entry) throw new Error(`${where}: pick an entry. ${c.name} has ${Object.keys(c.entries).join(', ')}.`);
  const args = {};
  for (const p of entry.params) {
    const raw = String(rawArgs?.[p.name] ?? '').trim();
    if (p.type.kind === 'sig' && raw.startsWith('key:')) {
      if (info) info.signs = true;
      args[p.name] = sighash ? signWith(raw.slice(4), sighash) : '00'.repeat(65);
      continue;
    }
    const v = testArgValue(p.type, raw, '');
    if (v !== undefined) args[p.name] = v;
  }
  const w = witness(c, entryName, args);
  let hex = w.hex;
  for (const sl of w.sigSlots) if (!sl.filled) hex = fillSig(hex, sl.offset, '00'.repeat(65));
  return hex;
}

/**
 * The extra inputs of a joined test as engine legs { amount, redeem_hex, witness_hex, covenant_id }.
 * Kinds: another coin of this contract (same or new state), a coin of another SilverScript source
 * compiled with its own constructor values, or any script with a witness typed in hex.
 */
export async function testLegs(test, { contract, redeem, fetchImpl = globalThis.fetch, sighashes = [], info = null }) {
  const legs = test.inputs || [];
  if (legs.length > 7) throw new Error('A test has at most 8 inputs: this coin and 7 more.');
  const out = [];
  for (let k = 0; k < legs.length; k++) {
    const leg = legs[k]; const n = k + 2; const where = `Input ${n}`;
    const amount = engineAmount(leg.amount);
    const covenant_id = cleanId(leg.covenantId, n);
    if (leg.kind === 'raw') {
      const r = String(leg.redeem || '').trim().toLowerCase();
      const w = String(leg.witness || '').trim().toLowerCase();
      if (!r || r.length % 2 || !HEX.test(r)) throw new Error(`${where} needs its redeem script in hex.`);
      if (!w || w.length % 2 || !HEX.test(w)) throw new Error(`${where} needs its witness in hex.`);
      out.push({ amount, redeem_hex: r, witness_hex: w, covenant_id });
      continue;
    }
    if (leg.kind === 'source') {
      const src = String(leg.source || '');
      if (!src.trim()) throw new Error(`${where}: paste the SilverScript source of its contract.`);
      const params = ctorParamsOf(src);
      let values = {};
      const t = String(leg.ctor || '').trim();
      if (t) {
        let parsed;
        try { parsed = JSON.parse(t); } catch { throw new Error(`${where}: the constructor values are not JSON. Write an object such as {"owner": "key:alice"}.`); }
        if (Array.isArray(parsed)) params.forEach((p, i) => { values[p.name] = parsed[i]; }); else values = parsed || {};
      }
      const args = ctorArgs(params, Object.fromEntries(params.map((p) => { const v = values[p.name]; return [p.name, v === undefined || v === null ? '' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : v]; })));
      const compiled = await benchCompile(src, args, { fetchImpl });
      const c = contractOf(compiled);
      out.push({ amount, redeem_hex: String(compiled.script_hex).toLowerCase(), witness_hex: legWitness(c, leg.entry, leg.args, where, sighashes[k + 1] || '', info), covenant_id });
      continue;
    }
    if (!['same', 'state'].includes(leg.kind)) throw new Error(where + ' needs a supported input type.');
    const vals = {};
    for (const [key, v] of Object.entries(leg.state || {})) if (String(v ?? '').trim() !== '') vals[key] = v;
    const r = leg.kind === 'state' ? redeemWithState(contract, redeem, vals) : redeem;
    out.push({ amount, redeem_hex: r, witness_hex: legWitness(contract, leg.entry, leg.args, where, sighashes[k + 1] || '', info), covenant_id });
  }
  return out;
}

/**
 * Runs one test. Returns { ok, accepted, reason, text, sighash, witnessHex, scriptBytes, fee, outputs }.
 * `ok` is true when the engine did what the test expects.
 */
export async function runTest(test, { source, ctor, compiled, fetchImpl = globalThis.fetch }) {
  const contract = contractOf(compiled);
  const redeem = String(compiled.script_hex || '').toLowerCase();
  const entry = contract.entries[test.entry];
  if (!entry) throw new Error(`Pick an entry. ${contract.name} has ${Object.keys(contract.entries).join(', ')}.`);
  const outputs = testOutputs(test, contract, redeem);
  if (!outputs.length) throw new Error('Add at least one output. The engine runs a spend that pays to a covenant script.');
  const base = {
    source, constructor_args: ctor, entry: test.entry,
    input_amount: engineAmount(test.input),
    lock_time: Number(String(test.lockTime || '0').trim() || 0),
    outputs,
  };
  if (!/^\d{1,20}$/.test(String(test.lockTime ?? '0').trim() || '0') || !Number.isSafeInteger(base.lock_time) || base.lock_time < 0) throw new Error('The lock time is a whole DAA score.');
  if ((test.inputs || []).length) return runJoined(test, { base, contract, redeem, entry, outputs, fetchImpl });
  const needsSig = entry.params.some((p) => p.type.kind === 'sig' && String(test.args?.[p.name] || '').startsWith('key:'));
  let sighash = '';
  if (needsSig) {
    const pre = await post('/covenant/exec', base, fetchImpl);
    sighash = String(pre.sighashHex || '');
    if (!/^[0-9a-f]{64}$/.test(sighash)) throw new Error(reasonText(pre.reason || pre.error || 'The engine gave no sighash for this spend.'));
  }
  const args = {};
  for (const p of entry.params) {
    const v = testArgValue(p.type, test.args?.[p.name], sighash);
    if (v !== undefined) args[p.name] = v;
  }
  const w = witness(contract, test.entry, args);
  let hex = w.hex;
  for (const s of w.sigSlots) if (!s.filled) hex = fillSig(hex, s.offset, '00'.repeat(65));
  const d = await post('/covenant/exec', { ...base, witness_hex: hex }, fetchImpl);
  const accepted = verdict(d, redeem);
  const { scriptBytes, fee } = testFee(hex, redeem, outputs);
  return {
    ok: accepted === (test.expect !== 'refuse'),
    accepted,
    reason: String(d.reason || d.error || ''),
    text: reasonText(accepted ? 'accepted' : (d.reason || d.error)),
    sighash,
    witnessHex: hex,
    scriptBytes,
    fee,
    outputs,
  };
}

// buildform G7: this coin is input 1, the extra inputs follow, and every output is checked against
// all of them, as in one transaction. The engine runs it as a node would and sends nothing.
async function runJoined(test, { base, contract, redeem, entry, outputs, fetchImpl }) {
  void entry;
  const id = cleanId(test.covenantId, 1);
  const send = (extra) => post('/covenant/exec', { ...base, covenant_id: id, extra_inputs: true, ...extra }, fetchImpl);
  const info = { signs: false };
  let hex = legWitness(contract, test.entry, test.args, 'Input 1', '', info);
  let legs = await testLegs(test, { contract, redeem, fetchImpl, info });
  let sighashes = [];
  if (info.signs) {
    // Every signature covers the whole transaction, so the engine first says what each input signs.
    const pre = await send({ witness_hex: hex, inputs: legs, joined_sighash: true });
    sighashes = Array.isArray(pre.inputSighashes) ? pre.inputSighashes.map(String) : [];
    if (sighashes.length !== legs.length + 1 || !sighashes.every((h) => /^[0-9a-f]{64}$/.test(h))) {
      throw new Error(reasonText(pre.reason || pre.error || 'The engine gave no signature hash for these inputs.'));
    }
    hex = legWitness(contract, test.entry, test.args, 'Input 1', sighashes[0]);
    legs = await testLegs(test, { contract, redeem, fetchImpl, sighashes });
  }
  const d = await send({ witness_hex: hex, inputs: legs });
  const accepted = verdict(d, redeem);
  const { scriptBytes, fee } = testFee(hex, redeem, outputs);
  return {
    ok: accepted === (test.expect !== 'refuse'),
    accepted,
    reason: String(d.reason || d.error || ''),
    text: reasonText(accepted ? 'accepted' : (d.reason || d.error)),
    sighash: sighashes[0] || '',
    sighashes,
    witnessHex: hex,
    scriptBytes,
    fee,
    outputs,
    inputCount: Number(d.inputCount || legs.length + 1),
    lockTime: base.lock_time,
  };
}

/** The state a test's "new state" output starts from: the compiled state. */
export function startState(compiled) {
  try {
    const c = contractOf(compiled);
    return stateOfRedeem(c, compiled.script_hex);
  } catch { return {}; }
}

const KEY = (name) => `covex.bench.v1.${String(name || 'contract').slice(0, 64)}`;

export function loadBench(name, storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(KEY(name));
    const d = raw ? JSON.parse(raw) : null;
    if (d && Array.isArray(d.tests)) return { keys: Array.isArray(d.keys) && d.keys.length ? d.keys : DEFAULT_KEYS, start: d.start || {}, tests: d.tests };
  } catch { /* a broken save starts fresh */ }
  return { keys: DEFAULT_KEYS, start: {}, tests: [] };
}

export function saveBench(name, bench, storage = globalThis.localStorage) {
  try { storage?.setItem(KEY(name), JSON.stringify(bench)); } catch { /* storage full or off */ }
}

/** The bench as a file a creator keeps with the project. */
export function exportBench(name, bench) {
  return JSON.stringify({ covex_tests: 1, contract: name, ...bench }, null, 2);
}

export function importBench(text) {
  let d;
  try { d = JSON.parse(String(text || '')); } catch { throw new Error('That file is not a Covex tests file.'); }
  if (!d || d.covex_tests !== 1 || !Array.isArray(d.tests)) throw new Error('That file is not a Covex tests file.');
  if (d.tests.length > 200) throw new Error('A tests file holds at most 200 tests.');
  return { keys: Array.isArray(d.keys) && d.keys.length ? d.keys.slice(0, 12) : DEFAULT_KEYS, start: d.start || {}, tests: d.tests };
}
