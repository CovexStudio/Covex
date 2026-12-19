import { describe,it,expect,vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { compileProject,example,simulationKeys } from './logicProject.js';
import { balances,sampleInput,sampleTransaction,prepareTransaction,traceHash,verifyTransaction,replayTransaction } from './transactionScenario.js';
import TransactionScenario from '../pages/TransactionScenario.jsx';
const fixture=simulationKeys();
function context(raw=''){
  const project=example(raw?'custom':'vault','testnet');
  project.raw=raw;
  const view=compileProject(project,'testnet',fixture.pub);
  return {project,view,fixture,index:0,network:'testnet',items:[]};
}
function pair(){
  const ctx=context(),draft=sampleTransaction(ctx.view);
  draft.inputs.push(sampleInput(ctx.view,'sample'));
  draft.outputs.push({target:'b',value:'100000000'});
  return {ctx,draft};
}
describe('Synthetic transaction replay',()=>{
  it('renders without requesting a signature',()=>{
    const ctx=context(),sign=vi.fn();
    const html=renderToStaticMarkup(createElement(TransactionScenario,{...ctx,fixture:{pub:fixture.pub,sign}}));
    expect(html).toContain('Split output');
    expect(html).toContain('Add input');
    expect(sign).not.toHaveBeenCalled();
  });
  it('signs the complete transaction per input with different digests and no supplied outpoints',()=>{
    const {ctx,draft}=pair(),sign=vi.fn(fixture.sign);
    const req=prepareTransaction({...ctx,fixture:{pub:fixture.pub,sign}},draft);
    expect(sign.mock.calls.map(c=>c[0])).toEqual(['a','b','d']);
    expect(sign.mock.calls[0][1]).toBe(sign.mock.calls[1][1]);
    expect(sign.mock.calls[0][1]).not.toBe(sign.mock.calls[2][1]);
    expect(req.transaction.inputs.every(x=>!Object.hasOwn(x,'transactionId'))).toBe(true);
    expect(balances(draft).fee).toBe(1000000n);
    expect(traceHash(req.transaction)).toHaveLength(64);
    draft.inputs[0].roles=['a'];
    expect(prepareTransaction(ctx,draft).transaction.inputs[0].items[1]).toEqual('');
  });
  it('uses exact clocks, rejects overspending and preserves opaque input bytes',()=>{
    const ctx=context('OpTrue'),draft=sampleTransaction(ctx.view);
    draft.inputs[0].witness='00 - 01';
    draft.inputs[0].daa='18446744073709551615';
    draft.lock='9007199254740993';
    expect(()=>prepareTransaction(ctx,draft)).toThrow(/Confirm/);
    const {transaction}=prepareTransaction(ctx,draft,null,true);
    expect(transaction.inputs[0].items).toEqual(['00','','01']);
    expect(transaction.inputs[0].daa).toBe('18446744073709551615');
    expect(transaction.lock).toBe(draft.lock);
    draft.outputs[0].value='100000001';
    expect(()=>prepareTransaction(ctx,draft,null,true)).toThrow(/exceed/);
  });
  it('refuses real participants, excess rows and stale parent links before signing',()=>{
    const {ctx,draft}=pair();
    const parent=prepareTransaction(ctx,draft);
    const child=sampleTransaction(ctx.view);
    expect(()=>prepareTransaction(ctx,child,{...parent,index:0,result:'accepted',reference_id:'11'.repeat(32)})).toThrow(/exact amount/);
    draft.inputs=Array(9).fill(draft.inputs[0]);
    expect(()=>prepareTransaction(ctx,draft)).toThrow(/eight/);
    ctx.project.actors[0].publicKey=fixture.pub.a;
    expect(()=>prepareTransaction(ctx,child)).toThrow(/participant/);
  });
  it('requires matching per-input decisions, amounts, context, populated bytes and no broadcast',()=>{
    const {ctx,draft}=pair();
    const body=prepareTransaction(ctx,draft);
    const valid={context:body.context,inputs:[{index:0,result:'accepted'},{index:1,result:'rejected'}],result:'rejected',
      reference_id:'01'.repeat(32),broadcast:false,parent_checked:false,trace:traceHash(body.transaction),
      input_sompi:'200000000',output_sompi:'199000000',fee_sompi:'1000000',relay_floor_sompi:'1',
      mass:{compute:'1',storage:'1',normalized_transient:'1',estimated_bytes:'1'}};
    expect(verifyTransaction(body,null,valid)).toBe(valid);
    for(const override of [{trace:'00'.repeat(32)},{result:'accepted'},{broadcast:true},{fee_sompi:'1'},{mass:null},{inputs:[]}])
      expect(()=>verifyTransaction(body,null,{...valid,...override})).toThrow(/matching/);
    body.transaction.inputs[1].sequence='1';
    expect(()=>verifyTransaction(body,null,valid)).toThrow(/matching/);
  });
  it('cancels without depending on the transport honoring the signal',async()=>{
    const {ctx,draft}=pair(),ctrl=new AbortController();
    const promise=replayTransaction(ctx,draft,null,false,{signal:ctrl.signal,fetchImpl:()=>new Promise(()=>{})});
    ctrl.abort();
    await expect(promise).rejects.toThrow(/cancelled/);
  });
  it('reports an engine outage as unavailable',async()=>{
    const {ctx,draft}=pair();
    await expect(replayTransaction(ctx,draft,null,false,{fetchImpl:async()=>({ok:false,status:503})})).rejects.toThrow(/unavailable/);
  });
});
