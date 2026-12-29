import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Render } from '@measured/puck';
import { puckConfig } from '../puckConfig.jsx';

const show = (type, live) => renderToStaticMarkup(<Render config={puckConfig} data={{
  content:[{type,props:{id:'probe',maxRows:'3',title:'History',emptyText:'Empty history'}}],root:{props:{}},
}} metadata={{live}} />);
const rows = Array.from({length:6}, (_, i) => ({label:'record '+i,amount_kaspa:i===5?0.00000001:i,timestamp:i+1}));

describe.each(['ActivityFeed','Leaderboard','PoolChart'])('%s indexed history', type => {
  it('distinguishes loading, failed, empty and truncated reads without fabricating a zero', () => {
    const base={actions:[],amount_kaspa:'Unavailable',pool_total:'Unavailable'};
    const loading=show(type,{...base,loading:true,historyState:'loading'});
    expect(loading).not.toMatch(/Empty history|>0 on-chain|>0 ?(?:KAS|<span)/);
    const failed=show(type,{...base,historyState:'unavailable'});
    expect(failed).toContain('Activity unavailable');
    expect(failed).not.toMatch(/Empty history|>0 on-chain|>0 ?(?:KAS|<span)/);
    expect(show(type,base)).toContain('Empty history');
    const partial=show(type,{...base,actions:rows,historyState:'partial'});
    expect(partial).toContain('latest 200 indexed events');
    if(type==='PoolChart') {
      expect(partial).not.toContain('<polyline');
      expect(partial).not.toMatch(/>10 ?<span/);
    }
  });
});
it('shows the latest rows first and does not round one sompi to zero', () => {
  const view=show('ActivityFeed',{actions:rows});
  expect(view.indexOf('record 5')).toBeGreaterThan(0);
  expect(view.indexOf('record 5')).toBeLessThan(view.indexOf('record 4'));
  expect(view).not.toContain('record 0');
  expect(view).toContain('0.00000001 KAS');
  expect(show('Leaderboard',{actions:rows.slice(-1)})).toContain('0.00000001 KAS');
});
