import {it,expect} from 'vitest';
import {schnorr} from '@noble/curves/secp256k1';
import {authorObservation} from '../observerCondition.js';
import {opcodeLibrary,opcodeSuffix} from '../opcodeChoices.js';
import {resolveKaspaScript,walkOpcodes} from '../opcodeScript.js';
import {spaceLayers} from '../../pages/studio-ide/ideCanvasGeometry.js';

const key=()=>Buffer.from(schnorr.getPublicKey(schnorr.utils.randomPrivateKey())).toString('hex');
const owner=key(),provider=key(),other=key(),recoveryKey=key();
const values={owner,providers:provider,event:'order',outcome:'delivered'};
const design=(changes={},source='')=>authorObservation({source,network:'simnet',values:{...values,...changes}});
it('binds signed outcomes to the reviewed domain, preserves legacy messages and every unrelated entry',()=>{
  const existing='pragma silverscript ^0.1.0;\ncontract Notes(pubkey client) {\n  // Retain me\n  entry claim(sig approval) { require(checkSig(approval, client)); }\n}';
  const base=design({},existing);
  expect(base.ok).toBe(true);
  expect(base.message).toBe('covex-observation/v1|simnet|order|delivered');
  expect(base.source).toContain('// Retain me');
  expect(base.source).toContain('require(checkSig(approval, client));');
  const next=design({context:'invoice-7',providers:[provider,other,key()].join('\n'),required:'2'});
  expect(next.groups).toEqual([[0,1],[0,2],[1,2]]);
  expect(next.digest).not.toBe(base.digest);
  expect(next.source).toContain('covex-observation/v2|simnet|invoice-7|order|delivered');
  expect(next.source).toContain('checkSig(');
  expect(design({fallback:true,recoveryKey,recoveryDaa:'1'},existing).ok).toBe(false);
  expect(design({fallback:true,recoveryKey,recoveryDaa:'499999999999'}).source).toContain('require(tx.daa >= 499999999999);');
});
it.each([{owner:''},{owner:'ff'.repeat(32)},{providers:provider+'\n'+provider.toUpperCase()},
  {context:'a|b'},{context:' '},{required:'0'},{required:'2'},{pasteError:true},{providers:provider+'\n'},
  ...['','0','01','500000000000','1.2','1e9','-1'].map(recoveryDaa=>({fallback:true,recoveryKey,recoveryDaa}))])('refuses invalid observation input %#',input=>{
  expect(design(input).ok).toBe(false);
});
it.each(Array.from({length:78},(_,i)=>i+1))('preserves selected data push byte %i in both encodings',byte=>{
  const op=opcodeLibrary[byte].fragment;
  const n=byte<=75?byte:byte===76?255:256;
  const payload='ff'.repeat(n);
  const bytes=op.hex+({76:'ff',77:'0001',78:'00010000'}[byte]||'')+payload;
  for (const before of ['51','Op1 // keep','']) {
    const {suffix}=opcodeSuffix(before,{...op,payload});
    const result=resolveKaspaScript(before+suffix);
    expect(result.hex).toBe((before?'51':'')+bytes);
    expect(walkOpcodes(result.hex)).toBeTruthy();
  }
  expect(opcodeSuffix('514c01',{...op,payload}).error).toBeTruthy();
  expect(opcodeSuffix('',{...op,payload:'a'}).error).toBeTruthy();
});
it('refuses ambiguous, oversized or non-data operands without redefining existing assembly',()=>{
  for(const s of ['OpData2:ff','OpPushData1:'+'00'.repeat(256),'OpDup:01','OpPushData2:fg','OpPushData4:'+'00'.repeat(9996)]) {
    expect(resolveKaspaScript(s).ok).toBe(false);
  }
  expect(resolveKaspaScript('OpData2<beef>').hex).toBe('02000002beef');
});
it('moves groups as units and rejects unsafe partial and off-board spacing',()=>{
  const item=(id,x,group)=>({id,x,y:0,w:10,h:10,group});
  const board={w:90,h:100,items:[item('a',70,'g'),item('b',74,'g'),item('c',80),item('d',3)]};
  const ids=['a','b','c'];
  const result=spaceLayers(board,ids,'x',10);
  expect(result.items.map(it=>it.x)).toEqual([56,60,80,3]);
  expect(board.items[0].x).toBe(70);
  expect(spaceLayers(board,['a','c'],'x',2).error).toBeTruthy();
  expect(spaceLayers(board,ids,'x',88).error).toBeTruthy();
  board.items[0].locked=true;
  expect(spaceLayers(board,ids,'y',8).error).toBeTruthy();
});

it('targets only explicit terminal Argent entries and leaves successor code intact',()=>{
  const header='state BagState { int count; }\nactor Bag owns BagState {\n';
  const keep='  entry move() emits next: Bag { require(count > 0); }\n';
  const source=header+keep+'  entry spend() emits none { require(count > 1); }\n}';
  const result=authorObservation({source,argent:true,network:'simnet',values});
  expect(result.source.startsWith(header+keep)).toBe(true);
  expect(result.source).toContain('require(checkMsgSig(');
  expect(authorObservation({source:header+keep+'}',argent:true,network:'simnet',values}).ok).toBe(false);
  expect(authorObservation({source:source+'\n'+source,argent:true,network:'simnet',values}).ok).toBe(false);
});

it('prepends a raw guard without changing a hex prefix, original stack program or existing authorization',async()=>{
  const {rawObservation}=await import('../rawObservation.js');
  const apply=(source,extra={})=>rawObservation({source,network:'simnet',values:{...values,...extra}});
  const base='  0x20'+owner+'ac';
  expect(apply(base).source.startsWith('  0x')).toBe(true);
  expect(apply(base).hex.endsWith(base.slice(4))).toBe(true);
  const asm='<'+owner+'> OpCheckSig // owner';
  expect(apply(asm).source.endsWith(asm)).toBe(true);
  expect(apply(asm).hex).toBe(apply(base).hex);
  expect(apply('514c01').ok).toBe(false);
  expect(apply(asm,{fallback:true,recoveryKey,recoveryDaa:'1'}).ok).toBe(false);
  expect(apply('',{providers:provider+'\n'+provider}).ok).toBe(false);
});
