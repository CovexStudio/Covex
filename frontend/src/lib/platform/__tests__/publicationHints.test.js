import { expect,it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { addressOfXonly } from '../../claim/claimModel.js';
import { newEventId, ownerHistory, publicationHints } from '../publicationHints.js';

const key='01'.repeat(32),address=addressOfXonly(key);
const first={txid:'43'.repeat(32),index:12},other={...first,index:13};
const id=createHash('sha256').update('covex-project:'+key+':'+first.txid+':12').digest('hex');
const row={id,owner_address:address,owner_xonly:key,record:{name:'Open chess',roots:[other]}};
const hints=overrides=>publicationHints({address,rows:[row],roots:[first],name:'Match',projectId:'',...overrides});
it('prevents a second creation at the deterministic ID even after the existing event changed its roots',()=>{
  expect(newEventId(key,first)).toBe(id);
  expect(hints({}).conflict).toMatch(/already exists/);
  expect(hints({}).matches).toEqual([{id,reasons:['same event ID']}]);
  expect(hints({roots:[other,first]}).conflict).toBe('');
  for(const index of [null,'12',-1,0.5,65536])expect(newEventId(key,{...first,index})).toBe('');
  expect(newEventId(key,{...first,index:0})).toMatch(/^[a-f0-9]{64}$/);
});
it('permits a legitimate update while rejecting a different publisher on the same event',()=>{
  const update={projectId:id,loadedOwner:key,name:'Open chess'};
  expect(hints(update)).toEqual({conflict:'',matches:[],total:0});
  expect(hints({...update,rows:[],loadedOwner:'02'.repeat(32)}).conflict).toMatch(/creator key/);
  expect(hints({...update,rows:[],address:addressOfXonly('02'.repeat(32))}).conflict).toMatch(/creator key/);
});
it('keeps normalized title and shared-coin overlaps advisory and never leaks prior-account history',()=>{
  expect(hints({name:'  OPEN   Chess ',roots:[other]})).toEqual({
    conflict:'',total:1,matches:[{id,reasons:['shared coin','similar name']}],
  });
  const foreign={...row,owner_address:addressOfXonly('02'.repeat(32)),owner_xonly:'02'.repeat(32)};
  expect(ownerHistory([null,row,row,foreign,{...row,owner_xonly:foreign.owner_xonly}],address)).toEqual([row]);
  expect(hints({address:foreign.owner_address})).toEqual({conflict:'',matches:[],total:0});
  expect(hints({rows:null})).toEqual({conflict:'',matches:[],total:0});
});
it('shows the exact conflict ahead of advisory overlaps in a bounded preview',()=>{
  const rows=Array.from({length:6},(_,n)=>({...row,id:n.toString(16).padStart(64,'0')}));
  const result=hints({rows:[...rows,row],name:'Open chess'});
  expect(result.total).toBe(7);
  expect(result.matches.length).toBe(3);
  expect(result.matches[0].id).toBe(id);
});
it('checks conflicts and ownership before signing the update without funding',()=>{
  const src=readFileSync(new URL('../../../pages/StudioPublish.jsx',import.meta.url),'utf8');
  const body=src.split('const deploy = async () => {')[1].split('\n  };')[0];
  const submit=body.indexOf('deployEvent(');
  for (const check of ['if(hints.conflict){setErr(hints.conflict);return;}','loadedOwner !== meX','projectId !== updateParam','checks.checkedRecord !== JSON.stringify(rec)']) {
    expect(body.indexOf(check)).toBeGreaterThan(-1);
    expect(body.indexOf(check)).toBeLessThan(submit);
  }
  expect(src).not.toContain('fundRootCoin(');
});
