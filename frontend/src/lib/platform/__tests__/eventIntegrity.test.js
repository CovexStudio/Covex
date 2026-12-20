import { describe, expect, it, vi } from 'vitest';
import { walletCoins, p2pkScript } from '../../gamePlay.js';
import { cleanPlan, chooseFunding } from '../txSign.js';
import { readTx } from '../api.js';
import { createDataHub } from '../siteData.js';
import { expectedLock } from '../eventDetails.js';
import { rootLockMatch } from '../eventCoins.js';

const key = 'aa'.repeat(32);
const txid = 'bb'.repeat(32);
const row = {outpoint:{transactionId:txid,index:1},entry:{amount:'1000000',scriptPublicKey:p2pkScript(key),blockDaaScore:'8'}};
const input = {previous_outpoint:{transaction_id:txid,index:0},compute_budget:1,redeem_hex:'51',signature_script_hex:'0151',value_sompi:'1000000'};
const output = {script_public_key_hex:p2pkScript(key),value_sompi:'1000000'};

describe('event transaction integrity', () => {
  it.each([undefined,null,false,true,'','1e1','0x02',[[]],[[1]]])('does not coerce an index of %j', index => {
    expect(() => walletCoins([{...row,outpoint:{transactionId:txid,index}}],key)).toThrow(/index/);
    const bad = {...input,previous_outpoint:{transaction_id:txid,index}};
    expect(() => cleanPlan({inputs:[bad],outputs:[output]},key)).toThrow(/index/);
  });
  it('rejects disagreeing duplicate funding observations', () => {
    for(const entry of [{amount:'2'},{blockDaaScore:13},{covenantId:key},{isCoinbase:true},{scriptPublicKey:'51'}]) {
      const bad = {...row,entry:{...row.entry,...entry}};
      expect(() => walletCoins([bad,row],key)).toThrow(/conflict/i);
      expect(() => walletCoins([row,bad],key)).toThrow(/conflict/i);
    }
    const plan = cleanPlan({inputs:[input],outputs:[output]},key);
    expect(() => chooseFunding(plan,[{txid,index:'00',amount:50000000n}])).toThrow();
  });
  it('rejects coerced signing and output fields', () => {
    for(const patch of [{compute_budget:false},{value_sompi:[100]},{sequence:[1]},{daa_score:'1.5'}]) {
      expect(() => cleanPlan({inputs:[{...input,...patch}],outputs:[output]},key)).toThrow();
    }
    const make = covenant => cleanPlan({inputs:[input],outputs:[{...output,covenant}]},key);
    expect(() => make({genesis:true,authorizing_input:false})).toThrow();
    expect(() => make({covenant_id:key,authorizing_input:''})).toThrow();
  });
  it('refuses incomplete index data before exposing positional lists',async()=>{
    for (const outputs of [[{index:2,amount:7}], [{index:0,amount:7},{index:0,amount:8}], [{index:0,amount:9007199254740992}]]) {
      await expect(readTx(txid,{fetchImpl:async()=>({ok:true,json:async()=>({transaction_id:txid,inputs:[],outputs})})})).rejects.toThrow();
    }
  });
  it('never falls back to the original lock for an invalid starting state',()=>{
    const project={compiled:{One:{script_hex:'5152',state_len:1,code_prefix_hex:'51',code_suffix_hex:''}}};
    expect(expectedLock(project,{contract:'One',state_hex:'abab'})).toBe('');
    const tx={transaction_id:txid,is_accepted:true,outputs:[{index:0,script_public_key:'ab',covenant_id:key}]};
    expect(rootLockMatch(tx,{txid,index:0,covenant_id:txid},'ab')).toBe(false);
  });
  it('refreshes expired balance observations, deduplicates reads and invalidates on failure', async()=>{
    const readCoins = vi.fn(async()=>[{unspent:true,index:0,txid,value:'10'}]);
    const emit = vi.fn();
    let time = 0;
    const hub = createDataHub({now:()=>time, readCoins, emit});
    try {
      await Promise.all([hub.watch('chain.locked'),hub.get('chain.coins')]);
      expect(readCoins).toHaveBeenCalledTimes(1);
      time = 50000;
      readCoins.mockRejectedValueOnce(new Error('Unavailable'));
      await expect(hub.get('chain.locked')).rejects.toThrow('Unavailable');
      expect(emit).toHaveBeenLastCalledWith('chain.locked',expect.objectContaining({stale:true,ok:false}));
      readCoins.mockResolvedValueOnce([{unspent:true,index:0,txid,value:9007199254740992}]);
      await expect(hub.get('chain.locked')).rejects.toThrow();
    } finally { hub.stop(); }
  });
});

it('rejects stale registry state and incomplete child information in site reads', async () => {
  const {registryInstances} = await import('../eventCoins.js');
  const project = {id:key,record:{roots:[{covenant_id:txid}]}};
  const coin = {txid,index:0,covenant_id:txid,contract:'Demo',value:'10',unspent:true};
  const instances = [coin];
  const response = {project:key,instances,children:{complete:true,count:0,coins:[],sompi:'0',checked_at:Math.floor(Date.now()/1000)}};
  expect(registryInstances(response,project)).toEqual(instances);
  for (const patch of [{project:txid},{instances:[]},{instances:[{...coin,unspent_from:'last_good'}]},
    {truncated:true},{node_read:false},{children:null}]) expect(() => registryInstances({...response,...patch},project)).toThrow();
  expect(() => registryInstances({...response,node_read:false},project,'Demo')).toThrow();
});

it('does not forward a late response from retired polling to another event', async () => {
  const {startLive} = await import('../siteLive.js');
  const send = vi.fn();
  let resolveTip;
  const readTip = () => new Promise(resolve => { resolveTip = resolve; });
  const readCoins = vi.fn();
  const stop = startLive({url:'', send, readTip, readCoins});
  stop();
  resolveTip({daa:123});
  await Promise.resolve();
  expect(readCoins).not.toHaveBeenCalled();
  expect(send.mock.calls.map(([name])=>name)).toEqual(['live','live']);
});
