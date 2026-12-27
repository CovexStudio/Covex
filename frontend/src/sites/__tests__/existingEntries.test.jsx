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
