// keeper.js (creator platform, gap 4). Steps anyone may run: a creator declares, for an entry that
// needs no signature, when it is due and what outputs it must have, as plain rules over the coin's
// value, its state and the DAA score. Any browser (or any bot) turns a due rule into a plan and
// sends it; the covenant script is the only judge, and the network fee comes out of the coin, so
// nobody needs a key or a funded wallet and nobody has a privilege. No game is known here.
import { hexToBytes, bytesToHex, concat, num8, push, decodeState, encodeState, p2shSpkHex, p2pkSpkHex, redeemFor, encodeCvx1 } from './codec.js';

import { safeUint, uint64 } from '../exactUint.js';
import { NOW_DAA_MAX_AGE_MS } from '../composer/nowDaa.js';
import { transactionIdFor } from '../../wallet/core/broadcast.js';
import { entryDaaLock } from './entryDaaLock.js';

const MAX_EXPR = 160;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;

// ---- Expressions: integers, value, fee, tip_daa, coin_daa, state.<field>, + - * / % min max ----
function tokens(src) {
  const out = [];
  const re = /\s*(?:(\d+)|(state\.[A-Za-z_][A-Za-z0-9_]*|value|fee|tip_daa|coin_daa|min|max)|([-+*/%(),]))/y;
  let at = 0;
  const s = String(src);
  while (at < s.length) {
    re.lastIndex = at;
    const m = re.exec(s);
    if (!m) { if (/^\s*$/.test(s.slice(at))) break; throw new Error(`Cannot read "${s.slice(at, at + 12)}" in a rule.`); }
    out.push(m[1] ? { n: BigInt(m[1]) } : m[2] ? { id: m[2] } : { op: m[3] });
    at = re.lastIndex;
  }
  return out;
}

export function checkExpr(src) {
  if (typeof src !== 'string' || !src.trim() || src.length > MAX_EXPR) throw new Error('A rule expression is 1 to 160 characters.');
  parseExpr(src, null);
}

export function evalExpr(src, env) {
  if (!env || typeof src !== 'string' || src.length > MAX_EXPR) throw new Error('Invalid rule expression.');
  return parseExpr(src, env);
}

// A null environment checks syntax. A divisor that depends on a state field
// is checked against the actual coin, never a made-up value for that field.
function parseExpr(src, env) {
  const t = tokens(src);
  let i = 0;
  const peek = () => t[i];
  const take = () => t[i++];
  const atom = () => {
    const k = take();
    if (!k) throw new Error('A rule expression ends too early.');
    if (k.n !== undefined) return k.n;
    if (k.op === '-') return -atom();
    if (k.op === '(') { const v = sum(); if (take()?.op !== ')') throw new Error('A bracket is not closed.'); return v; }
    if (k.id === 'min' || k.id === 'max') {
      if (take()?.op !== '(') throw new Error(`${k.id} needs brackets.`);
      const a = sum(); if (take()?.op !== ',') throw new Error(`${k.id} takes two values.`);
      const b = sum(); if (take()?.op !== ')') throw new Error('A bracket is not closed.');
      return k.id === 'min' ? (a < b ? a : b) : (a > b ? a : b);
    }
    if (k.id && !env) return 1n;
    if (k.id?.startsWith('state.')) {
      const v = env.state[k.id.slice(6)];
      if (v === undefined || !/^-?\d+$/.test(String(v))) throw new Error(`State ${k.id.slice(6)} is not a number.`);
      return BigInt(v);
    }
    if (k.id && env[k.id] !== undefined) return BigInt(env[k.id]);
    throw new Error('A rule expression has an unknown word.');
  };
  const prod = () => {
    let v = atom();
    while (peek() && ['*', '/', '%'].includes(peek().op)) {
      const op = take().op; const r = atom();
      if (!env) continue;
      if ((op === '/' || op === '%') && r === 0n) throw new Error('A rule divides by zero.');
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  };
  const sum = () => {
    let v = prod();
    while (peek() && ['+', '-'].includes(peek().op)) { const op = take().op; const r = prod(); v = op === '+' ? v + r : v - r; }
    return v;
  };
  const v = sum();
  if (i !== t.length) throw new Error('A rule expression has extra words.');
  return v;
}

const OPS = ['==', '!=', '>=', '<=', '>', '<'];

/** Checks a rule's shape (the server keeps the same check). Returns a clean copy. */
export function normalizeRule(r, contracts) {
  if (!r || typeof r !== 'object') throw new Error('A step rule is an object.');
  const contract = String(r.contract || '');
  const c = Object.hasOwn(contracts, contract) && contracts[contract];
  if (!c) throw new Error('A step rule names one of the project contracts.');
  const entry = String(r.entry || '');
  const ent = Object.hasOwn(c.entries || {}, entry) && c.entries[entry];
  if (!ent) throw new Error(`${contract} has no entry ${entry}.`);
  const params = ent.params || [];
  if (params.some((p) => ['sig', 'datasig', 'pubkey_sig'].includes(p.type?.kind))) throw new Error(`${entry} needs a signature, so only its signer can run it.`);
  for (const [field, limit] of [['args', 16], ['outputs', 8], ['when', 8]]) {
    if (r[field] !== undefined && (!Array.isArray(r[field]) || r[field].length > limit)) {
      throw new Error('Specify an array of at most ' + limit + ' items in ' + field + '.');
    }
  }
  const args = (r.args || []).slice();
  if (args.length !== params.length) throw new Error(entry + ' takes ' + params.length + ' values.');
  args.forEach((a, k) => {
    const kind = params[k].type?.kind;
    if (typeof a !== 'string') throw new Error('Write each argument as text.');
    if (kind === 'int') checkExpr(a);
    else if (/^state\.[A-Za-z_]\w{0,47}$/.test(a)) return;
    else if (kind === 'bool') {
      if (!/^(?:0|1|00|01)$/.test(a)) throw new Error('A boolean argument must be 0 or 1.');
    } else if (!/^(?:[0-9a-f]{2}){0,260}$/.test(a)) throw new Error('Use up to 260 bytes of hex or state.<field>.');
  });
  const when = (r.when || []).map((w) => {
    if (!OPS.includes(w.op)) throw new Error('A condition compares with ==, !=, >=, <=, > or <.');
    checkExpr(w.left); checkExpr(w.right);
    return { left: String(w.left), op: w.op, right: String(w.right) };
  });
  if (!when.length) throw new Error('A step rule needs at least one condition.');
  const outputs = (r.outputs || []).map((o) => {
    const to = String(o.to || '');
    if (!(to === 'self' || /^state\.[A-Za-z_]\w*$/.test(to) || /^key:[0-9a-f]{64}$/.test(to) || /^script:(?:[0-9a-f]{2}){1,100}$/.test(to))) throw new Error('An output goes to self, state.<key field>, key:<hex> or script:<hex>.');
    checkExpr(o.value);
    if (o.state !== undefined && (!o.state || typeof o.state !== 'object' || Array.isArray(o.state) || Object.keys(o.state).length > 32)) {
      throw new Error('An output updates at most 32 named state fields.');
    }
    if (to !== 'self' && Object.keys(o.state || {}).length) throw new Error('Only a successor output can update state.');
    const state = Object.create(null);
    if (to === 'self') for (const [k, v] of Object.entries(o.state || {})) { if (!NAME.test(k)) throw new Error('State names are letters, digits, underscore.'); checkExpr(v); state[k] = v; }
    return { to, value: String(o.value), ...(to === 'self' ? { state } : {}) };
  });
  if (!outputs.length) throw new Error('A step rule needs at least one output.');
  const budget = safeUint(r.budget);
  if (!Number.isInteger(budget) || budget < 1 || budget > 2000) throw new Error('A step rule needs a compute budget from 1 to 2000.');
  const fee = r.fee === undefined ? '0' : String(r.fee);
  if (r.lock_time !== undefined && typeof r.lock_time !== 'string') throw new Error('Use a rule expression for the lock time.');
  if (!/^\d{1,12}$/.test(fee)) throw new Error('The network fee is a whole number of sompi.');
  const label = String(r.label || entry).slice(0, 40);
  return { label, contract, entry, args, when, outputs, budget, fee, ...(r.lock_time ? { lock_time: (checkExpr(String(r.lock_time)), String(r.lock_time)) } : {}) };
}

function positiveScore(value) {
  const score = uint64(value);
  if (!score) throw new Error('The required DAA score is unavailable. Refresh before checking this step.');
  return score;
}

export function stepEnvironment(inst, state, tip, fee) {
  return {
    get value() {
      const amount = uint64(inst.value);
      if (!amount) throw new Error('This coin needs a positive, exact value in sompi.');
      return amount;
    },
    get fee() {
      if (!/^\d{1,12}$/.test(String(fee)) || uint64(fee) === null) throw new Error('Enter the fee in whole sompi.');
      return uint64(fee);
    },
    get tip_daa() {
      const now = Date.now();
      if ((tip?.at !== undefined && (!Number.isSafeInteger(tip.at) || tip.at > now || now - tip.at >= NOW_DAA_MAX_AGE_MS)) ||
          (tip?.expiresAt !== undefined && (!Number.isSafeInteger(tip.expiresAt) || tip.expiresAt <= now))) {
        throw new Error('The chain tip has expired. Refresh the coin and check again.');
      }
      return positiveScore(tip?.daa);
    },
    get coin_daa() { return positiveScore(inst.daa); },
    state: state || {},
  };
}

export function compareCondition(op, a, b) {
  if (!OPS.includes(op)) throw new Error('Unknown comparison.');
  return op === '==' ? a === b : op === '!=' ? a !== b : op === '>=' ? a >= b : op === '<=' ? a <= b : op === '>' ? a > b : a < b;
}

/** True when every condition of the rule holds for this coin now. */
export function isDue(rule, inst, state, tip) {
  if (inst.contract !== rule.contract || inst.unspent === false || !Array.isArray(rule.when) ||
      !rule.when.length || rule.when.length > 8) return false;
  try {
    const env = stepEnvironment(inst, state, tip, rule.fee);
    return rule.when.every(w => compareCondition(w.op, evalExpr(w.left, env), evalExpr(w.right, env)));
  } catch { return false; }
}

/** The witness for an entry: its arguments, the dispatch tag, the redeem. */
export function entryScript(entries, entry, args, redeemHex) {
  const ent = entries?.[entry];
  if (!ent) throw new Error(`No entry ${entry}.`);
  const parts = (ent.params || []).map((p, k) => {
    const kind = p.type?.kind;
    const a = args[k];
    if (a === null || a === undefined) throw new Error('An argument is missing for ' + entry + '.');
    if (kind === 'int') return concat(Uint8Array.of(8), num8(BigInt(a)));
    if (kind === 'bool') {
      if (!/^(?:0|1|00|01)$/.test(String(a))) throw new Error('A boolean must be 0 or 1.');
      return Uint8Array.of(BigInt(a) === 1n ? 0x51 : 0x00);
    }
    const data = hexToBytes(a);
    if (p.type?.len && data.length !== p.type.len) throw new Error(p.name + ' must be ' + p.type.len + ' bytes.');
    return push(data);
  });
  parts.push(push(hexToBytes(String(ent.dispatch_tag))));
  parts.push(push(hexToBytes(redeemHex)));
  return bytesToHex(concat(...parts));
}

/** The unsigned plan for one due rule on one coin (tx.sign or /covenant/broadcast after signing nothing). */
export function keeperPlan(project, rule, inst, tip) {
  const comp = project.compiled?.[rule.contract];
  if (!comp) throw new Error('This project has no such contract.');
  rule = normalizeRule(rule, project.compiled);
  if (inst.contract !== rule.contract || inst.unspent === false || !/^[0-9a-f]{64}$/i.test(inst.txid) ||
      !/^[0-9a-f]{64}$/i.test(inst.covenant_id) || !Number.isSafeInteger(inst.index) || inst.index < 0 || inst.index > 0xffffffff) {
    throw new Error('Refresh the unspent covenant output before preparing a step.');
  }
  const fields = comp.state_fields || [];
  const state = decodeState(fields, inst.state_hex);
  const env = stepEnvironment(inst, state, tip, rule.fee);
  const redeem = bytesToHex(redeemFor(comp, inst.state_hex));
  const args = rule.args.map((a, k) => {
    const kind = comp.entries[rule.entry].params[k].type?.kind;
    if (kind === 'int') return evalExpr(a, env);
    return a.startsWith('state.') ? state[a.slice(6)] : a;
  });
  const names = (project.record?.contracts || []).map((c) => c.name);
  const cvx = [];
  const outputs = rule.outputs.map((o, n) => {
    const value = evalExpr(o.value, env);
    if (!uint64(value)) throw new Error(`Output ${n + 1} would hold nothing.`);
    if (o.to === 'self') {
      if (!names.includes(rule.contract)) throw new Error('The successor contract is absent from the published project.');
      const next = { ...state };
      for (const [k, v] of Object.entries(o.state)) {
        const f = fields.find((x) => x.name === k);
        if (!f) throw new Error(`State ${k} is not in ${rule.contract}.`);
        const item = evalExpr(v, env);
        if (f.type?.kind === 'bool' && item !== 0n && item !== 1n) throw new Error(k + ' must be 0 or 1.');
        if (!['int', 'bool'].includes(f.type?.kind)) throw new Error('Use a numeric or boolean state field for calculated changes.');
        next[k] = String(item);
      }
      const nextHex = bytesToHex(encodeState(fields, next));
      cvx.push({ output: n, contract: names.indexOf(rule.contract), stateHex: nextHex });
      const nextRedeem = redeemFor(comp, nextHex);
      return { script_public_key_hex: p2shSpkHex(nextRedeem), value_sompi: value.toString(), redeem_hex: bytesToHex(nextRedeem), covenant: { authorizing_input: 0, covenant_id: inst.covenant_id } };
    }
    let spk;
    if (o.to.startsWith('state.')) {
      const key = state[o.to.slice(6)];
      if (!/^[0-9a-f]{64}$/i.test(key)) throw new Error('The destination field does not contain a public key.');
      spk = p2pkSpkHex(key);
    }
    else if (o.to.startsWith('key:')) spk = p2pkSpkHex(o.to.slice(4));
    else spk = o.to.slice(7);
    return { script_public_key_hex: spk, value_sompi: value.toString() };
  });
  const total = outputs.reduce((sum, o) => sum + BigInt(o.value_sompi), 0n);
  if (total + env.fee !== env.value) throw new Error('The outputs plus the stated network fee must equal the coin value exactly.');
  const lock = rule.lock_time ? evalExpr(rule.lock_time, env) : entryDaaLock(project, rule, state);
  if (safeUint(lock) === null) throw new Error('This lock time is outside the supported exact integer range.');
  return {
    tx_version: 1,
    entry: rule.label,
    inputs: [{ previous_outpoint: { transaction_id: inst.txid, index: inst.index }, redeem_hex: redeem, signature_script_hex: entryScript(comp.entries, rule.entry, args, redeem), value_sompi: String(inst.value), compute_budget: rule.budget, covenant_id: inst.covenant_id, sig_slots: [] }],
    outputs,
    lock_time: lock.toString(),
    payload_hex: cvx.length ? encodeCvx1(cvx) : '',
  };
}

/** The broadcast body of a keyless plan (no signature at all). */
export function keylessBody(plan, { checkOnly = false } = {}) {
  const lockTime = safeUint(plan.lock_time);
  if (lockTime === null) throw new Error('This lock time is outside the supported exact integer range.');
  return {
    network: 'mainnet',
    ...(checkOnly ? { check_only: true } : {}),
    transaction: {
      version: 1,
      inputs: plan.inputs.map((i) => ({ previousOutpoint: { transactionId: i.previous_outpoint.transaction_id, index: i.previous_outpoint.index }, signatureScript: i.signature_script_hex, sequence: 0, sigOpCount: 0, computeBudget: i.compute_budget })),
      outputs: plan.outputs.map((o) => ({ amount: o.value_sompi, scriptPublicKey: { version: 0, scriptPublicKey: o.script_public_key_hex }, ...(o.covenant ? { covenant: { authorizingInput: o.covenant.authorizing_input, covenantId: o.covenant.covenant_id } } : {}) })),
      lockTime,
      subnetworkId: '00'.repeat(20),
      payload: plan.payload_hex,
    },
  };
}

/** The due steps over a project's coins: [{ rule, inst, state }]. coinDaa is keyed by exact txid:index. */
export function dueSteps(project, instances, tip, coinDaa) {
  const out = [];
  const rules = Array.isArray(project?.record?.steps) ? project.record.steps : [];
  for (const rule of rules) {
    const comp = project.compiled?.[rule.contract];
    if (!comp) continue;
    for (const raw of instances) {
      if (raw.contract !== rule.contract || raw.unspent === false) continue;
      const inst = { ...raw, daa: coinDaa ? coinDaa.get(raw.txid + ':' + raw.index) : raw.daa };
      let state;
      try { state = decodeState(comp.state_fields || [], inst.state_hex); } catch { continue; }
      if (isDue(rule, inst, state, tip)) {
        const plan = keeperPlan(project, rule, inst, tip);
        out.push({ rule, inst, state, plan });
      }
    }
  }
  return out;
}

/**
 * Runs one due step: build, ask the engine (check only), then send. `post(body)` posts to
 * /covenant/broadcast and returns { ok, status, reply }. Returns { txid, payload_hex }.
 */
export async function runStep(project, rule, inst, tip, post) {
  function prepare() {
    const fields = project.compiled?.[rule.contract]?.state_fields || [];
    if (!isDue(rule, inst, decodeState(fields, inst.state_hex), tip)) {
      throw new Error('This step is unavailable. Refresh the coin and its timing before trying again.');
    }
    return keeperPlan(project, rule, inst, tip);
  }
  const plan = prepare();
  const body = keylessBody(plan);
  const txid = transactionIdFor(body);
  const check = await post(keylessBody(plan, { checkOnly: true }));
  const proof = check?.reply;
  if (!check?.ok || proof?.checked !== true || proof.may_submit !== true ||
      proof.submitted || proof.accepted || proof.error || proof.reason || proof.outcome_unknown || proof.outcomeUnknown ||
      proof.tx_id || proof.txid || proof.transactionId || proof.transaction_id || proof.submitted_tx_id) {
    throw new Error('The covenant refused this step: ' + String(proof?.message || proof?.error || check?.status || 'no verified preflight').slice(0, 200));
  }
  if (JSON.stringify(plan) !== JSON.stringify(prepare())) throw new Error('The step changed. Review it again.');
  const sent = await post(body);
  const ack = sent?.reply;
  const ids = [ack?.tx_id, ack?.transactionId, ack?.transaction_id, ack?.txid, ack?.submitted_tx_id].filter(v => v != null);
  if (!sent?.ok || ack?.accepted !== true || ack.submitted !== true || ack.outcome_unknown || ack.outcomeUnknown ||
      ack.error || ack.reason || !ids.length || ids.some(id => id !== txid)) {
    throw new Error('Submission is uncertain. Check transaction ' + txid + ' before trying again.');
  }
  return { txid, payload_hex: plan.payload_hex };
}
