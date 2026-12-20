import {it,expect} from 'vitest';
import {projectLibrary, connectedOwner} from './library.js';
import {encodeKaspaAddress} from '../../lib/multiparty/kaspaAddress.js';
import {saveSourceDraft} from '../../lib/sourceProject.js';
import {rememberCompile} from '../../lib/studioAssociation.js';
import {localCovenants} from '../../lib/savedCovenants.js';

const owner=encodeKaspaAddress(new Uint8Array(32).fill(0x2a));
const other=encodeKaspaAddress(new Uint8Array(32).fill(0x2d));
const id='ab'.repeat(32);
const record={covenant_id:id,txid:'43'.repeat(32),index:0,sompi:'20000000',owner,contract:'SixRotate'};
it('requires the connected mainnet account, including wallet and app network',()=>{
  const ready={address:owner,network:'mainnet',appNetwork:'mainnet'};
  expect(connectedOwner(ready)).toBe(owner);
  for(const bad of [{address:''},{appNetwork:'testnet'},{networkMismatch:true},{network:'testnet'}])
    expect(connectedOwner({...ready,...bad})).toBe('');
});
it('never lists foreign, simulated, unfunded, uncertain or wrong-network projects',()=>{
  for(const change of [{owner:other},{owner:''},{draft:true},{simulated:true},{submission:'unresolved'},{network:'testnet'},{txid:''}])
    expect(projectLibrary(owner,[{...record,...change}],[],[])).toEqual([]);
  expect(projectLibrary('',[record],[{cid:id}],[])).toEqual([]);
  const host={localStorage:{getItem:()=>JSON.stringify([record])}};
  expect(localCovenants(host,other)).toHaveLength(0);
  expect(localCovenants(host,owner)).toHaveLength(1);
});
it('keeps exact original funding and merges only the matching published root',()=>{
  const published={id:'64'.repeat(32),owner_address:owner,record:{name:'Custom treasury',roots:[{covenant_id:id}]}};
  expect(projectLibrary(owner,[record],[{cid:id}],[published])).toMatchObject([{id,kind:'Published',name:'Custom treasury',amount:'0.2 KAS',event:published.id}]);
  expect(projectLibrary(other,[],[],[published])).toEqual([]);
  expect(projectLibrary(owner,[],[],[published])[0].amount).toBeUndefined();
  expect(projectLibrary(owner,[{...record,submission:'accepted'}],[],[])[0].kind).toBe('Pending confirmation');
  expect(projectLibrary(owner,[{...record,unspent:false}],[],[])[0].kind).toBe('Spent');
});
it('only associates a matching current source with its compiler account in this tab',()=>{
  const store=new Map();
  const prior=globalThis.sessionStorage;
  globalThis.sessionStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)};
  try{
    const file='c'.repeat(32);
    const save=script=>saveSourceDraft('mainnet',file,{active:'script',name:'Lab',buffers:{script}});
    const observe=who=>projectLibrary(who,[],[],[]);
    save('51');
    expect(observe(owner)).toEqual([]);
    rememberCompile(owner,'mainnet',file,{success:true,script_hex:'51'},'script','51');
    expect(observe(owner)).toMatchObject([{kind:'Awaiting funding',to:'/build?file='+file}]);
    expect(observe(other)).toEqual([]);
    expect(projectLibrary(owner,[{...record,project_id:file,source:'51'}],[],[])).toHaveLength(1);
    save('52');
    expect(observe(owner)).toEqual([]);
  } finally {if(prior)globalThis.sessionStorage=prior;else delete globalThis.sessionStorage;}
});
