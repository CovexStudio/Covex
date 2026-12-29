import {describe,it,expect,vi} from 'vitest';
import {chatIdbStore,chatMemoryStore,saveKey,setMuted} from '../chat/keys.js';
import {chatHandlers} from '../chat/bridge.js';
import {readRoom} from '../chat/messages.js';

vi.mock('../chat/messages.js',()=>({
  readRoom:vi.fn(async(_,{mine})=>({roster:[],messages:[{seq:1,text:'public'},...[...mine.keys()].map((key,i)=>({seq:i+2,text:key}))]})),
}));

const projectId='ac'.repeat(32);
const one='11'.repeat(32), two='22'.repeat(32);
async function fixture(){
  const store=chatMemoryStore();
  for(const [seat,player] of [['A',one],['B',two]])
    await saveKey(store,{project:projectId,player,room:'match',seat,xonly:player,priv:'local-test-only'});
  const api={list:vi.fn(async()=>({items:[]}))};
  const deps={projectId,store,api,viewer:()=>one,me:vi.fn(()=>{throw Error('must not connect');})};
  const handlers=chatHandlers(deps);
  return {deps,api,handlers,read:()=>handlers['chat.read']({room:'match'})};
}

describe('Shared browser chat privacy',()=>{
  it('refuses an extra mute without evicting anyone, and still accepts repeats and removals', async () => {
    const {deps,handlers}=await fixture();
    const ids=Array.from({length:501},(_,n)=>'ff'.repeat(30)+n.toString(16).padStart(4,'0'));
    const slot=projectId+'|viewer|'+one+'|mute';
    const full=ids.slice(0,500);
    await deps.store.put(slot,full);
    const mute=(player,on=true)=>handlers['chat.mute']({player,on});
    await expect(mute(ids[500])).rejects.toThrow(/500/);
    expect(await deps.store.get(slot)).toEqual(full);
    await expect(mute(ids[0])).resolves.toEqual({muted:full});
    await expect(mute(ids[500],false)).resolves.toEqual({muted:full});
    await expect(mute(ids[0],false)).resolves.toEqual({muted:full.slice(1)});
    await expect(mute(ids[500])).resolves.toEqual({muted:ids.slice(1)});
    expect(await handlers['chat.muted']()).toEqual({muted:ids.slice(1)});
    expect(await deps.store.get(slot)).toEqual(ids.slice(1));
    deps.viewer=()=>two;
    expect(await handlers['chat.muted']()).toEqual({muted:[]});
  });
  it.each([['wrong shape',{}],['invalid ID',[one,'bad']],['missing ID',Array(1)],['blank',''],['flag',false],['stored null',null]])(
    'reports a damaged mute list (%s) and leaves it intact', async (_,row) => {
      const {deps,handlers}=await fixture();
      const slot=projectId+'|viewer|'+one+'|mute';
      await deps.store.put(slot,row);
      await expect(handlers['chat.mute']({player:two})).rejects.toThrow(/mute/i);
      await expect(handlers['chat.muted']()).rejects.toThrow(/mute/i);
      expect(await deps.store.get(slot)).toEqual(row);
    });
  it('keeps both changes when two mute requests overlap', async () => {
    const {handlers}=await fixture();
    await Promise.all([one,two].map(player=>handlers['chat.mute']({player})));
    expect(await handlers['chat.muted']()).toEqual({muted:[one,two]});
  });
  it('only acknowledges a browser mute after its read/write transaction commits', async () => {
    let row=[one];
    let interrupted=true;
    const close=vi.fn();
    const write=vi.fn();
    const transaction=vi.fn(()=>{
      let next;
      const request={result:row};
      const tx={objectStore:()=>({
        get:()=>request,
        put:(value,key)=>{write(value,key);next=value;},
      })};
      queueMicrotask(()=>{
        request.onsuccess?.();
        if(interrupted) return tx.onabort?.();
        if(next) row=next;
        tx.oncomplete();
      });
      return tx;
    });
    const store=chatIdbStore({open(){
      const request={result:{transaction,close}};
      queueMicrotask(()=>request.onsuccess());
      return request;
    }});
    await expect(setMuted(store,projectId,two,true)).rejects.toThrow(/interrupted/i);
    expect(row).toEqual([one]);
    interrupted=false;
    await expect(setMuted(store,projectId,two,true)).resolves.toEqual([one,two]);
    expect(row).toEqual([one,two]);
    expect(write).toHaveBeenLastCalledWith([one,two],projectId+'|mute');
    await expect(setMuted(store,projectId,two,true)).resolves.toEqual([one,two]);
    row=['bad'];
    await expect(setMuted(store,projectId,two,false)).rejects.toThrow(/mute/i);
    expect(write).toHaveBeenCalledTimes(2);
    expect(transaction.mock.calls).toEqual(Array(4).fill(['keys','readwrite']));
    expect(close).toHaveBeenCalledTimes(4);
  });
  it('reports read failures and a discarded mute write in a get/put adapter', async () => {
    const store={get:vi.fn(async()=>[one]),put:vi.fn(async()=>{})};
    store.get.mockRejectedValueOnce(Error('read interrupted'));
    await expect(setMuted(store,projectId,two,true)).rejects.toThrow(/interrupted/i);
    expect(store.put).not.toHaveBeenCalled();
    await expect(setMuted(store,projectId,two,true)).rejects.toThrow(/mute/i);
  });
  it('only reads direct messages belonging to the current account and keeps public chat available',async()=>{
    const {deps,read}=await fixture();
    for(const key of [one,two,'']){
      deps.viewer=()=>key;
      expect((await read()).messages.map(m=>m.text)).toEqual(key?['public',key]:['public']);
    }
    expect(deps.me).not.toHaveBeenCalled();
  });
  it('withdraws a delayed result on account or session change',async()=>{
    const {deps,read,api}=await fixture();
    api.list.mockImplementationOnce(async()=>{deps.viewer=()=>two;return {items:[]};});
    await expect(read()).rejects.toThrow(/changed/);
    const session=new AbortController();
    deps.signal=()=>session.signal;
    readRoom.mockImplementationOnce(async()=>{session.abort();return {messages:[],roster:[]};});
    await expect(read()).rejects.toThrow();
  });
});
