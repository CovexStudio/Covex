import {instructionNames} from './author-matrix.mjs';
// Node 22.22+, SILVERC_PATH and COVEX_TOCCATA_REPLAY2. Synthetic keys, prevouts
// and P2SH replay only. Nothing here contacts a provider, wallet or node.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1';
import compilerIndex from '../src/lib/opcodeFixtureIndex.js';
import { observerCondition } from '../src/lib/observerCondition.js';
import { attestOk } from '../src/lib/platform/attest.js';
import { bytesToHex as hex, hexToBytes as bytes, p2shSpkHex, push } from '../src/lib/platform/codec.js';

// Resolve only the two extensionless browser dependencies of spendSighash.
const extensions = registerHooks({ resolve(id, context, next) {
  return next(['./covenantRedeemer', '../multiparty/kaspaAddress'].includes(id) ? id + '.js' : id, context);
} });
const { calcTxSighashHex } = await import('../src/lib/redeemer/spendSighash.js');
extensions.deregister();

const { SILVERC_PATH: compiler, COVEX_TOCCATA_REPLAY2: vm } = process.env;
for (const path of [compiler, vm]) assert(path && isAbsolute(path), 'Specify absolute trusted compiler and engine paths.');
const digest = value => createHash('sha256').update(value).digest('hex');
assert.equal(digest(readFileSync(compiler)), compilerIndex.silverc, 'Pinned silverc digest mismatch.');
console.log('silverc', compilerIndex.silverc, 'native engine', digest(readFileSync(vm)));

function run(bin, args, input) {
  const result = spawnSync('/usr/bin/prlimit', ['--cpu=3', '--core=0', '--as=536870912', '--fsize=4194304', '--', bin, ...args],
    { input, cwd: dir, env: { PATH: '/usr/bin:/bin', HOME: dir }, encoding: 'utf8', timeout: 5000, maxBuffer: 65536 });
  assert(!result.error && [0, 1].includes(result.status), 'Local tool unavailable or resource bounds exceeded.');
  return result;
}

const owner = schnorr.utils.randomPrivateKey();
const providers = Array.from({length: 4}, () => schnorr.utils.randomPrivateKey());
const publicKeys = providers.map(k => hex(schnorr.getPublicKey(k)));
const source = `pragma silverscript ^0.1.0;
contract Observed(pubkey owner) {
    entry spend(sig approval) {
        require(checkSig(approval, owner));
        require(tx.outputs[0].value == 99000000);
    }
    entry fallback(sig approval) {
        require(checkSig(approval, owner));
        require(tx.daa >= 520000123);
    }
}
`;
const base = {source, entry:'spend', event:'delivery-022', outcome:'RECEIVED', network:'testnet-10', keys:publicKeys.slice(0,1)};
const message = 'covex-observation/v1|testnet-10|delivery-022|RECEIVED';
const observed = observerCondition(base);
assert(observed.ok, observed.error);
const invalid = [
  {keys:[]}, {keys:publicKeys}, {keys:[publicKeys[0], publicKeys[0].toUpperCase()]},
  {keys:['ff'.repeat(32)]}, {keys:['00'.repeat(32)]}, {keys:['abc']}, {keys:[null]},
  {keys:new Array(1)}, {threshold:1}, {required:0}, {required:2}, {required:0.5}, {required:null}, {network:''}, {event:'bad|outcome'}, {outcome:'ok\n'},
  {outcome:'/*invalid*/'}, {event:''}, {event:'e'.repeat(97)}, {outcome:'u'.repeat(97)},
  {entry:''}, {entry:'unknown'}, {source:''}, {source:'contract Incomplete() {'},
  {source:observed.source}, {source:'contract Empty() { entry spend() { /* placeholder */ } }'},
];
for (const bad of invalid) assert.equal(observerCondition({...base, ...bad}).ok, false);
console.log(invalid.length, 'invalid edits refused.');

function compile(count, both = false, required=count) {
  const result = observerCondition({...base, required, keys:publicKeys.slice(0,count)});
  assert(result.ok, result.error);
  assert.equal(result.entry, 'spend');
  assert.equal(result.message, message);
  assert.equal(result.digest, digest(message));
  assert.equal(result.source.slice(result.source.indexOf('    entry fallback')), source.slice(source.indexOf('    entry fallback')));
  assert.equal(result.source.split('require(checkMsgSig(').length - 1, required*(required===count?1:count));
  const value = [...schnorr.getPublicKey(owner)];
  let script = result.source;
  if (both) {
    const second = observerCondition({...base, source:script, entry:'fallback', outcome:'MISSING'});
    assert(second.ok, second.error);
    script = second.source;
  }
  writeFileSync(join(dir,'rule.sil'), script);
  writeFileSync(join(dir,'args.json'), JSON.stringify([{kind:'bytes',value,data:value}]));
  const output = 'out' + count + (both ? '-both' : '') + '.json';
  const built = run(compiler,['rule.sil','--ctor','args.json','-o',output]);
  assert.equal(built.status, 0, 'compile ' + built.stderr.slice(0,160));
  const {compiled, entries} = JSON.parse(readFileSync(join(dir,output))).contracts.Observed;
  assert(compiled.bytecode.length && compiled.bytecode.every(n => Number.isInteger(n) && n >= 0 && n <= 255));
  assert(instructionNames(compiled.bytecode).filter(name=>name==='OpCheckSigFromStack').length>=count);
  for (const name of ['spend','fallback']) assert.match(entries[name].dispatch_tag,/^[0-9a-f]{8}$/);
  return {redeem:Uint8Array.from(compiled.bytecode), entries};
}

// Version one replay_blob_v2, one P2SH input. Fixed synthetic compute budget. Each altered spend is independently
// authorized, except in the specific case testing a wrong transaction signer.
function le(value, width) {
  assert(BigInt(value) >= 0n && BigInt(value) < (1n << BigInt(width * 8)));
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(BigInt(value));
  return buffer.subarray(0,width);
}
const data = item => [le(item.length,4), item];
function replay({redeem,entries}, signatures, {
  entry='spend', lockTime=0, amount=99000000, signer=owner, index=0, budget=60, group,
} = {}) {
  const lock = p2shSpkHex(redeem);
  const input = {
    transactionId:'23'.repeat(32), index, sequence:0, amountSompi:100000000,
    sigOpCount:0, prevSpkHex:lock,
  };
  const output = {valueSompi:amount,scriptHex:lock};
  const hash = bytes(calcTxSighashHex({version:1,inputs:[input],outputs:[output],lockTime,inputIndex:0}));
  const approval = Uint8Array.of(...schnorr.sign(hash,signer),1);
  const script = Buffer.concat([...[approval,...signatures].map(push),
    ...(group===undefined?[]:[Uint8Array.of(group===0?0:80+group)]),push(bytes(entries[entry].dispatch_tag)),push(redeem)]);
  const wire = Buffer.concat([
    le(1,2), le(lockTime,8), le(0,4), le(1,2), bytes(input.transactionId), le(index,4),
    le(0,8), le(input.sigOpCount,1), le(1,1), le(budget,2), ...data(script), le(input.amountSompi,8),
    le(0,2), ...data(bytes(lock)), le(1,8), le(0,1), le(0,1),
    le(1,2), le(amount,8), le(0,2), ...data(bytes(lock)), le(0,1), le(0,2),
  ]);
  const result = run(vm, ['replay2-stdin'], wire);
  if (result.status === 0) assert.match(result.stdout, /^script_units_used=(?:0|[1-9]\d*)\n$/);
  else assert.equal(result.stdout, '');
  return result;
}

function signed(i, text = message) {
  const sig = schnorr.sign(bytes(digest(text)),providers[i]);
  assert(attestOk(text,hex(sig),publicKeys[i],'sha256'));
  return sig;
}
let accepted=0, rejected=0;
const dir = mkdtempSync(join(tmpdir(), 'covex-observer-'));
try {
  for (const n of [1,2,3]) {
    let compiled = compile(n);
    const signatures = Array.from({length:n}, (_,i) => signed(i));
    const at = (i,sig) => signatures.map((s,k) => i === k ? sig : s);
    function check(label,sigs,options={},reason='') {
      const result = replay(compiled,sigs,options);
      const error = result.stderr.trim().split(/[ (]/)[0];
      console.log(n,label,result.status,error || 'OK');
      assert.equal(result.status,reason ? 1 : 0,label);
      assert.equal(error,reason,label);
      if (reason) rejected++; else accepted++;
    }
    check('valid signatures',signatures);
    // The witness is reusable. A different prevout with its own correct owner
    // approval can spend using exactly the same observation signatures.
    check('reused observation on another output',signatures,{index:1});
    check('insufficient compute budget',signatures,{budget:1},'ExceededCommittedScriptUnits');
    check('wrong owner',signatures,{signer:providers[3]},'VerifyError');
    check('wrong amount',signatures,{amount:98999999},'VerifyError');
    check('changed network',at(0,signed(0,message.replace('testnet-10','mainnet'))),{},'VerifyError');
    check('changed event',at(0,signed(0,message.replace('022','023'))),{},'VerifyError');
    check('changed outcome',at(0,signed(0,message.replace('RECEIVED','MISSING'))),{},'VerifyError');
    check('trailing newline',at(0,signed(0,message+'\n')),{},'VerifyError');
    for (let i=0; i<n; i++) {
      check('wrong provider '+(i+1),at(i,signed(3)),{},'VerifyError');
      const invalid = signatures[i].slice();
      invalid[12] ^= 1;
      check('invalid signature '+(i+1),at(i,invalid),{},'VerifyError');
    }
    if (n>1) check('duplicate signature',at(1,signatures[0]),{},'VerifyError');
    check('omitted signature',signatures.slice(1),{},n===1?'InvalidStackOperation':'InvalidState');
    check('unmodified fallback',[],{entry:'fallback',lockTime:520000123});
    check('fallback too early',[],{entry:'fallback',lockTime:520000122},'UnsatisfiedLockTime');
    for(let k=1;k<n;k++){
      compiled=compile(n,false,k);
      const groups=k===1?Array.from({length:n},(_,i)=>[i]):[[0,1],[0,2],[1,2]];
      for(const [i,indexes] of groups.entries()){
        const matches=indexes.map(j=>signatures[j]);
        const label=k+' of '+n+' group '+(i+1);
        check(label,matches,{group:i+1});
        check(label+' conflicting outcome',[signed(indexes[0],message+'x'),...matches.slice(1)],{group:i+1},'VerifyError');
        check(label+' wrong branch',matches,{group:((i+1)%groups.length)+1},'VerifyError');
        if(k>1)check(label+' duplicate',[matches[0],matches[0]],{group:i+1},'VerifyError');
      }
      check('unknown set',signatures.slice(0,k),{group:4},'VerifyError');
      check('fallback still protected',[],{entry:'fallback',lockTime:520000122},'UnsatisfiedLockTime');
      check('unchanged timeout',[],{entry:'fallback',lockTime:520000123});
    }
    if (n === 1) {
      // Two entries, two separately committed outcomes, same provider key.
      compiled = compile(1,true);
      const alternate = [signed(0,message.replace('RECEIVED','MISSING'))];
      const fallback = {entry:'fallback',lockTime:520000123};
      check('first outcome',signatures);
      check('second outcome',alternate,fallback);
      check('wrong entry for second outcome',alternate,{},'VerifyError');
      check('wrong entry for first outcome',signatures,fallback,'VerifyError');
    }
  }
  console.log(accepted,'accepted,',rejected,'rejected.');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
