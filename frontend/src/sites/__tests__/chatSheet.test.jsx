import {describe,expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {ChatSheet} from '../ChatSheet.jsx';

function show(kind,extra={}){
  const info={room:'Round 2',seat:'North',from:'kaspa:chat',to:'kaspa:target',recipient:'ab'.repeat(32),
    balance_sompi:'123456789',fee_sompi:'1001',remaining_sompi:'123455788',
    text:'<img src=x> hello',inputs:2,...extra};
  return renderToStaticMarkup(<ChatSheet ask={{kind,project:'Match',info}} onAnswer={()=>{}}/>);
}

describe('trusted chat review',()=>{
  it.each([true,false])('discloses visibility and the exact message debit for open=%s',open=>{
    const html=show('send',{open});
    for(const text of ['Match','Round 2','North','kaspa:chat','1.23456789 KAS','0.00001001 KAS','1.23455788 KAS','&lt;img src=x&gt; hello','Continue to Covex Wallet','Decline'])
      expect(html).toContain(text);
    expect(html).not.toContain('<img src=x>');
    if(open)expect(html).toContain('Anyone can read');
    else for(const field of ['Direct message','kaspa:target','ab'.repeat(32)])expect(html).toContain(field);
  });
  it('distinguishes partial returns, wallet receipt, fee and remaining balance',()=>{
    const html=show('sweep',{amount_sompi:'99998999',remaining_sompi:'23456789'});
    for(const text of ['0.99998999 KAS','0.23456789 KAS','0.00001001 KAS','kaspa:target','Continue to Covex Wallet'])
      expect(html).toContain(text);
    expect(html).not.toContain('stops until');
  });
  it('explains local key deletion separately from a wallet approval',()=>{
    const html=show('forget');
    expect(html).toContain('Remove this key');
    expect(html).toContain('cannot be undone');
    expect(html).not.toContain('Continue to Covex Wallet');
  });
  it('requires per-message review from setup',()=>{
    const html=show('setup',{fund_sompi:'21234567',cost:{per_message_sompi:'1000'}});
    expect(html).toContain('0.21234567 KAS');
    expect(html).toContain('each message');
    expect(html).not.toContain('no wallet window');
  });
});

it('keeps secrets and unconfirmed balances out of the visible inventory', async()=>{
  const {chatKeySummaries}=await import('../../lib/platform/chat/review.js');
  const row={xonly:'aa'.repeat(32),room:'B',seat:'North',project:'P',player:'cc'.repeat(32),priv:'private',coins:[]};
  const store={keys:async()=>['P|k|B|North','Q|k|A|North'],get:async()=>row};
  for(const [utxos,expected] of [
    [async()=>{throw Error('offline');},null],
    [async()=>[],0n],
    [async()=>[{txid:'aa'.repeat(32),index:1,amount:'9876543',daa:'0'}],null],
    [async()=>[{txid:'aa'.repeat(32),index:1,amount:'9876543',daa:'12'}],9876543n],
  ]){
    const summary=await chatKeySummaries('P',store,{utxos},row.player);
    expect(summary).toEqual([{room:'B',seat:'North',xonly:row.xonly,linked:true,balance:expected}]);
  }
});
