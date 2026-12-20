import { expect,it } from 'vitest';
import { ADDRESS_VERSION, encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { sampleOutputs,snapshotStatus } from './discoveryObservation.js';

const project='2a'.repeat(32),txid='2b'.repeat(32);
const address=encodeKaspaAddress(new Uint8Array(32).fill(5),{version:ADDRESS_VERSION.SCRIPT_HASH});
const observation={txid,index:0,value_sompi:'9007199254740993',script_public_key_hex:'aa20'+'05'.repeat(32)+'87',block_daa_score:null};
const coin={project_id:project,address,txid,index:0,value:observation.value_sompi,unspent:true,observation};
const body={ok:true,project,instances:[coin]};
const received=1780000000000;
const item={project:{id:project},snapshot:snapshotStatus(project,body,false,received),instances:[coin]};
const sample=(...instances)=>sampleOutputs({...item,instances});

it('binds an exact observed amount to one output even with no child total or block score',()=>{
  expect(sample(coin)).toEqual([{ref:txid+':0',amount:9007199254740993n}]);
  expect(sample({...coin,unspent:false})).toBeNull();
  expect(sampleOutputs({...item,coinsUnread:true})).toBeNull();
  expect(sampleOutputs({...item,snapshot:{received}})).toBeNull();
  expect(sampleOutputs({...item,instances:[coin],child_coins:7})).toEqual(sample(coin));
});
it('withholds observations from partial, mismatched and cached reads',()=>{
  for(const partial of [{ok:false},{project:txid},{node_read:false},{failed_reads:1},{truncated:true},{instances:null},
    {instances:[{...coin,unspent:null}]},{instances:[{...coin,unspent_from:'last_good'}]}]){
    const snapshot=snapshotStatus(project,{...body,...partial},false,received);
    expect(snapshot.problem).toMatch(/Incomplete/);
    expect(sampleOutputs({...item,snapshot})).toBeNull();
  }
  expect(snapshotStatus(project,body,true,received).problem).toMatch(/Cached/);
});
it('fails closed on malformed or mismatched outpoints, values, P2SH locks and mixed legacy replies',()=>{
  for(const fields of [{txid:project},{index:1},{index:'0'},{value_sompi:'0001'},{value_sompi:1},
    {value_sompi:'9007199254740992'},{value_sompi:'-1'},{value_sompi:'1e2'},{value_sompi:'18446744073709551616'},
    {script_public_key_hex:'aa20'+'00'.repeat(32)+'87'}]){
    expect(sample({...coin,observation:{...observation,...fields}})).toBeNull();
  }
  expect(sample({...coin,address:address.replace('kaspa:', 'kaspatest:')})).toBeNull();
  for(const fields of [{project_id:txid},{value:9007199254740992},{value:'1'},{address:'bad'},{unspent_from:'last_good'}]){
    expect(sample({...coin,...fields})).toBeNull();
  }
  expect(sample(coin,coin)).toBeNull();
  expect(sample(coin,{...coin,index:1,observation:null})).toBeNull();
});
it('shows up to three examples but checks the rest of the response too',()=>{
  const coins=Array.from({length:5},(_,index)=>({...coin,index,observation:{...observation,index}}));
  expect(sample(...coins)).toHaveLength(3);
  coins[4].unspent_from='last_good';
  expect(sample(...coins)).toBeNull();
});
