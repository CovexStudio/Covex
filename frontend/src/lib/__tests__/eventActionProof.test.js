import { describe, it, expect, vi } from 'vitest';
import { eventActionProof } from '../eventActionProof.js';
import { eventStepBody } from '../eventSteps.js';
import { plainBroadcastBody, ticSpendRequest } from '../gamePlay.js';
import { bytesToHex, hexToBytes, push, p2shSpkHex } from '../platform/codec.js';
import { p2shAddressOf } from '../claim/claimModel.js';
import { nodeRow, localCoins } from '../platform/__tests__/cosignNode.fixture.js';
import { createPendingChain } from '../../wallet/core/pendingChain.js';
import { transactionIdFor } from '../../wallet/core/broadcast.js';

const id = n => n.toString(16).padStart(2,'0').repeat(32);
const script = r => p2shSpkHex(hexToBytes(r));
const address = r => p2shAddressOf(script(r).slice(4,68));
const alice = id(91), bob = id(92);
const receipt = { tx_id:id(33), index:1, value_sompi:50000000, redeem_hex:'6b08'+'00'.repeat(8)+'0864'+'00'.repeat(7)+'20'+alice+'6c' };

function fixture(entry='pay') {
  const tic = !['pay','close'].includes(entry);
  const c={tx_id:id(72),index:0,address:address('5151'),value_sompi:['cancel','refund'].includes(entry)?150000000:300000000,unspent:true};
  const state=tic ? {phase:entry==='forfeit'?4:entry==='timeout'?1:0,join_deadline:1000,play_deadline:3000,
      x_pk:alice,o_pk:bob,amount:150,turn:1,fee_bps:200,commit:id(22)} :
    {phase:entry==='pay'?3:0,prop_side:0,total_h:200,total_b:100,n_h:2,n_b:1,claimed:0};
  const kind=tic ? 'tic_match' : 'price_event';
  const row={kind,covenant_id:id(89),current_coin:c,redeem_hex:'5151',state,ctor_values:{close_daa:1000,fee_bps:0,keep_bps:0}};
  const body=tic ? ticSpendRequest(row,entry).body : eventStepBody(kind,row,entry,{receipt:entry==='pay'?receipt:null});
  const coins=[{...c,redeem_hex:row.redeem_hex},...(body.receipt?[body.receipt]:[])];
  const inputs=coins.map((coin,i)=>({
    previous_outpoint:{transaction_id:coin.tx_id,index:coin.index}, value_sompi:coin.value_sompi,redeem_hex:coin.redeem_hex,
    witness_hex:'0101',signature_script_hex:'0101'+bytesToHex(push(hexToBytes(coin.redeem_hex))),
    sig_slots:[],compute_budget:20,sequence:!i && entry==='forfeit'?6000:0,
  }));
  if (entry==='cancel') {
    inputs[0].sig_slots=[{param:'opener_sig',kind:'schnorr_sighash_all',witness_offset:1}];
    inputs[0].witness_hex='41'+'00'.repeat(65);
    inputs[0].signature_script_hex=inputs[0].witness_hex+bytesToHex(push(hexToBytes(row.redeem_hex)));
  }
  const outputs=structuredClone(body.outputs || []);
  let successor=null;
  if (body.next_state) {
    successor={state:{...state,...body.next_state},redeem_hex:'5252'};
    outputs.unshift({value_sompi:body.successor_value_sompi,script_public_key_hex:script('5252'),address:address('5252'),
      redeem_hex:'5252',covenant:{authorizing_input:0,covenant_id:row.covenant_id}});
  }
  const plan={success:true,kind,entry,tx_version:1,signed:false,submit:false,broadcast:false,
    lock_time:body.lock_time ?? 0,current_state:{...state},inputs,outputs,successor};
  const rows=coins.map(coin=>nodeRow(coin.tx_id,coin.index,script(coin.redeem_hex),coin.value_sompi,row.covenant_id,'100'));
  const time={tip_daa:1000,connected:true,stalled:false,last_ok_age_secs:0};
  const fetchImpl=vi.fn(localCoins(rows,()=>Response.json({network:'mainnet',node_connected:true,node_sync:{mainnet:time}})));
  return {row,body,plan,rows,time,fetchImpl,prove:(xonly=alice)=>eventActionProof(kind,row,body,plan,{fetchImpl,xonly})};
}

describe('authoritative event steps',()=>{
  it('requires both the exact receipt and its parent on every approval',async()=>{
    const f=fixture();
    const proof=await f.prove();
    expect(proof.score).toBe(100);
    f.rows[1].utxoEntry.blockDaaScore='101';
    await expect(proof.recheck()).rejects.toThrow('changed blocks');
    f.rows[1].utxoEntry.blockDaaScore='100';
    await proof.recheck();
    f.rows[0].spent=true;
    await expect(proof.recheck()).rejects.toThrow('changed');
  });
  it('rejects missing evidence and changes to either coin, lock, role, owner or net value',async()=>{
    for (const change of [
      o=>o.rows.pop(),o=>o.rows.push(o.rows[0]),o=>o.rows[1].pending=true,o=>o.rows[0].utxoEntry.covenantId=id(20),
      o=>o.rows[0].utxoEntry.amount='300000001',o=>o.rows[1].utxoEntry.blockDaaScore='0',
      o=>o.time.stalled=true,o=>o.plan.inputs[0].sig_slots.push({}),o=>o.plan.outputs.pop(),
      o=>o.plan.current_state.prop_side=1,o=>o.plan.successor.state.claimed++,o=>o.plan.inputs[1].previous_outpoint.index=2,
      o=>o.plan.outputs[0].covenant.authorizing_input=1,o=>o.plan.outputs[1].script_public_key_hex='20'+bob+'ac',
      o=>o.plan.outputs[1].value_sompi++,o=>o.plan.inputs[0].signature_script_hex+='00',
    ]) {
      const f=fixture();
      change(f);
      await expect(f.prove()).rejects.toThrow();
    }
  });
  it.each([['close',1000],['refund',1000],['timeout',3000],['forfeit',6100]])('rechecks %s at the exact absolute or relative DAA bound',async(entry, daa)=>{
    const f=fixture(entry);
    f.time.tip_daa=daa-1;
    await expect(f.prove(bob)).rejects.toThrow();
    f.time.tip_daa=daa;
    const proof=await f.prove(bob);
    f.time.tip_daa=daa+1;
    await proof.recheck();
    if (entry==='timeout') {
      expect(f.body.lock_time).toBe(daa);
      // The script permits any fee payer to record the other player's win.
      await f.prove(alice);
      expect(f.body.next_state.winner).toBe(2);
    }
  });
  it('allows only one accepted cancellation or refund of the same principal, including after reload',async()=>{
    const cancel=fixture('cancel'),refund=fixture('refund');
    await expect(cancel.prove(bob)).rejects.toThrow();
    await Promise.all([cancel.prove(alice),refund.prove(bob)]);
    // Model accepted outpoint consumption directly. The reservation ledger
    // receives public transaction fields and never requests a signature.
    const committed={
      version:cancel.plan.tx_version, lockTime:cancel.plan.lock_time,
      subnetworkId:'00'.repeat(20), payload:'',
      inputs:cancel.plan.inputs.map(input=>({
        previousOutpoint:{transactionId:input.previous_outpoint.transaction_id,index:input.previous_outpoint.index},
        sequence:input.sequence,computeBudget:input.compute_budget,signatureScript:'',sigOpCount:0,
      })),
      outputs:cancel.plan.outputs.map(out=>({
        amount:String(out.value_sompi),scriptPublicKey:{version:0,scriptPublicKey:out.script_public_key_hex},
      })),
    };
    const competing=plainBroadcastBody(refund.plan).transaction;
    const store=new Map();
    const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
    const chain=createPendingChain({storage});
    const ledger=new Map();
    const submit=tx=>{
      const txid=transactionIdFor({transaction:tx});
      return chain.submit(txid, tx, async()=>{
        ledger.set(txid,tx.outputs);
        return txid;
      });
    };
    const results=await Promise.allSettled([submit(committed),submit(competing)]);
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    expect(ledger.size).toBe(1);
    const [payment]=[...ledger.values()][0];
    expect(payment.scriptPublicKey.scriptPublicKey).toBe('20'+alice+'ac');
    expect(BigInt(payment.amount)+2500000n).toBe(150000000n);
    expect(()=>createPendingChain({storage}).assertAvailable(competing.inputs)).toThrow();
  });
});
