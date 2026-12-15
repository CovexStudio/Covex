// keeper.js (creator platform, gap 4). Steps anyone may run: a creator declares, for an entry that
// needs no signature, when it is due and what outputs it must have, as plain rules over the coin's
// value, its state and the DAA score. Any browser (or any bot) turns a due rule into a plan and
// sends it; the covenant script is the only judge, and the network fee comes out of the coin, so
// nobody needs a key or a funded wallet and nobody has a privilege. No game is known here.
import { hexToBytes, bytesToHex, concat, num8, push, decodeState, encodeState, p2shSpkHex, p2pkSpkHex, redeemFor, encodeCvx1 } from './codec.js';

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
  evalExpr(src, { value: 0n, fee: 0n, tip_daa: 0n, coin_daa: 0n, state: new Proxy({}, { get: () => '0' }) });
}

export function evalExpr(src, env) {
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
  const c = contracts[contract];
  if (!c) throw new Error('A step rule names one of the project contracts.');
  const entry = String(r.entry || '');
  const ent = c.entries?.[entry];
  if (!ent) throw new Error(`${contract} has no entry ${entry}.`);
  const params = ent.params || [];
  if (params.some((p) => p.type?.kind === 'sig' || p.type?.kind === 'pubkey_sig')) throw new Error(`${entry} needs a signature, so only its signer can run it.`);
  const args = Array.isArray(r.args) ? r.args.map(String) : [];
  if (args.length !== params.length) throw new Error(`${entry} takes ${params.length} values.`);
  args.forEach((a, k) => (params[k].type?.kind === 'int' ? checkExpr(a) : (/^(?:[0-9a-f]{2})*$/.test(a) || /^state\.[A-Za-z_]\w*$/.test(a) ? null : (() => { throw new Error('Byte values are hex or state.<field>.'); })())));
  const when = (Array.isArray(r.when) ? r.when : []).slice(0, 8).map((w) => {
    if (!OPS.includes(w.op)) throw new Error('A condition compares with ==, !=, >=, <=, > or <.');
    checkExpr(String(w.left)); checkExpr(String(w.right));
    return { left: String(w.left), op: w.op, right: String(w.right) };
  });
  if (!when.length) throw new Error('A step rule needs at least one condition.');
  const outputs = (Array.isArray(r.outputs) ? r.outputs : []).slice(0, 8).map((o) => {
    const to = String(o.to || '');
    if (!(to === 'self' || /^state\.[A-Za-z_]\w*$/.test(to) || /^key:[0-9a-f]{64}$/.test(to) || /^script:(?:[0-9a-f]{2})+$/.test(to))) throw new Error('An output goes to self, state.<key field>, key:<hex> or script:<hex>.');
    checkExpr(String(o.value));
    const state = {};
    if (to === 'self') for (const [k, v] of Object.entries(o.state || {})) { if (!NAME.test(k)) throw new Error('State names are letters, digits, underscore.'); checkExpr(String(v)); state[k] = String(v); }
    return { to, value: String(o.value), ...(to === 'self' ? { state } : {}) };
  });
  if (!outputs.length) throw new Error('A step rule needs at least one output.');
  const budget = Number(r.budget);
  if (!Number.isInteger(budget) || budget < 1 || budget > 2000) throw new Error('A step rule needs a compute budget from 1 to 2000.');
  const fee = String(r.fee ?? '0');
  if (!/^\d{1,12}$/.test(fee)) throw new Error('The network fee is a whole number of sompi.');
  const label = String(r.label || entry).slice(0, 40);
  return { label, contract, entry, args, when, outputs, budget, fee, ...(r.lock_time ? { lock_time: (checkExpr(String(r.lock_time)), String(r.lock_time)) } : {}) };
}

function envOf(inst, state, tip, fee) {
  return { value: BigInt(inst.value ?? 0), fee: BigInt(fee ?? 0), tip_daa: BigInt(tip?.daa ?? 0), coin_daa: BigInt(inst.daa ?? 0), state: state || {} };
}

/** True when every condition of the rule holds for this coin now. */
export function isDue(rule, inst, state, tip) {
  if (inst.contract !== rule.contract || inst.unspent === false) return false;
  try {
    const env = envOf(inst, state, tip, rule.fee);
    return rule.when.every((w) => {
      const a = evalExpr(w.left, env); const b = evalExpr(w.right, env);
      return w.op === '==' ? a === b : w.op === '!=' ? a !== b : w.op === '>=' ? a >= b : w.op === '<=' ? a <= b : w.op === '>' ? a > b : a < b;
    });
  } catch { return false; }
}

/** The witness for an entry: its arguments, the dispatch tag, the redeem. */
export function entryScript(entries, entry, args, redeemHex) {
  const ent = entries?.[entry];
  if (!ent) throw new Error(`No entry ${entry}.`);
  const parts = (ent.params || []).map((p, k) => {
    const kind = p.type?.kind;
    const a = args[k];
    if (kind === 'int') return concat(Uint8Array.of(8), num8(BigInt(a ?? 0)));
    if (kind === 'bool') return Uint8Array.of(String(a) === '1' || a === true || a === 1n ? 0x51 : 0x00);
    return push(hexToBytes(String(a || '')));
  });
  parts.push(push(hexToBytes(String(ent.dispatch_tag))));
  parts.push(push(hexToBytes(redeemHex)));
  return bytesToHex(concat(...parts));
}

/** The unsigned plan for one due rule on one coin (tx.sign or /covenant/broadcast after signing nothing). */
export function keeperPlan(project, rule, inst, tip) {
  const comp = project.compiled?.[rule.contract];
  if (!comp) throw new Error('This project has no such contract.');
  const fields = comp.state_fields || [];
  const state = decodeState(fields, inst.state_hex);
  const env = envOf(inst, state, tip, rule.fee);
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
    if (value <= 0n) throw new Error(`Output ${n + 1} would hold nothing.`);
    if (o.to === 'self') {
      const next = { ...state };
      for (const [k, v] of Object.entries(o.state)) {
        const f = fields.find((x) => x.name === k);
        if (!f) throw new Error(`State ${k} is not in ${rule.contract}.`);
        next[k] = String(evalExpr(v, env));
      }
      const nextHex = bytesToHex(encodeState(fields, next));
      cvx.push({ output: n, contract: names.indexOf(rule.contract), stateHex: nextHex });
      const nextRedeem = redeemFor(comp, nextHex);
      return { script_public_key_hex: p2shSpkHex(nextRedeem), value_sompi: value.toString(), redeem_hex: bytesToHex(nextRedeem), covenant: { authorizing_input: 0, covenant_id: inst.covenant_id } };
    }
    let spk;
    if (o.to.startsWith('state.')) spk = p2pkSpkHex(state[o.to.slice(6)]);
    else if (o.to.startsWith('key:')) spk = p2pkSpkHex(o.to.slice(4));
    else spk = o.to.slice(7);
    return { script_public_key_hex: spk, value_sompi: value.toString() };
  });
  return {
    tx_version: 1,
    entry: rule.label,
    inputs: [{ previous_outpoint: { transaction_id: inst.txid, index: inst.index }, redeem_hex: redeem, signature_script_hex: entryScript(comp.entries, rule.entry, args, redeem), value_sompi: String(inst.value), compute_budget: rule.budget, covenant_id: inst.covenant_id, sig_slots: [] }],
    outputs,
    lock_time: rule.lock_time ? evalExpr(rule.lock_time, env).toString() : '0',
    payload_hex: cvx.length ? encodeCvx1(cvx) : '',
  };
}

/** The broadcast body of a keyless plan (no signature at all). */
export function keylessBody(plan, { checkOnly = false } = {}) {
  return {
    network: 'mainnet',
    ...(checkOnly ? { check_only: true } : {}),
    transaction: {
      version: 1,
      inputs: plan.inputs.map((i) => ({ previousOutpoint: { transactionId: i.previous_outpoint.transaction_id, index: i.previous_outpoint.index }, signatureScript: i.signature_script_hex, sequence: 0, sigOpCount: 0, computeBudget: i.compute_budget })),
      outputs: plan.outputs.map((o) => ({ amount: o.value_sompi, scriptPublicKey: { version: 0, scriptPublicKey: o.script_public_key_hex }, ...(o.covenant ? { covenant: { authorizingInput: o.covenant.authorizing_input, covenantId: o.covenant.covenant_id } } : {}) })),
      lockTime: Number(plan.lock_time),
      subnetworkId: '00'.repeat(20),
      payload: plan.payload_hex,
    },
  };
}

/** The due steps over a project's coins: [{ rule, inst, state }]. coinDaa maps covenant id to DAA. */
export function dueSteps(project, instances, tip, coinDaa = new Map()) {
  const out = [];
  const rules = Array.isArray(project?.record?.steps) ? project.record.steps : [];
  for (const rule of rules) {
    const comp = project.compiled?.[rule.contract];
    if (!comp) continue;
    for (const raw of instances) {
      if (raw.contract !== rule.contract || raw.unspent === false) continue;
      const inst = { ...raw, daa: raw.daa ?? coinDaa.get(raw.covenant_id) ?? 0 };
      let state;
      try { state = decodeState(comp.state_fields || [], inst.state_hex); } catch { continue; }
      if (isDue(rule, inst, state, tip)) out.push({ rule, inst, state });
    }
  }
  return out;
}

/**
 * Runs one due step: build, ask the engine (check only), then send. `post(body)` posts to
 * /covenant/broadcast and returns { ok, status, reply }. Returns { txid, payload_hex }.
 */
export async function runStep(project, rule, inst, tip, post) {
  const plan = keeperPlan(project, rule, inst, tip);
  const check = await post(keylessBody(plan, { checkOnly: true }));
  if (!check.ok || check.reply?.may_submit === false) {
    throw new Error(`The covenant refused this step: ${String(check.reply?.message || check.reply?.error || check.status).slice(0, 200)}`);
  }
  const sent = await post(keylessBody(plan));
  const txid = sent.reply?.tx_id || sent.reply?.transactionId || null;
  if (!sent.ok || !txid) throw new Error(`Kaspa did not take the step: ${String(sent.reply?.message || sent.reply?.error || sent.status).slice(0, 200)}`);
  return { txid, payload_hex: plan.payload_hex };
}
