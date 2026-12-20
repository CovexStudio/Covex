import {instructionNames} from './author-matrix.mjs';
// Node 22.22+, SILVERC_PATH and COVEX_TOCCATA_REPLAY2 set to trusted local
// binaries. Isolated P2SH script execution only. No RPC, wallet, network
// acceptance, transaction finality or real funds. Test keys stay in memory.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1';
import { blake3 } from '@noble/hashes/blake3';
import { sha256 } from '@noble/hashes/sha256';
import compilerIndex from '../src/lib/opcodeFixtureIndex.js';
import { RULE_OPS, authorCondition } from '../src/lib/opcodeAuthoring.js';
import { blake2b32, bytesToHex as hex, hexToBytes as bytes, p2shSpkHex, push } from '../src/lib/platform/codec.js';

// Resolve just the two extensionless browser imports used by the site's signer.
const extensions = registerHooks({ resolve(id, context, next) {
  return next(['./covenantRedeemer', '../multiparty/kaspaAddress'].includes(id) ? id + '.js' : id, context);
} });
const { calcTxSighashHex } = await import('../src/lib/redeemer/spendSighash.js');
extensions.deregister();

const { SILVERC_PATH: compiler, COVEX_TOCCATA_REPLAY2: vm } = process.env;
for (const path of [compiler, vm]) assert(path && isAbsolute(path), 'Specify absolute trusted compiler and engine paths.');
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
assert.equal(digest(compiler), compilerIndex.silverc, 'Pinned silverc digest mismatch.');
console.log('silverc', digest(compiler), 'replay2', digest(vm));

function run(bin, args) {
  const result = spawnSync('/usr/bin/prlimit', ['--cpu=3', '--core=0', '--as=536870912', '--fsize=4194304', '--', bin, ...args],
    { cwd: dir, env: { PATH: '/usr/bin:/bin', HOME: dir }, encoding: 'utf8', timeout: 5000, maxBuffer: 65536 });
  assert(!result.error && [0, 1].includes(result.status), 'Local tool unavailable or resource bounds exceeded.');
  return result;
}

const keys = Array.from({length: 4}, () => schnorr.utils.randomPrivateKey());
function compile(id, {input = {}, owners = 0, source = ''}) {
  const rule = authorCondition({source, id, input});
  assert(rule.ok, id + ' ' + rule.error);
  const ctor = keys.slice(0, owners).map(key => {
    const value = [...schnorr.getPublicKey(key)];
    return { kind: 'bytes', value, data: value };
  });
  const out = id + '.json';
  writeFileSync(join(dir, 'rule.sil'), rule.source);
  writeFileSync(join(dir, 'args.json'), JSON.stringify(ctor));
  const result = run(compiler, ['rule.sil', '--ctor', 'args.json', '-o', out]);
  assert.equal(result.status, 0, id + ' compile ' + result.stderr.slice(0, 160));
  const contracts = Object.values(JSON.parse(readFileSync(join(dir, out))).contracts);
  assert.equal(contracts.length, 1);
  const {compiled, entries} = contracts[0];
  const selectors = Object.values(entries).map(entry => entry.dispatch_tag);
  assert.equal(selectors.length, 1);
  assert.match(selectors[0], /^[0-9a-f]{8}$/);
  assert(compiled.bytecode.length && compiled.bytecode.every(n => Number.isInteger(n) && n >= 0 && n <= 255));
  const emitted=instructionNames(compiled.bytecode);
  for (const name of RULE_OPS[id]) assert(emitted.includes(name), id+' must emit '+name);
  return { redeem: Uint8Array.from(compiled.bytecode), selector: bytes(selectors[0]) };
}

function le(value, width) {
  assert(BigInt(value) >= 0n && BigInt(value) < (1n << BigInt(width * 8)));
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(BigInt(value));
  return buffer.subarray(0, width);
}
const data = item => [le(item.length, 4), item];
const coin = 200000000;
const amount = 100000001;
const witness = (...args) => ({args});
const outputs = (...values) => ({values});
const one = outputs(amount), two = outputs(40000000, 160000000), three = outputs(40000000, 60000000, 100000000);

function sign(n) {
  return tx => {
    const hash = bytes(calcTxSighashHex(tx));
    const signature = schnorr.sign(hash, keys[n]);
    assert(schnorr.verify(signature, hash, schnorr.getPublicKey(keys[n])));
    return Uint8Array.of(...signature, 1);
  };
}

// See backend/src/toccata_oracle.rs replay_blob_v2. Extra inputs are synthetic
// OP_TRUE prevouts. Only the selected P2SH input is executed by each replay.
function replay({redeem, selector}, sigOps, {
  version = 0, lockTime = 0, sequence = 0, count = 1, inputIndex = 0, value = coin, values = [amount], args = [],
}) {
  const lock = p2shSpkHex(redeem);
  const inputs = Array.from({length: count}, (_, index) => ({
    transactionId: '23'.repeat(32), index, sequence, amountSompi: value,
    sigOpCount: version || index !== inputIndex ? 0 : sigOps,
    prevSpkHex: index === inputIndex ? lock : '51',
  }));
  const outputs = values.map(valueSompi => ({valueSompi, scriptHex: lock}));
  const tx = {version, lockTime, inputs, outputs, inputIndex};
  const items = args.map(a => typeof a === 'function' ? a(tx) : a);
  const script = Buffer.concat([...items, selector, redeem].map(item => {
    if (typeof item !== 'number') return push(item);
    assert(Number.isInteger(item) && item >= 0 && item <= 16);
    return Uint8Array.of(item ? 80 + item : 0);
  }));
  const wire = Buffer.concat([
    le(version, 2), le(lockTime, 8), le(0, 4), le(count, 2),
    ...inputs.flatMap(i => [
      bytes(i.transactionId), le(i.index, 4), le(sequence, 8), le(i.sigOpCount, 1),
      ...(version ? [le(1, 1), le(1000, 2)] : [le(0, 1)]),
      ...data(i.index === inputIndex ? script : Buffer.alloc(0)),
      le(value, 8), le(0, 2), ...data(bytes(i.prevSpkHex)), le(1, 8), le(0, 1), le(0, 1),
    ]),
    le(outputs.length, 2),
    ...outputs.flatMap(o => [le(o.valueSompi, 8), le(0, 2), ...data(bytes(o.scriptHex)), le(0, 1)]),
    le(inputIndex, 2),
  ]);
  return run(vm, ['replay2', hex(wire)]);
}

const [a, b, c, other] = keys.map((_, n) => sign(n));
const money = {kas: '1.00000001'};
const indexed = {...money, index: '1'};
const time = 1846432282789;
const score = 520000123;
const age = 12345;
const pre = Buffer.from('public fixture');
const changed = Buffer.from('public fixturf');
const split = n => outputs(coin / 2 + n);
const cases = {
  owner: {owners: 1, yes: [witness(a)], no: [witness(other)]},
  'either-fixed': {owners: 2, yes: [witness(a), witness(b)], no: [witness(other)]},
  'any-of-3': {owners: 3, yes: [witness(a), witness(b), witness(c)], no: [witness(other)]},
  'all-of-3': {owners: 3, yes: [witness(a,b,c)], no: [witness(a,b,other), witness(b,a,c)]},
  'two-of-3': {owners: 3, sigOps: 6, yes: [witness(a,b,1), witness(a,c,2), witness(b,c,3)],
    no: [witness(a,c,1), witness(b,c,2), witness(a,b,3)]},
  deadline: {input: {score: String(score)}, yes: [{lockTime: score}, {lockTime: score+1}],
    no: [{lockTime: score-1}, {lockTime: time}, {lockTime: score, sequence: (1n << 64n)-1n}]},
  timestamp: {input: {ms: String(time)}, yes: [{lockTime: time}, {lockTime: time+1}],
    no: [{lockTime: time-1}, {lockTime: score}]},
  age: {input: {age: String(age)}, yes: [{sequence: age}, {sequence: age+1}], no: [{sequence: age-1}, {sequence: 0}, {sequence: (1n << 63n) + BigInt(age)}]},
  'one-output': {yes: [one], no: [two]},
  'at-most': {input:{count:'2'}, yes:[one, two], no:[three]},
  'at-least': {input:{count:'2'}, yes:[two, three], no:[one]},
  'one-input': {yes:[one], no:[{count:2}]},
  'input-index': {input:{index:'1'}, yes:[{count:2, inputIndex:1}], no:[{count:2, inputIndex:0}]},
  'input-at-least': {input:money, yes:[{value:amount, values:[50000000]}], no:[{value:amount-1, values:[50000000]}]},
  'output-at': {input:indexed, yes:[outputs(50000000,amount), outputs(50000000,amount+1)], no:[outputs(50000000,amount-1)]},
  'exact-at': {input:indexed, yes:[outputs(50000000,amount)], no:[outputs(50000000,amount+1)]},
  exact: {input:money, yes:[one], no:[outputs(amount-1), outputs(amount+1)]},
  minimum: {input:money, yes:[one, outputs(amount+1)], no:[outputs(amount-1)]},
  'fee-left': {input:{fee:'0.00100001'}, yes:[outputs(coin-100001)], no:[outputs(coin-100000), outputs(coin-100002)]},
  'two-outputs': {yes:[two], no:[outputs(40000000,159999999)]},
  'three-outputs': {yes:[three], no:[outputs(40000000,60000000,99999999)]},
  arithmetic: {yes:[split(0), split(-1)], no:[split(1)]},
  'exact-fraction': {yes:[split(0)], no:[split(-1), split(1)]},
  divisible: {yes:[split(0)], no:[split(1)]},
  greater: {input:money, yes:[outputs(amount+1)], no:[one]},
  'not-this': {input:money, yes:[outputs(amount-1), outputs(amount+1)], no:[one]},
  version: {input:{version:'1'}, yes:[{version:1}], no:[{version:0}]},
  'either-count': {yes:[one, two], no:[three]},
  branch: {yes:[{...one,args:[1]}, {...two,args:[0]}], no:[{...two,args:[1]}, {...one,args:[0]}]},
  'else-if': {yes:[{...one,args:[1]}, {...two,args:[2]}, {...three,args:[0]}],
    no:[{...three,args:[1]}, {...one,args:[2]}, {...two,args:[0]}]},
  range: {input:{low:'1',high:'8'}, yes:[witness(2), witness(7)], no:[witness(1), witness(8)]},
  ...Object.fromEntries(Object.entries({blake2b:blake2b32, blake3, sha256}).map(([id, hash]) =>
    [id, {input:{image:hex(hash(pre))}, yes:[witness(pre)], no:[witness(changed)]}])),
  'known-bytes': {input:{image:hex(sha256(pre))}, yes:[witness(sha256(pre))], no:[witness(sha256(changed))]},
  'byte-len': {input:{length:'14'}, yes:[witness(pre)], no:[witness(pre.subarray(1))]},
  slice: {input:{start:'2',length:'4'}, yes:[witness(pre.subarray(0,6))], no:[witness(pre.subarray(0,5))]},
};

const dir = mkdtempSync(join(tmpdir(), 'covex-author-'));
let accepted = 0, rejected = 0;
function verify(id, test) {
  const compiled = compile(id, test);
  const refusal = ['deadline', 'timestamp', 'age'].includes(id) ? 'UnsatisfiedLockTime'
    : id === 'slice' ? 'OutOfBoundsSubstring' : 'VerifyError';
  for (const [expected, list] of [[0, test.yes], [1, test.no]]) {
    assert(list.length);
    for (const [i, fixture] of list.entries()) {
      const result = replay(compiled, test.sigOps ?? test.owners ?? 0, fixture);
      const reason = result.stderr.trim().split(/[ (]/)[0];
      const label = id + ' ' + (expected ? 'reject' : 'accept') + ' ' + (i + 1);
      assert.equal(result.status, expected, label);
      assert.equal(reason, expected ? (fixture.error || refusal) : '', label);
      console.log(label, reason || 'OK');
      if (expected) rejected++; else accepted++;
    }
  }
}

try {
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(RULE_OPS).sort(), 'Cover every author condition.');
  for (const [id, test] of Object.entries(cases)) verify(id, test);

  // Editing existing source must retain earlier guards. Re-sign every altered
  // transaction to prove the time and value checks independently of ownership.
  const owner = authorCondition({source: '', id: 'owner'});
  assert(owner.ok);
  const locked = authorCondition({source: owner.source, id: 'deadline', input: cases.deadline.input});
  assert(locked.ok);
  console.log('Combined owner + deadline + exact amount');
  verify('exact', {
    source: locked.source, input: money, owners: 1,
    yes: [{lockTime: score, args: [a]}],
    no: [{lockTime: score, args: [other]}, {lockTime: score - 1, args: [a], error: 'UnsatisfiedLockTime'},
      {lockTime: score, args: [a], values: [amount - 1]}],
  });
  console.log(Object.keys(cases).length, 'conditions and one combined example.', accepted, 'accepted,', rejected, 'rejected.');
} finally {
  rmSync(dir, {recursive:true, force:true});
}
