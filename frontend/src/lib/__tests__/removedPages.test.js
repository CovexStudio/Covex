// a fully spent covenant shows no cover and no event anywhere on Covex.
import { describe, expect, it, vi } from 'vitest';
import { fetchRemovedPages, isRemovedPage, noteFor, parseRemovedPages, verifiedTemplateIds } from '../removedPages.js';

const SPENT_PUCK = '2b20f536' + 'a'.repeat(56);
const SPENT_STUDIO = '36ecda6f' + 'b'.repeat(56);
const LIVE_LOCK = '725ffa30' + 'c'.repeat(56);

const body = {
  success: true,
  removed: [
    { id: SPENT_STUDIO, ids: [SPENT_STUDIO, 'e1690402' + 'd'.repeat(56)], source: 'studio' },
    { id: SPENT_PUCK, ids: [SPENT_PUCK], source: 'deploy_page' },
  ],
  notes: [{ id: '725ffa30', note: 'This lock still holds 1 KAS.' }],
};

describe('removed pages', () => {
  it('reads every id of every removed row, with or without an output index', () => {
    const s = parseRemovedPages(body);
    expect(isRemovedPage(s, [SPENT_PUCK + ':0'])).toBe(true);
    expect(isRemovedPage(s, ['e1690402' + 'd'.repeat(56)])).toBe(true);
    expect(isRemovedPage(s, [SPENT_STUDIO.toUpperCase()])).toBe(true);
    expect(isRemovedPage(s, [LIVE_LOCK])).toBe(false);
  });

  it('removes nothing when the server did not answer', () => {
    expect(parseRemovedPages(null)).toBe(null);
    expect(isRemovedPage(null, [SPENT_PUCK])).toBe(false);
    expect(parseRemovedPages({ success: false, removed: [] })).toBe(null);
  });

  it('gives the server note for a coin that still holds KAS', () => {
    const s = parseRemovedPages(body);
    expect(noteFor(s, [LIVE_LOCK])).toBe('This lock still holds 1 KAS.');
    expect(noteFor(s, [SPENT_PUCK])).toBe('');
    expect(noteFor(s, [LIVE_LOCK])).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('Evidence for a direct, read-only template status', () => {
  const id = 'a'.repeat(64);
  const genesis = 'b'.repeat(64) + ':2';
  const event = {id, ids:[id,genesis], source:'event_template'};
  const complete = {success:true, complete:true, failed_reads:0, kept_from_last_complete:0, removed:[event]};
  it('recognises only the exact covenant ID from a complete event-template read', () => {
    expect([...verifiedTemplateIds(complete)]).toEqual([id]);
    for (const patch of [{id:genesis},{source:'studio'},{source:'deploy_page'},{network:'testnet'},
      {ids:[id]},{ids:[genesis,id]},{ids:[id,'bad']},{ids:[id,genesis,'c'.repeat(64)]}]) {
      expect(verifiedTemplateIds({...complete,removed:[{...event,...patch}]}).size).toBe(0);
    }
  });
  it('rejects degraded, legacy, malformed or cross-network results', () => {
    for (const patch of [{success:false},{success:undefined},{complete:false},{complete:undefined},
      {error:'failed'},{degraded:true},{node_read:false},{studio_complete:false},{failed_reads:1},{kept_from_last_complete:1},
      {failed_reads:undefined},{kept_from_last_complete:undefined},{network:'testnet'},
      {removed:[event,{id:'malformed'}]}]) {
      expect(verifiedTemplateIds({...complete,...patch}).size).toBe(0);
    }
    expect(verifiedTemplateIds(null).size).toBe(0);
  });
});

it('bounds a stalled template lookup even without AbortSignal.timeout and retries with fresh proof',async()=>{
  const id='a'.repeat(64);
  const event={id,ids:[id,'b'.repeat(64)+':1'],source:'event_template'};
  const proof={success:true,complete:true,failed_reads:0,kept_from_last_complete:0,removed:[event]};
  vi.useFakeTimers();
  try {
    vi.stubGlobal('AbortSignal',{});
    const lookup=vi.fn().mockImplementationOnce(async (_url,{signal})=>({
      ok:true,json:()=>new Promise((resolve,reject)=>{
        signal?.addEventListener('abort',()=>reject(new Error('Stopped')));
      }),
    })).mockResolvedValueOnce({ok:true,json:async()=>proof});
    vi.stubGlobal('fetch',lookup);
    const first=fetchRemovedPages(true);
    expect(fetchRemovedPages(true)).toBe(first);
    await vi.advanceTimersByTimeAsync(11999);
    const signal=lookup.mock.calls[0][1].signal;
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.aborted).toBe(true);
    expect((await first).spentTemplates.size).toBe(0);
    expect([...(await fetchRemovedPages(true)).spentTemplates]).toEqual([id]);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});
