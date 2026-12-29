import { describe, it, expect, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { signPsktWithKey } from '../wallet/ext/signPskt.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { buildGenesisPlan } from './claim/genesisPlan.js';
import plain from './claim/__tests__/fixtures/compile-vault.json';
import bound from './claim/__tests__/fixtures/compile-counter.json';
import { assertFundingOpen, checkGenesis, fundGenesis, fundingReceipt } from './buildFunding.js';

let next = 0;
const checked = { checked:true, may_submit:true, submitted:false, accepted:false, transaction_id:null, transactionId:null };
const success = id => ({ submitted:true, accepted:true, transaction_id:id, transactionId:id });
function setup(compile = plain) {
  const key = schnorr.utils.randomPrivateKey();
  const pub = schnorr.getPublicKey(key);
  const address = encodeKaspaAddress(pub);
  const plan = buildGenesisPlan({ compile, amountSompi:100000000n, xonly:bytesToHex(pub),
    coins:[{ txid:(++next).toString(16).padStart(64,'0'), index:0, amount:300000000n, address }] });
  const sign = vi.fn(async (txJsonString, inputs) => signPsktWithKey({ privateKey:key, txJsonString,
    options:{signInputs:inputs.map(index=>({index,sighashType:1}))} }).signedJson);
  const entries = new Map();
  const storage = { getItem:k=>entries.get(k), setItem:(k,v)=>entries.set(k,v), removeItem:k=>entries.delete(k) };
  const lookup = () => fundingReceipt(address, plan.scriptHash, storage);
  const calls = [];
  let respond = (id,check) => Response.json(check ? checked : success(id));
  const fetchImpl = vi.fn(async (_,init) => {
    const body = JSON.parse(init.body);
    const id = transactionIdFor(body);
    calls.push({ id, check:body.check_only });
    return respond(id,body.check_only);
  });
  const control = new AbortController();
  const args = { plan, address, sign, fetchImpl, signal:control.signal, current:()=>{}, onStage:()=>{}, storage, locks:null };
  return { args, entries, calls, control, lookup, response:fn=>{respond=fn;}, run:overrides=>fundGenesis({ ...args, ...overrides }) };
}

describe('Funding a compiled covenant requires explicit approval and a matching receipt', () => {
  for (const [kind,compile] of [['stateless',plain],['bound',bound]]) it(kind+' signs once, uses the same ID twice, and waits for on-chain evidence',async () => {
    const f = setup(compile);
    const { address, sign, plan, storage } = f.args;
    const { stage,receipt } = await f.run();
    expect(stage).toBe('submitted');
    expect(sign).toHaveBeenCalledTimes(1);
    expect(f.calls).toEqual([{id:receipt.txid,check:true},{id:receipt.txid,check:false}]);
    expect(f.lookup()).toEqual(receipt);
    expect(JSON.stringify([...f.entries])).not.toContain(address);
    expect(fundingReceipt('other-account',plan.scriptHash,storage)).toBeNull();
    expect(fundingReceipt(address,'ff'.repeat(32),storage)).toBeNull();
    const indexed = {
      transaction_id:receipt.txid, is_accepted:true, outputs:[
        { index:0, amount:receipt.amount, script_public_key:plan.p2shHex, covenant_id:plan.covenantId || null },
      ],
    };
    const read = diff => checkGenesis(receipt,plan.p2shHex,{fetchImpl:async()=>Response.json({...indexed,...diff})});
    await expect(read({})).resolves.toBe(true);
    for(const diff of [{is_accepted:false},{transaction_id:'ff'.repeat(32)},{outputs:[]},
      ...[{amount:'2'},{script_public_key:'51'},{index:1},{covenant_id:'00'.repeat(32)}].map(o=>({outputs:[{...indexed.outputs[0],...o}]}))]) {
      await expect(read(diff)).rejects.toThrow();
    }
    await expect(f.run()).rejects.toThrow(/already has a submission/);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it('does not send on refusal, cancellation, stale route or incorrect signatures',async()=>{
    for (const mode of ['decline','cancel','route','invalid']) {
      const f=setup();
      let stale=false;
      const sign=async (...input)=>{
        if(mode==='decline') throw new Error('Rejected');
        if(mode==='cancel') f.control.abort();
        if(mode==='route') stale=true;
        if(mode==='invalid') return { signatures:[] };
        return f.args.sign(...input);
      };
      await expect(f.run({ sign,current:()=>{if(stale)throw new Error('changed');} })).rejects.toThrow();
      expect(f.calls).toEqual([]);
      expect(f.lookup()).toBeNull();
    }
  });
  it('never sends on disabled submission or refused replay',async()=>{
    const f=setup();
    f.response(()=>Response.json({...checked,may_submit:false,error:'Unavailable'}));
    await expect(f.run()).rejects.toThrow('Unavailable');
    expect(f.calls.map(x=>x.check)).toEqual([true]);
    expect(f.lookup()).toBeNull();
  });
  it('treats a transaction ID during preflight as uncertain, never sends a second time', async()=>{
    const f=setup();
    f.response(id=>Response.json(success(id)));
    const res=await f.run();
    expect(res.stage).toBe('uncertain');
    expect(f.lookup()).toEqual(res.receipt);
    expect(f.calls.map(x=>x.check)).toEqual([true]);
  });
  it('a stale route during replay cannot progress into submission',async()=>{
    const f=setup();
    let changed=false;
    f.response(()=>{changed=true;return Response.json(checked);});
    await expect(f.run({ current:()=>{if(changed)throw new Error('changed');} })).rejects.toThrow('changed');
    expect(f.calls.map(x=>x.check)).toEqual([true]);
    expect(f.lookup()).toBeNull();
  });
  it('definitive node refusal leaves no receipt and does not retry',async()=>{
    const f=setup();
    f.response((_,check)=>check ? Response.json(checked) :
      Response.json({submitted:true,accepted:false,error:'Node refused'},{status:400}));
    await expect(f.run()).rejects.toThrow('Node refused');
    expect(f.lookup()).toBeNull();
    expect(f.calls.map(x=>x.check)).toEqual([true,false]);
    expect(()=>assertFundingOpen(f.args.plan,f.args.address,f.args.storage)).not.toThrow();
  });
  it.each(['lost','timeout','malformed','conflict','unknown','incomplete','unmounted'])('%s keeps a receipt and blocks even replacement inputs',async mode=>{
    const f=setup();
    f.response((id,check)=>{
      if(check)return Response.json(checked);
      expect(f.lookup()?.txid).toBe(id);
      if(mode==='lost') throw new Error('Connection interrupted');
      if(mode==='timeout') return new Promise(()=>{});
      if(mode==='malformed') return new Response('unreadable');
      if(mode==='conflict') return Response.json({...success(id),transactionId:'cc'.repeat(32)});
      if(mode==='unknown') return Response.json({...success(id),outcome_unknown:true});
      if(mode==='unmounted') f.control.abort();
      return Response.json({transaction_id:id});
    });
    const res = await f.run({timeoutMs:100});
    expect(res.stage).toBe('uncertain');
    expect(f.calls.map(x=>x.check)).toEqual([true,false]);
    expect(f.lookup()).toEqual(res.receipt);
    const freshPlan = setup().args.plan;
    expect(()=>assertFundingOpen(freshPlan,f.args.address,f.args.storage)).toThrow(/already has a submission/);
    // Persist only the public identifiers and reviewed totals, never the wallet payload.
    const { plan } = f.args;
    expect(f.lookup()).toStrictEqual({
      amount: String(plan.amountSompi), binding: plan.covenantId, txid: f.calls[0].id,
      feeSompi: String(plan.feeSompi), changeSompi: String(plan.changeSompi),
      debitSompi: String(plan.amountSompi + plan.feeSompi), platformSompi:'0',
    });
  });
  it('losing a cross-tab review lock never calls the signer',async()=>{
    const f=setup();
    await expect(f.run({locks:{request:(_key,_opts,fn)=>fn(null)}})).rejects.toThrow(/another tab/);
    expect(f.args.sign).not.toHaveBeenCalled();
  });
});

describe('durable Studio transition', () => {
  it.each([['bound',bound],['plain',plain]])('%s recovers a single verified workspace without repeating a request',async (_,compile)=>{
    const {acceptWorkspace,clearHandoff,fundingWorkspace,interruptedHandoff} = await import('./genesisWorkspace.js');
    const {readMine,listMine}=await import('./platform/myCovenants.js');
    const f=setup(compile);
    const {address,storage,plan}=f.args;
    const source='contract '+compile.contract_name+'() {}';
    const workspace=fundingWorkspace({result:compile, source});
    const {receipt,opened}=await f.run({workspace});
    const id=receipt.binding || receipt.txid;
    const wallet={address,appNetwork:'mainnet'};
    expect(opened.path).toBe('/studio/w/'+id);
    expect(readMine(id,storage)).toMatchObject({submission:'accepted',index:0,source,owner:address,artifact:{abi:compile.abi}});
    expect(readMine(receipt.txid,storage)).toEqual(readMine(id,storage));
    expect(interruptedHandoff(wallet,storage)).toBe(opened.path);
    for(const edit of [{address:'different'},{appNetwork:'testnet'},{networkMismatch:true}])
      expect(interruptedHandoff({...wallet,...edit},storage)).toBe('');
    clearHandoff(opened.entry,storage);
    const again=acceptWorkspace({receipt,owner:address,hash:plan.scriptHash},storage);
    expect(again.path).toEqual(opened.path);
    expect(interruptedHandoff(wallet,storage)).toBe('');
    expect(listMine(storage)).toHaveLength(1);
    expect(f.calls).toHaveLength(2);
  });
  it.each(['plain', 'bound', 'logic', 'raw'])('%s keeps recovery data when workspace storage fails after acceptance', async kind => {
    const { acceptWorkspace, fundingWorkspace, retainedWorkspace } = await import('./genesisWorkspace.js');
    const { listMine } = await import('./platform/myCovenants.js');
    const compile = kind === 'bound' ? bound : plain;
    const f = setup(compile);
    const { address, storage, sign } = f.args;
    let { plan } = f.args;
    let workspace;
    if (kind === 'logic') {
      const { example, simulationKeys, exportProject } = await import('./logicProject.js');
      const { buildProjectFunding } = await import('./logicFunding.js');
      const { schnorrXonlyHexFromAddress } = await import('./multiparty/kaspaAddress.js');
      const project = example('vault', 'mainnet');
      const keys = simulationKeys().pub;
      const xonly = schnorrXonlyHexFromAddress(address);
      for (const actor of project.actors) actor.publicKey = actor.id === 'a' ? xonly : keys[actor.id];
      plan = buildProjectFunding({ project, network:'mainnet', coins:plan.coins, xonly, amount:'1' });
      expect(plan.exits).toHaveLength(project.paths.length);
      workspace = fundingWorkspace({
        result:{ script_hex:plan.redeemHex, language:'script', contract_name:project.name },
        source:plan.redeemHex, logicProject:exportProject(project),
      });
    } else {
      workspace = kind === 'raw'
        ? fundingWorkspace({ result:{ script_hex:plan.redeemHex, language:'script' }, source:plan.redeemHex })
        : fundingWorkspace({ result:compile, source:'contract ' + compile.contract_name + '() {}' });
    }
    const write = storage.setItem;
    storage.setItem = (key, value) => {
      if (key === 'covex:my-covenants') throw new Error('Storage temporarily unavailable');
      write(key, value);
    };
    const { stage, receipt, opened } = await f.run({ workspace, plan });
    expect(stage).toBe('submitted');
    expect(opened).toBeUndefined();
    const hash = plan.scriptHash;
    expect(fundingReceipt(address, hash, storage)).toEqual(receipt);
    expect(retainedWorkspace(receipt, address, hash, storage)).toMatchObject({
      submission:'unresolved', artifact:workspace.artifact, source:workspace.source, index:0, txid:receipt.txid,
    });
    expect(listMine(storage)).toHaveLength(0);
    await expect(f.run({ workspace, plan })).rejects.toThrow(/submission/);
    const output = { index:0, amount:receipt.amount, script_public_key:plan.p2shHex, covenant_id:receipt.binding || null };
    const lookup = (outputs) => checkGenesis(receipt, plan.p2shHex, { fetchImpl:async () =>
      Response.json({ transaction_id:receipt.txid, is_accepted:true, outputs }) });
    await expect(lookup([output, output])).rejects.toThrow(/expected first coin/);
    await expect(lookup([output])).resolves.toBe(true);
    storage.setItem = write;
    const open = () => acceptWorkspace({ receipt, hash, owner:address, confirmed:true }, storage);
    const first = open();
    expect(first.entry.submission).toBe('confirmed');
    expect(open().path).toBe(first.path);
    expect(listMine(storage)).toHaveLength(1);
    expect(retainedWorkspace(receipt, address, hash, storage)).toBeNull();
    expect(fundingReceipt(address, hash, storage)).toEqual(receipt);
    expect(sign).toHaveBeenCalledOnce();
    expect(f.calls).toEqual([{id:receipt.txid,check:true},{id:receipt.txid,check:false}]);
  });
  it.each(['feeSompi','changeSompi','p2shHex','scriptHash','txJsonString'])('rejects changed %s before asking the wallet', async field=>{
    const f=setup();
    const plan={...f.args.plan,[field]:field==='scriptHash'?'ee'.repeat(32):'0'};
    await expect(f.run({plan})).rejects.toThrow();
    expect(f.args.sign).not.toHaveBeenCalled();
    expect(f.calls).toEqual([]);
  });
  it('does not open a lost submission without an exact matching chain lookup',async()=>{
    const {fundingWorkspace,interruptedHandoff}=await import('./genesisWorkspace.js');
    const {listMine}=await import('./platform/myCovenants.js');
    const f=setup(plain);
    const {address,storage}=f.args;
    const workspace=fundingWorkspace({result:plain,source:'contract Vault() {}'});
    f.response((_,check)=>check ? Response.json(checked) : Promise.reject(new Error('offline')));
    expect((await f.run({workspace})).stage).toBe('uncertain');
    expect(listMine(storage)).toEqual([]);
    expect(interruptedHandoff({address,appNetwork:'mainnet'},storage)).toBe('');
    await expect(f.run({workspace})).rejects.toThrow(/submission/);
    expect(f.args.sign).toHaveBeenCalledOnce();
  });
  it('revalidates the original Argent actor before recompiling its lowered source',async()=>{
    const {fundingWorkspace,verifyFundingSource}=await import('./genesisWorkspace.js');
    const source='contract Vault() {}';
    const workspace=fundingWorkspace({result:plain,source,sourceProject:{active:'argent',buffers:{argent:'actor Vault'}}});
    const signal=new AbortController().signal;
    const run=lowered=>verifyFundingSource(workspace,signal,async(_,init)=>{
      const req=JSON.parse(init.body);
      if(req.compiler==='argent'){
        expect(req.source).toBe('actor Vault');
        return Response.json({success:true,argent:{actors:[{silverscript_source:lowered}]}});
      }
      expect(req.source).toBe(source);
      return Response.json(plain);
    });
    await expect(run(source)).resolves.toBeUndefined();
    await expect(run('modified')).rejects.toThrow(/Argent/);
  });
});
