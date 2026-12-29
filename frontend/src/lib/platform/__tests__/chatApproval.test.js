import { describe, expect, it, vi, beforeEach } from 'vitest';
import { encodeKaspaAddress } from '../../multiparty/kaspaAddress.js';
import { hexToBytes } from '../codec.js';
import { createPendingChain } from '../../../wallet/core/pendingChain.js';
import { chatLabel, chatKeySummaries } from '../chat/review.js';
import { chatHandlers, returnStoredChat, checkStoredReturn } from '../chat/bridge.js';
import { chatMemoryStore, makeKey, getKey, saveKey } from '../chat/keys.js';
import { newChatKey, signUnsigned } from '../chat/crypto.js';
import { signPsktWithKey } from '../../../wallet/ext/signPskt.js';

// Fake wallet plans below contain only the outputs under test. Pin the
// synthetic transport ID here. The real ID implementation has its own vectors.
vi.mock('../../../wallet/core/broadcast.js',()=>({transactionIdFor:()=> 'ab'.repeat(32)}));
vi.mock('../../../wallet/core/signMessage.js', () => ({
  verifyPersonalMessage:vi.fn((sig,text) => sig === '00'.repeat(64) && (text.startsWith('Covex chat approval') || text.startsWith('Covex chat key\nEvent: '))),
}));
vi.mock('../chat/messages.js',async original=>({...await original(),makeBind:vi.fn(()=>'abcd')}));
vi.mock('../chat/crypto.js', async (original) => ({
  ...await original(), signUnsigned:vi.fn(() => '00'.repeat(64)),
}));
vi.mock('../../../wallet/ext/signPskt.js', () => ({
  signPsktWithKey:vi.fn(({options}) => ({
    signatures: options.signInputs.map(({index}) => ({index, signatureHex:'00'.repeat(64)})),
  })),
}));
const project = 'f7'.repeat(32);
const payment = 'ab'.repeat(32);
const message = { room:'Room', seat:'A', open:true, text:'Hello' };
const coin = (index = 0, amount = '20000000') => ({txid:'17'.repeat(32),index,amount,daa:'1'});
async function setup(coins = [coin()]) {
  const store = chatMemoryStore();
  const player = newChatKey().xonly;
  const row = {...await makeKey(store,project,'Room','A'), player};
  await saveKey(store, row);
  const api = {
    send:vi.fn(async () => ({txid:payment,seq:3})),
    relay:vi.fn(async () => ({txid:payment})),
  };
  const ctx = {projectId:project,store,api, viewer:()=>player, signText:vi.fn(async () => '00'.repeat(64)), me:() => ({address:'owner',xonly:player}),
    now:vi.fn(() => 1000000), confirm:vi.fn(async () => false), addressOf:x => 'key-'+x,
    utxos:vi.fn(async () => structuredClone(coins))};
  return {api,ctx,row,handlers:chatHandlers(ctx),stored:() => getKey(store,project,'Room','A')};
}

function untouched(api) {
  expect(signUnsigned).not.toHaveBeenCalled();
  expect(signPsktWithKey).not.toHaveBeenCalled();
  expect(api.send).not.toHaveBeenCalled();
  expect(api.relay).not.toHaveBeenCalled();
}

describe('Event chat approval', () => {
  beforeEach(() => vi.clearAllMocks());
  it('requires a page decision before signing either message or transaction', async () => {
    const {api,ctx,handlers} = await setup();
    await expect(handlers['chat.send'](message)).rejects.toThrow(/declined/i);
    expect(ctx.confirm).toHaveBeenCalledWith('send',expect.objectContaining({
      open:true,room:'Room',seat:'A',text:'Hello',fee_sompi:expect.stringMatching(/^[1-9]/),
    }));
    untouched(api);
  });
  it('shows the exact fee, full text and change, then submits once only after approval', async () => {
    const {api,ctx,handlers,stored} = await setup();
    ctx.confirm.mockImplementation(async (kind,info) => {
      untouched(api);
      expect(kind).toBe('send');
      expect(info.text).toBe('Hello');
      // One input, 152 payload bytes, one 34-byte output, 11 compute units.
      // 94 + 120 + 52 + 152 + 360 + 1100 = 1878 grams. Fee rounds up to 216000.
      expect(info.fee_sompi).toBe('216000');
      expect(info.balance_sompi).toBe('20000000');
      expect(info.remaining_sompi).toBe('19784000');
      return true;
    });
    const res = await handlers['chat.send'](message);
    expect(ctx.confirm).toHaveBeenCalledOnce();
    expect(ctx.signText).toHaveBeenCalledOnce();
    expect(ctx.signText.mock.calls[0][0]).toContain('Network fee 0.00216 KAS');
    expect(ctx.confirm.mock.invocationCallOrder[0]).toBeLessThan(ctx.signText.mock.invocationCallOrder[0]);
    expect(ctx.signText.mock.invocationCallOrder[0]).toBeLessThan(signUnsigned.mock.invocationCallOrder[0]);
    expect(res).toMatchObject({fee_sompi:'216000',balance_sompi:'19784000'});
    expect(api.send).toHaveBeenCalledOnce();
    expect(api.send.mock.calls[0][0].transaction.outputs[0].amount).toBe('19784000');
    expect((await stored()).coins[0].amount).toBe('19784000');
  });
  it.each(['account','amount','scope','key','clock'])('cancels a changed %s after consent', async changed => {
    const {api,ctx,handlers,row} = await setup();
    const guard = new AbortController();
    ctx.signal = () => guard.signal;
    ctx.confirm.mockImplementation(async () => {
      if (changed==='account') ctx.me = () => ({address:'other', xonly:'33'.repeat(32)});
      if (changed==='amount') ctx.utxos.mockResolvedValue([coin(0,'20000001')]);
      if (changed==='scope') guard.abort();
      if (changed==='key') await saveKey(ctx.store,{...row,player:'33'.repeat(32)});
      if (changed==='clock') ctx.now.mockReturnValue(1200000);
      return true;
    });
    await expect(handlers['chat.send'](message)).rejects.toThrow();
    untouched(api);
  });
  it.each(['send','sweep'])('refuses %s if independent wallet consent is absent', async kind => {
    const {api,ctx,handlers} = await setup();
    ctx.confirm.mockResolvedValue(true);
    ctx.signText.mockResolvedValue('ab'.repeat(64));
    await expect(handlers['chat.' + kind](message)).rejects.toThrow(/wallet did not approve/i);
    untouched(api);
  });
  it('refuses another request while the wallet is reviewing and never queues it', async () => {
    const {api,ctx,handlers} = await setup();
    ctx.confirm.mockResolvedValue(true);
    ctx.signText.mockImplementation(async () => {
      await expect(handlers['chat.send'](message)).rejects.toThrow(/finish/i);
      ctx.utxos.mockResolvedValue([coin(0,'21000000')]);
      return '00'.repeat(64);
    });
    await expect(handlers['chat.send'](message)).rejects.toThrow(/changed/i);
    expect(ctx.confirm).toHaveBeenCalledOnce();
    untouched(api);
  });
  it('refuses duplicate coins even if the invalid coin is outside the first batch', async () => {
    const {api,ctx,handlers} = await setup([...Array.from({length:8},(_,i) => coin(i)),coin()]);
    await expect(handlers['chat.send'](message)).rejects.toThrow(/duplicate|repeated/i);
    expect(ctx.confirm).not.toHaveBeenCalled();
    untouched(api);
  });
  it('does not spend a cached key balance on a failed read', async () => {
    const {api,ctx,handlers,row} = await setup();
    await saveKey(ctx.store,{...row,coins:[coin()],coinsAt:ctx.now()});
    ctx.utxos.mockRejectedValue(new Error('offline'));
    await expect(handlers['chat.send'](message)).rejects.toThrow();
    untouched(api);
  });
  it('cannot delete the chat key after an unavailable or pending balance', async () => {
    const {api,ctx,handlers,stored,row} = await setup([]);
    ctx.utxos.mockRejectedValueOnce(new Error('offline'));
    await expect(handlers['chat.forget'](message)).rejects.toThrow();
    await saveKey(ctx.store,{...row,coins:[coin()],coinsAt:ctx.now()});
    await expect(handlers['chat.forget'](message)).rejects.toThrow();
    expect((await stored()).xonly).toBe(row.xonly);
    untouched(api);
  });
  it('requires consent even when a fresh reading confirms the key is empty', async () => {
    const {api,ctx,handlers,stored} = await setup([]);
    await expect(handlers['chat.forget'](message)).rejects.toThrow(/declined/i);
    expect(ctx.confirm).toHaveBeenCalledWith('forget',expect.objectContaining({room:'Room',seat:'A'}));
    expect(await stored()).toBeTruthy();
    untouched(api);
  });
  it('shows and preserves the unspent part of a multi-batch sweep', async () => {
    const coins = Array.from({length:9},(_,i)=>coin(i));
    const {api,ctx,handlers,stored} = await setup(coins);
    ctx.confirm.mockResolvedValue(true);
    const res = await handlers['chat.sweep'](message);
    const info = ctx.confirm.mock.calls[0][1];
    expect(info.remaining_sompi).toBe('20000000');
    expect(BigInt(info.fee_sompi)+BigInt(info.amount_sompi)+BigInt(info.remaining_sompi)).toBe(180000000n);
    expect(api.relay).toHaveBeenCalledOnce();
    expect(res.swept_sompi).toBe(info.amount_sompi);
    expect(res.balance_sompi).toBe(info.remaining_sompi);
    expect((await stored()).coins).toEqual([coin(8)]);
  });
});

describe('Revalidation before chat funding',()=>{
  it.each(['account','session','coins','time'])('rejects a changed %s after the user reviews a top-up',async change=>{
    const {ctx,api,handlers}=await setup();
    const session=new AbortController();
    ctx.signal=()=>session.signal;
    ctx.fund=vi.fn(async()=>({}));
    ctx.confirm.mockImplementation(async()=>{
      if(change==='account')ctx.me=()=>({address:'changed',xonly:'ff'.repeat(32)});
      if(change==='time')ctx.now.mockReturnValue(2000000);
      if(change==='coins')ctx.utxos.mockResolvedValue([coin(3)]);
      if(change==='session')session.abort();
      return true;
    });
    await expect(handlers['chat.topup'](message)).rejects.toThrow();
    expect(ctx.fund).not.toHaveBeenCalled();
    expect(api.relay).not.toHaveBeenCalled();
  });
});

describe('Exact chat top-up handoff',()=>{
  function fakePlan(row,sompi){
    return {network:'mainnet',transaction:{payload:'',outputs:[
      {amount:'10000000',scriptPublicKey:{version:0,scriptPublicKey:'20'+row.player+'ac'}},
      {amount:String(sompi),scriptPublicKey:{version:0,scriptPublicKey:'20'+row.xonly+'ac'}},
    ]}};
  }
  it('pins the reviewed output index, preserves other coins and handles an unconfirmed read',async()=>{
    const {ctx,handlers,row,stored,api}=await setup();
    ctx.confirm.mockResolvedValue(true);
    ctx.fund=vi.fn(async ({sompi})=>fakePlan(row,sompi));
    const result=await handlers['chat.topup']({...message,sompi:'21234567'});
    expect(ctx.confirm).toHaveBeenCalledWith('topup',expect.objectContaining({fund_sompi:'21234567',from:'key-'+row.xonly}));
    expect(result.balance_sompi).toBe('41234567');
    expect(result).toMatchObject({pending:true,ready:false,messages_left:0});
    expect(api.relay).toHaveBeenCalledTimes(1);
    expect((await stored()).coins).toEqual([coin(),{txid:payment,index:1,amount:'21234567',daa:'0'}]);
    await expect(handlers['chat.key'](message)).rejects.toThrow(/still being checked/i);
  });
  it.each(['wallet','session','mutation','duplicate'])('withholds submission after %s changes during approval',async change=>{
    const {ctx,api,row,handlers}=await setup();
    const session=new AbortController();
    ctx.signal=()=>session.signal;
    ctx.confirm.mockResolvedValue(true);
    ctx.fund=vi.fn(async({sompi})=>{
      const plan=fakePlan(row,sompi);
      if(change==='wallet')ctx.me=()=>({address:'another',xonly:'ff'.repeat(32)});
      if(change==='session')session.abort();
      if(change==='mutation')plan.transaction.outputs[1].amount='21234568';
      if(change==='duplicate')plan.transaction.outputs.push(plan.transaction.outputs[1]);
      return plan;
    });
    await expect(handlers['chat.topup']({...message,sompi:'21234567'})).rejects.toThrow();
    expect(ctx.fund).toHaveBeenCalledTimes(1);
    expect(api.relay).not.toHaveBeenCalled();
  });
  it('enforces the key cap across existing funds and top-up',async()=>{
    const {ctx,handlers}=await setup([coin(0,'490000000')]);
    await expect(handlers['chat.topup'](message)).rejects.toThrow(/at most 5 KAS/);
    expect(ctx.confirm).not.toHaveBeenCalled();
  });
});

describe('Chat coin availability',()=>{
  it('refuses an unaffordable storage mass before any approval request',async()=>{
    vi.clearAllMocks();
    const {ctx,handlers,api}=await setup([coin(0,'225000')]);
    await expect(handlers['chat.sweep'](message)).rejects.toThrow(/small|mass/i);
    expect(ctx.confirm).not.toHaveBeenCalled();
    expect(ctx.signText).not.toHaveBeenCalled();
    untouched(api);
  });
  it('checks the actual batch input fee before advertising one more message',async()=>{
    const {handlers}=await setup(Array.from({length:8},(_,i)=>coin(i,'420000')));
    expect(await handlers['chat.key'](message)).toMatchObject({ready:false,messages_left:0});
  });
});

describe('Interrupted top-up recovery',()=>{
  it.each(['same','different','transport'])('respects %s reservation identity before restoring a key',async kind=>{
    const {ctx,api,row,handlers,stored}=await setup();
    ctx.confirm.mockResolvedValue(true);
    ctx.fund=vi.fn(async ({sompi})=>({network:'mainnet',transaction:{payload:'',outputs:[
      {amount:String(sompi),scriptPublicKey:{version:0,scriptPublicKey:'20'+row.xonly+'ac'}},
    ]}}));
    const previous=await stored();
    const journal=createPendingChain();
    const prior=kind==='same'?payment:'55'.repeat(32);
    const tx={inputs:[{previousOutpoint:{transactionId:'ee'.repeat(32),index:1}}]};
    const transport=vi.fn(async()=>{throw Object.assign(Error('Reply lost'),{txid:prior,outcomeUnknown:true});});
    api.relay.mockImplementationOnce(async()=>{
      if(kind!=='transport'){
        await expect(journal.submit(prior,tx,async()=>{throw Error('Lost');})).rejects.toMatchObject({outcomeUnknown:true});
      }
      return journal.submit(payment,tx,transport);
    });
    await expect(handlers['chat.topup'](message)).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(kind==='transport'?1:0);
    expect(journal.unresolved().map(r=>r.id)).toEqual([kind==='transport'?payment:prior]);
    if(kind==='different'){
      expect(await stored()).toEqual(previous);
      expect(await handlers['chat.key'](message)).toMatchObject({balance_sompi:'20000000'});
    }else{
      expect((await stored()).coins.at(-1)).toMatchObject({txid:payment,daa:'0'});
      await expect(handlers['chat.key'](message)).rejects.toThrow(/still being checked/);
    }
  });
  it('durably records the exact pending output before an uncertain response and never funds twice',async()=>{
    const {ctx,api,row,handlers,stored}=await setup();
    ctx.confirm.mockResolvedValue(true);
    ctx.fund=vi.fn(async ({sompi})=>({network:'mainnet',transaction:{payload:'',outputs:[
      {amount:String(sompi),scriptPublicKey:{version:0,scriptPublicKey:'20'+row.xonly+'ac'}},
    ]}}));
    const interrupted=new Error('Response interrupted');
    api.relay.mockImplementationOnce(async()=>{
      expect((await stored()).coins.at(-1)).toEqual({txid:payment,index:0,amount:'20000000',daa:'0'});
      throw interrupted;
    });
    await expect(handlers['chat.topup'](message)).rejects.toThrow(/check|interrupted/i);
    const fresh=chatHandlers(ctx);
    await expect(fresh['chat.topup'](message)).rejects.toThrow(/still being checked/);
    expect(api.relay).toHaveBeenCalledOnce();
    ctx.utxos.mockResolvedValue([coin(),{...coin(),txid:payment}]);
    expect(await fresh['chat.key'](message)).toMatchObject({pending:false,balance_sompi:'40000000'});
  });
  it('sends nothing if the key store cannot persist the intended change',async()=>{
    const {ctx,api,row,handlers}=await setup();
    ctx.confirm.mockResolvedValue(true);
    ctx.fund=vi.fn(async({sompi})=>({network:'mainnet',transaction:{payload:'',outputs:[{amount:String(sompi),scriptPublicKey:{version:0,scriptPublicKey:'20'+row.xonly+'ac'}}]}}));
    ctx.store.put=vi.fn(async()=>{throw Error('Storage unavailable');});
    await expect(handlers['chat.topup'](message)).rejects.toThrow(/storage/i);
    expect(api.relay).not.toHaveBeenCalled();
  });
});

describe('Interrupted initial setup',()=>{
  async function initial(){
    const state=await setup([]);
    const {ctx}=state;
    ctx.store=chatMemoryStore();
    ctx.confirm.mockResolvedValue(true);
    ctx.fund=vi.fn(async({chatXonly,sompi,payloadHex})=>({
      network:'mainnet',transaction:{payload:payloadHex,outputs:[
        {amount:String(sompi),scriptPublicKey:{version:0,scriptPublicKey:'20'+chatXonly+'ac'}},
      ]},
    }));
    return {...state,handlers:chatHandlers(ctx),stored:()=>getKey(ctx.store,project,'Room','A')};
  }
  it('keeps accepted funds recoverable without a second charge when the chat index is unavailable',async()=>{
    const {ctx,api,handlers,stored}=await initial();
    ctx.indexWarning=vi.fn();
    api.send.mockResolvedValueOnce({txid:payment,indexed:false,seq:null});
    expect(await handlers['chat.setup'](message)).toMatchObject({txid:payment,indexed:false,ready:false});
    expect((await stored()).unindexedBind).toBe(payment);
    ctx.utxos.mockResolvedValue([{...coin(),txid:payment}]);
    expect(await handlers['chat.setup'](message)).toMatchObject({linked:true,ready:false,messages_left:0});
    await expect(handlers['chat.topup'](message)).rejects.toThrow(/not indexed/);
    await expect(handlers['chat.send'](message)).rejects.toThrow(/not indexed/);
    expect(ctx.fund).toHaveBeenCalledOnce();
    expect(ctx.indexWarning).toHaveBeenCalledWith(payment);
    expect(api.send).toHaveBeenCalledOnce();
    await handlers['chat.sweep'](message);
    expect(api.relay).toHaveBeenCalledOnce();
  });
  it.each(['lost reply','local write'])('keeps setup unusable until the exact binding is indexed after %s',async failure=>{
    const {ctx,api,handlers,stored}=await initial();
    const put=ctx.store.put;
    api.send.mockImplementationOnce(async()=>{
      if(failure==='lost reply')throw Error('Disconnected');
      ctx.store.put=vi.fn(async()=>{throw Error('Storage unavailable');});
      return {txid:payment,seq:3};
    });
    await expect(handlers['chat.setup'](message)).rejects.toThrow();
    ctx.store.put=put;
    const fresh=chatHandlers(ctx);
    const bound=await stored();
    expect(bound.unindexedBind).toBe(payment);
    ctx.utxos.mockResolvedValue([{...coin(),txid:payment}]);
    api.list=vi.fn(async()=>({binds:[{txid:payment,payload_hex:'abce'}]}));
    await expect(fresh['chat.key'](message)).resolves.toMatchObject({ready:false,messages_left:0});
    await expect(fresh['chat.topup'](message)).rejects.toThrow(/not indexed/);
    await expect(fresh['chat.send'](message)).rejects.toThrow(/not indexed/);
    api.list.mockResolvedValue({binds:[{txid:payment,payload_hex:bound.bindPayload}]});
    await expect(fresh['chat.key'](message)).resolves.toMatchObject({ready:true});
    expect((await stored()).unindexedBind).toBeUndefined();
    expect(api.send).toHaveBeenCalledOnce();
  });
  it.each(['interruption','wrong receipt'])('keeps the approved key and blocks replay after %s',async reason=>{
    const {ctx,api,handlers,stored}=await initial();
    api.send.mockImplementationOnce(async()=>{
      expect(await stored()).toMatchObject({player:ctx.me().xonly,bindPayload:'abcd',
        coins:[{txid:payment,index:0,amount:'20000000',daa:'0'}]});
      if(reason==='interruption')throw Error('No response');
      return {txid:'ff'.repeat(32)};
    });
    await expect(handlers['chat.setup'](message)).rejects.toThrow(/check/i);
    const fresh=chatHandlers(ctx);
    await expect(fresh['chat.setup'](message)).rejects.toThrow(/still being checked/);
    expect(api.send).toHaveBeenCalledOnce();
    expect(ctx.fund).toHaveBeenCalledOnce();
    expect(ctx.confirm).toHaveBeenCalledWith('setup',expect.objectContaining({fund_sompi:'20000000'}));
    ctx.utxos.mockResolvedValue([{...coin(),txid:payment}]);
    expect(await fresh['chat.setup'](message)).toMatchObject({pending:false,linked:true,balance_sompi:'20000000'});
    expect(api.send).toHaveBeenCalledOnce();
  });
  it.each(['payload','change','network','version'])('refuses a changed %s in the returned plan',async field=>{
    const {ctx,api,handlers}=await initial();
    const fund=ctx.fund;
    ctx.fund=async params=>{
      const body=await fund(params);
      if(field==='network')body.network='other';
      if(field==='payload')body.transaction.payload='ab00';
      if(field==='version')body.transaction.outputs[0].scriptPublicKey.version=1;
      if(field==='change')body.transaction.outputs.push({amount:'50000000',scriptPublicKey:{version:0,scriptPublicKey:'20'+'ef'.repeat(32)+'ac'}});
      return body;
    };
    await expect(handlers['chat.setup'](message)).rejects.toThrow(/plan/i);
    expect(api.send).not.toHaveBeenCalled();
  });
  it('restores an unlinked key only after a definite cancellation before dispatch',async()=>{
    const {api,handlers,stored}=await initial();
    api.send.mockRejectedValueOnce(Object.assign(Error('Cancelled'),{beforeDispatch:true}));
    await expect(handlers['chat.setup'](message)).rejects.toThrow('Cancelled');
    const before=await stored();
    expect(before).toMatchObject({player:'',coins:[]});
    const result=await handlers['chat.setup'](message);
    expect(result).toMatchObject({chat_key:before.xonly,linked:true,pending:true,ready:false,messages_left:0});
  });
});

describe('Durable spending and exact capacity',()=>{
  it('reconciles capacity with the same typical payload and reserve quoted to a player',async()=>{
    const {handlers}=await setup();
    const cost=await handlers['chat.cost']();
    const expected=(BigInt(cost.fund_default_sompi)-BigInt(cost.min_balance_sompi))/BigInt(cost.per_message_sompi);
    expect(BigInt(cost.messages_per_default_fund)).toBe(expected);
    expect(BigInt((await handlers['chat.key'](message)).messages_left)).toBe(expected);
  });
  it('tracks a spend of a newly confirmed top-up even if the successor reply is lost',async()=>{
    const {ctx,api,row,handlers,stored}=await setup();
    await saveKey(ctx.store,{...row,coins:[{...coin(),daa:'0'}]});
    ctx.confirm.mockResolvedValue(true);
    api.send.mockRejectedValueOnce(Error('Connection lost'));
    await expect(handlers['chat.send'](message)).rejects.toThrow();
    const fresh=chatHandlers(ctx);
    expect((await stored()).coins).toEqual([{txid:payment,index:0,amount:'19784000',daa:'0'}]);
    ctx.utxos.mockResolvedValue([]);
    await expect(fresh['chat.forget'](message)).rejects.toThrow();
    ctx.utxos.mockResolvedValue([{...coin(0,'19784000'),txid:payment}]);
    expect(await fresh['chat.key'](message)).toMatchObject({pending:false,balance_sompi:'19784000'});
    expect(api.send).toHaveBeenCalledOnce();
  });
  it('does not dispatch on local failure and checks expiry again after a queue delay',async()=>{
    const {ctx,api,handlers}=await setup();
    ctx.confirm.mockResolvedValue(true);
    const previous=ctx.store.put;
    ctx.store.put=vi.fn(async()=>{throw Error('Local storage full');});
    await expect(handlers['chat.send'](message)).rejects.toThrow(/storage/);
    expect(api.send).not.toHaveBeenCalled();
    ctx.store.put=previous;
    api.send.mockImplementationOnce(async(_,opts)=>{
      ctx.now.mockReturnValue(1120001);
      opts.beforeDispatch();
      return {txid:payment};
    });
    await expect(handlers['chat.send'](message)).rejects.toThrow(/expired/i);
  });
  it.each([1,8])('sends one source per input and reconciles an interrupted %i-input wallet return',async count=>{
    const inputs=Array.from({length:count},(_,i)=>coin(i));
    const {ctx,api,row,handlers,stored}=await setup(inputs);
    ctx.confirm.mockResolvedValue(true);
    api.relay.mockRejectedValueOnce(Error('No response'));
    await expect(handlers['chat.sweep'](message)).rejects.toThrow();
    const body=JSON.parse(JSON.stringify(api.relay.mock.calls[0][0]));
    expect(body.source_addresses).toEqual(inputs.map(()=>ctx.addressOf(row.xonly)));
    expect((await stored()).returning.txid).toBe(payment);
    const fresh=chatHandlers(ctx);
    ctx.utxos.mockResolvedValue([]);
    await expect(fresh['chat.forget'](message)).rejects.toThrow(/check/i);
    ctx.utxos.mockImplementation(async x=>x===row.player?[{...coin(0,body.transaction.outputs[0].amount),txid:payment}]:[]);
    await expect(fresh['chat.forget'](message)).resolves.toBeTruthy();
    expect(api.relay).toHaveBeenCalledOnce();
  });
});

describe('Independent chat returns',()=>{
  it('escapes direction and line controls in stored labels before a review',()=>{
    expect(chatLabel('left\u202e1|2\nX\u2028Y')).toBe('left\\u202e1|2\\u000aX\\u2028Y');
  });
  async function partial(){
    const coins=Array.from({length:9},(_,i)=>coin(i));
    const state=await setup(coins);
    const {ctx,api,handlers,stored}=state;
    ctx.confirm.mockResolvedValue(true);
    api.relay.mockRejectedValueOnce(Error('No response'));
    await expect(handlers['chat.sweep'](message)).rejects.toThrow(/uncertain/);
    const {returning}=await stored();
    const rest=coins.filter(c=>!returning.inputs.some(i=>i.index===c.index));
    ctx.utxos.mockImplementation(async x=>x===state.row.player?[]:rest);
    return {...state,rest,returning,request:{room:'Room',seat:'A',xonly:state.row.xonly,txid:payment}};
  }
  it('remembers a confirmed partial return even after the wallet spends its receipt',async()=>{
    const {ctx,row,handlers,stored,rest,returning}=await partial();
    ctx.utxos.mockImplementation(async x=>x===row.player?[{...coin(0,returning.amount),txid:payment}]:rest);
    expect(await handlers['chat.key'](message)).toMatchObject({balance_sompi:'20000000'});
    expect((await stored()).returning).toBeUndefined();
    ctx.utxos.mockImplementation(async x=>x===row.player?[]:rest);
    expect(await chatHandlers(ctx)['chat.key'](message)).toMatchObject({balance_sompi:'20000000'});
  });
  it('checks a historical wallet return only on request, including every input and the exact wallet output',async()=>{
    const {ctx,row,handlers,stored,returning,request,api}=await partial();
    const account=encodeKaspaAddress(hexToBytes(row.player));
    ctx.me=()=>({address:account,xonly:row.player});
    const journal=ctx.journal=createPendingChain();
    const local={inputs:returning.inputs.map(i=>({previousOutpoint:{transactionId:i.txid,index:i.index}}))};
    await expect(journal.submit(payment,local,async()=>{throw Error('Lost');},account)).rejects.toMatchObject({outcomeUnknown:true});
    const output={index:0,script_public_key:'20'+row.player+'ac',amount:Number(returning.amount)};
    const tx={transaction_id:payment,is_accepted:true,outputs:[output],
      inputs:returning.inputs.map(i=>({previous_outpoint_hash:i.txid,previous_outpoint_index:i.index}))};
    const read=vi.fn();
    await expect(handlers['chat.key'](message)).rejects.toThrow(/still being checked/);
    expect(read).not.toHaveBeenCalled();
    for(const bad of [{is_accepted:false},{reorged:true},{inputs:tx.inputs.slice(1)},{transaction_id:row.player},
      {outputs:[{...output,index:1}]},{outputs:[{...output,amount:output.amount+1}]},
      {outputs:[{...output,script_public_key:'20'+row.xonly+'ac'}]},{outputs:[output,output]}]){
      read.mockResolvedValueOnce({...tx,...bad});
      await expect(checkStoredReturn(ctx,request,read)).rejects.toThrow(/confirm/i);
      expect((await stored()).returning).toEqual(returning);
      expect(journal.unresolved(account)).toHaveLength(1);
    }
    read.mockResolvedValueOnce(tx);
    await checkStoredReturn(ctx,request,read);
    expect(journal.unresolved(account)).toHaveLength(0);
    expect((await stored()).returning).toBeUndefined();
    expect(await handlers['chat.key'](message)).toMatchObject({balance_sompi:'20000000'});
    expect(api.relay).toHaveBeenCalledOnce();
  });
  it('keeps Details read-only and remembers a confirmed return during this visit',async()=>{
    const {ctx,row,stored,rest,returning,request}=await partial();
    const previous=await stored();
    ctx.utxos.mockImplementation(async x=>x===row.player?[{...coin(0,returning.amount),txid:payment}]:rest);
    const summary=await chatKeySummaries(project,ctx.store,{utxos:ctx.utxos},row.player);
    expect(summary[0].balance).toBe(20000000n);
    expect(await stored()).toEqual(previous);
    ctx.utxos.mockImplementation(async x=>x===row.player?[]:rest);
    ctx.confirm.mockResolvedValue(false);
    await expect(returnStoredChat(ctx,request)).rejects.toThrow(/declined/i);
  });
  it('blocks an unresolved parent before review and resumes after a matching account receipt',async()=>{
    const state=await setup([{...coin(),txid:payment}]);
    const {ctx,handlers,api}=state;
    const journal=ctx.journal=createPendingChain();
    const parent='45'.repeat(32);
    const tx={inputs:[{previousOutpoint:{transactionId:parent,index:2}}]};
    await expect(journal.submit(payment,tx,async()=>{throw Error('Reply lost');})).rejects.toMatchObject({outcomeUnknown:true});
    await expect(handlers['chat.key'](message)).resolves.toMatchObject({ready:false,messages_left:0});
    await expect(handlers['chat.sweep'](message)).rejects.toThrow(/receipts/i);
    await expect(handlers['chat.send'](message)).rejects.toThrow(/receipts/i);
    expect(ctx.confirm).not.toHaveBeenCalled();
    expect(api.relay).not.toHaveBeenCalled();
    await journal.reconcile(payment,{transaction_id:payment,is_accepted:true,
      inputs:[{previous_outpoint_hash:parent,previous_outpoint_index:2}]});
    await expect(handlers['chat.key'](message)).resolves.toMatchObject({ready:true});
    await expect(handlers['chat.sweep'](message)).rejects.toThrow(/declined/i);
  });
  it.each(['binding','receipt'])('bounds the %s lookup and releases the host review lock',async kind=>{
    const {ctx,api,handlers,request,stored}=await partial();
    const pending=await stored();
    const stuck=vi.fn(()=>new Promise(()=>{}));
    if(kind==='binding'){
      await saveKey(ctx.store,{...pending,returning:undefined,unindexedBind:payment,bindPayload:'00'});
      api.list=stuck;
    }
    const before=await stored();
    vi.useFakeTimers();
    try {
      const reading=kind==='binding'?handlers['chat.key'](message):checkStoredReturn(ctx,request,stuck);
      const settled=reading.then(()=>true,()=>false);
      await vi.advanceTimersByTimeAsync(9000);
      expect(stuck).toHaveBeenCalledOnce();
      expect(stuck.mock.calls[0].at(-1)?.aborted).toBe(true);
      expect(await settled).toBe(kind==='binding');
      expect(await stored()).toEqual(before);
      ctx.confirm.mockResolvedValue(false);
      await expect(returnStoredChat(ctx,request)).rejects.toThrow(kind==='binding'?/declined/i:/still being checked/);
    } finally { vi.useRealTimers(); }
  });
  it('restores a legacy room only for the exact saved key through the host',async()=>{
    const {ctx,row,handlers,api}=await setup();
    const old={...row,room:'league|A'};
    await saveKey(ctx.store,old);
    const request={room:old.room,seat:old.seat,xonly:old.xonly};
    expect(()=>handlers['chat.sweep'](request)).toThrow(/valid/);
    await expect(returnStoredChat(ctx,{...request,room:'league',seat:'A|A'})).rejects.toThrow(/changed/);
    await expect(returnStoredChat(ctx,{...request,xonly:row.player})).rejects.toThrow(/changed/);
    expect(ctx.confirm).not.toHaveBeenCalled();
    await expect(returnStoredChat(ctx,request)).rejects.toThrow(/declined/i);
    expect(ctx.confirm).toHaveBeenCalledWith('sweep',expect.objectContaining({room:'league|A',seat:'A'}));
    expect(api.relay).not.toHaveBeenCalled();
  });
});
