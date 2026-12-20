// Rebuild the library lessons using only local compilers and isolated native
// P2SH replay. No actor, signature, proof, RPC or wallet service is created.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { blake2b } from '@noble/hashes/blake2b';
import { blake3 } from '@noble/hashes/blake3';
import { sha256 } from '@noble/hashes/sha256';
import compilerIndex from '../src/lib/opcodeFixtureIndex.js';
import probes from '../src/lib/opcodeProbeIndex.js';
import * as actors from '../src/lib/argentProbe.js';
import { BUILD_FUNCTIONS, applyBuildFunction, paletteRuleInput } from '../src/lib/buildFunctions.js';

const output=new URL('../src/lib/opcodeLessonsData.js',import.meta.url);
const {ARGENTC_PATH:argent,SILVERC_PATH:silver,COVEX_TOCCATA_EXEC:vm,COVEX_TOCCATA_INSPECT:helper}=process.env;
for(const [tool,path] of [['ARGENTC_PATH',argent],['SILVERC_PATH',silver],['COVEX_TOCCATA_EXEC',vm],['COVEX_TOCCATA_INSPECT',helper]]){
  assert(path&&isAbsolute(path),'Set '+tool+' to an absolute, trusted executable path.');
}
const sha=data=>createHash('sha256').update(data).digest('hex');
assert.equal(sha(readFileSync(silver)),compilerIndex.silverc,'Pinned silverc digest mismatch.');
// Recorded deployment binary. Its source revision has not been independently established.
const argentDigest='39c4b06e7fd8b9bf24fa9238779836332006a4f8dba3b55e87a6f6b6095af1ad';
assert.equal(sha(readFileSync(argent)),argentDigest,'Argent compiler digest mismatch.');
const bytes=h=>Buffer.from(h,'hex');
const hex=data=>Buffer.from(data).toString('hex');
const le=(v,n)=>{const a=Buffer.alloc(8);a.writeBigUInt64LE(BigInt(v));return a.subarray(0,n);};
const data=b=>Buffer.concat([le(b.length,4),b]);
const num=n=>{
  if(!n)return '';
  let h=hex(le(n,8)).replace(/(?:00)+$/,'');
  if(bytes(h).at(-1)>=128)h+='00';
  return h;
};
function push(item){
  assert.match(item,/^(?:[0-9a-f]{2})*$/);
  const b=bytes(item),n=b.length;
  if(n===1&&b[0]>=1&&b[0]<=16)return le(80+b[0],1);
  if(n===1&&b[0]===129)return bytes('4f');
  const length=n<=75?le(n,1):Buffer.concat([le(n<=255?76:77,1),le(n,n<=255?1:2)]);
  return Buffer.concat([length,b]);
}
function wire(code,items){
  const script=Buffer.concat([...items,code].map(push));
  const lock=Buffer.concat([bytes('aa20'),blake2b(bytes(code),{dkLen:32}),bytes('87')]);
  return Buffer.concat([le(0,2),le(0,8),le(0,4),le(1,2),Buffer.alloc(36),le(0,8),le(1,1),
    data(script),le(100000000,8),le(0,2),data(lock),le(1,8),le(0,1),
    le(1,2),le(99000000,8),le(0,2),data(lock),le(0,2)]);
}
function locations(code) {
  const script=bytes(code);
  const result=[];
  for(let i=0;i<script.length;){
    const offset=i,op=script[i++];
    let n=op<76?op:0;
    if(op>=76&&op<=78){
      const size=2**(op-76);
      n=script.readUIntLE(i,size);
      i+=size;
    }
    assert.ok(i+n<=script.length,'Malformed encoded push');
    result.push({offset,op,payload:hex(script.subarray(i,i+n))});
    i+=n;
  }
  return result;
}
function execute(bin,args,input){
  const run=spawnSync('/usr/bin/prlimit',['--cpu=3','--core=0','--as=536870912','--fsize=4194304','--',bin,...args],
    {cwd:work,env:{PATH:'/usr/bin:/bin',HOME:work},input,stdio:'pipe',timeout:5000,maxBuffer:65536});
  if(run.error)throw run.error;
  assert.ok([0,1].includes(run.status),'Local tool unavailable or resource bounds exceeded');
  return run;
}
function verdict(args,pass,name){
  const run=execute(vm,args);
  const diagnostic=run.stderr.toString().trim().split(/[ (]/)[0];
  assert.equal(run.status,pass?0:1,name+' '+(pass?'accept':'reject')+' failed '+diagnostic);
  if(pass)assert.equal(diagnostic,'');
  else assert.match(diagnostic,/^[A-Z][A-Za-z0-9]+$/,name+' lacked a VM error');
  return diagnostic||null;
}
function checkWire(code,items,pass,name){
  const input=wire(code,items);
  const error=verdict(['replay',hex(input)],pass,name);
  const run=execute(helper,[],input);
  assert.equal(run.status,0,name+' cannot be inspected');
  const report=JSON.parse(run.stdout);
  assert.equal(report.vm,'2.0.1');
  assert.equal(report.error,error);
  const ops=locations(code);
  assert.equal(report.operations,ops.length);
  assert.equal(report.index,0);
  assert.ok(report.rows.length>0&&report.rows.length<=ops.length);
  if(pass)assert.equal(report.rows.length,ops.length);
  for(const [i,[at,op]] of report.rows.entries()){
    assert.equal(ops[i].offset,at);
    assert.equal(ops[i].op,op);
  }
  return {error,rows:report.rows};
}

function compile(name,source,ctor,entry){
  const src=join(work,'lesson.sil'),args=join(work,'ctor.json'),out=join(work,name+'.json');
  writeFileSync(src,source);
  writeFileSync(args,JSON.stringify(ctor));
  const r=execute(silver,[src,'--ctor',args,'-o',out]);
  assert.equal(r.status,0,name+' '+r.stderr.toString().slice(0,160));
  const contracts=Object.values(JSON.parse(readFileSync(out)).contracts);
  assert.equal(contracts.length,1);
  const {compiled,entries}=contracts[0];
  assert.ok(Array.isArray(compiled.bytecode)&&compiled.bytecode.length>0&&
    compiled.bytecode.every(n=>Number.isInteger(n)&&n>=0&&n<=255));
  const selector=entries[entry].dispatch_tag;
  assert.match(selector,/^[0-9a-f]{8}$/);
  return {redeem:hex(compiled.bytecode),selector};
}

const examples=[];
function bound(redeem,items){
  return ['covenant-spend',redeem,hex(Buffer.concat(items.map(push))),'12'.repeat(32),
    hex(le(100000000,8)),hex(le(0,8)),'0100',hex(le(90000000,8)),'51'];
}
function binding(id,targets,expr,expected){
  const source='pragma silverscript ^0.1.0;\n\ncontract '+id+'() {\n    entry test(int n) {\n        require('+expr+' == n);\n    }\n}\n';
  const {redeem,selector}=compile(id,source,[],'test');
  const anchors={};
  for(const byte of targets){
    const op=locations(redeem).find(row=>row.op===byte);
    assert.ok(op);
    anchors[byte]=op.offset;
  }
  const yes=[num(expected),selector],no=[num(1-expected),selector];
  verdict(bound(redeem,yes),true,id);
  const error=verdict(bound(redeem,no),false,id);
  // No transaction inspector on this v1 path. This is a static byte position.
  examples.push({id,source,redeem,binding:true,anchors,yes,no,error});
}

function run(id,source,ok,bad,targets,actor,initial=false){
  const {redeem,selector}=compile(id,source,actor||initial?actors.ARGENT_COUNTER_CTOR:[],actor?'hold':'test');
  const yes=ok===null?[selector]:[ok,selector],no=bad===null?['01',selector]:[bad,selector];
  const a=checkWire(redeem,yes,true,id);
  const b=checkWire(redeem,no,false,id);
  const active=a.rows.filter(row=>row[4]);
  const anchors={};
  if(actor){
    assert.equal(hex(push(selector)),actors.ARGENT_HOLD_WITNESS);
    // The Counter's merge arm is present but is not executed by hold().
    for(const [offset,byte] of active)anchors[byte]??=offset;
  }else{
    const extra={Relative:[0xa5],Compare:[0x9d],Slice:[0x7c],Join:[0x78],OlderInt:[0x76,0x75,0x69],PairSwap:[0x79,0x63,0x67,0x68]};
    for(const target of [...targets,...(extra[id]||[])]){
      const found=active.findLast(([at,op])=>op===target&&
        (!id.startsWith('Width')||locations(redeem).find(o=>o.offset===at)?.payload===ok)&&
        (!id.startsWith('Number')||redeem.slice(at*2+2,at*2+4)==='9c'));
      assert.ok(found,id+' missing active instruction '+target.toString(16));
      anchors[target]=found[0];
    }
  }
  examples.push({id,...(initial?{initial:true}:{}),...(actor?{actor}:{source}),redeem,anchors,yes,no,error:b.error});
}
function condition(id,target,expr,yes,no,type='int'){
  const source='pragma silverscript ^0.1.0;\n\ncontract '+id+'() {\n    entry test('+type+' n) {\n        require('+expr+');\n    }\n}\n';
  const item=n=>typeof n==='number'?num(n):n;
  run(id,source,item(yes),item(no),[target]);
}
function lessons(){
  for(const size of [...Array.from({length:75},(_,n)=>n+1),76,256]){
    const literal='ab'.repeat(size),type='byte['+size+']';
    condition('Width'+size,size<=75?size:size===76?0x4c:0x4d,'n == '+type+'(0x'+literal+')',
      literal,'aa'+literal.slice(2),type);
  }
  for(let i=0;i<=16;i++)condition('Number'+i,i?0x50+i:0,'n == '+i,i,i+1);
  for(const row of [
    ['Flag',0x92,'n == false','','01','bool'],['Negate',0x8f,'-n + 5 == 2',3,4],['Not',0x91,'!(n == 3)',2,3],
    ['Add',0x93,'n + 3 == 5',2,3],['Subtract',0x94,'n - 2 == 3',5,4],
    ['Multiply',0x95,'n * 3 == 6',2,1],['Divide',0x96,'n / 3 == 2',6,5],
    ['Remainder',0x97,'n % 3 == 1',4,3],
    ['Both',0x9a,'n > 1 && n < 4',3,4],['Either',0x9b,'n == 1 || n == 4',4,3],
    ['Same',0x9c,'n == 3',3,2],['Different',0x9e,'n != 3',2,3],
    ['Less',0x9f,'n < 3',2,3],['Greater',0xa0,'n > 3',4,3],
    ['AtMost',0xa1,'n <= 3',3,4],['AtLeast',0xa2,'n >= 3',3,2],
    ['Version',0xb2,'tx.version == n',0,1],
    ['InputCount',0xb3,'tx.inputs.length == n',1,2],['OutputCount',0xb4,'tx.outputs.length == n',1,2],
    ['LockTime',0xb5,'OpTxLockTime() == n',0,1],['Subnet',0xb6,'OpTxSubnetId().length == n',20,19],
    ['Gas',0xb7,'OpTxGas() == n',0,1],['Payload',0xb8,'OpTxPayloadSubstr(0, 0).length == n',0,1],
    ['Active',0xb9,'this.activeInputIndex == n',0,1],['PreviousId',0xba,'OpOutpointTxId(0).length == n',32,31],
    ['Index',0xbb,'OpOutpointIndex(0) == n',0,1],['Unlock',0xbc,'OpTxInputScriptSigSubstr(0, 0, 0).length == n',0,1],
    ['Sequence',0xbd,'OpTxInputSeq(0).length == n',8,7],
    ['Coin',0xbe,'tx.inputs[0].value == n',100000000,99999999],
    ['Daa',0xc0,'OpTxInputDaaScore(0) == n',1,0],
    ['Output',0xc2,'tx.outputs[0].value == n',99000000,98999999],
    ['PayloadLength',0xc4,'OpTxPayloadLen() == n',0,1],
    ['OutputLockLength',0xc7,'OpTxOutputSpkLen(0) == n',37,38],
    ['OutputSlice',0xc8,'OpTxOutputSpkSubstr(0, 0, 3).length == n',3,4],
    ['CoinLockLength',0xc5,'OpTxInputSpkLen(0) == n',37,38],
    ['CoinSlice',0xc6,'OpTxInputSpkSubstr(0, 0, 3).length == n',3,4],
    ['WitnessLength',0xc9,'OpTxInputScriptSigLen(0) > n',1,500],
    ['ToBytes',0xcd,'OpBin2Num(OpNum2Bin(n, 2)) == 1',1,2],
    ['ToNumber',0xce,'OpBin2Num(n) == 1','0100','0200','byte[]'],
    ['SizeOfLock',0xbf,'tx.inputs[0].scriptPubKey.length == n',37,38],
    ['SizeOfOutput',0xc3,'tx.outputs[0].scriptPubKey.length == n',37,38],
    ['Coinbase',0xc1,'OpTxInputIsCoinbase(0) == n','','01','bool'],
    ['Relative',0xb1,'this.ageDaa >= n',0,1],
    ['Absolute',0xb0,'tx.daa >= n',0,1],
    ['Join',0x7e,'(n + n).length == 4','0102','010203','byte[]'],
    ['Slice',0x7f,'n.slice(0, 2).length == 2','abcd','ab','byte[]'],
    ['Size',0x82,'n.length == 2','abcd','ab','byte[]'],
    ['Compare',0x87,'n == byte[2](0xabcd)','abcd','abce','byte[2]'],
  ])condition(...row);
  for(const [id,target,op,result] of [['Mask',0x84,'&','03'],['Union',0x85,'|','3f'],['Flip',0x86,'^','3c']]){
    condition(id,target,'(n '+op+' byte[1](0x0f)) == byte[1](0x'+result+')','33','00','byte[1]');
  }
  for(const row of [
    ['Authorizations',[0xcb],'OpAuthOutputCount(0)',1],
    ['AuthorizedIndex',[0xcc],'OpAuthOutputIdx(0, 0)',0],
    ['BoundOutput',[0xd5],'OpCovInputCount(OpOutputCovenantId(0))',1],
    ['CountInputs',[0xcf,0xd0],'OpCovInputCount(OpInputCovenantId(0))',1],
    ['CountOutputs',[0xd2],'OpCovOutputCount(OpInputCovenantId(0))',1],
    ['FirstInput',[0xd1],'OpCovInputIdx(OpInputCovenantId(0), 0)',0],
    ['FirstOutput',[0xd3],'OpCovOutputIdx(OpInputCovenantId(0), 0)',0],
  ])binding(...row);
  for(const [name,targets] of [
    ['older-int',[0x7b]],['buried-int',[0x7a]],['append-one',[0x77]],['six-rotate',[0x71]],
    ['pair-swap',[0x72]],['alt-stack',[0x6b,0x6c]],
  ]){
    const fn=BUILD_FUNCTIONS.find(row=>row.id===name);
    let source=applyBuildFunction('',fn.id,paletteRuleInput(fn)).replace('entry spend()', 'entry test()');
    if(name==='alt-stack')source=source.replace('if (a == 1)', 'if (a == 2)');
    run(fn.contractName,source,null,null,targets);
  }
  run('KeepState','pragma silverscript ^0.1.0;\n\ncontract KeepState(int start) {\n    int count = start;\n\n    entry test() {\n        validateOutputState(0, State { count: count });\n    }\n}\n',null,null,[0x88],null,true);
  const msg=bytes('ab12');
  const digest256=blake2b(msg,{key:msg,dkLen:32});
  condition('Keyed',0xa7,'blake2bWithKey(n, n) == byte[32](0x'+hex(digest256)+')','ab12','ab13','byte[]');
  const key='12'.repeat(32);
  condition('KeyedTree',0xda,'blake3WithKey(n, byte[32](0x'+key+')) == byte[32](0x'+hex(blake3(msg,{key:bytes(key)}))+')','ab12','ab13','byte[]');

  for(const [id,target,func,digest] of [['Sha',0xa8,'sha256',sha256(msg)],['Blake',0xaa,'blake2b',blake2b(msg,{dkLen:32})],
      ['Tree',0xd9,'blake3',blake3(msg)]]){
    condition(id,target,func+'(n) == byte[32](0x'+hex(digest)+')','ab12','ab13','byte[]');
  }
  assert.equal(execute(argent,['--version']).stdout.toString().trim(),'argentc 0.1.0');
  for(const actor of ['Account','Counter','Target']){
    const source='ARGENT_'+actor.toUpperCase(),path=join(work,actor+'.ag'),out=join(work,actor);
    writeFileSync(path,actors[source]);
    assert.equal(execute(argent,['build',path,'--out',out]).status,0,actor+' failed to lower');
    const lowered=readFileSync(join(out,'sil',actor+'.sil'),'utf8');
    assert.equal(lowered,actors[source+'_SILVER'],actor+' lowering changed');
    run(actor,lowered,null,null,[],actor);
  }
}

// Capture precise emitted offsets even when the real witness or chain
// context is unavailable. These rows deliberately have no replay verdict.
function compileOnly(){
  return Object.fromEntries([
    [0xa6,'groth16-byte'],[0xab,'ecdsa'],[0xac,'signature'],
    [0xd4,'seq-commit'],[0xd7,'msg-sig'],[0xd8,'msg-sig-ecdsa'],
  ].map(([byte,id])=>{
    const fn=BUILD_FUNCTIONS.find(row=>row.id===id);
    const source=applyBuildFunction('',fn.id,paletteRuleInput(fn));
    const {redeem}=compile(id,source,[],fn.entryName);
    const op=locations(redeem).find(row=>row.op===byte);
    assert.ok(op);
    return [byte,{id,source,redeem,offset:op.offset}];
  }));
}
function rawPairs(){
  assert.equal(probes.length,256);
  return probes.map(([mode,yes,no],i)=>{
    const call=redeem=>mode==='covenant'?
      bound(redeem,[]):
      ['witness',redeem,hex(le(0,8)),hex(le(0,8)),'02'];
    verdict(call(yes),true,'raw '+i);
    return verdict(call(no),false,'raw '+i);
  });
}
const work=mkdtempSync(join(tmpdir(),'covex-opcode-lessons-'));
try{
  lessons();
  const doc={schema:1,silverc:compilerIndex.silverc,argent:argentDigest,vm:'2.0.1',
    compileOnly:compileOnly(),examples,probeDigest:sha(JSON.stringify(probes)),errors:rawPairs()};
  const data='// Generated by frontend/scripts/check-opcode-lessons.mjs. Never use these samples for funds.\nexport default '+JSON.stringify(doc,null,2)+';\n';
  if(process.argv.includes('--write'))writeFileSync(output,data);
  else assert.ok(readFileSync(output,'utf8')===data,'Opcode lesson drift. Review the compiler and native results.');
  const observed=new Set(examples.flatMap(row=>Object.keys(row.anchors)));
  console.log('Verified '+examples.length+' compiled pairs covering '+observed.size+' selected instruction bytes, 256 raw pairs and six compile-only cases.');
}finally{
  rmSync(work,{recursive:true,force:true});
}
