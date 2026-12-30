// derivedSteps.js. Keyless steps read from a published covenant when its creator published no
// rule for them: timed transitions, posting a signed oracle round, and revealing a committed
// secret. Only covenants whose own source checks a signed round in a bounded time window get
// these. The covenant script decides every outcome; this module only builds the transaction.
import { schnorr } from '@noble/curves/secp256k1';
import { code, walkExpr } from '../covenantSpec/silverParse.js';
import { decodeState, encodeState, blake2b32, hexToBytes, bytesToHex, redeemFor, p2shSpkHex, encodeCvx1, readPush } from './codec.js';
import { keptSecrets } from './secretCommit.js';
import { entryScript, keylessBody, stepEnvironment } from './keeper.js';
import { entryDaaLock } from './entryDaaLock.js';
import { transactionIdFor } from '../../wallet/core/broadcast.js';
import { Bytes as Buffer, interpret, contractOf, reachable, walkAst, needsWalletSignature, Refused, Unsupported } from './covenantRun.js';

const K = { code, walkExpr, decodeState };
export const DERIVED_FEE = 3000000n;
export const DERIVED_FEE_MAX = 5000000n;
export const DERIVED_BUDGET = 150;
const DIGITS = /^(?:0|[1-9]\d{0,18})$/;

/** True when a contract has an entry that takes exactly one signed data proof. */
export function signedEntries(project, contractName) {
  const comp = project?.compiled?.[contractName];
  return Object.entries(comp?.entries || {}).filter(([name, ent]) =>
    (ent.params || []).filter(p => p.type?.kind === 'datasig').length === 1 &&
    !needsWalletSignature(project, contractName, name)).map(([name]) => name);
}

function feeFor(project, contractName) {
  for (const s of project.record?.steps || []) {
    if (s.contract !== contractName || (s.outputs || []).length !== 1 || s.outputs[0].to !== 'self') continue;
    if (!/^value\s*-\s*fee$/.test(String(s.outputs[0].value).trim())) continue;
    const fee = /^\d+$/.test(String(s.fee)) ? BigInt(s.fee) : 0n;
    if (fee > 0n && fee <= DERIVED_FEE_MAX) return fee;
  }
  return DERIVED_FEE;
}

function budgetFor(project, contractName) {
  const seen = (project.record?.steps || []).filter(s => s.contract === contractName).map(s => Number(s.budget) || 0);
  return Math.min(2000, Math.max(DERIVED_BUDGET, ...seen));
}

export function stepLabel(entry, kind) {
  if (kind === 'signed') return 'Post signed price';
  if (kind === 'data') return 'Post signed data';
  if (kind === 'secret') return 'Reveal';
  if (/refund/i.test(entry)) return 'Open refunds';
  if (/^no_reveal$/i.test(entry)) return 'Refund after no reveal';
  const words = String(entry).replace(/[_-]+/g, ' ').trim();
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 40);
}

function paramArg(p, value, round) {
  const kind = p.type?.kind;
  if (kind === 'datasig') return Buffer.from(round.signature, 'hex');
  if (kind === 'int') return { integer: String(value) };
  if (kind === 'bytes' || kind === 'fixed_bytes') return Buffer.from(String(value), 'utf8');
  throw new Unsupported('Unsupported signed data parameter');
}
const encodeArgs = args => args.map(a => Buffer.isBuffer(a) ? a.toString('hex') : String(a.integer ?? a));

function dependencyMap(c, entryName, paramName) {
  const fns = new Map(c.functions.map(f => [f.name, f]));
  const entry = c.functions.find(f => f.name === entryName && f.kind === 'entry');
  const summaries = new Map();

  function children(e) {
    const out = [];
    for (const v of Object.values(e)) {
      if (!v || typeof v !== 'object') continue;
      if (Array.isArray(v)) {
        for (const x of v) {
          if (x && typeof x === 'object') {
            if (x.t) out.push(x);
            else if (x.v && typeof x.v === 'object' && x.v.t) out.push(x.v);
          }
        }
      } else if (v.t) out.push(v);
    }
    return out;
  }

  // Each function's local symbols are summarized in terms of its parameters.
  function deps(e, vars, at = null) {
    const out = new Set();
    if (!e) return out;
    const merge = x => { for (const y of x) out.add(y); };
    if (e.t === 'id') return new Set(vars.get(e.name) || []);
    if (e.t === 'tfield') return deps(e.obj, vars, e.n);
    if (e.t === 'call' && fns.has(e.fn)) {
      const callee = fns.get(e.fn);
      const sum = summaries.get(callee.name);
      if (sum) {
        const rs = at === null ? sum.returns : [sum.returns[at] || new Set()];
        for (const r of rs) for (const pi of r) merge(deps(e.args[pi], vars));
        return out;
      }
    }
    for (const x of children(e)) merge(deps(x, vars));
    return out;
  }

  for (const f of c.functions) {
    summaries.set(f.name, { vars: new Map(), returns: [] });
  }
  for (let iter = 0; iter < 6; iter++) {
    for (const f of c.functions) {
      const sum = summaries.get(f.name);
      const add = (name, set) => {
        if (!sum.vars.has(name)) sum.vars.set(name, new Set());
        for (const x of set) sum.vars.get(name).add(x);
      };
      f.params.forEach((p, i) => add(p.name, new Set([i])));
      walkAst(f.body, n => {
        if (n.s === 'let' || n.s === 'assign') add(n.name, deps(n.e, sum.vars));
        if (n.s === 'tuple') n.binds.forEach((b, i) => add(b.name, deps(n.e, sum.vars, i)));
        if (n.s === 'return') n.list.forEach((x, i) => {
          if (!sum.returns[i]) sum.returns[i] = new Set();
          for (const y of deps(x, sum.vars)) sum.returns[i].add(y);
        });
      });
    }
  }

  const inputs = new Map();
  if (entry) {
    const idx = entry.params.findIndex(p => p.name === paramName);
    inputs.set(entry.name, new Set([idx]));
  }
  function taintedVars(f) {
    const vars = new Map();
    const sum = summaries.get(f.name);
    const active = inputs.get(f.name) || new Set();
    for (const [name, set] of sum.vars) {
      if ([...set].some(i => active.has(i))) vars.set(name, new Set([0]));
    }
    // State and constructor initializers are not oracle arguments.
    return vars;
  }
  // Propagate tainted entry values through calls.
  for (let iter = 0; iter < 6 && entry; iter++) {
    for (const f of reachable(c, entryName)) {
      const vars = taintedVars(f);
      walkAst(f.body, n => {
        if (n.t === 'call' && fns.has(n.fn)) {
          const callee = fns.get(n.fn);
          if (!inputs.has(callee.name)) inputs.set(callee.name, new Set());
          n.args.forEach((a, i) => { if (deps(a, vars).size) inputs.get(callee.name).add(i); });
        }
      });
    }
  }
  return {
    exprDeps(e, f) {
      if (!summaries.has(f.name)) return false;
      return deps(e, taintedVars(f)).size > 0;
    },
  };
}

/** A signed round layout: a fixed prefix, then separator joined decimal fields, one of them a time. */
export function layoutOf(sample, fields) {
  if (!sample || typeof sample.message !== 'string' || !fields?.length) throw new Unsupported('No signed round layout');
  const tail = fields.map(f => String(sample[f])).join(':');
  if (!sample.message.endsWith(tail) || sample.message.length <= tail.length) throw new Unsupported('Unknown signed round layout');
  return { prefix: sample.message.slice(0, sample.message.length - tail.length), order: fields.slice(), separator: ':' };
}

export function roundOk(round, layout) {
  try {
    if (!round || round.verified === false) return false;
    if (!layout.order.every(k => DIGITS.test(String(round[k])))) return false;
    if (!/^[0-9a-f]{128}$/i.test(String(round.signature)) || !/^[0-9a-f]{64}$/i.test(String(round.pubkey))) return false;
    const msg = layout.prefix + layout.order.map(k => String(round[k])).join(layout.separator);
    if (round.message !== msg) return false;
    return schnorr.verify(hexToBytes(round.signature), blake2b32(new TextEncoder().encode(msg)), hexToBytes(round.pubkey));
  } catch { return false; }
}

function mappingFor(project, contractName, entryName, inst, tip, sample, layout) {
  const params = project.compiled[contractName].entries[entryName].params || [];
  const markers = new Map();
  const args = params.map((p, i) => { const m = String(101 + i); markers.set(m, i); return paramArg(p, m, sample); });
  const r = interpret(project, contractName, entryName, inst, args, tip, { discover: true, fee: '0' });
  for (const s of r.signatures) {
    if (!s.message) continue;
    const text = s.message.toString('utf8');
    if (!text.startsWith(layout.prefix)) continue;
    const rest = text.slice(layout.prefix.length).split(layout.separator);
    if (rest.length !== layout.order.length) continue;
    const mapping = [];
    rest.forEach((v, i) => { if (markers.has(v)) mapping[markers.get(v)] = layout.order[i]; });
    let ok = true;
    params.forEach((p, i) => {
      if (p.type?.kind === 'datasig') mapping[i] = 'signature';
      else if (!mapping[i]) ok = false;
    });
    if (ok) return { mapping, pubkey: s.pk.toString('hex') };
  }
  throw new Unsupported('This entry does not read that signed round');
}

function signedArgs(project, contractName, entryName, mapping, round) {
  return project.compiled[contractName].entries[entryName].params.map((p, i) => paramArg(p, round[mapping[i]], round));
}

function windowFor(project, contractName, entryName, inst, tip, mapping, sample, timeField) {
  const params = project.compiled[contractName].entries[entryName].params;
  const ti = mapping.indexOf(timeField);
  if (ti < 0) throw new Unsupported('Signed data has no time');
  const c = contractOf(project, contractName);
  const dep = dependencyMap(c, entryName, params[ti].name);
  const runs = [1600000123n, 1700000456n, 1800000789n].map(ts => ({ ts, r: interpret(project, contractName, entryName, inst,
    signedArgs(project, contractName, entryName, mapping, { ...sample, [timeField]: String(ts) }), tip, { discover: true, fee: '0' }) }));
  const isTime = (node, side) => runs.every(run => {
    const xs = run.r.comparisons.filter(x => x.node === node);
    return xs.length > 0 && xs.every(x => x[side] === run.ts);
  });
  let from = null, to = null;
  for (const x of runs[0].r.comparisons) {
    const f = c.functions.find(fn => fn.name === x.scope);
    if (!f) continue;
    const left = dep.exprDeps(x.l, f) && isTime(x.node, 'lv');
    const right = dep.exprDeps(x.r, f) && isTime(x.node, 'rv');
    if (left === right) continue;
    if (left ? dep.exprDeps(x.r, f) : dep.exprDeps(x.l, f)) continue;
    let op = x.op, bound = x.rv;
    if (right) { bound = x.lv; op = { '>=': '<=', '>': '<', '<=': '>=', '<': '>' }[op]; }
    if (typeof bound !== 'bigint') continue;
    if (op === '>=' || op === '>') { const b = op === '>' ? bound + 1n : bound; if (from === null || b > from) from = b; }
    else { const b = op === '<' ? bound - 1n : bound; if (to === null || b < to) to = b; }
  }
  if (from === null || to === null) throw new Unsupported('No bounded time window');
  return { from, to };
}

function stateEligible(project, contractName, entryName, inst) {
  // Interpret is authoritative for concrete rounds. Here only reject when a
  // top-level requirement over constant and state values is already false.
  try {
    const c = contractOf(project, contractName);
    const f = c.functions.find(x => x.kind === 'entry' && x.name === entryName);
    const comp = project.compiled[contractName];
    const state = K.decodeState(comp.state_fields || [], inst.state_hex);
    const vals = new Map();
    const rec = project.record.contracts.find(x => x.name === contractName);
    c.params.forEach((p, i) => {
      const a = rec.ctor_args?.[i];
      const v = a?.value ?? a?.data;
      if (p.type === 'int' && /^-?\d+$/.test(String(v))) vals.set(p.name, BigInt(v));
    });
    for (const sf of comp.state_fields || []) if (sf.type?.kind === 'int') vals.set(sf.name, BigInt(state[sf.name]));
    const U = Symbol('unknown');
    function e(x) {
      if (!x) return U;
      switch (x.t) {
        case 'num': return x.unit ? U : BigInt(x.v);
        case 'bool': return x.v;
        case 'paren': return e(x.e);
        case 'id': return vals.has(x.name) ? vals.get(x.name) : U;
        case 'un': {
          const a = e(x.e);
          if (a === U) return U;
          if (x.op === '!' && typeof a === 'boolean') return !a;
          if (x.op === '-' && typeof a === 'bigint') return -a;
          return U;
        }
        case 'bin': {
          const a = e(x.l), b = e(x.r);
          if (x.op === '&&') return a === false || b === false ? false : a === true && b === true ? true : U;
          if (x.op === '||') return a === true || b === true ? true : a === false && b === false ? false : U;
          if (typeof a !== 'bigint' || typeof b !== 'bigint') return U;
          switch (x.op) {
            case '==': return a === b; case '!=': return a !== b;
            case '>': return a > b; case '>=': return a >= b;
            case '<': return a < b; case '<=': return a <= b;
            case '+': return a + b; case '-': return a - b; case '*': return a * b;
            default: return U;
          }
        }
      }
      return U;
    }
    for (const s of f.body) {
      if (s.s === 'require' && e(s.e) === false) return false;
      if (s.s === 'tuple' && s.binds.every(b => !vals.has(b.name))) continue;
      if (s.s === 'let' || s.s === 'assign' || s.s === 'tuple' || s.s === 'if' || s.s === 'for') {
        // Stop once local mutation could make later expressions ambiguous.
        break;
      }
    }
    return true;
  } catch { return true; }
}

/**

/** Builds the keyless successor transaction of one entry. */
export function buildDerived(project, contractName, entryName, inst, args, tip, lock, label = entryName) {
  const comp = project.compiled[contractName];
  const fee = feeFor(project, contractName);
  const execution = interpret(project, contractName, entryName, inst, args, tip, { fee, lock });
  const stateHex = bytesToHex(encodeState(comp.state_fields, execution.next));
  if (stateHex === inst.state_hex) throw new Refused('This step does not change the covenant');
  const redeem = bytesToHex(redeemFor(comp, inst.state_hex));
  const nextRedeem = redeemFor(comp, stateHex);
  const value = BigInt(inst.value) - fee;
  if (value <= 0n) throw new Refused('The coin cannot pay the network fee');
  const index = (project.record.contracts || []).findIndex(c => c.name === contractName);
  if (index < 0) throw new Refused('This contract is not in the project');
  const plan = {
    tx_version: 1,
    entry: label,
    inputs: [{ previous_outpoint: { transaction_id: inst.txid, index: inst.index }, redeem_hex: redeem,
      signature_script_hex: entryScript(comp.entries, entryName, encodeArgs(args), redeem),
      value_sompi: String(inst.value), compute_budget: budgetFor(project, contractName), covenant_id: inst.covenant_id, sig_slots: [] }],
    outputs: [{ script_public_key_hex: p2shSpkHex(nextRedeem), value_sompi: value.toString(), redeem_hex: bytesToHex(nextRedeem),
      covenant: { authorizing_input: 0, covenant_id: inst.covenant_id } }],
    lock_time: String(lock),
    payload_hex: encodeCvx1([{ output: 0, contract: index, stateHex }]),
  };
  return { plan, next: execution.next, execution, fee: fee.toString() };
}

/** The commit a single 32 byte secret entry must match, read from the covenant source. */
export function secretCommitOf(project, contractName, entryName) {
  const ent = project.compiled?.[contractName]?.entries?.[entryName];
  const params = ent?.params || [];
  if (params.length !== 1 || params[0].type?.kind !== 'fixed_bytes' || params[0].type.len !== 32) return null;
  if (needsWalletSignature(project, contractName, entryName)) return null;
  const c = contractOf(project, contractName);
  const f = c.functions.find(x => x.kind === 'entry' && x.name === entryName);
  if (!f) return null;
  const rec = project.record.contracts.find(x => x.name === contractName);
  const name = params[0].name;
  const strip = e => { while (e && (e.t === 'paren' || e.t === 'cast')) e = e.t === 'paren' ? e.e : e.args[0]; return e; };
  for (const s of f.body) {
    if (s.s !== 'require') continue;
    const e = s.e?.t === 'paren' ? s.e.e : s.e;
    if (e?.t !== 'bin' || e.op !== '==') continue;
    for (const [h, other] of [[e.l, e.r], [e.r, e.l]]) {
      if (h?.t !== 'call' || h.fn !== 'blake2b' || h.args.length !== 1) continue;
      const inner = strip(h.args[0]);
      const target = strip(other);
      if (inner?.t !== 'id' || (inner.name ?? inner.v) !== name || target?.t !== 'id') continue;
      const i = c.params.findIndex(p => p.name === (target.name ?? target.v));
      if (i < 0) continue;
      const a = rec.ctor_args?.[i];
      const v = a?.value ?? a?.data ?? a;
      const hex = Array.isArray(v) ? bytesToHex(v) : String(v || '').replace(/^0x/, '').toLowerCase();
      if (/^[0-9a-f]{64}$/.test(hex)) return hex;
    }
  }
  return null;
}

export function secretMatches(secret, commit) {
  const s = String(secret || '').trim().toLowerCase().replace(/^0x/, '');
  return /^[0-9a-f]{64}$/.test(s) && bytesToHex(blake2b32(hexToBytes(s))) === commit ? s : '';
}

/**
 * The derived steps of one coin. feed: { fields, timeField, latest(), first(from, to) }.
 * Returns [{ entry, kind, label, status, gate, window?, round?, commit?, plan?, fee?, inst }].
 */
export async function deriveSteps(project, inst, tip, feed, nowMs = Date.now()) {
  const contractName = inst.contract;
  const comp = project.compiled?.[contractName];
  if (!comp) return [];
  const state = decodeState(comp.state_fields || [], inst.state_hex);
  const now = BigInt(tip.daa);
  const nowSec = BigInt(Math.floor(nowMs / 1000));
  const published = new Set((project.record?.steps || []).filter(s => s.contract === contractName).map(s => s.entry));
  const lockOf = entry => entryDaaLock(project, { contract: contractName, entry, args: [] }, state);
  const out = [];
  let supported = false;
  for (const entry of signedEntries(project, contractName)) {
    if (published.has(entry)) continue;
    let sample, layout, map, window;
    try {
      sample = await feed.latest();
      if (!sample) continue;
      layout = layoutOf(sample, feed.fields);
      map = mappingFor(project, contractName, entry, inst, tip, sample, layout);
      window = windowFor(project, contractName, entry, inst, tip, map.mapping, sample, feed.timeField);
    } catch { continue; }
    supported = true;
    if (!stateEligible(project, contractName, entry, inst) || window.from > window.to) continue;
    const lock = lockOf(entry);
    const label = stepLabel(entry, feed.priceField && map.mapping.includes(feed.priceField) ? 'signed' : 'data');
    const item = { entry, kind: 'signed', label, gate: lock.toString(), window: { from: window.from.toString(), to: window.to.toString() }, inst };
    if (nowSec < window.from) { out.push({ ...item, status: 'waiting_for_round' }); continue; }
    const round = await feed.first(window.from, window.to);
    const ts = round && DIGITS.test(String(round[feed.timeField])) ? BigInt(round[feed.timeField]) : -1n;
    if (!round || ts < window.from || ts > window.to || !roundOk(round, layout) || String(round.pubkey).toLowerCase() !== map.pubkey) {
      out.push({ ...item, status: nowSec > window.to ? 'no_round' : 'waiting_for_round' });
      continue;
    }
    try {
      const built = buildDerived(project, contractName, entry, inst, signedArgs(project, contractName, entry, map.mapping, round), tip, lock, label);
      const sigs = built.execution.signatures;
      if (!sigs.length || sigs.some(s => !s.ok)) continue;
      out.push({ ...item, status: now >= lock ? 'ready' : 'waiting', plan: built.plan, fee: built.fee, round });
    } catch { /* the covenant refuses this round now */ }
  }
  if (!supported) return [];
  let c;
  try { c = contractOf(project, contractName); } catch { return out; }
  for (const f of c.functions) {
    if (f.kind !== 'entry' || published.has(f.name) || !comp.entries?.[f.name]) continue;
    if (!f.params.length) {
      if (needsWalletSignature(project, contractName, f.name)) continue;
      const lock = lockOf(f.name);
      if (lock <= 0n) continue;
      const label = stepLabel(f.name, 'timed');
      try {
        const built = buildDerived(project, contractName, f.name, inst, [], tip, lock, label);
        out.push({ entry: f.name, kind: 'timed', label, gate: lock.toString(), status: now >= lock ? 'ready' : 'waiting', plan: built.plan, fee: built.fee, inst });
      } catch { /* not possible in this state */ }
      continue;
    }
    let commit;
    try { commit = secretCommitOf(project, contractName, f.name); } catch { commit = null; }
    if (!commit || !stateEligible(project, contractName, f.name, inst)) continue;
    const lock = lockOf(f.name);
    out.push({ entry: f.name, kind: 'secret', label: stepLabel(f.name, 'secret'), gate: lock.toString(), commit, status: now >= lock ? 'ready' : 'waiting', inst });
  }
  return out;
}

/** Builds the reveal transaction once a matching secret is given. */
export function buildSecretStep(project, item, secret, tip) {
  const s = secretMatches(secret, item.commit);
  if (!s) throw new Error('That secret does not match the one this covenant committed to.');
  return buildDerived(project, item.inst.contract, item.entry, item.inst, [Buffer.from(s, 'hex')], tip, BigInt(item.gate), item.label);
}

/** Checks the finished transaction with the network engine, then sends it. */
export async function sendDerived(item, plan, tip, post) {
  const env = stepEnvironment(item.inst, {}, tip, '0');
  if (env.tip_daa < BigInt(item.gate) || env.tip_daa < BigInt(plan.lock_time)) throw new Error('This step is not open yet.');
  const body = keylessBody(plan);
  const txid = transactionIdFor(body);
  const check = await post(keylessBody(plan, { checkOnly: true }));
  const proof = check?.reply;
  if (!check?.ok || proof?.checked !== true || proof.may_submit !== true ||
      proof.submitted || proof.accepted || proof.error || proof.reason || proof.outcome_unknown || proof.outcomeUnknown ||
      proof.tx_id || proof.txid || proof.transactionId || proof.transaction_id || proof.submitted_tx_id) {
    throw new Error('The covenant refused this step: ' + String(proof?.message || proof?.error || check?.status || 'no verified preflight').slice(0, 200));
  }
  const sent = await post(body);
  const ack = sent?.reply;
  const ids = [ack?.tx_id, ack?.transactionId, ack?.transaction_id, ack?.txid, ack?.submitted_tx_id].filter(v => v != null);
  if (!sent?.ok || ack?.accepted !== true || ack.submitted !== true || ack.outcome_unknown || ack.outcomeUnknown ||
      ack.error || ack.reason || !ids.length || ids.some(id => id !== txid)) {
    throw new Error('Submission is uncertain. Check transaction ' + txid + ' before trying again.');
  }
  return { txid, payload_hex: plan.payload_hex };
}

/** A secret kept in this browser whose hash is the given commit, or ''. */
export async function findKeptSecret(commit, store, storage) {
  const candidates = [];
  try {
    for (const [, v] of await store.all()) if (v?.kind === 'secret' && v.secret) candidates.push(v.secret);
  } catch { /* no device store */ }
  try {
    const s = storage ?? globalThis.localStorage;
    for (const row of keptSecrets(s)) if (row?.secret) candidates.push(row.secret);
    const older = JSON.parse(s?.getItem('covex.commit.secrets.v1') || '[]');
    if (Array.isArray(older)) for (const row of older) if (row?.secretHex) candidates.push(row.secretHex);
  } catch { /* no local storage */ }
  for (const c of candidates) { const hit = secretMatches(c, commit); if (hit) return hit; }
  return '';
}

/** Every commit a secret entry of this project checks. */
export function projectCommits(project) {
  const out = new Set();
  for (const c of project?.record?.contracts || []) {
    for (const entry of Object.keys(project.compiled?.[c.name]?.entries || {})) {
      try { const commit = secretCommitOf(project, c.name, entry); if (commit) out.add(commit); } catch { /* unreadable */ }
    }
  }
  return [...out];
}

/**
 * A keyless site transaction sent with lock time 0 takes the lock time its entry requires,
 * read from the published source. Anything else is returned unchanged.
 */
export function withEntryLock(project, body, coins) {
  try {
    const tx = body?.transaction;
    if (!tx || String(tx.lockTime ?? 0) !== '0' || !Array.isArray(tx.inputs)) return body;
    let lock = 0n;
    for (const inp of tx.inputs) {
      const coin = (coins || []).find(c => c.txid === String(inp.previousOutpoint?.transactionId).toLowerCase() && Number(c.index) === Number(inp.previousOutpoint?.index));
      const comp = coin && project.compiled?.[coin.contract];
      if (!comp) continue;
      const b = hexToBytes(inp.signatureScript);
      const pushes = [];
      for (let at = 0; at < b.length;) {
        const op = b[at];
        if (op >= 0x51 && op <= 0x60) { pushes.push(Uint8Array.of(op - 0x50)); at += 1; continue; }
        const r = readPush(b, at); pushes.push(r.data); at = r.next;
      }
      if (pushes.length < 2) continue;
      if (bytesToHex(pushes[pushes.length - 1]) !== bytesToHex(redeemFor(comp, coin.state_hex))) continue;
      const tag = bytesToHex(pushes[pushes.length - 2]);
      const entry = Object.keys(comp.entries || {}).find(k => comp.entries[k].dispatch_tag === tag);
      if (!entry || needsWalletSignature(project, coin.contract, entry)) continue;
      const need = entryDaaLock(project, { contract: coin.contract, entry, args: [] }, decodeState(comp.state_fields || [], coin.state_hex));
      if (need > lock) lock = need;
    }
    if (lock <= 0n) return body;
    return { ...body, transaction: { ...tx, lockTime: Number(lock) } };
  } catch { return body; }
}
