import {describe,it,expect,vi} from 'vitest';
import {chatMemoryStore,saveKey} from '../chat/keys.js';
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
