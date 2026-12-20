import {it,expect} from 'vitest';
import {createDataHub} from '../siteData.js';

const row={txid:'13'.repeat(32),covenant_id:'67'.repeat(32),index:3,unspent:true,contract:'Vault',value:'9007199254740993',state_hex:'11ff'};
it('binds exact fields without selecting one of several outputs or decoding unknown state',async()=>{
  for (const coins of [[],[row,{...row,index:4}],[{...row,unspent:false}],[{...row,txid:'?'}]]){
    const hub=createDataHub({readCoins:async()=>coins});
    expect(await hub.get('chain.output')).toBeNull();
  }
  const hub=createDataHub({readCoins:async()=>[row]});
  expect(await hub.get('chain.output')).toEqual({transaction:row.txid,covenant:row.covenant_id,index:3,contract:'Vault',state:'11ff',sompi:row.value,kas:'90071992.54740993'});
});
it('marks a watched binding stale on replacement and only displays a reconciled successor',async()=>{
  const messages=[];
  let current=row;
  const hub=createDataHub({revalidate:true,readCoins:async()=>[current],emit:(k,v)=>messages.push([k,v]),setTimer:()=>1,clearTimer:()=>{}});
  await hub.watch('chain.output');
  hub.onCoin({...row,unspent:false});
  expect(messages.at(-1)[1].stale).toBe(true);
  expect(await hub.get('chain.activity')).toMatchObject({lastKind:'spent',lastTransaction:row.txid});
  current={...row,txid:'ed'.repeat(32),state_hex:'changed'};
  expect(await hub.get('chain.output')).toMatchObject({transaction:current.txid,state:null});
  expect(row.state_hex).toBe('11ff');
  hub.unwatch('chain.output');
});
