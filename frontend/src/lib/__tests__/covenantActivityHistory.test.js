import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseActivity, watchActivity } from '../covenantActivityHistory.js';

const id='ab'.repeat(32)+':1';
const base={covenant_id:id,actions:[{action:'deployed',timestamp:1400,amount_kaspa:3}],total:1,truncated:false};
afterEach(()=>vi.useRealTimers());

describe('indexed history envelope',()=>{
  it('accepts legacy actions and a total that includes setup rows in addition to the latest 200 events',()=>{
    const old=parseActivity({actions:[{type:'entry',from:'participant',amount:'1.23456789'}]},id);
    expect(old.historyState).toBe('ready');
    expect(old.actions[0]).toMatchObject({label:'entry',address:'participant',amount_kaspa:1.23456789});
    const rows=[...base.actions,{action:'tier_verified',detail:'PRO'},...Array.from({length:200},(_,i)=>({action:'record',detail:String(i)}))];
    const current=parseActivity({...base,actions:rows,total:202,truncated:true},id);
    expect(current.historyState).toBe('partial');
    expect(current.actions).toHaveLength(202);
    expect(current.actions[1].amount_kaspa).toBeNull();
    expect(current.actions.at(-1).detail).toBe('199');
    expect(parseActivity({...base,actions:rows,total:202},id).historyState).toBe('ready');
  });
  it('only a genuine zero produces zero, with no deployment DAA fallback or malformed timestamps',()=>{
    for (const amount_kaspa of [null,true,false,NaN,Infinity,'',' ',' 0',{},[],undefined,1e-10]) {
      const row=parseActivity({actions:[{action:'test',amount_kaspa,amount:0,timestamp:1e15}]},id).actions[0];
      expect(row).toMatchObject({amount_kaspa:null,timestamp:null,daa_score:null});
    }
    expect(parseActivity({actions:[{action:'test',amount_kaspa:0}]},id).actions[0].amount_kaspa).toBe(0);
  });
  it('never classifies an inconsistent, misdirected or malformed result as empty',()=>{
    for (const change of [{actions:[null]},{actions:['bad']},{actions:[{}]},{actions:null},{total:2},{total:'1'},{truncated:1},{covenant_id:'other'},{error:'offline'}]) {
      expect(parseActivity({...base,...change},id)).toEqual({historyState:'unavailable',actions:[]});
    }
    expect(parseActivity({actions:[]},id)).toEqual({historyState:'ready',actions:[]});
  });
});

it('ignores a delayed first read and disposal, clears stale rows on failure and recovers after 503',async()=>{
  vi.useFakeTimers();
  const snapshots=[];
  const slow=Promise.withResolvers();
  const closed=Promise.withResolvers();
  const read=vi.fn().mockImplementationOnce(()=>slow.promise)
    .mockResolvedValueOnce(Response.json(base))
    .mockResolvedValueOnce(Response.json({error:'down'},{status:503}))
    .mockResolvedValueOnce(new Response('bad json'))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({actions:[]}))
    .mockImplementationOnce(()=>closed.promise);
  const close=watchActivity(id,8000,v=>snapshots.push(v),read);
  expect(read.mock.calls[0][0]).toContain('/'+encodeURIComponent(id)+'/actions');
  await vi.advanceTimersByTimeAsync(8000);
  expect(read.mock.calls[0][1].signal.aborted).toBe(true);
  expect(snapshots.at(-1).historyState).toBe('ready');
  slow.resolve(Response.json({actions:[]}));
  await vi.advanceTimersByTimeAsync(0);
  expect(snapshots.at(-1).actions).toHaveLength(1);
  for(let i=0;i<3;i++) {
    await vi.advanceTimersByTimeAsync(8000);
    expect(snapshots.at(-1)).toEqual({historyState:'unavailable',actions:[]});
  }
  await vi.advanceTimersByTimeAsync(16000);
  expect(snapshots.at(-1)).toEqual({historyState:'ready',actions:[]});
  close();
  const count=snapshots.length;
  closed.resolve(Response.json(base));
  await vi.advanceTimersByTimeAsync(30000);
  expect(snapshots).toHaveLength(count);
  expect(read).toHaveBeenCalledTimes(7);
  expect(vi.getTimerCount()).toBe(0);
});
