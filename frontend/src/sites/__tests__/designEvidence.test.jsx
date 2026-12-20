import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { example } from '../../lib/logicProject.js';
import { claimEvidence, claimRouteMatches, previewScript } from '../../lib/designEvidence.js';
import { insertLayer } from '../../lib/designEditing.js';
import { initialPages, importBundle, exportBundle } from '../../lib/studioBundle.js';
import { claimSitePayload, normalizeDesign } from '../../lib/siteDesign.js';
import { getClaim } from '../../lib/claim/claimApi.js';
import { p2shAddressOf, scriptHashOf } from '../../lib/claim/claimModel.js';
import DesignedSite from '../DesignedSite.jsx';

const redeem = '51';
const key = scriptHashOf(redeem);
const address = p2shAddressOf(key);
const now = Date.UTC(2026,1,1);
const oldOutput = { tx_id:'b'.repeat(64), index:1, value_sompi:100000001 };
const first = { tx_id:'a'.repeat(64), index:0, value_sompi:1 };
const claim = { script_hash:key, address, redeem_hex:redeem, coin_at_claim:oldOutput, claimed_at:1700000000 };
const data = { ok:true, key, claim, node_error:null, live_status:'address', latest_script_hash:key,
  latest_script_hex:redeem, latest_address:address, coins:[first], balance_sompi:1 };
const read = (change={}, inputs={}) => claimEvidence({data:{...data,...change}, route:key, redeem, receivedAt:now, now, ...inputs});
const layers = ['outputs','script','record'].map(type=>({type,on:true,title:''}));

describe('optional claim layers',()=>{
  it('keeps normalized designs inert and leaves older application bytes and rules alone',()=>{
    const project=example('vault','mainnet'), pages=initialPages(project);
    const old=exportBundle(project,pages);
    expect(exportBundle(project,importBundle(old,'mainnet').pages)).toBe(old);
    expect(pages.base.design.sections).toHaveLength(7);
    const sections=layers.reduce(insertLayer,pages.base.design.sections);
    pages.active={...pages.base,design:{...pages.base.design,sections}};
    const next=exportBundle(project,pages);
    expect(JSON.parse(next).covenant).toEqual(JSON.parse(old).covenant);
    expect(importBundle(next,'mainnet').pages.active.design.sections.slice(-3)).toEqual(layers);
    expect(claimSitePayload(pages.active).design.sections.slice(-3)).toEqual(layers);
    const dirty=layers.map(layer=>({...layer,source:'fake',hash:'fake',amount:'999',rows:[first],onClick:'fake'}));
    expect(normalizeDesign({sections:dirty}).sections.filter(s=>s.type!=='actions')).toEqual(layers);
  });

  it('never leaks live readings into a preview or promotes local draft values on a claimed page',()=>{
    const design={sections:layers};
    const preview=renderToStaticMarkup(<DesignedSite preview design={design} previewRedeem={redeem}
      previewStage="Waiting for participants" evidence={read()}/>);
    expect(preview).toContain(key);
    expect(preview).toContain('Waiting for participants');
    expect(preview).not.toContain(address);
    expect(preview).not.toContain('0.00000001 KAS');
    expect(preview).not.toContain(first.tx_id);
    const empty=renderToStaticMarkup(<DesignedSite design={design} previewRedeem={redeem}/>);
    expect(empty).not.toContain(key);
    expect(empty).not.toContain('0 KAS');
    const page=renderToStaticMarkup(<DesignedSite design={design} evidence={read()}/>);
    expect(page).toContain(address);
    expect(page).toContain(key);
    expect(page).toContain('0.00000001 KAS');
    expect(page).toContain('1.00000001 KAS');
    expect(page).toContain(first.tx_id+':0');
    expect(page).toContain(oldOutput.tx_id+':1');
    expect(page).not.toMatch(/<button|<script|<iframe|confirmed|transaction approved/i);
    for(const bad of ['',null,'not bytes','1','5Y',{}]) expect(previewScript(bad)).toBeNull();
  });

  it('reconciles all current address outputs using integer sompi and accepts a known empty set',()=>{
    expect(read({coins:[],balance_sompi:0})).toMatchObject({amount:'0 KAS',rows:[]});
    const large={...first,value_sompi:'9007199254740993'};
    const r=read({coins:[first,{...large,index:1}],balance_sompi:'9007199254740994'});
    expect(r.amount).toBe('90071992.54740994 KAS');
    expect(r.rows[1].amount).toBe('90071992.54740993 KAS');
    expect(r.record.amount).toBe('1.00000001 KAS');
    expect(r.record.at).toBe(1700000000000);
  });

  it('withholds duplicate, imprecise, incomplete or contradictory balances',()=>{
    for(const item of [{coins:[]},{coins:null},{coins:[first,first],balance_sompi:2},
      {balance_sompi:2},{balance_sompi:undefined},{coins:Array(16385).fill(first)}]) {
      expect(read(item).amount).toBeUndefined();
    }
    for(const patch of [{tx_id:'x'},{index:4294967296},{index:-1},{value_sompi:0},{value_sompi:'1.0'},
      {value_sompi:Number.MAX_SAFE_INTEGER+1},{value_sompi:'18446744073709551616'},{value_sompi:'01'}]) {
      expect(read({coins:[{...first,...patch}],balance_sompi:patch.value_sompi??1}).amount).toBeUndefined();
    }
  });

  it('keeps the original claim separate from an expired, unavailable or changed reading',()=>{
    for(const c of [{node_error:'offline'},{node_error:undefined},{live_status:'unavailable'},
      {live_status:'none'},{latest_address:'kaspatest:bad'},{latest_script_hex:'52'}]) {
      expect(read(c).amount).toBeUndefined();
      expect(read(c).record.address).toBe(address);
    }
    for(const c of [{now:now-1},{now:now+60000},{redeem:'00'}]){
      expect(read({},c).record).toBeTruthy();
      expect(read({},c).amount).toBeUndefined();
    }
    expect(read({claim:{...claim,claimed_at:now}}).record).toBeNull();
    expect(read({claim:{...claim,coin_at_claim:null}}).record).toBeNull();
    expect(read({claim:{...claim,redeem_hex:'52'}}).record).toBeUndefined();
    expect(read({}, {route:'e'.repeat(64)}).record).toBeUndefined();
    expect(claimRouteMatches(key,{...data,ok:false})).toBe(false);
    expect(read({network:'testnet'}).amount).toBeUndefined();
    expect(read({claim:{...claim,network:'testnet'}}).record).toBeUndefined();
  });

  it('accepts a followed outpoint only under its own reported lock and matching claim identity',()=>{
    const cid='e'.repeat(64), hash=scriptHashOf('52'), addr=p2shAddressOf(hash);
    const fields={latest_script_hash:hash,latest_address:addr,covenant_id:cid};
    const followed={...claim,...fields,latest_coin:{tx_id:first.tx_id,index:0}};
    const change={...fields,claim:followed,live_status:'lineage',latest_script_hex:'52'};
    for(const route of [key,hash,cid]){
      const r=read(change,{route,redeem:'52'});
      expect(r.current.address).toBe(addr);
      expect(r.record.address).toBe(address);
      expect(r.amount).toBe('0.00000001 KAS');
    }
    for(const invalid of [{claim:{...followed,latest_coin:{...first,index:1}}},
      {latest_address:address},{covenant_id:'0'.repeat(64)},{coins:[],balance_sompi:0}]) {
      expect(read({...change,...invalid},{redeem:'52'}).amount).toBeUndefined();
    }
  });

  it('rejects a failed HTTP read even if the body says ok and respects cancellation',async()=>{
    const fetchImpl=vi.fn(async()=>Response.json(data,{status:500}));
    vi.stubGlobal('fetch',fetchImpl);
    try {
      await expect(getClaim(key)).rejects.toThrow();
      const request=new AbortController();
      request.abort();
      await expect(getClaim(key,{signal:request.signal})).rejects.toThrow();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {vi.unstubAllGlobals();}
  });
});
