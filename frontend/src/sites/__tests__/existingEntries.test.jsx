import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import SiteExploreCard from '../SiteExploreCard.jsx';
import { siteEntry } from '../siteKinds.js';

const id='ab'.repeat(32);
const html=(kind,amount,placement='waiting')=>renderToStaticMarkup(
  <MemoryRouter>
    <SiteExploreCard game={{key:kind,waiting:[],active:[]}}
      row={{kind,placement,covenant_id:id,state:{phase:0,amount:100},current_coin:{value_sompi:amount}}}/>
  </MemoryRouter>
);

describe('Existing unlisted entries',()=>{
  it.each(['price_event','pool_event','guess_cent','tic_match'])('preserves the full current coin value on the %s link',kind=>{
    const rendered=html(kind,'9007199254740993');
    expect(rendered).toContain(id);
    expect(rendered).toContain('90,071,992.54740993 KAS');
    expect(rendered).not.toMatch(/Take part|Open for (guesses|deposits)|Join for|tab=create/);
    expect(rendered).toContain(kind==='tic_match'?'New joins closed':'New deposits closed');
  });
  it.each(['price_event','dead_switch','tic_match'])('keeps an unavailable %s balance distinct from a measured zero',kind=>{
    for (const amount of [undefined,null,-1,true,9007199254740992,'1.2']) {
      const rendered=html(kind,amount);
      expect(rendered).toContain('Amount unavailable');
      expect(rendered).not.toContain('0 KAS');
    }
    expect(html(kind,'0')).toContain('0 KAS');
  });
  it('still opens settlement and keeps the original join flow for supported tables',()=>{
    const finished=html('price_event','200000001','finished');
    expect(finished).toContain('See the payout');
    expect(finished).toContain('2.00000001 KAS');
    expect(finished).not.toContain('New deposits closed');
    expect(siteEntry('connect4',{placement:'waiting'})).toBeNull();
    expect(siteEntry('checkers',{placement:'waiting'})).toBeNull();
    expect(siteEntry('tic_match',{placement:'active'})).toBeNull();
  });
});

describe('historical instructions and availability', () => {
  it.each(['connect4', 'checkers'])('keeps pre-v5 %s boards accessible without quoting a join', async kind => {
    const { joinOffer, lobbyRow } = await import('../siteKinds.js');
    const row = {kind,legacy:true,placement:'waiting',covenant_id:id,state:{phase:0,stake:1_000_000_000},current_coin:{value_sompi:1_010_000_000,index:0,tx_id:'ea'.repeat(32),unspent:true}};
    const rendered = renderToStaticMarkup(<MemoryRouter><SiteExploreCard game={{key:kind}} row={row}/></MemoryRouter>);
    expect(rendered).toContain(id);
    expect(rendered).toContain('View match');
    expect(rendered).not.toMatch(/Join for|Waiting for a player/);
    expect(joinOffer(kind,row)).toBeNull();
    expect(lobbyRow(kind,row,10).joinable).toBe(false);
    expect(siteEntry(kind,row).action).toBe('View match');
    expect(siteEntry(kind,{...row,legacy:false})).toBeNull();
    expect(joinOffer(kind,{...row,legacy:false}).total).toBe(1_010_000_000);
  });

  it('keeps the original start steps available only to callers that support them', async () => {
    const { StartFlow } = await import('../../components/startBoards/StartBoard.jsx');
    const { boardGuide } = await import('../siteKinds.js');
    expect(renderToStaticMarkup(<StartFlow />)).toContain('Start a game');
    for (const kind of ['tic_match','connect4','checkers']) {
      const flow=renderToStaticMarkup(<StartFlow {...boardGuide(kind)} />);
      expect(flow).not.toMatch(/Start a game|join an open game/);
      expect(flow).toContain(kind === 'tic_match' ? 'New joins are closed' : 'eligible table');
      expect(flow).not.toContain('<button');
    }
  });

  it('invites inspection and supported exits for retired templates', async () => {
    const { SITE_COPY } = await import('../siteKinds.js');
    for (const [kind, copy] of Object.entries(SITE_COPY)) {
      const body = [copy.hero, ...copy.how.flat(), copy.payout].join(' ');
      expect(body, kind).not.toMatch(/Take a side|Deposit in a range|Open a pool|Open a match|Set a deposit|Lock at least|automatically|2% here/i);
      if (['price_event','pool_event','guess_cent'].includes(kind)) {
        expect(body).toMatch(/receipt/i);
        expect(body).toMatch(/refund/i);
        expect(body).toMatch(/closed/i);
      }
    }
  });
});

it('calculates the board contribution from the published deposit and fixed move reserve, never from a stale coin value', async () => {
  const { joinOffer } = await import('../siteKinds.js');
  const row = { state:{stake:1_000_000_000},current_coin:{value_sompi:1_000_000_000} };
  for (const kind of ['connect4','checkers']) {
    expect(joinOffer(kind,row)).toMatchObject({extra:10_000_000,total:1_010_000_000});
    for (const stake of [null, 0, true, undefined, '10.05', -1, 9007199254740992]) {
      expect(joinOffer(kind,{ ...row, state:{stake} })).toBeNull();
    }
  }
});

it.each(['connect4','checkers','dead_switch'])('requires the current unspent %s coin to offer a live action', async kind => {
  const { templateSettlement } = await import('../siteKinds.js');
  const coin={value_sompi:2_010_000_000,unspent:true,index:0,tx_id:'fa'.repeat(32)};
  const state=kind==='dead_switch'?{holder_pk:'01'.repeat(32),interval:6000}:{phase:0,stake:2_000_000_000};
  const row={kind,covenant_id:id,placement:'waiting',state,current_coin:coin};
  expect(templateSettlement(kind,row,true)?.state).toBe('available');
  expect(templateSettlement(kind,row,false)?.state).toBe('unavailable');
  for(const unspent of [undefined,null,'true',false]) {
    const unknown={...row,current_coin:{...coin,unspent}};
    const entry=siteEntry(kind,unknown,true);
    expect(entry?.status).toBe(unspent === false ? 'Output spent' : 'Balance unavailable');
    expect(entry?.action).toBe('View details');
  }
});
