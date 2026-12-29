import {describe,expect,it} from 'vitest';
import {draftViewer,draftList,setDraftVisibility} from './draftVisibility.js';
const account='kaspa:qpesnkr4hedyj4qedmkpjf8k9pamfywfa249a7ehz05ekhhvw8vfjazlu3q6m';
const other='kaspa:qp8junh7a32a374wkh7yrac9jl7x3sf4hl5pw3xvlvkpymutt3dus6zzy0xzf';
const design={id:'local-'+'f'.repeat(32),name:'New design'};
const workspace={id:'e'.repeat(64),contract:'Sample draft',source:'sensitive source'};
function fixture(){
  const data=new Map();
  return {data,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
}
describe('P4a per-draft listing preference',()=>{
  it('only treats a checked mainnet wallet as the current viewer',()=>{
    const active={address:account,appNetwork:'mainnet',network:'mainnet'};
    expect(draftViewer(active)).toBe(account);
    expect(draftViewer({...active,address:account.toUpperCase()})).toBe(account);
    for(const patch of [{address:''},{address:'bad'},{networkMismatch:true},{appNetwork:'testnet'},{network:'testnet'}])
      expect(draftViewer({...active,...patch})).toBeNull();
  });
  it.each([['design',design],['workspace',workspace]])('retains existing %s data and never saves an address, name, draft ID or source',(kind,item)=>{
    const storage=fixture();
    const before=JSON.stringify(item);
    const list=owner=>draftList(kind,[item],owner,storage);
    expect(list(null)[0].limited).toBe(false);
    setDraftVisibility(kind,item.id,account,true,storage);
    expect(list(account)[0].limited).toBe(true);
    expect(list(null)).toEqual([]);
    expect(list(other)).toEqual([]);
    for(const field of [account,item.id,item.name,item.contract,item.source].filter(Boolean))
      expect(JSON.stringify([...storage.data])).not.toContain(field);
    expect(()=>setDraftVisibility(kind,item.id,other,false,storage)).toThrow();
    expect(()=>setDraftVisibility(kind,item.id,null,true,storage)).toThrow();
    setDraftVisibility(kind,item.id,account,false,storage);
    expect(storage.data.size).toBe(0);
    expect(list(other)[0].limited).toBe(false);
    expect(JSON.stringify(item)).toBe(before);
  });
  it('does not expose malformed preferences, accept a failed write or silently list private drafts on storage failure',()=>{
    const storage=fixture();
    const list=()=>draftList('workspace',[workspace],account,storage);
    expect(()=>setDraftVisibility('workspace',workspace.id,account,true,{...storage,setItem(){}})).toThrow();
    setDraftVisibility('workspace',workspace.id,account,true,storage);
    storage.setItem([...storage.data.keys()][0],'');
    expect(list()).toEqual([]);
    storage.getItem=()=>{throw Error('blocked');};
    expect(list()).toBeNull();
  });
});
