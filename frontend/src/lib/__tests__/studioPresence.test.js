import { afterEach, describe, it, expect, vi } from 'vitest';
import { rememberEdit, visibleDesign } from '../studioPresence.js';
import { tabEditQueue, releaseTabEdits } from '../../pages/studio-ide/tabEdits.js';
import { setDraftVisibility } from '../draftVisibility.js';
import { encodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { forgetSession } from '../../pages/studio-ide/ideApi.js';
import { hasCreatorProject } from '../../pages/studio-ide/library.js';

const address=encodeKaspaAddress(new Uint8Array(32).fill(42));
const localId='local-'+'b3'.repeat(16);
const account={address,network:'mainnet',appNetwork:'mainnet'};
const memory=()=>{
  const values=new Map();
  return {getItem:key=>values.get(key)??null,setItem:(key,v)=>values.set(key,v),removeItem:key=>values.delete(key)};
};

afterEach(()=>vi.unstubAllGlobals());

describe('Studio shortcut changes',()=>{
  it('does not open a database for a first visit',async()=>{
    const storage={databases:async()=>[],open:vi.fn()};
    expect(await visibleDesign({},storage)).toBe(false);
    expect(storage.open).not.toHaveBeenCalled();
  });
  it('retains recoverable edits if another tab removes the last saved copy',async()=>{
    const store=memory();
    vi.stubGlobal('localStorage',store);
    const broken={databases:async()=>{throw Error('Storage unavailable');}};
    const design={name:'Local'};
    const queue=tabEditQueue({id:localId,revision:1,design:{name:'Prior'}},()=>{},async()=>{throw Error('quota');});
    try{
      queue.change(design);
      await queue.settled();
      expect(await visibleDesign({},broken)).toBe(true);
      setDraftVisibility('design',localId,address,true,store);
      expect(await visibleDesign({},broken)).toBe(false);
      expect(await visibleDesign(account,broken)).toBe(true);
      expect(await visibleDesign({...account,networkMismatch:true},broken)).toBe(false);
    }finally{releaseTabEdits(localId,design);}
    expect(await visibleDesign(account,broken)).toBe(false);
  });
  it('does not trust an arbitrary local ID',async()=>{
    vi.stubGlobal('localStorage',memory());
    rememberEdit('bad-id',true);
    expect(await visibleDesign({},null)).toBe(false);
    rememberEdit('bad-id',false);
  });
  it('restricts remote member records to a current, nonempty workspace',()=>{
    for (const override of [{rev:0},{files:0},{rev:false},{files:'1'},{owner:''}]){
      const summary={cid:'ae'.repeat(32),owner:address,files:1,rev:1,...override};
      expect(hasCreatorProject(address,'mainnet',[],{saved:[summary],published:[]})).toBe(false);
    }
  });
  it('notifies the active tab when a hosted session is cleared without including private data',()=>{
    const storage=memory(),dispatchEvent=vi.fn();
    vi.stubGlobal('localStorage',storage);
    vi.stubGlobal('window',{dispatchEvent});
    forgetSession(address);
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    expect(dispatchEvent.mock.calls[0][0].type).toBe('covex:studio-session-changed');
    expect(dispatchEvent.mock.calls[0][0].detail).toBeUndefined();
  });
});
