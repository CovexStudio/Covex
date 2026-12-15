// covenantSpec/analyze.js (Covenant Creator, details stream, owner t298u t300u, 2026-12-10).
// Reads who may spend each entry of a covenant, and on what proof, from the parsed SilverScript
// (silverParse.js) and checks it against the compiled script (scriptOps.js). It never guesses:
// anything it cannot follow becomes an "unknown" fact, and the Details panel then says plainly
// that Covex could not tell, instead of saying anyone can send it.
//
// Facts per entry:
//   gate      'sig' | 'threshold' | 'signed-data' | 'proof' | 'secret' | 'open' | 'unknown'
//   sigs      transaction signature checks [{ key, keys, algo, conditional, times, caller }]
//   threshold { need, total, keys } when signatures are counted against a number
//   messages  signed message checks [{ key, keys, over, hash }]
//   proofs    zero knowledge proof checks [{ verifier, inputs }]
//   secrets   hash preimage checks [{ hash, target }]
//   merkle    Merkle path checks [{ root, depth }]
//   locks     [{ kind: 'daa' | 'time' | 'age', op, value, conditional }]
//   outputs   [{ index, text }] output constraints read from the code
//   unknown   [code] rules that touch keys or proofs in a way this reader does not follow
//   branches  text of the condition when the needed signature depends on a branch

import { parse, code, walkExpr } from './silverParse.js';

const SIG_FNS = new Set(['checkSig', 'checkSigEcdsa']);
const MSG_FNS = new Set(['checkMsgSig', 'checkDataSig', 'checkMsgSigEcdsa', 'checkDataSigEcdsa']);
const MULTI_FNS = new Set(['checkMultiSig', 'checkMultiSigEcdsa']);
const HASH_FNS = new Set(['sha256', 'blake2b', 'hash256', 'ripemd160', 'hash160', 'sha1']);
const isProofFn = (fn) => /^(g16|r0)\./.test(fn) || /groth16|verifyProof/i.test(fn);

const unwrap = (e) => {
  let x = e;
  for (;;) {
    if (!x) return x;
    if (x.t === 'paren') { x = x.e; continue; }
    if (x.t === 'cast' && x.args.length === 1) { x = x.args[0]; continue; }
    if (x.t === 'call' && x.fn === 'pubkey' && x.args.length === 1) { x = x.args[0]; continue; }
    if (x.t === 'as') { x = x.e; continue; }
    return x;
  }
};

function numOf(e, consts) {
  const x = unwrap(e);
  if (!x) return null;
  if (x.t === 'num') return Number(x.v);
  if (x.t === 'id' && consts[x.name] != null) return numOf(consts[x.name], {});
  if (x.t === 'un' && x.op === '-') { const v = numOf(x.e, consts); return v == null ? null : -v; }
  return null;
}

function hasCall(e, pred) {
  let hit = false;
  walkExpr(e, (n) => { if (n.t === 'call' && pred(n.fn)) hit = true; });
  return hit;
}

function contractOf(source) {
  try { return parse(source); } catch { return null; }
}

/**
 * analyze(source, { compiled }) -> { ok, entries: { name: facts }, errors }
 * `compiled` (optional) is the stored compile of this contract: { script_hex, entries: { name: { dispatch_tag } } }.
 * `gates` (optional) may be given directly instead, as from scriptOps.entryGates.
 */
export function analyze(source, { gates = null } = {}) {
  const c = contractOf(source);
  if (!c) return { ok: false, entries: {}, errors: [{ message: 'no contract found' }] };
  const consts = Object.fromEntries(c.constants.map((k) => [k.name, k.value]));
  const ctorNames = new Set(c.params.map((p) => p.name));
  const fieldNames = new Set(c.fields.map((f) => f.name));
  const fns = Object.fromEntries(c.functions.map((f) => [f.name, f]));
  const entries = {};
  for (const f of c.functions.filter((x) => x.entry)) {
    const facts = analyzeEntry(f, { consts, ctorNames, fieldNames, fns });
    if (gates) crossCheck(facts, gates[f.name]);
    entries[f.name] = facts;
  }
  return { ok: !c.errors.length, entries, errors: c.errors, contract: c.name };
}

function newFacts() {
  return { gate: 'open', sigs: [], threshold: null, messages: [], proofs: [], secrets: [], merkle: [], locks: [], outputs: [], unknown: [], branches: [], children: [], script: null };
}

function analyzeEntry(fn, base) {
  const facts = newFacts();
  const params = new Map(fn.params.map((p) => [p.name, p.type]));
  const ctx = { ...base, facts, depth: 0 };
  const env = new Map();
  for (const [n, ty] of params) env.set(n, { kind: 'param', type: ty });
  const tree = walk(fn.body, env, ctx, { loop: 1, cond: false, stack: [fn.name] });
  facts.gate = classify(tree, facts);
  return facts;
}

// ---- key and message words --------------------------------------------------------------

/** Which declared names a key expression can be, and whether the sender picks it. */
function keyRef(e, env, ctx) {
  const x = unwrap(e);
  if (!x) return { names: [], caller: false, code: '' };
  if (x.t === 'id') {
    const v = env.get(x.name);
    if (v?.kind === 'param') return { names: [x.name], caller: true, code: x.name };
    if (v?.kind === 'expr') return keyRef(v.e, env, ctx);
    if (v?.kind === 'keys') return { names: v.names, caller: v.caller, code: x.name, choice: v.choice };
    return { names: [x.name], caller: false, code: x.name };
  }
  // A helper that returns one of several contract keys: res_key(w).0 or res_key(w).
  const call = x.t === 'tfield' ? unwrap(x.obj) : x;
  if (call?.t === 'call' && ctx.fns?.[call.fn] && !ctx.fns[call.fn].entry) {
    const names = helperReturnNames(ctx.fns[call.fn], x.t === 'tfield' ? x.n : 0);
    if (names.length) {
      const caller = call.args.some((a) => { const u = unwrap(a); return u?.t === 'id' && env.get(u.name)?.kind === 'param'; });
      return { names, caller: false, code: code(x), choice: names.length > 1 ? call.args.map(code).join(', ') : '', picked: caller };
    }
  }
  if (x.t === 'cond') {
    const a = keyRef(x.a, env, ctx); const b = keyRef(x.b, env, ctx);
    return { names: [...new Set([...a.names, ...b.names])], caller: a.caller || b.caller, code: code(x), choice: code(x.c) };
  }
  if (x.t === 'index') {
    const list = unwrap(x.obj);
    const name = list?.t === 'id' ? list.name : code(x.obj);
    const v = list?.t === 'id' ? env.get(list.name) : null;
    return { names: [name], caller: v?.kind === 'param', code: code(x), list: name };
  }
  return { names: [], caller: false, code: code(x) };
}

/** Contract names a helper can return at tuple position `n` (every value its returned variable may hold). */
function helperReturnNames(fn, n) {
  const held = new Map();
  const add = (name, e) => {
    const u = unwrap(e);
    if (u?.t === 'id') held.set(name, [...new Set([...(held.get(name) || []), ...(held.get(u.name) || [u.name])])]);
    else if (u?.t === 'cond') { add(name, u.a); add(name, u.b); }
  };
  let ret = null;
  const visit = (stmts) => {
    for (const st of stmts || []) {
      if ((st.s === 'let' || st.s === 'assign') && st.e) add(st.name, st.e);
      else if (st.s === 'if') { visit(st.then); visit(st.els); }
      else if (st.s === 'block') visit(st.body);
      else if (st.s === 'return') ret = st.list[n] || null;
    }
  };
  visit(fn.body);
  const r = unwrap(ret);
  if (!r) return [];
  if (r.t === 'id') return held.get(r.name) || [r.name];
  if (r.t === 'cond') return [unwrap(r.a), unwrap(r.b)].filter((y) => y?.t === 'id').map((y) => y.name);
  return [];
}

/** The named parts a signed message is built from. */
function messageParts(e, env, seen = new Set()) {
  const out = [];
  walkExpr(e, (n) => {
    if (n.t === 'id') {
      if (n.name === 'this' || n.name === 'tx' || seen.has(n.name)) return;
      seen.add(n.name);
      const v = env.get(n.name);
      if (v?.kind === 'expr') out.push(...messageParts(v.e, env, seen));
      else out.push(n.name);
    }
  });
  return out;
}

function hashOf(e) {
  const x = unwrap(e);
  if (x?.t === 'call' && HASH_FNS.has(x.fn)) return x.fn;
  return '';
}

// ---- statements ---------------------------------------------------------------------------

function atomOfCall(n, env, ctx, scope) {
  if (SIG_FNS.has(n.fn) && n.args.length >= 2) {
    const k = keyRef(n.args[1], env, ctx);
    return { k: 'sig', algo: n.fn === 'checkSigEcdsa' ? 'ecdsa' : 'schnorr', key: k, times: scope.loop };
  }
  if (MULTI_FNS.has(n.fn)) {
    const k = keyRef(n.args[1], env, ctx);
    return { k: 'multi', key: k, times: scope.loop, code: code(n) };
  }
  if (MSG_FNS.has(n.fn) && n.args.length >= 3) {
    const k = keyRef(n.args[2], env, ctx);
    const msg = n.args[1];
    let inner = unwrap(msg);
    let hash = hashOf(msg);
    const held = inner?.t === 'id' ? env.get(inner.name) : null;
    if (held && (held.kind === 'expr' || held.kind === 'hashchain') && held.e) { const d = held.e; hash = hash || hashOf(d); inner = d; }
    const over = [...new Set(messageParts(inner, env))].filter((p) => !SIG_FNS.has(p));
    return { k: 'msg', key: k, over, hash, times: scope.loop };
  }
  return null;
}

/** Auth atoms an expression guarantees when it is required to be true. */
function mustAtoms(e, env, ctx, scope) {
  const x = e?.t === 'paren' ? e.e : e;
  if (!x) return { k: 'all', items: [] };
  if (x.t === 'call') {
    const a = atomOfCall(x, env, ctx, scope);
    if (a) return a;
    if (ctx.fns[x.fn]) return inlineCall(x, env, ctx, scope);
  }
  if (x.t === 'bin' && x.op === '&&') return { k: 'all', items: [mustAtoms(x.l, env, ctx, scope), mustAtoms(x.r, env, ctx, scope)] };
  if (x.t === 'bin' && x.op === '||') return { k: 'any', items: [mustAtoms(x.l, env, ctx, scope), mustAtoms(x.r, env, ctx, scope)], cond: '' };
  if (x.t === 'id') {
    const v = env.get(x.name);
    if (v?.kind === 'atom') return v.atom;
  }
  // A counted set of signatures compared with a number.
  if (x.t === 'bin' && ['>=', '>', '==', '<=', '<'].includes(x.op)) {
    const L = unwrap(x.l); const R = unwrap(x.r);
    const side = (y) => (y?.t === 'id' && env.get(y.name)?.kind === 'counter' ? env.get(y.name) : null);
    let counter = side(L); let need = x.r; let op = x.op;
    if (!counter && side(R)) { counter = side(R); need = x.l; op = { '<=': '>=', '<': '>', '>=': '<=', '>': '<', '==': '==' }[x.op]; }
    if (counter && counter.contrib.length && ['>=', '>', '=='].includes(op)) {
      const total = counter.contrib.reduce((s, a) => s + (a.times || 1), 0);
      const n = numOf(need, ctx.consts);
      return { k: 'thresh', need: n != null ? (op === '>' ? n + 1 : n) : null, needCode: op === '>' ? `${code(need)} + 1` : code(need), total, atoms: counter.contrib };
    }
    // Hash preimage or Merkle root: hash(x) == stored value.
    if (x.op === '==') {
      const pre = [[L, R], [R, L]].find(([a]) => hashOf(a));
      const stored = (y) => y?.t === 'id' && !env.get(y.name);
      if (pre && stored(pre[1])) { ctx.facts.secrets.push({ hash: hashOf(pre[0]), target: pre[1].name, conditional: !!scope.cond }); return { k: 'secret', target: pre[1].name }; }
      const chain = [[L, R], [R, L]].find(([a]) => a?.t === 'id' && env.get(a.name)?.kind === 'hashchain');
      if (chain && stored(chain[1])) {
        const v = env.get(chain[0].name);
        if (v.loop) { ctx.facts.merkle.push({ root: chain[1].name, depth: v.loop, leaf: v.leaf, conditional: !!scope.cond }); return { k: 'merkle', root: chain[1].name }; }
        ctx.facts.secrets.push({ hash: v.hash, target: chain[1].name, conditional: !!scope.cond });
        return { k: 'secret', target: chain[1].name };
      }
    }
  }
  if (hasCall(x, (f) => SIG_FNS.has(f) || MSG_FNS.has(f) || MULTI_FNS.has(f) || isProofFn(f))) {
    ctx.facts.unknown.push(code(x));
    return { k: 'unknown', code: code(x) };
  }
  collectHelperCalls(x, env, ctx, scope);
  return { k: 'all', items: [] };
}

/** Helper calls inside an expression run their own requires: walk them too. */
function collectHelperCalls(e, env, ctx, scope, out = []) {
  walkExpr(e, (n) => { if (n.t === 'call' && ctx.fns[n.fn] && !ctx.fns[n.fn].entry) out.push(inlineCall(n, env, ctx, scope)); });
  return out;
}

function inlineCall(call, env, ctx, scope) {
  const f = ctx.fns[call.fn];
  if (!f || scope.stack.includes(f.name) || scope.stack.length > 8) return { k: 'all', items: [] };
  const inner = new Map();
  // The helper sees the contract names, and its parameters stand for the caller's arguments.
  f.params.forEach((p, i) => {
    const arg = call.args[i];
    if (!arg) return;
    const a = unwrap(arg);
    if (a?.t === 'id' && env.get(a.name)) inner.set(p.name, env.get(a.name));
    else inner.set(p.name, { kind: 'expr', e: arg });
  });
  return walk(f.body, inner, ctx, { ...scope, stack: [...scope.stack, f.name] });
}

function counterBump(stmt, env) {
  // n = n + 1  (inside if (checkSig(...)))
  if (stmt?.s !== 'assign') return null;
  const v = env.get(stmt.name);
  if (v?.kind !== 'counter') return null;
  const e = unwrap(stmt.e);
  if (e?.t === 'bin' && e.op === '+' && unwrap(e.l)?.t === 'id' && unwrap(e.l).name === stmt.name && numOf(e.r, {}) === 1) return v;
  return null;
}

/** Atoms added by a sum such as (checkSig(a, k1) ? 1 : 0) + (checkSig(b, k2) ? 1 : 0). */
function sumAtoms(e, env, ctx, scope) {
  const x = unwrap(e);
  if (!x) return null;
  if (x.t === 'num' && Number(x.v) === 0) return [];
  if (x.t === 'cond' && numOf(x.a, {}) === 1 && numOf(x.b, {}) === 0) {
    const c = unwrap(x.c);
    if (c?.t === 'call') { const a = atomOfCall(c, env, ctx, scope); if (a && a.k === 'sig') return [a]; }
    return null;
  }
  if (x.t === 'cast' && /^int/.test(x.type) && x.args.length === 1) {
    const c = unwrap(x.args[0]);
    if (c?.t === 'call') { const a = atomOfCall(c, env, ctx, scope); if (a && a.k === 'sig') return [a]; }
  }
  if (x.t === 'bin' && x.op === '+') {
    const l = sumAtoms(x.l, env, ctx, scope); const r = sumAtoms(x.r, env, ctx, scope);
    if (l && r) return [...l, ...r];
    if (l && unwrap(x.l)?.t === 'id') return null;
    if (l && r === null && unwrap(x.r)?.t === 'id' && env.get(unwrap(x.r).name)?.kind === 'counter') return [...l, ...env.get(unwrap(x.r).name).contrib];
  }
  if (x.t === 'id' && env.get(x.name)?.kind === 'counter') return [...env.get(x.name).contrib];
  return null;
}

function isHashExpr(e) {
  const x = unwrap(e);
  return !!(x && x.t === 'call' && HASH_FNS.has(x.fn));
}

function outputFact(e, env, ctx) {
  // tx.outputs[i].scriptPubKey == byte[](new ScriptPubKeyP2PK(k)) or == a variable holding one of several.
  const x = unwrap(e);
  if (!(x?.t === 'bin' && x.op === '==')) return;
  const sides = [[x.l, x.r], [x.r, x.l]];
  for (const [a, b] of sides) {
    if (!(a?.t === 'member' && a.prop === 'scriptPubKey' && a.obj?.t === 'index' && unwrap(a.obj.obj)?.t === 'member' && code(a.obj.obj) === 'tx.outputs')) continue;
    const idx = code(a.obj.i);
    const t = unwrap(b);
    if (t?.t === 'new' && /P2PK/.test(t.name)) { ctx.facts.outputs.push({ index: idx, kind: 'pays', keys: keyRef(t.args[0], env, ctx).names }); return; }
    if (t?.t === 'id' && env.get(t.name)?.kind === 'spk') { const v = env.get(t.name); ctx.facts.outputs.push({ index: idx, kind: 'pays', keys: v.keys, choice: v.choice }); return; }
    if (t?.t === 'member' && t.prop === 'scriptPubKey' && /^tx\.inputs\[this\.activeInputIndex\]$/.test(code(t.obj))) { ctx.facts.outputs.push({ index: idx, kind: 'same-script' }); return; }
    if (t?.t === 'id' && /activeScriptPubKey/.test(t.name)) { ctx.facts.outputs.push({ index: idx, kind: 'same-script' }); return; }
    ctx.facts.outputs.push({ index: idx, kind: 'script', code: code(b) });
    return;
  }
}

function lockFact(e, ctx, conditional) {
  const x = unwrap(e);
  if (!(x?.t === 'bin')) return;
  if (x.op === '&&') { lockFact(x.l, ctx, conditional); lockFact(x.r, ctx, conditional); return; }
  if (!['>=', '>', '<=', '<'].includes(x.op)) return;
  const L = code(unwrap(x.l)); const R = code(unwrap(x.r));
  const kinds = { 'tx.daa': 'daa', 'tx.time': 'time', 'this.ageDaa': 'age' };
  if (kinds[L]) ctx.facts.locks.push({ kind: kinds[L], op: x.op, value: unwrap(x.r), conditional });
  else if (kinds[R]) ctx.facts.locks.push({ kind: kinds[R], op: { '>=': '<=', '>': '<', '<=': '>=', '<': '>' }[x.op], value: unwrap(x.l), conditional });
}

function walk(stmts, env, ctx, scope) {
  const items = [];
  for (const st of stmts || []) {
    switch (st.s) {
      case 'block': items.push(walk(st.body, env, ctx, scope)); break;
      case 'require': {
        items.push(mustAtoms(st.e, env, ctx, scope));
        lockFact(st.e, ctx, scope.cond);
        outputFact(st.e, env, ctx);
        break;
      }
      case 'let':
      case 'assign': {
        const name = st.name;
        const e = st.e;
        const prev = env.get(name);
        const x = unwrap(e);
        if (st.s === 'let' && x?.t === 'num' && Number(x.v) === 0 && /^int/.test(st.type)) { env.set(name, { kind: 'counter', contrib: [] }); break; }
        if (prev?.kind === 'counter') {
          const add = sumAtoms(e, env, ctx, scope);
          if (add) { prev.contrib = add; break; }
        }
        const sum = st.s === 'let' && /^int/.test(st.type || '') ? sumAtoms(e, env, ctx, scope) : null;
        if (sum && sum.length) { env.set(name, { kind: 'counter', contrib: sum }); break; }
        if (x?.t === 'call') {
          const a = atomOfCall(x, env, ctx, scope);
          if (a) { env.set(name, { kind: 'atom', atom: a }); break; }
        }
        if (x?.t === 'new' && /P2PK/.test(x.name)) {
          const keys = keyRef(x.args[0], env, ctx).names;
          if (prev?.kind === 'spk' && st.s === 'assign') { prev.keys = [...new Set([...prev.keys, ...keys])]; prev.choice = prev.choice || scope.condCode || ''; } else env.set(name, { kind: 'spk', keys });
          break;
        }
        if (isHashExpr(e)) {
          if (prev?.kind === 'hashchain' && st.s === 'assign') { if (scope.loop > 1) prev.loop = Math.max(prev.loop || 0, scope.loop); break; }
          if (prev?.kind !== 'hashchain') { env.set(name, { kind: 'hashchain', e, hash: hashOf(e), loop: 0, leaf: [...new Set(messageParts(e, env))] }); }
          break;
        }
        if (prev?.kind === 'hashchain' && st.s === 'assign') break;
        items.push(...collectHelperCalls(e, env, ctx, scope));
        if (hasCall(e, (f) => SIG_FNS.has(f) || MSG_FNS.has(f) || MULTI_FNS.has(f))) { ctx.facts.unknown.push(code(e)); items.push({ k: 'unknown', code: code(e) }); }
        env.set(name, { kind: 'expr', e });
        break;
      }
      case 'tuple':
      case 'destructure': {
        items.push(...collectHelperCalls(st.e, env, ctx, scope));
        for (const b of st.binds) env.set(b.name, { kind: 'expr', e: st.e });
        break;
      }
      case 'if': {
        const c = unwrap(st.c);
        // if (checkSig(...)) { n = n + 1; }: one counted signature, nothing guaranteed.
        if (c?.t === 'call' && (SIG_FNS.has(c.fn))) {
          const a = atomOfCall(c, env, ctx, scope);
          const bump = st.then.length === 1 ? counterBump(st.then[0], env) : null;
          if (bump && !st.els) { bump.contrib.push(a); break; }
          ctx.facts.sigs.push({ ...sigFact(a), conditional: true });
          items.push({ k: 'any', items: [walk(st.then, env, ctx, { ...scope, cond: true }), walk(st.els || [], env, ctx, { ...scope, cond: true })], cond: code(st.c) });
          break;
        }
        if (hasCall(st.c, (f) => SIG_FNS.has(f) || MSG_FNS.has(f) || MULTI_FNS.has(f) || isProofFn(f))) { ctx.facts.unknown.push(code(st.c)); items.push({ k: 'unknown', code: code(st.c) }); }
        items.push(...collectHelperCalls(st.c, env, ctx, scope));
        const sub = { ...scope, cond: true, condCode: code(st.c) };
        const a = walk(st.then, env, ctx, sub);
        const b = walk(st.els || [], env, ctx, sub);
        items.push({ k: 'any', items: [a, b], cond: code(st.c) });
        break;
      }
      case 'for': {
        const from = numOf(st.from, ctx.consts); const to = numOf(st.to, ctx.consts); const max = numOf(st.max, ctx.consts);
        const n = from != null && to != null ? Math.max(0, to - from) : (max != null ? max : 1);
        env.set(st.v, { kind: 'loopvar' });
        items.push(walk(st.body, env, ctx, { ...scope, loop: scope.loop * Math.max(1, n), loopMax: max }));
        break;
      }
      case 'call': {
        const x = unwrap(st.e);
        if (x?.t === 'call' && isProofFn(x.fn)) {
          ctx.facts.proofs.push({ verifier: x.fn, inputs: x.args.slice(2).map((a) => code(a)), conditional: !!scope.cond });
          items.push({ k: 'proof', verifier: x.fn });
          break;
        }
        if (x?.t === 'call' && /^validateOutputStateWithTemplate$/.test(x.fn)) ctx.facts.children.push({ index: code(x.args[0]), kind: 'other-code', code: code(x.args[x.args.length - 1]) });
        else if (x?.t === 'call' && /^validateOutputState$/.test(x.fn)) ctx.facts.children.push({ index: code(x.args[0]), kind: 'same-code' });
        if (x?.t === 'call' && ctx.fns[x.fn]) { items.push(inlineCall(x, env, ctx, scope)); break; }
        if (x?.t === 'call') { const a = atomOfCall(x, env, ctx, scope); if (a) { ctx.facts.unknown.push(code(x)); items.push({ k: 'unknown', code: code(x) }); break; } }
        items.push(...collectHelperCalls(st.e, env, ctx, scope));
        break;
      }
      default: break;
    }
  }
  return { k: 'all', items };
}

function sigFact(a) {
  return { key: a.key.code, keys: a.key.names, list: a.key.list || '', choice: a.key.choice || '', algo: a.algo, times: a.times || 1, caller: !!a.key.caller };
}

// ---- classification -----------------------------------------------------------------------

/** The kinds of proof every path through the tree must carry. */
function must(t) {
  if (!t) return new Set();
  switch (t.k) {
    case 'sig': return new Set([t.key.caller ? 'callersig' : 'sig']);
    case 'multi': return new Set(['sig']);
    case 'thresh': return new Set(['threshold']);
    case 'msg': return new Set([t.key.caller ? 'callermsg' : 'msg']);
    case 'proof': return new Set(['proof']);
    case 'secret': return new Set(['secret']);
    case 'merkle': return new Set(['merkle']);
    case 'unknown': return new Set(['unknown']);
    case 'all': { const s = new Set(); for (const i of t.items) for (const k of must(i)) s.add(k); return s; }
    case 'any': {
      const sets = t.items.map(must);
      // Unknown in any branch stays unknown: never claim less than the code may need.
      if (sets.some((s) => s.has('unknown'))) return new Set(['unknown']);
      return new Set([...sets[0]].filter((k) => sets.every((s) => s.has(k))));
    }
    default: return new Set();
  }
}

function collect(t, facts, cond) {
  if (!t) return;
  if (t.k === 'sig') facts.sigs.push({ ...sigFact(t), conditional: !!cond });
  else if (t.k === 'multi') facts.sigs.push({ key: t.key.code, keys: t.key.names, list: t.key.list || '', algo: 'multisig', times: t.times || 1, caller: !!t.key.caller, conditional: !!cond });
  else if (t.k === 'msg') facts.messages.push({ key: t.key.code, keys: t.key.names, choice: t.key.choice || '', over: t.over, hash: t.hash, caller: !!t.key.caller, times: t.times || 1, conditional: !!cond });
  else if (t.k === 'thresh') { facts.threshold = { need: t.need, needCode: t.needCode, total: t.total, keys: [...new Set(t.atoms.flatMap((a) => a.key.names))], list: t.atoms.find((a) => a.key.list)?.key.list || '' }; for (const a of t.atoms) facts.sigs.push({ ...sigFact(a), counted: true, conditional: !!cond }); }
  else if (t.k === 'all') t.items.forEach((i) => collect(i, facts, cond));
  else if (t.k === 'any') {
    const before = facts.sigs.length + facts.messages.length;
    t.items.forEach((i) => collect(i, facts, true));
    if (facts.sigs.length + facts.messages.length > before && t.cond) facts.branches.push(t.cond);
  }
}

function classify(tree, facts) {
  // Counted signatures recorded at walk time (if (checkSig) ...) are kept; collect the rest.
  const early = facts.sigs.splice(0);
  collect(tree, facts, false);
  facts.sigs.push(...early.filter((s) => !facts.sigs.some((x) => x.key === s.key && x.counted)));
  const m = must(tree);
  // The same branch structure decides "one of these keys": every path has some signature.
  const anySig = everyPathHas(tree, (a) => (a.k === 'sig' && !a.key.caller) || a.k === 'multi');
  if (m.has('unknown') || facts.unknown.length) return 'unknown';
  if (m.has('threshold')) return 'threshold';
  if (m.has('sig') || anySig) return 'sig';
  if (m.has('callersig') && (m.has('merkle') || m.has('secret'))) return 'member';
  if (m.has('msg') || everyPathHas(tree, (a) => a.k === 'msg' && !a.key.caller)) return 'signed-data';
  if (m.has('proof')) return 'proof';
  if (m.has('merkle')) return 'member';
  if (m.has('secret')) return 'secret';
  if (facts.sigs.length || facts.messages.length) return 'partial';
  return 'open';
}

function everyPathHas(t, pred) {
  if (!t) return false;
  if (t.k === 'all') return t.items.some((i) => everyPathHas(i, pred));
  if (t.k === 'any') return t.items.every((i) => everyPathHas(i, pred));
  return pred(t);
}

// ---- compiled script cross check ---------------------------------------------------------

function crossCheck(facts, g) {
  if (!g) { facts.script = { read: false }; return; }
  const srcSig = facts.sigs.reduce((n, s) => n + (s.times || 1), 0);
  const srcMsg = facts.messages.reduce((n, s) => n + (s.times || 1), 0);
  const scrSig = g.sig + g.ecdsa + g.multisig;
  facts.script = { read: true, sig: scrSig, msgsig: g.msgsig, proof: g.proof, locktime: g.locktime, sequence: g.sequence, agrees: true };
  const disagree = (a, b) => (a > 0) !== (b > 0);
  if (disagree(srcSig, scrSig) || disagree(srcMsg, g.msgsig) || disagree(facts.proofs.length, g.proof)) {
    facts.script.agrees = false;
    facts.gate = 'unknown';
    facts.unknown.push('the compiled script and the source disagree on signature or proof checks');
  }
}
