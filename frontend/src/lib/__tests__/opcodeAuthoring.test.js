import {describe,it,expect} from 'vitest';
import {RULE_OPS,authorCondition,authorScopes,choicesFor,conditionFor} from '../opcodeAuthoring.js';
import {opcodeLibrary} from '../opcodeChoices.js';
import {paletteRuleInput} from '../buildFunctions.js';
import {conditionTime,units} from '../conditionTime.js';
import {NOW_DAA_MAX_AGE_MS} from '../composer/nowDaa.js';
import {getDaaRate,LOCKTIME_THRESHOLD} from '../daa.js';

const contract=`pragma silverscript ^0.1.0;
// contract Fake() { entry ignored() { } }
contract Branches(pubkey owner) {
    entry save(sig s) {
        // text { } and entry fake()
        require(checkSig(s, owner));
        require(true);
    }
    entry refund(int s) { require(s > 3); }
}`;

describe('Semantic opcode authoring',()=>{
  it('covers the entire byte space without offering dispatcher matches',()=>{
    expect(new Set(opcodeLibrary.map(op=>op.byte)).size).toBe(256);
    for(const [id,names] of Object.entries(RULE_OPS)) for(const name of names) {
      expect(opcodeLibrary.find(row=>row.name===name)?.fragment,name).toBeTruthy();
      expect(choicesFor(name).map(t=>t.id)).toContain(id);
    }
    for (const name of ['OpReturn','OpDup','OpNop','OpInvalidOpcode']) expect(choicesFor(name)).toEqual([]);
    expect(choicesFor('OpCheckLockTimeVerify').map(r=>r.id)).toEqual(['deadline','timestamp']);
  });
  it.each(Object.keys(RULE_OPS))('offers a checked %s edit for new files and just the selected entry',id=>{
    const f=conditionFor(id);
    const input=id==='timestamp'?{ms:'1846432282789'}:paletteRuleInput(f);
    const fresh=authorCondition({source:'',id,input});
    expect(fresh.ok).toBe(true);
    expect(fresh.source).not.toContain('{{');
    const edit=authorCondition({source:contract,id,input,entry:'save'});
    expect(edit.ok).toBe(true);
    expect(edit.source).toContain(contract.slice(contract.indexOf('    entry refund')));
    expect(edit.source).toContain('// text { } and entry fake()');
    expect(authorScopes(edit.source).entries.map(x=>x.name)).toEqual(['save','refund']);
    for (const field of f.fields||[]) expect(authorCondition({source:contract,id,input:{...input,[field.id]:''},entry:'save'}).ok).toBe(false);
  });
  it('keeps handwritten comments, names, imports, declarations and distinct signing requirements',()=>{
    const source='import "on-disk.sil";\n'+contract;
    const cursor=source.indexOf('require(true)');
    const next=authorCondition({source,cursor,id:'owner'});
    expect(next.placement).toBe('cursor');
    expect(next.source).toBe(source.replace('pubkey owner)','pubkey owner, pubkey owner2)').replace('save(sig s)','save(sig s, sig s2)').replace('require(true);','require(checkSig(s2, owner2));\n        require(true);'));
    expect(authorCondition({source,id:'owner'}).ok).toBe(false);
  });
  it('does not insert in a nested branch or within a comment',()=>{
    const source=contract.replace('require(true);','if (true) { require(true); }');
    for (const cursor of [source.indexOf('text'),source.indexOf('require(true)')]) {
      const result=authorCondition({source,cursor,id:'age'});
      expect(result.source).toContain('if (true) { require(true); }\n        require(this.ageDaa');
    }
  });
  it('fails closed on ambiguous or incomplete scopes and incompatible inputs',()=>{
    for (const source of [contract+contract,contract.slice(0,-2),contract+' /*',contract.replace('require(true);','return;'), 'contract C(){ entry a() { entry save(){} }}','Covenant A {}','unfinished']) {
      expect(authorCondition({source,id:'one-output',entry:'save'}).ok).toBe(false);
    }
    for (const [id,input] of [['deadline',{score:LOCKTIME_THRESHOLD}],['age',{age:4294967296}],['timestamp',{ms:LOCKTIME_THRESHOLD-1}],['range',{low:2,high:3}],['exact',{kas:'1.000000001'}],['sha256',{image:'abc'}],['wrong',{}]]) {
      expect(authorCondition({source:'',id,input}).ok).toBe(false);
    }
  });
});

describe('A pinned clock reading',()=>{
  const now=Date.UTC(2030,0,1);
  const reading={state:'live',network:'mainnet',nowDaa:600000000,fetchedAtMs:now};
  const calc=(id,mode,value,unit,at=now)=>conditionTime(id,{mode,value,unit},reading,at);
  it.each(Object.entries(units))('converts %s with the measured rate, keeping relative age independent', (unit,n)=>{
    const delta=Math.ceil(2*n*getDaaRate());
    expect(calc('age','duration','2',unit).input).toEqual({age:String(delta)});
    const score=calc('deadline','duration','2',unit);
    expect(score.input).toEqual({score:String(reading.nowDaa+delta)});
    expect(calc('deadline','duration','2',unit,now+1000)).toEqual(score);
  });
  it('distinguishes calendar estimates from enforced millisecond timestamps',()=>{
    const time='2030-01-02T00:00';
    expect(calc('deadline','utc',time).input.score).toBe(String(reading.nowDaa+Math.round(86400*getDaaRate())));
    expect(calc('timestamp','utc',time).input.ms).toBe(String(now+86400000));
    expect(calc('age','utc',time).error).toBeTruthy();
    expect(calc('timestamp','utc','2030-02-31T12:00').error).toBeTruthy();
  });
  it('refuses stale automatic conversions while preserving manual precision',()=>{
    const expired=now+NOW_DAA_MAX_AGE_MS+1;
    expect(calc('deadline','duration','1','days',expired).error).toBeTruthy();
    expect(calc('deadline','manual','499999999999',null,expired).input.score).toBe('499999999999');
    expect(calc('timestamp','manual','500000000000').input.ms).toBe('500000000000');
    expect(calc('age','manual','4294967295').input.age).toBe('4294967295');
    for (const bad of ['0','-1','1.2','2e4','4294967296']) expect(calc('age','manual',bad).error).toBeTruthy();
  });
});

describe('typed witness bindings', () => {
  const change=input=>authorCondition({source:contract,id:'owner',entry:'save',input});
  it('reserves the constructor and preserves handwritten variables', () => {
    expect(change({name_s:'owner2'}).ok).toBe(false);
    expect(change({name_s:'owner'}).ok).toBe(false);
    expect(change({name_s:'s'}).ok).toBe(false);
    expect(change({name_s:'sig); require(true);'}).ok).toBe(false);
    expect(change({name_s:'otherSig'}).source).toContain('checkSig(otherSig, owner2)');
  });
  it('uses only keys fixed at construction, with witnesses from the selected entry', () => {
    const input={keySource:'existing',use_owner:'owner',reuse_s:'s'};
    const result=change(input);
    expect(result.source).toContain('entry save(sig s)');
    expect(result.source.match(/checkSig\(s, owner\)/g)).toHaveLength(2);
    expect(authorCondition({source:contract,id:'owner',entry:'refund',input}).ok).toBe(false);
    expect(authorCondition({source:contract.replace('save(sig s)','save(sig s, pubkey owner)'),id:'owner',entry:'save',input}).ok).toBe(false);
    expect(change({...input,use_owner:'s'}).ok).toBe(false);
  });
  it('checks x-only public keys before displaying a fixed-key condition', () => {
    for(const key_owner of ['','ff'.repeat(32),'00'.repeat(32),'33'.repeat(33)]) {
      expect(change({keySource:'inline',key_owner}).ok).toBe(false);
    }
    const key_owner='79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
    const result=change({keySource:'inline',key_owner,reuse_s:'s'});
    expect(result.source).toContain('checkSig(s, pubkey(byte[32](0x'+key_owner+')))');
    expect(result.source).toContain('entry refund(int s) { require(s > 3); }');
  });
});
