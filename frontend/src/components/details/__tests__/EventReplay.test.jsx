import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import EventReplay from '../EventReplay.jsx';
import { historyStep } from '../../../lib/covenantSpec/instanceProof.js';

const cid='ab'.repeat(32);
const id=i=>String(i).repeat(64);
const origin={txid:id(1),index:0};
function receipt(n) {
  const txid=id(n);
  const tx={transaction_id:txid,is_accepted:true,inputs:[
    {index:0,previous_outpoint_hash:id(n-1),previous_outpoint_index:0,signature_script:'0461626364'},
  ],outputs:[
    {index:0,amount:String(200000000-n*300),script_public_key:'51',covenant_id:cid,covenant_authorizing_input:0},
    {index:1,amount:'275',script_public_key:'52'},
  ]};
  return {...historyStep(tx,{txid,index:0},origin,cid),txid,label:n===1?'Created':'Transition'};
}

describe('Recorded output inspector', () => {
  it('renders the current output and separates the exact total fee from the linked value change', () => {
    const html=renderToStaticMarkup(h(EventReplay,{steps:[receipt(1),receipt(2)],indexed:true}));
    expect(html).toContain('-0.000003 KAS');
    expect(html).toContain('0.00000025 KAS');
    expect(html).toContain('199999700 − 199999675 = 25 sompi');
    expect(html).toContain('Spending branch unavailable');
    expect(html).not.toContain('0461626364');
  });
  it('keeps missing records unknown', () => {
    const html=renderToStaticMarkup(h(EventReplay,{steps:[receipt(2)],indexed:true}));
    expect(html).toContain('Fee unavailable');
    expect(html).not.toContain('0 KAS');
    expect(html).not.toContain('Accepted by node');
  });
});
