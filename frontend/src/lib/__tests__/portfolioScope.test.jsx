import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { checkedAmount, portfolioRows, portfolioSubtotal, portfolioWalk } from '../portfolio.js';
import { encodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { personalFormat } from '../personalDisplay.js';
import { PortfolioReading } from '../../pages/AddressPortfolio.jsx';

const addr = n => encodeKaspaAddress(new Uint8Array(32).fill(n), {version:8});
const address = addr(200);
const display = personalFormat({region:'en-US', zone:'UTC'});
const row = n => ({ tx_id:n.toString(16).padStart(64,'0'), creator_addr:address,
  address:addr(n), network:'mainnet', funding_state:'funded', balance_checked_at:1780000000,
  current_balance_kas:'0.00000001' });
const page = (covenants, offset=0, total=offset+covenants.length) =>
  portfolioRows({address,offset,total_covenants:total,covenants}, address, offset, 'mainnet');

it('keeps 101 records on separate pages and counts each indexed address once',()=>{
  const data = Array.from({length:101},(_,i)=>row(i+1));
  data[0].current_balance_kas = '90071992.54740993';
  data[2].address = data[1].address;
  const first = page(data.slice(0,100),0,101);
  const last = page(data.slice(100),100,101);
  expect(portfolioSubtotal(first.covenants)).toEqual({sompi:9007199254741091n, addresses:99});
  expect(portfolioSubtotal(last.covenants)).toEqual({sompi:1n, addresses:1});
  const html = renderToStaticMarkup(<PortfolioReading rows={first.covenants} display={display} at={1780000000000}/>);
  expect(html).toMatch(/on this page/i);
  expect(html).toContain('90,071,992.54741091');
  expect(html).toContain('9007199254741091 sompi');
});
it('coalesces repeated outpoints but preserves different indexes and declines conflicting reads',()=>{
  const coin = row(10);
  const repeat = {...coin,tx_id:coin.tx_id.toUpperCase()+':0'};
  const other = {...coin,tx_id:coin.tx_id+':1',address:addr(11)};
  const result = page([coin,repeat,coin,other]);
  expect(result.covenants).toEqual([coin,other]);
  expect(portfolioSubtotal(result.covenants).sompi).toBe(2n);
  expect(()=>page([coin,{...repeat,current_balance_kas:'5'}])).toThrow();
  expect(()=>page([{...coin,tx_id:coin.tx_id+':4294967296'}])).toThrow();
  expect(()=>page([],0,1)).toThrow();
});
it('never makes incomplete, conflicting or fractional readings into a page total',()=>{
  for (const patch of [{current_balance_kas:1.234567891},{current_balance_kas:1.1e-8},
    {current_balance_kas:NaN},{current_balance_kas:'184467440737.09551616'},
    {current_balance_kas:90071992.54740994},{current_balance_kas:null},{funding_state:'unverified'}]) {
    const bad = {...row(1),...patch};
    expect(checkedAmount(bad,display)).toBeNull();
    expect(portfolioSubtotal([row(2),bad]).sompi).toBeNull();
  }
  expect(portfolioSubtotal([row(1),{...row(2),address:addr(1),current_balance_kas:5}]).sompi).toBeNull();
  expect(portfolioSubtotal([{...row(1),balance_checked_at:0}]).sompi).toBeNull();
});
it('marks a prior positive page reading as stale and timestamps it when a retry fails',()=>{
  const html=renderToStaticMarkup(<PortfolioReading rows={[row(1)]} display={display} at={1780000000000} failed/>);
  expect(html).toMatch(/stale/i);
  expect(html).toContain('0.00000001');
  expect(html).toContain('2026-05-28T20:26:40.000Z');
  expect(html).not.toContain('0 KAS');
});

it('compares canonical output identities across all viewed pages and preserves separate indexes',()=>{
  const rows=Array.from({length:201},(_,i)=>row(i+1));
  rows[99]=rows[0]; // A local repeat still uses one raw API slot.
  const walk=portfolioWalk();
  const first=page(rows.slice(0,100),0,201);
  expect(first.covenants).toHaveLength(99);
  expect(walk.remember(first)).toBeNull();
  expect(walk.remember(page(rows.slice(100,200),100,201))).toBeNull();
  const coin=rows[9];
  expect(walk.remember(page([{...coin,tx_id:coin.tx_id+':1'}],200,201))).toBeNull();
  expect(walk.remember(page([{...coin,tx_id:coin.tx_id.toUpperCase()+':0000'}],200,201))).toBe('overlap');
  expect(walk.remember(first)).toBe('overlap');
  walk.reset();
  expect(walk.remember(page([coin],0,1))).toBeNull();
});

it('accepts a refreshed balance or local reordering but catches a replaced output on a return visit',()=>{
  const rows=Array.from({length:101},(_,i)=>row(i+1));
  const walk=portfolioWalk();
  const first=page(rows.slice(0,100),0,101);
  expect(walk.remember(first)).toBeNull();
  expect(walk.remember(page([rows[100]],100,101))).toBeNull();
  const updated={...rows[100],current_balance_kas:'5.12345678',tx_id:rows[100].tx_id+':0'};
  expect(walk.remember(page([updated],100,101))).toBeNull();
  expect(walk.remember(page(rows.slice(0,100).reverse(),0,101))).toBeNull();
  expect(walk.remember(page([row(180),...rows.slice(1,100)],0,101))).toBe('membership');
});

it('stops traversal for a larger or smaller indexed count even when the last page becomes empty',()=>{
  const walk=portfolioWalk();
  const first=page(Array.from({length:100},(_,i)=>row(i+1)),0,101);
  for(const changed of [page([],100,100),page([row(101),row(102)],100,102)]){
    expect(walk.remember(first)).toBeNull();
    expect(walk.remember(changed)).toBe('total');
    expect(walk.remember(first)).toBe('total');
    walk.reset();
  }
});

it('accepts a newer complete first page before any other page has been viewed',()=>{
  const walk=portfolioWalk();
  expect(walk.remember(page([row(1)]))).toBeNull();
  expect(walk.remember(page([]))).toBeNull();
  expect(walk.remember(page([row(3),row(4)]))).toBeNull();
});

it('binds Previous, Next and secondary refreshes to the same ordering revision',()=>{
  const walk=portfolioWalk(), token='a'.repeat(64);
  const rows=Array.from({length:101},(_,i)=>row(i+1));
  const first={...page(rows.slice(0,100),0,101),portfolio_revision:token};
  const next={...page(rows.slice(100),100,101),portfolio_revision:token};
  expect(walk.remember(first)).toBeNull();
  expect(walk.expected(0)).toBeUndefined();
  expect(walk.expected(100)).toBe(token);
  expect(walk.remember(next)).toBeNull();
  expect(walk.expected(0)).toBe(token);
  expect(walk.expected(100)).toBe(token);
  expect(walk.remember({...next,portfolio_revision:'b'.repeat(64)})).toBe('revision');
  expect(walk.remember(first)).toBe('revision');
  walk.reset();
  expect(walk.expected(0)).toBeUndefined();
});

it('refuses explicit invalid revisions and cannot downgrade or upgrade a list in flight',()=>{
  const rows=Array.from({length:101},(_,i)=>row(i+1));
  const first=page(rows.slice(0,100),0,101), last=page(rows.slice(100),100,101);
  const revision={portfolio_revision:'d'.repeat(64)};
  const walk=portfolioWalk();
  for(const invalid of [null,false,1,{},[],undefined,'','A'.repeat(64),'0'.repeat(63),'0'.repeat(65)]){
    expect(()=>walk.remember({...first,portfolio_revision:invalid})).toThrow(/revision/);
  }
  expect(walk.remember(first)).toBeNull();
  expect(walk.remember({...last,...revision})).toBe('revision');
  walk.reset();
  expect(walk.remember({...first,...revision})).toBeNull();
  expect(walk.remember(last)).toBe('revision');
  walk.reset();
  expect(walk.remember({...first,...revision})).toBeNull();
  expect(walk.refuseRevision()).toBe('revision');
  expect(walk.remember({...last,...revision})).toBe('revision');
});

it('separates indexed legacy origins from zero and refuses inconsistent original indexes',()=>{
  const base=row(7);
  const legacy={...base,outpoint_index:7};
  const zero={...row(8),tx_id:base.tx_id+':0'};
  const alias={...base,tx_id:base.tx_id+':7'};
  expect(page([legacy,zero,alias]).covenants).toEqual([legacy,zero]);
  for(const index of [0,null,'7',-1,7.1,4294967296]){
    expect(()=>page([{...alias,outpoint_index:index}])).toThrow(/output/);
  }
});

it('only skips a different stored alias at the same address on a revision-bound page',()=>{
  const rows=Array.from({length:100},(_,i)=>row(i+1));
  const version=body=>({...body,portfolio_revision:'a'.repeat(64)});
  const first=version(page(rows,0,101));
  const alias={...rows[99],tx_id:rows[99].tx_id+':0'};
  const later=coin=>version(page([coin],100,101));
  for (const bad of [rows[99],{...alias,address:addr(101)}]) {
    const walk=portfolioWalk();
    expect(walk.remember(first)).toBeNull();
    expect(walk.remember(later(bad))).toBe('overlap');
  }
  const walk=portfolioWalk();
  expect(walk.remember(first)).toBeNull();
  const last=later(alias);
  expect(walk.remember(last)).toBeNull();
  expect(walk.visible(last)).toEqual([]);
  expect(walk.remember(first)).toBeNull();
  expect(walk.visible(first)).toEqual(rows);
  expect(walk.remember(last)).toBeNull();
  expect(walk.visible(last)).toEqual([]);
  expect(walk.remember(later(row(210)))).toBe('membership');
});

it('requires the same script address when returning to the first occurrence of a stable alias',()=>{
  const rows=Array.from({length:100},(_,i)=>row(i+1));
  const version=body=>({...body,portfolio_revision:'e'.repeat(64)});
  const alias={...rows[99],tx_id:rows[99].tx_id+':0'};
  const walk=portfolioWalk();
  expect(walk.remember(version(page(rows,0,101)))).toBeNull();
  expect(walk.remember(version(page([alias],100,101)))).toBeNull();
  rows[99]={...rows[99],address:addr(199)};
  expect(walk.remember(version(page(rows,0,101)))).toBe('membership');
});

it('refuses a replay of a previously hidden raw ID on a third page',()=>{
  const rows=Array.from({length:200},(_,i)=>row(i+1));
  rows[100]={...rows[99],tx_id:rows[99].tx_id+':0'};
  const at=(rows,offset)=>({...page(rows,offset,201),portfolio_revision:'e'.repeat(64)});
  const walk=portfolioWalk();
  expect(walk.remember(at(rows.slice(0,100),0))).toBeNull();
  expect(walk.remember(at(rows.slice(100),100))).toBeNull();
  expect(walk.remember(at([rows[100]],200))).toBe('overlap');
});
