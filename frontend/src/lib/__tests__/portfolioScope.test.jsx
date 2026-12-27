import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { checkedAmount, portfolioRows, portfolioSubtotal } from '../portfolio.js';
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
