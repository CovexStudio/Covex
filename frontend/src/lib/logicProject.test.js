import { describe,it,expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { example,rule,compileProject,makeScenario,simulationKeys,exportProject,importProject,palette } from './logicProject.js';
import { pushData } from './redeemer/covenantRedeemer.js';
import { p2shLockHex } from './kaspaScript.js';
const net='mainnet';
const keys=simulationKeys();
const exe=process.env.COVEX_TOCCATA_EXEC || '../backend/toccata-engine/target/debug/toccata-exec';
const buf=h=>Buffer.from(h,'hex');
function run(req){
  const n=(v,len)=>{const a=Buffer.alloc(len);let x=BigInt(v);for(let i=0;i<len;i++){a[i]=Number(x&255n);x>>=8n;}return a;};
  const data=b=>Buffer.concat([n(b.length,4),b]);
  const redeem=buf(req.redeem);
  const witness=Buffer.concat([...req.items.map(x=>!x?buf('00'):x==='01'?buf('51'):pushData(buf(x))),pushData(redeem)]);
  const wire=Buffer.concat([n(0,2),n(req.lock,8),n(0,4),n(1,2),Buffer.alloc(36),n(req.sequence,8),n(req.sigops,1),
    data(witness),n(100000000,8),n(0,2),data(buf(p2shLockHex(redeem))),n(1,8),n(0,1),n(1,2),n(req.value,8),n(0,2),data(buf(req.output)),n(0,2)]);
  try{execFileSync(exe,['replay',wire.toString('hex')],{timeout:5000,stdio:'pipe'});return true;}
  catch(e){if(e.status!==1||/^replay /.test(String(e.stderr)))throw e;return false;}
}
describe('Logic Studio public v1',()=>{
  it('distinguishes all decoded bytes including five conditional failures',()=>{
    expect(palette).toHaveLength(256);
    expect(palette.filter(x=>x.usable)).toHaveLength(204);
    expect(palette[0xa6].usable).toBe(false);
  });
  it('exports only typed project data and checks the regenerated artifact',()=>{
    const p=example('escrow',net);
    p.actors.forEach(a=>a.publicKey=keys.pub[a.id]);
    const file=exportProject(p);
    expect(importProject(file,net)).toEqual(p);
    expect(JSON.parse(file).artifact.commitment).toBe(compileProject(p,net).lock);
    expect(()=>importProject(file.replace('Alice','Ali'),net)).toThrow();
    expect(()=>importProject(file,'testnet')).toThrow();
    expect(()=>exportProject({...p,private:'forbidden'})).toThrow();
  });
  it('round-trips an unknown byte without enabling it and rejects conflicts',()=>{
    const p={...example('custom',net),raw:'ff'};
    expect(importProject(exportProject(p),net)).toEqual(p);
    expect(()=>compileProject(p,net)).toThrow();
    const d=example('restricted',net);
    d.paths[0].rules.push({...rule('amount'),value:'800'});
    expect(()=>compileProject(d,net,keys.pub)).toThrow(/conflict/);
    expect(()=>makeScenario({...p,raw:'5187',witness:['bytes']},net,keys,0)).toThrow();
  });
  it('never signs a real participant and refuses duplicated group keys',()=>{
    const p=example('vault',net);p.actors[0].publicKey=keys.pub.a;
    expect(()=>makeScenario(p,net,keys,0)).toThrow(/real public/);
    p.actors[1].publicKey=keys.pub.a;
    expect(()=>compileProject(p,net,keys.pub)).toThrow(/duplicate/);
  });
});
describe.skipIf(!existsSync(exe))('Toccata VM differential scenarios',()=>{
  it.each([['savings',0,'early'],['vault',0,'missing'],['vault',1,'early'],['escrow',0,'secret'],['escrow',1,'early'],
    ['restricted',0,'destination'],['restricted',0,'amount'],['successor',0,'destination']])('%s path %s with %s', (kind,i,change)=>{
    const p=example(kind,net);
    if(kind==='successor')p.paths[0].rules[0].value=compileProject(example('savings',net),net,keys.pub).lock;
    expect(run(makeScenario(p,net,keys,i))).toBe(true);
    expect(run(makeScenario(p,net,keys,i,change))).toBe(false);
  });
  it('combines an original delayed quorum and a third independent route',()=>{
    const p=example('vault',net);
    p.paths[0].rules.unshift(rule('delay'),rule('secret'),rule('pay'));
    p.paths.push({label:'Joint exit',rules:[rule('approve'),{type:'approve',who:'c'}]});
    for(let i=0;i<3;i++){
      expect(run(makeScenario(p,net,keys,i))).toBe(true);
      expect(run(makeScenario(p,net,keys,i,'missing'))).toBe(false);
    }
  });
  it('replays a user-defined raw script with ordered byte arguments',()=>{
    const p={...example('custom',net),raw:'OpEqual',witness:['bytes','bytes']};
    expect(run(makeScenario(p,net,keys,0,'match',['ab','ab']))).toBe(true);
    expect(run(makeScenario(p,net,keys,0,'match',['ab','ac']))).toBe(false);
  });
});
