// covenantRun.js. Runs the deterministic part of a published covenant to work out the next state
// of one successor coin for a keyless entry. It only prepares a transaction: the network engine
// checks the finished transaction before anything is sent. Knows no event kind.
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { parse, code, walkExpr } from '../covenantSpec/silverParse.js';
import { decodeState, blake2b32, hexToBytes, bytesToHex, concat } from './codec.js';

const K = { parse, code, walkExpr, decodeState, blake2b32, schnorr };

export class Bytes extends Uint8Array {
  static isBuffer(v) { return v instanceof Bytes; }
  static from(v, enc) {
    let src;
    if (typeof v === 'string') src = enc === 'hex' ? hexToBytes(v) : new TextEncoder().encode(v);
    else src = v;
    const out = new Bytes(src.length);
    out.set(src);
    return out;
  }
  static alloc(n) { return new Bytes(n); }
  static concat(list) { return Bytes.from(concat(...list)); }
  equals(o) { return this.length === o.length && this.every((x, i) => x === o[i]); }
  toString(enc) { return enc === 'hex' ? bytesToHex(this) : new TextDecoder().decode(this); }
}
const Buffer = Bytes;

class Refused extends Error {}
class Unsupported extends Error {}

const parsed = new Map();
function contractOf(project, name) {
  const c = (project.record?.contracts || []).find(x => x.name === name);
  if (!c || typeof c.source !== 'string') throw new Unsupported('No published covenant source');
  const key = c.source;
  if (!parsed.has(key)) {
    if (parsed.size > 200) parsed.clear();
    parsed.set(key, K.parse(c.source));
  }
  return parsed.get(key);
}

function bytes(v) {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  throw new Unsupported('Expected bytes');
}
function ctorValue(a, type) {
  const v = a && typeof a === 'object' && !Array.isArray(a) ? (a.value ?? a.data) : a;
  if (type === 'int' || type === 'temporal') {
    if (!/^-?\d+$/.test(String(v))) throw new Unsupported('Invalid numeric constructor value');
    return BigInt(v);
  }
  if (type === 'bool') return v === true || v === 1 || v === '1';
  if (Array.isArray(v)) return Buffer.from(v);
  if (typeof v === 'string') return Buffer.from(v.replace(/^0x/, ''), 'hex');
  throw new Unsupported('Unsupported constructor value');
}
function stateValue(f, v) {
  if (f.type?.kind === 'int') return BigInt(v);
  if (f.type?.kind === 'bool') return String(v) === '1' || v === true;
  return Buffer.from(String(v || ''), 'hex');
}
function equal(a, b) {
  if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) return a.equals(b);
  return a === b;
}
function bigint(v) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'boolean') return v ? 1n : 0n;
  throw new Unsupported('Expected an integer');
}

class Return { constructor(values) { this.values = values; } }

/**
 * Executes the deterministic part of a published covenant to derive the next
 * state of a single successor coin. The offline consensus engine remains the
 * judge of the completed transaction.
 */
function receiptFields(def) {
  return def.fields.map(f => {
    if (f.type === 'int' || f.type === 'temporal') return { name: f.name, type: { kind: 'int' } };
    if (f.type === 'bool') return { name: f.name, type: { kind: 'bool' } };
    if (f.type === 'pubkey') return { name: f.name, type: { kind: 'fixed_bytes', len: 32 } };
    const m = /^byte\[(\d+)\]$/.exec(f.type);
    if (m) return { name: f.name, type: { kind: 'fixed_bytes', len: Number(m[1]) } };
    throw new Unsupported('Unsupported receipt field type ' + f.type);
  });
}

function interpret(project, contractName, entryName, inst, rawArgs, tip, opts = {}) {
  const c = contractOf(project, contractName);
  if (c.errors.length) throw new Unsupported('Covenant source could not be fully parsed');
  const comp = project.compiled[contractName];
  const record = project.record.contracts.find(x => x.name === contractName);
  const state = K.decodeState(comp.state_fields || [], inst.state_hex);
  const global = new Map();
  c.params.forEach((p, i) => global.set(p.name, ctorValue((record.ctor_args || [])[i], p.type)));
  for (const f of comp.state_fields || []) global.set(f.name, stateValue(f, state[f.name]));
  const fns = new Map(c.functions.map(f => [f.name, f]));
  const entry = c.functions.find(f => f.kind === 'entry' && f.name === entryName);
  if (!entry) throw new Unsupported('No entry ' + entryName);

  const value = BigInt(inst.value);
  const fee = BigInt(opts.fee ?? 0);
  const cid = Buffer.from(inst.covenant_id, 'hex');
  const lock = BigInt(opts.lock ?? 0);
  const result = { states: [], checks: [], signatures: [], failures: [], comparisons: [] };
  const hashed = new Map();
  const payout = opts.payout || null;
  const deriving = !!payout && payout.derive === true;
  if (payout) Object.assign(result, { constraints: [], authorized: [] });
  const isRef = v => !!v && typeof v === 'object' && !Buffer.isBuffer(v) && v.__outRef !== undefined;
  let fuel = 20000;
  const lenient = !!opts.discover;
  const out = { __output: 0, value: value - fee };
  const input = { __input: 0, value };
  const tx = {
    daa: lock,
    __tx: true,
    inputs: [input],
    outputs: [out],
  };
  if (payout) {
    input.covenant_id = cid;
    tx.inputs.push({ __input: 1, value: BigInt(payout.receipt.value), covenant_id: Buffer.from(payout.receipt.covenant_id, 'hex') });
    tx.outputs = deriving ? [] : payout.outputs.map((o, i) => ({
      __output: i, value: BigInt(o.value_sompi),
      scriptPubKey: Buffer.from(o.script_public_key_hex, 'hex'),
    }));
  }
  global.set('tx', tx);
  global.set('this', { activeInputIndex: 0n });

  function fail(msg) {
    if (lenient) { result.failures.push(msg); return; }
    throw new Refused(msg);
  }
  function tick() {
    if (--fuel < 0) throw new Unsupported('Covenant execution limit reached');
  }
  function lookup(env, name) {
    for (let e = env; e; e = e.parent) if (e.vars.has(name)) return e.vars.get(name);
    throw new Unsupported('Unknown name ' + name);
  }
  function assign(env, name, v) {
    for (let e = env; e; e = e.parent) if (e.vars.has(name)) {
      if (e === rootEnv || global === e.vars) {
        if (!(comp.state_fields || []).some(f => f.name === name)) throw new Unsupported('Cannot assign ' + name);
      }
      e.vars.set(name, v); return;
    }
    throw new Unsupported('Cannot assign ' + name);
  }
  const rootEnv = { vars: global, parent: null };
  for (const k of c.constants) global.set(k.name, ev(k.value, rootEnv));

  function truth(v) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'bigint') return v !== 0n;
    if (Buffer.isBuffer(v)) return v.some(x => x !== 0);
    throw new Unsupported('Expected a condition');
  }

  function payoutCall(name, args) {
    switch (name) {
      case 'ScriptPubKeyP2PK': {
        const k = bytes(args[0]);
        if (k.length !== 32) throw new Refused('Wrong public key length');
        return Buffer.concat([Buffer.from([0x20]), k, Buffer.from([0xac])]);
      }
      case 'ScriptPubKeyP2SH': {
        const k = bytes(args[0]);
        if (k.length !== 32) throw new Refused('Wrong script hash length');
        return Buffer.concat([Buffer.from([0xaa, 0x20]), k, Buffer.from([0x87])]);
      }
      case 'OpInputCovenantId': {
        const i = Number(bigint(args[0]));
        if (!tx.inputs[i]) throw new Refused('No such covenant input');
        return tx.inputs[i].covenant_id;
      }
      case 'OpCovInputCount':
        return BigInt(tx.inputs.filter(i => equal(i.covenant_id, args[0])).length);
      case 'OpCovInputIdx': {
        const list = tx.inputs.map((i, n) => equal(i.covenant_id, args[0]) ? n : -1).filter(n => n >= 0);
        const n = list[Number(bigint(args[1]))];
        if (n === undefined) throw new Refused('No such covenant input');
        return BigInt(n);
      }
      case 'OpAuthOutputCount':
        if (args[0] !== 0n) throw new Unsupported('Unsupported authorizing input');
        if (deriving) return { __authCount: true };
        return BigInt(payout.outputs.filter(o => o.covenant).length);
      case 'OpAuthOutputIdx': {
        if (args[0] !== 0n) throw new Unsupported('Unsupported authorizing input');
        if (deriving) return bigint(args[1]);
        const list = payout.outputs.map((o, n) => o.covenant ? n : -1).filter(n => n >= 0);
        const n = list[Number(bigint(args[1]))];
        if (n === undefined) throw new Refused('No such authorized output');
        return BigInt(n);
      }
      case 'readInputStateWithTemplate': {
        if (args.length !== 4 || args[0] !== 1n) throw new Unsupported('Unsupported receipt input');
        const r = payout.receipt;
        const pre = Buffer.from(r.prefix, 'hex'), suf = Buffer.from(r.suffix, 'hex');
        if (args[1] !== BigInt(pre.length) || args[2] !== BigInt(suf.length)) throw new Refused('Receipt code length does not match');
        if (!equal(bytes(args[3]), Buffer.from(r.template, 'hex'))) throw new Refused('Receipt code does not match');
        const def = (c.structs || []).find(x => x.name === r.struct);
        if (!def) throw new Unsupported('Unknown receipt structure');
        const decoded = K.decodeState(receiptFields(def), r.state_hex);
        const fields = Object.create(null);
        for (const f of receiptFields(def)) fields[f.name] = stateValue(f, decoded[f.name]);
        return { __struct: def.name, fields };
      }
    }
    return undefined;
  }

  function call(name, args, depth) {
    if (payout) {
      const v = payoutCall(name, args);
      if (v !== undefined) return v;
      if (name === 'checkMsgSig') throw new Unsupported('Receipt payouts cannot depend on oracle signatures');
    }
    switch (name) {
      case 'unsigned': case 'int': return typeof args[0] === 'bigint' ? args[0] : Buffer.isBuffer(args[0]) ? BigInt(args[0][0] ?? 0) : bigint(args[0]);
      case 'blake2b': { const h = Buffer.from(K.blake2b32(bytes(args[0]))); hashed.set(h.toString('hex'), Buffer.from(bytes(args[0]))); return h; }
      case 'blake2bWithKey': throw new Unsupported('Unsupported builtin ' + name);
      case 'sha256': return Buffer.from(sha256(bytes(args[0])));
      case 'sha256d': return Buffer.from(sha256(sha256(bytes(args[0]))));
      case 'checkMsgSig': {
        const [sig, digest, pk] = args.map(bytes);
        let ok;
        try { ok = sig.length === 64 && digest.length === 32 && pk.length === 32 && K.schnorr.verify(sig, digest, pk); } catch { ok = false; }
        result.signatures.push({ ok, sig, digest, pk, message: hashed.get(digest.toString('hex')) });
        return lenient ? true : ok;
      }
      case 'checkSig': case 'checkSigEcdsa': case 'checkMsgSigEcdsa':
        throw new Unsupported('This entry requires a transaction signature');
      case 'OpInputCovenantId': return cid;
      case 'OpCovInputCount': return equal(args[0], cid) ? 1n : 0n;
      case 'OpCovInputIdx':
        if (equal(args[0], cid) && args[1] === 0n) return 0n;
        throw new Refused('No such covenant input');
      case 'OpAuthOutputCount': return args[0] === 0n ? 1n : 0n;
      case 'OpAuthOutputIdx':
        if (args[0] === 0n && args[1] === 0n) return 0n;
        throw new Refused('No such authorized output');
      case 'OpOutputCovenantId': return cid;
      case 'validateOutputState': {
        if (args.length !== 2 || args[0] !== 0n || !args[1] || args[1].__struct !== 'State') throw new Unsupported('Unsupported successor state');
        result.states.push(args[1].fields);
        return true;
      }
      case 'min': return args[0] < args[1] ? args[0] : args[1];
      case 'max': return args[0] > args[1] ? args[0] : args[1];
      case 'abs': return args[0] < 0n ? -args[0] : args[0];
    }
    if (name.startsWith('validateOutput') || name.startsWith('readInput') || name.startsWith('Op')) throw new Unsupported('Unsupported builtin ' + name);
    const f = fns.get(name);
    if (!f || f.kind !== 'function') throw new Unsupported('Unsupported function ' + name);
    return invoke(f, args, depth + 1);
  }

  function invoke(f, args, depth) {
    if (depth > 20) throw new Unsupported('Call depth exceeded');
    if (args.length !== f.params.length) throw new Unsupported('Wrong argument count for ' + f.name);
    const env = { vars: new Map(), parent: rootEnv, own: true, scope: f.name };
    f.params.forEach((p, i) => env.vars.set(p.name, args[i]));
    try {
      block(f.body, env, depth);
    } catch (e) {
      if (e instanceof Return) return e.values.length === 1 && f.returns.length <= 1 ? e.values[0] : e.values;
      throw e;
    }
    return undefined;
  }

  function cast(type, v) {
    if (type === 'byte[]') {
      if (Buffer.isBuffer(v)) return v;
      if (typeof v === 'bigint') {
        if (v < 0n || v > 255n) throw new Unsupported('Unsupported byte cast');
        return Buffer.from([Number(v)]);
      }
      if (typeof v === 'boolean') return v ? Buffer.from([1]) : Buffer.alloc(0);
    }
    if (/^(byte\[\d+\]|pubkey|datasig|sig)$/.test(type)) {
      const b = typeof v === 'bigint' && v >= 0n && v <= 255n ? Buffer.from([Number(v)]) : bytes(v);
      const m = type.match(/^byte\[(\d+)\]$/);
      const n = type === 'pubkey' ? 32 : m ? Number(m[1]) : (type === 'datasig' ? 64 : 0);
      if (n && b.length !== n) throw new Refused('Wrong byte length for ' + type);
      return b;
    }
    if (type === 'int' || type === 'temporal') {
      if (typeof v === 'bigint') return v;
      if (typeof v === 'boolean') return v ? 1n : 0n;
      throw new Unsupported('Unsupported integer cast');
    }
    if (type === 'bool') return truth(v);
    if (type === 'byte') {
      const n = bigint(v);
      if (n < 0n || n > 255n) throw new Refused('Byte out of range');
      return n;
    }
    throw new Unsupported('Unsupported cast ' + type);
  }

  let depthNow = 0;
  function ev(e, env) {
    tick();
    if (!e) throw new Unsupported('Missing expression');
    switch (e.t) {
      case 'num':
        if (e.unit) throw new Unsupported('Unsupported numeric unit');
        return BigInt(e.v);
      case 'hex': {
        const h = e.v.length % 2 ? '0' + e.v : e.v;
        if (h.length === 2) return BigInt('0x' + h);
        return Buffer.from(h, 'hex');
      }
      case 'str': return Buffer.from(e.v, 'utf8');
      case 'bool': return e.v;
      case 'paren': return ev(e.e, env);
      case 'id': return lookup(env, e.v ?? e.name);
      case 'struct': {
        const fields = Object.create(null);
        for (const f of e.fields) fields[f.k] = ev(f.v, env);
        return { __struct: e.name, fields };
      }
      case 'array': {
        const items = e.items.map(x => ev(x, env));
        return bytesFrom(items);
      }
      case 'cast': {
        // byte[](0x...) holds literal bytes of any length.
        if (/^byte\[/.test(e.type) && e.args.length === 1 && e.args[0].t === 'hex') {
          const h = e.args[0].v;
          return cast(e.type, Buffer.from(h.length % 2 ? '0' + h : h, 'hex'));
        }
        return cast(e.type, ev(e.args[0], env));
      }
      case 'as': return cast(e.type, ev(e.e, env));
      case 'cond': return truth(ev(e.c, env)) ? ev(e.a, env) : ev(e.b, env);
      case 'new': {
        if (!payout) throw new Unsupported('Unsupported expression ' + e.t);
        if (!['ScriptPubKeyP2PK', 'ScriptPubKeyP2SH'].includes(e.name)) throw new Unsupported('Unsupported constructor ' + e.name);
        return payoutCall(e.name, e.args.map(a => ev(a, env)));
      }
      case 'un': {
        const v = ev(e.e, env);
        if (e.op === '!') return !truth(v);
        return -bigint(v);
      }
      case 'member': {
        const o = ev(e.obj, env);
        if (e.prop === 'length' && (Buffer.isBuffer(o) || Array.isArray(o))) return BigInt(o.length);
        if (o && o.__struct && Object.hasOwn(o.fields, e.prop)) return o.fields[e.prop];
        if (o && !Buffer.isBuffer(o) && !Array.isArray(o) && typeof o === 'object' && Object.hasOwn(o, e.prop)) return o[e.prop];
        throw new Unsupported('Unsupported member ' + K.code(e));
      }
      case 'index': {
        const o = ev(e.obj, env), i = Number(bigint(ev(e.i, env)));
        if (deriving && o === tx.outputs) {
          if (!Number.isInteger(i) || i < 0 || i > 3) throw new Unsupported('Unsupported payout output index');
          return { __output: i, value: { __outRef: i, prop: 'value', offset: 0n }, scriptPubKey: { __outRef: i, prop: 'scriptPubKey', offset: 0n } };
        }
        if ((!Buffer.isBuffer(o) && !Array.isArray(o)) || i < 0 || i >= o.length) throw new Refused('Index out of range');
        return Buffer.isBuffer(o) ? BigInt(o[i]) : o[i];
      }
      case 'tfield': {
        const o = ev(e.obj, env);
        if (e.n === 0 && o !== undefined && (!Array.isArray(o))) return o;
        if (!Array.isArray(o) || e.n >= o.length) throw new Unsupported('Unsupported tuple access');
        return o[e.n];
      }
      case 'call': {
        const args = e.args.map(a => ev(a, env));
        return call(e.fn, args, depthNow);
      }
      case 'bin': {
        if (e.op === '&&') {
          const l = ev(e.l, env);
          if (!truth(l) && !lenient) return false;
          const r = ev(e.r, env);
          return truth(l) && truth(r);
        }
        if (e.op === '||') {
          const l = ev(e.l, env);
          if (truth(l)) return true;
          return truth(ev(e.r, env));
        }
        const l = ev(e.l, env), r = ev(e.r, env);
        if (deriving && (isRef(l) || isRef(r) || l?.__authCount || r?.__authCount)) {
          const flip = { '>=': '<=', '>': '<', '<=': '>=', '<': '>', '==': '==', '!=': '!=' };
          if (l?.__authCount || r?.__authCount) {
            const n = l?.__authCount ? r : l;
            if (e.op !== '==' || typeof n !== 'bigint') throw new Unsupported('Unsupported authorized output condition');
            result.authorized.push(Number(n));
            return true;
          }
          if (['==', '!=', '>=', '>', '<=', '<'].includes(e.op)) {
            const left = isRef(l);
            const ref = left ? l : r, other = left ? r : l;
            if (isRef(other)) throw new Unsupported('Unsupported comparison between outputs');
            result.constraints.push({ index: ref.__outRef, prop: ref.prop, offset: ref.offset, op: left ? e.op : flip[e.op], value: other });
            return true;
          }
          if (e.op === '+' && isRef(l) && typeof r === 'bigint') return { ...l, offset: l.offset + r };
          if (e.op === '+' && isRef(r) && typeof l === 'bigint') return { ...r, offset: r.offset + l };
          if (e.op === '-' && isRef(l) && typeof r === 'bigint') return { ...l, offset: l.offset - r };
          throw new Unsupported('Unsupported output expression');
        }
        if (['>=', '>', '<=', '<'].includes(e.op)) {
          if (lenient) result.comparisons.push({ node: e, op: e.op, l: e.l, r: e.r, lv: l, rv: r, scope: env.scope || null });
          if (typeof l !== 'bigint' || typeof r !== 'bigint') throw new Unsupported('Unsupported comparison');
          return e.op === '>=' ? l >= r : e.op === '>' ? l > r : e.op === '<=' ? l <= r : l < r;
        }
        if (e.op === '==') return equal(l, r);
        if (e.op === '!=') return !equal(l, r);
        if (Buffer.isBuffer(l) && Buffer.isBuffer(r) && e.op === '+') {
          if (l.length + r.length > 10000) throw new Unsupported('Bytes too long');
          return Buffer.concat([l, r]);
        }
        const a = bigint(l), b = bigint(r);
        switch (e.op) {
          case '+': return a + b;
          case '-': return a - b;
          case '*': return a * b;
          case '/': if (b === 0n) throw new Refused('Division by zero'); return a / b;
          case '%': if (b === 0n) throw new Refused('Division by zero'); return a % b;
          case '&': return a & b;
          case '|': return a | b;
          case '^': return a ^ b;
        }
        throw new Unsupported('Unsupported operator ' + e.op);
      }
    }
    throw new Unsupported('Unsupported expression ' + e.t);
  }
  function bytesFrom(items) { return Buffer.from(items.map(x => Number(bigint(x)))); }

  function block(list, env, depth) {
    for (const s of list) {
      tick();
      const prev = depthNow;
      depthNow = depth;
      try {
        switch (s.s) {
          case 'require': {
            const ok = truth(ev(s.e, env));
            if (!ok) fail(K.code(s.e));
            break;
          }
          case 'let': env.vars.set(s.name, s.e ? ev(s.e, env) : 0n); break;
          case 'assign': assign(env, s.name, ev(s.e, env)); break;
          case 'tuple': {
            let v = ev(s.e, env);
            if (s.binds.length === 1 && v !== undefined && !Array.isArray(v)) v = [v];
            if (!Array.isArray(v)) throw new Unsupported('Expected a tuple');
            s.binds.forEach((b, i) => env.vars.set(b.name, v[i]));
            break;
          }
          case 'if': {
            const yes = truth(ev(s.c, env));
            const body = yes ? s.then : s.els;
            if (body) block(body, { vars: new Map(), parent: env, scope: env.scope }, depth);
            break;
          }
          case 'block': block(s.body, { vars: new Map(), parent: env, scope: env.scope }, depth); break;
          case 'for': {
            const from = bigint(ev(s.from, env)), to = bigint(ev(s.to, env)), max = bigint(ev(s.max, env));
            if (to - from > max || max > 10000n) throw new Refused('Loop exceeds its bound');
            for (let i = from; i < to; i++) block(s.body, { vars: new Map([[s.v, i]]), parent: env, scope: env.scope }, depth);
            break;
          }
          case 'return': throw new Return(s.list.map(x => ev(x, env)));
          case 'call': ev(s.e, env); break;
          case 'console': break;
          default: throw new Unsupported('Unsupported statement ' + s.s);
        }
      } finally { depthNow = prev; }
    }
  }

  const args = rawArgs.map((a, i) => {
    const p = entry.params[i];
    if (!p) throw new Unsupported('Too many arguments');
    if (p.type === 'int' || p.type === 'temporal') return BigInt(a.integer ?? a);
    if (p.type === 'bool') return a === true || a === '1';
    return Buffer.isBuffer(a) ? a : Buffer.from(a, 'hex');
  });
  // Discovery continues after an unsupported branch only as a whole failure;
  // callers treat that as "cannot derive this entry".
  invoke(entry, args, 0);
  const fields = comp.state_fields || [];
  const next = {};
  if (result.states.length !== 1) {
    if (!lenient && !(payout && result.states.length === 0)) throw new Unsupported('Entry must produce exactly one successor of the same covenant');
  } else {
    const st = result.states[0];
    for (const f of fields) {
      const v = st[f.name];
      if (v === undefined) throw new Unsupported('Successor misses state field ' + f.name);
      if (f.type?.kind === 'int') next[f.name] = bigint(v).toString();
      else if (f.type?.kind === 'bool') next[f.name] = truth(v) ? '1' : '0';
      else if (typeof v === 'bigint' && (f.type?.len === 1)) next[f.name] = Number(v).toString(16).padStart(2, '0');
      else next[f.name] = bytes(v).toString('hex');
    }
  }
  return { ...result, next: result.states.length === 1 ? next : null };
}

function reachable(c, entryName) {
  const seen = new Set(), out = [];
  function visit(name) {
    if (seen.has(name)) return;
    seen.add(name);
    const f = c.functions.find(x => x.name === name);
    if (!f) return;
    out.push(f);
    walkAst(f.body, n => { if (n.t === 'call') visit(n.fn); });
  }
  visit(entryName);
  return out;
}
function walkAst(o, fn) {
  if (!o || typeof o !== 'object') return;
  if (Array.isArray(o)) { for (const x of o) walkAst(x, fn); return; }
  fn(o);
  for (const [k, v] of Object.entries(o)) if (k !== 'line' && v && typeof v === 'object') walkAst(v, fn);
}

function needsWalletSignature(project, contractName, entryName) {
  const ent = project.compiled?.[contractName]?.entries?.[entryName];
  if (!ent) return true;
  if ((ent.params || []).some(p => /sig/.test(p.type?.kind || '') && p.type?.kind !== 'datasig')) return true;
  try {
    const c = contractOf(project, contractName);
    let found = false;
    for (const f of reachable(c, entryName)) walkAst(f.body, n => {
      const name = n.t === 'call' ? n.fn : n.t === 'id' ? n.name : '';
      if (/^checkSig|^checkMultisig|^checkPubKeySig/.test(name)) found = true;
    });
    return found;
  } catch { return true; }
}

export { receiptFields, interpret, contractOf, reachable, walkAst, needsWalletSignature, Refused, Unsupported };
