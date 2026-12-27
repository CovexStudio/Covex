import { createHash } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildKit, openKit, appendStep, replayKit, saveStep, readKit, REVIEW_LIFETIME } from './treasurySettlement.js';

const apply = (...actions) => actions.reduce((kit,action,i) => appendStep(kit,action,1000+i),buildKit());
const one = ['review','submit','receipt'];
const script = fileURLToPath(new URL('./treasuryExit.py',import.meta.url));
const offline = kit => JSON.parse(execFileSync('python3',['-I','-S',script,'-'],{
  cwd:process.env.TMPDIR,env:{},input:JSON.stringify(kit),encoding:'utf8',
}));
const locks = {request:async (_id,task)=>task()};
function memory(raw=null) {
  return {getItem:()=>raw, setItem:(_k,next)=>{raw=next;}};
}

describe('VP5 fictional grants',()=>{
  it('keeps the first result and unresolved second intent after a reload and quote change',()=>{
    const paused = apply(...one,'review','submit','reprice');
    const resumed = openKit(JSON.stringify(paused));
    const s = replayKit(resumed);
    expect(s).toMatchObject({available:750,reserved:250,recipient:0,fees:3,proofCosts:0,
      revision:2,pending:{fee:5,proofCost:7,recipient:'River Workshop'},review:null});
    expect(s.pending.intent).toBe('042/2/4');
    for (const action of ['review','submit','cancel','invalidate','restart']) {
      expect(()=>appendStep(resumed,action,1200)).toThrow();
    }
    const resolved = appendStep(resumed,'receipt',1300);
    expect(replayKit(resolved)).toMatchObject({available:750,reserved:0,recipient:250,fees:8,proofCosts:7,pending:null});
    expect(()=>appendStep(resolved,'receipt',1400)).toThrow();
    expect(()=>appendStep(resolved,'review',1400)).toThrow();
  });
  it('never counts a review, expiry, cancellation or changed quote as an allocation',()=>{
    const reviewed=apply('review');
    for(const time of [999,1000+REVIEW_LIFETIME]) expect(()=>appendStep(reviewed,'submit',time)).toThrow();
    for(const action of ['cancel','reprice']) {
      const current=appendStep(reviewed,action,1100);
      expect(()=>appendStep(current,'submit',1200)).toThrow();
      expect(replayKit(current)).toMatchObject({available:1000,fees:0,proofCosts:0});
    }
  });
  it('invalidates dependent reviews after a history change and never manufactures a payment',()=>{
    const old = apply(...one,'review','invalidate');
    expect(replayKit(old)).toMatchObject({available:1000,reserved:0,recipient:0,review:null,invalidated:true});
    expect(()=>appendStep(old,'submit',1120)).toThrow();
    expect(replayKit(apply(...one,...one,'invalidate'))).toMatchObject({available:750,reserved:250,recipient:0});
  });
  it.each([
    [[],1000,0,0,'retain'],[['review','submit'],1000,0,0,'wait'],[one,750,250,0,'return'],
    [[...one,'review','submit','reprice'],750,250,0,'wait'],[[...one,...one],750,0,250,'received'],
    [[...one,'review','invalidate'],1000,0,0,'retain'],
  ])('reconstructs public data without a browser, node or network for %o', (events,available,reserved,recipient,exit)=>{
    const kit=apply(...events), result=offline(kit);
    expect(result).toMatchObject({ok:true,available,reserved,recipient,exit,payee:'River Workshop',realSettlement:false});
    expect(result.available+result.reserved+result.recipient).toBe(1000);
    expect(replayKit(kit).exit).toBe(exit);
  });
  it.each(['missing input','wrong recipient','new version','tampered cost','forged receipt','reordered','truncated','secret field'])('rejects %s locally and in the independent checker', mode=>{
    const kit=structuredClone(apply(...one));
    if(mode==='missing input') delete kit.plan.inputs;
    if(mode==='wrong recipient') kit.plan.recipient='Wrong';
    if(mode==='new version') kit.schema='future';
    if(mode==='tampered cost') kit.events[0].terms.fee=0;
    if(mode==='forged receipt') kit.events[2].receipt='fake';
    if(mode==='truncated') kit.events.pop();
    if(mode==='reordered') kit.events.reverse();
    if(mode==='secret field') kit.extra='unexpected';
    expect(()=>openKit(JSON.stringify(kit))).toThrow();
    expect(()=>offline(kit)).toThrow();
  });
  it('refuses duplicate JSON keys and preserves the exact public kit on round trip',()=>{
    const kit = apply(...one,'review','submit');
    expect(openKit(JSON.stringify(kit,null,2))).toEqual(kit);
    expect(()=>openKit(JSON.stringify(kit).replace('{','{"events":[],'))).toThrow();
  });
  it('distinguishes missing storage from an explicitly saved empty history in recovery', () => {
    expect(readKit(memory(), { savedOnly:true })).toBeNull();
    expect(readKit(memory())).toEqual(buildKit());
    expect(readKit(memory(JSON.stringify(buildKit())), { savedOnly:true })).toEqual(buildKit());
    expect(() => readKit(memory('{'), { savedOnly:true })).toThrow();
  });

  it('uses a separately recorded checksum to reject an older but internally valid prefix', () => {
    const held = apply(...one,'review','submit','reprice');
    const older = apply(...one);
    const check = (kit,expected) => spawnSync('python3',['-I','-S',script,'-','--expect-history',expected],{
      env:{},input:JSON.stringify(kit),encoding:'utf8',
    });
    const good = check(held,held.checksum);
    expect(good.status).toBe(0);
    expect(JSON.parse(good.stdout)).toMatchObject({
      ok:true,exit:'wait',history:held.checksum,historyMatched:true,realSettlement:false,
    });
    expect(openKit(JSON.stringify(held),{expectedHistory:held.checksum})).toEqual(held);
    for(const [kit,expected] of [[older,held.checksum],[held,older.checksum],[held,''],[held,'unknown']]) {
      const bad = check(kit,expected);
      expect(bad.status).toBe(1);
      expect(JSON.parse(bad.stdout)).toMatchObject({ok:false,exit:null,error:expect.stringMatching(/history/i)});
      expect(()=>openKit(JSON.stringify(kit),{expectedHistory:expected})).toThrow(/history/i);
    }
    expect(offline(older)).toMatchObject({ok:true,exit:'return',historyMatched:false});
  });

  it('only accepts local recovery records that preserve the known ordered prefix', () => {
    const known=apply(...one,'review','submit');
    const resumed=appendStep(known,'receipt',4000);
    const previous=apply(...one);
    const fork=apply(...one,'reprice','review','submit');
    const restore=kit=>openKit(JSON.stringify(kit),{previous:known});
    expect(restore(resumed)).toEqual(resumed);
    expect(restore(known)).toEqual(known);
    expect(()=>restore(previous)).toThrow(/history/i);
    expect(()=>restore(fork)).toThrow(/history/i);
  });

  it('replays each deterministic effect even when the edited history has a matching checksum', () => {
    const held = apply(...one,'review','submit','reprice','receipt');
    for (const change of [
      kit => { kit.plan.network='other'; },
      kit => { kit.plan.recipient='Wrong'; },
      kit => { kit.plan.amount=251; },
      kit => { kit.plan.inputs.pop(); },
      kit => { kit.plan.history='origin/2'; },
      kit => { kit.events[3].terms.input='local/other'; },
      kit => { kit.events[3].terms.recipient='Wrong'; },
      kit => { kit.events[3].terms.output='recipient:251'; },
      kit => { kit.events[3].terms.amount=251; },
      kit => { kit.events[3].terms.proofCost=0; },
      kit => { kit.events[3].terms.fee=7; },
      kit => { kit.events[4].intent=kit.events[1].intent; },
      kit => { kit.events[6].receipt=kit.events[2].receipt; },
      kit => { kit.events.splice(2,1); },
      kit => { kit.events.splice(4,1); },
      kit => { kit.events.splice(5,1); },
      kit => { kit.events[4].at=kit.events[3].terms.expires; },
    ]) {
      const kit=structuredClone(held);
      change(kit);
      kit.checksum=createHash('sha256').update(JSON.stringify(kit.events)).digest('hex');
      expect(()=>openKit(JSON.stringify(kit))).toThrow();
      const result=spawnSync('python3',['-I','-S',script,'-'],{env:{},encoding:'utf8',input:JSON.stringify(kit)});
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({ok:false,exit:null,realSettlement:false});
    }
  });

  it('restores original sponsor costs after interruption and charges a replacement only after its receipt', async () => {
    const storage=memory(), cfg={locks, storage, now:()=>5000};
    const advance=async action=> {
      const previous=readKit(storage);
      await saveStep(previous,action,cfg);
      const restored=readKit(storage,{ savedOnly:true });
      const js=replayKit(restored);
      const independent=offline(restored);
      for(const field of ['available','reserved','recipient','fees','proofCosts','payee','pending','receipts','exit']) {
        expect(independent[field]).toEqual(js[field]);
      }
      return js;
    };
    for(const action of [...one,'review','submit']) await advance(action);
    const held=await advance('reprice');
    expect(held).toMatchObject({exit:'wait',fees:3,proofCosts:0,pending:{fee:5,proofCost:7,revision:1},revision:2});
    const before=readKit(storage);
    await expect(saveStep(before,'submit',cfg)).rejects.toThrow();
    expect(readKit(storage)).toEqual(before);
    expect(await advance('receipt')).toMatchObject({exit:'received',recipient:250,fees:8,proofCosts:7});
    expect(await advance('invalidate')).toMatchObject({exit:'return',reserved:250,fees:8,proofCosts:7});
    await advance('review');
    expect(await advance('submit')).toMatchObject({exit:'wait',fees:8,proofCosts:7,pending:{fee:7,proofCost:9}});
    expect(await advance('receipt')).toMatchObject({exit:'received',recipient:250,fees:15,proofCosts:16});
  });
  it('uses the same canonical public file format in both recovery tools',()=>{
    const full=apply(...one);
    const raw=JSON.stringify(full);
    const {schema,...rest}=full;
    const {grantId,...plan}=full.plan;
    for(const text of [
      JSON.stringify({...rest,schema}),JSON.stringify({...full,plan:{...plan,grantId}}),
      raw.replace('{','{"events":[],'),raw.replace('River','R\\u0069ver'),
    ]) {
      expect(()=>openKit(text)).toThrow();
      const result=spawnSync('python3',['-I','-S',script,'-'],{env:{},encoding:'utf8',input:text});
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({ok:false,exit:null});
    }
  });
  it('works with only the exported program and kit in a blank folder and refuses a missing input',()=>{
    const cwd=mkdtempSync(join(tmpdir(),'grant-check-'));
    const checker=join(cwd,'treasuryExit.py');
    const data=join(cwd,'treasury-042.json');
    const run=()=>spawnSync('python3',['-I','-S','treasuryExit.py','treasury-042.json'],{cwd,env:{},encoding:'utf8'});
    try {
      copyFileSync(script,checker);
      const full=apply(...one);
      const corrupt=structuredClone(full);
      delete corrupt.plan.inputs;
      writeFileSync(data,JSON.stringify(corrupt));
      const refusal=run();
      expect(refusal.status).toBe(1);
      expect(JSON.parse(refusal.stdout)).toMatchObject({ok:false,exit:null,error:expect.stringMatching(/input/i)});
      writeFileSync(data,JSON.stringify(full,null,2));
      const recovered=run();
      expect(recovered.status).toBe(0);
      expect(JSON.parse(recovered.stdout)).toMatchObject({
        available:750,reserved:250,payee:'River Workshop',exit:'return',realSettlement:false,
      });
    } finally { unlinkSync(data); unlinkSync(checker); rmdirSync(cwd); }
  });
  it('blocks stale, uncertain, missing and corrupt saves independently of the visible screen',async()=>{
    const empty=buildKit(), storage=memory(), cfg={locks, storage,now:()=>1000};
    const review=await saveStep(empty,'review',cfg);
    await expect(saveStep(empty,'review',cfg)).rejects.toThrow(/changed/i);
    const store=storage.setItem;
    storage.setItem=vi.fn((k,v)=>{store(k,v);throw new Error('lost write response');});
    await expect(saveStep(review,'submit',cfg)).rejects.toThrow(/storage/i);
    expect(replayKit(readKit(storage)).pending).toBeTruthy();
    await expect(saveStep(review,'submit',cfg)).rejects.toThrow(/changed/i);
    await expect(saveStep(review,'submit',{...cfg,locks:null})).rejects.toThrow();
    expect(()=>readKit(memory('{'))).toThrow();
    await expect(saveStep(review,'submit',{...cfg,storage:memory()})).rejects.toThrow();
  });
});

describe('vProg release denials',()=>{
  const names=['vProg.proofForValue','vProg.deposit','vProg.publishForValue','vProg.settlement','vProg.withdrawal'];
  it.each(names)('rejects %s at the participant boundary and preserves uncertain intents',async id=>{
    for(const kit of [buildKit(), apply(...one,'review','submit','reprice'),apply(...one,...one)]) {
      const storage=memory(JSON.stringify(kit));
      const change=saveStep(kit,id,{storage,locks,now:()=>2000,enabled:true});
      await expect(change).rejects.toMatchObject({code:'VPROG_DISABLED',capability:id});
      expect(readKit(storage)).toEqual(kit);
      const fake={...kit,events:[...kit.events,{action:id,at:4000}]};
      expect(()=>replayKit(fake)).toThrow(/local|fictional|verification/i);
    }
  });
  it('audits all five denials offline with a receipt, stale history and an independent checker',()=>{
    const cli=fileURLToPath(new URL('../../scripts/check-vprog-denials.mjs',import.meta.url));
    const args={cwd:tmpdir(),encoding:'utf8',env:{VPROG_ENABLED:'1',NODE_ENV:'production'}};
    const run=spawnSync(process.execPath,[cli],args);
    expect(run.status,run.stderr).toBe(0);
    const report=JSON.parse(run.stdout);
    expect(Object.keys(report.restricted).sort()).toEqual([...names].sort());
    expect(report).toMatchObject({schema:'covex.vprog.denials.v1',automatic_activation:false,
      rehearsal:{realSettlement:false,missingInputRejected:true,providerClaim:'success',verified:false,matched:true}});
    for(const entry of Object.values(report.restricted)) {
      expect(entry).toMatchObject({enabled_for_new_value:false,owner:expect.any(String),
        next_check:expect.any(String),observed:expect.any(String)});
    }
    expect(spawnSync(process.execPath,[cli,'--activate'],args).status).not.toBe(0);
  });
});
