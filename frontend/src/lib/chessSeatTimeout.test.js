import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { bytesToHex, hexToBytes, encodeState, p2shSpkHex, push } from './platform/codec.js';
import { encodeKaspaAddress, schnorrXonlyHexFromAddress } from './multiparty/kaspaAddress.js';
import { p2shAddressOf } from './claim/claimModel.js';
import { START_BOARD_HEX } from './startBoard.js';
import { createMoveJournal } from './chessContinuation.js';
import { reviewSeatTimeout, seatTimeoutPlan } from './chessSeatTimeout.js';
import { chessPayout, PAYOUT_FEE } from './chessPayout.js';
import { plainBroadcastBody } from './gamePlay.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';

// Synthetic public fields. No wallet, signer, live board, network or real funds.
const id = n => n.toString(16).padStart(2,'0').repeat(32);
const pushHex = h => bytesToHex(push(hexToBytes(h)));
const addr = lock => p2shAddressOf(lock.slice(4,68));
function layout() {
  const lengths = {mux_template:32,route_templates:256,white_player:32,black_player:32,board:64,castle_rights:4,owner_pk:32};
  return ('mux_template route_templates white_player black_player board turn status deposit castle_rights en_passant_idx '+
    'pending_src_idx pending_dst_idx pending_promo recent_castle draw_state white_left black_left last_move_daa ply fee_bps owner_pk')
    .split(' ').map(name => ({name,type:lengths[name] ? {kind:'fixed_bytes',len:lengths[name]} : {kind:'int'}}));
}
function familyFixture() {
  return {
    listed:true, template_hash:id(1), open:{contract:'ChessOpen',template_hash:id(1),state_len:183},
    fee:{listing:{fee_bps:200,vault_hash_hex:id(8)}}, clock_initial:6000, seat:{forfeit_after_daa:6000},
    route_templates_hex:id(3).repeat(8), mux:{contract:'ChessMux',template_hash:id(2),state_len:587,
      state_fields:layout(),prefix_hex:'61',suffix_hex:'61'.repeat(1898),
      entries:{timeout:{dispatch_tag:'02030405',params:['mux_prefix','mux_suffix'].map(name=>({name,type:{kind:'bytes'}}))}}},
  };
}
function fixture(family = familyFixture(), turn = 0, draw = 3) {
  const {mux:m, clock_initial:clock, template_hash:hash} = family;
  const listing = family.fee.listing;
  const table = {listed:family.listed,template_hash:hash,mux_template:m.template_hash,clock_initial_daa:clock,fee:{listing},
    route_templates:family.route_templates_hex.match(/.{64}/g).map(template_hash=>({template_hash}))};
  const fields = {white_player:id(11),black_player:id(12),board:START_BOARD_HEX,turn,status:0,deposit:70_000_000,
    castle_rights:'01010101',en_passant_idx:-1,pending_src_idx:-1,pending_dst_idx:-1,pending_promo:0,recent_castle:0,
    draw_state:draw,white_left:clock,black_left:clock,last_move_daa:200,ply:0,fee_bps:listing?.fee_bps ?? 200,
    owner_pk:listing?.vault_hash_hex ?? id(11)};
  const state = {...fields,mux_template:m.template_hash,route_templates:family.route_templates_hex};
  const next = {...state,status:draw===1 ? 3 : turn ? 1 : 2,draw_state:3};
  const redeem = obj => m.prefix_hex + bytesToHex(encodeState(m.state_fields,obj)) + m.suffix_hex;
  const lock = obj => p2shSpkHex(hexToBytes(redeem(obj)));
  const c = {tx_id:id(14),index:0,unspent:true,value_sompi:136_000_000,redeem_hex:redeem(state),address:addr(lock(state))};
  const row = {template_hash:hash,genesis_tx_id:id(15),covenant_id:id(16),current_coin:c,status:'live',ply:0,
    white_pk:fields.white_player,black_pk:fields.black_player,opener_pk:fields.white_player,deposit_sompi:fields.deposit,
    state:{member:'router',selector:8,fields}};
  const w = [m.prefix_hex,m.suffix_hex,m.entries.timeout.dispatch_tag].map(pushHex).join('');
  const plan = {
    success:true,entry:'timeout',kind:'chess',keyless:true,tx_version:1,lock_time:0,signed:false,broadcast:false,submit:false,
    funding_input_needed:false,funding_input_compute_budget:null,fee_input:null,next:null,network_fee_sompi:4_000_000,
    inputs:[{previous_outpoint:{transaction_id:c.tx_id,index:0},value_sompi:c.value_sompi,redeem_hex:c.redeem_hex,
      sequence:clock,compute_budget:20,sig_slots:[],witness_hex:w,signature_script_hex:w+pushHex(c.redeem_hex)}],
    outputs:[{value_sompi:132_000_000,redeem_hex:redeem(next),address:addr(lock(next)),script_public_key_hex:lock(next),
      covenant:{authorizing_input:0,covenant_id:row.covenant_id}}],
    successor:{member:'router',state:next},timeout:{from_member:'router',mover:turn?'black':'white',
      mover_left_daa:clock,result:draw===1?'draw':turn?'white':'black'},
  };
  return {row,plan,info:{success:true,table,family}};
}
function account() {
  for (let i=1;i<=16;i++) {
    const address = encodeKaspaAddress(hexToBytes(id(i)));
    const xonly = schnorrXonlyHexFromAddress(address);
    if (xonly) return { address, xonly, network:'mainnet', appNetwork:'mainnet', activeWalletId:'test' };
  }
  throw Error('Missing fixture address');
}
function session() {
  const f = fixture();
  const me = account();
  const ctrl = new AbortController();
  const fetchImpl = vi.fn(async (_url,opts)=>{
    const req = JSON.parse(opts.body);
    expect(req.check_only).toBe(true);
    return Response.json({checked:true,may_submit:true,submitted:false,accepted:false});
  });
  return { ...f, me, wallet:()=>me, ctrl, signal:ctrl.signal, consent:vi.fn(async()=>true), fetchImpl,
    proof:{score:200,recheck:vi.fn()}, read:vi.fn(async()=>({row:f.row,daa:6200})) };
}

describe('explicit self-funded chess timeout',()=>{
  it('rebuilds the exact one-in, one-out result without a wallet request or change',async()=>{
    for (const [turn,draw,result] of [[0,3,'black'],[1,3,'white'],[1,1,'draw']]) {
      const {row,plan,info} = fixture(undefined,turn,draw);
      const review = seatTimeoutPlan(row,plan,info);
      expect(review.result).toBe(result);
      expect(review.check.transaction.inputs).toHaveLength(1);
      expect(review.check.transaction.outputs).toEqual([{amount:'132000000',covenant:{authorizingInput:0,covenantId:row.covenant_id},
        scriptPublicKey:{version:0,scriptPublicKey:plan.outputs[0].script_public_key_hex}}]);
      expect(transactionIdFor(review.check)).toMatch(/^[a-f0-9]{64}$/);
    }
    const s = session();
    const reviewed = await reviewSeatTimeout(s);
    expect(s.fetchImpl).toHaveBeenCalledTimes(1);
    expect(s.proof.recheck).toHaveBeenCalledTimes(2);
    expect(s.consent).toHaveBeenCalledTimes(1);
    expect(reviewed.check.check_only).toBe(true);
    s.me.activeWalletId='other';
    expect(reviewed.active).toThrow('account');
  });

  it('blocks changed fees, unsupported tables, foreign bindings, altered owners, wrong destinations and extra outputs before review',async()=>{
    for (const change of [
      s=>s.plan.network_fee_sompi++, s=>s.plan.outputs[0].value_sompi--,
      s=>s.plan.outputs.push(s.plan.outputs[0]), s=>s.plan.tx_version=0, s=>s.plan.inputs[0].sequence--,
      s=>s.plan.inputs[0].sig_slots.push({}), s=>s.plan.inputs[0].signature_script_hex+='00',
      s=>s.plan.outputs[0].covenant.authorizing_input=1, s=>s.plan.outputs[0].covenant.covenant_id=id(71),
      s=>s.plan.outputs[0].address=s.row.current_coin.address, s=>s.plan.outputs[0].redeem_hex=s.row.current_coin.redeem_hex,
      s=>s.plan.outputs[0].script_public_key_hex='51', s=>s.info.family.open.state_len=93,
      s=>s.info.family.mux.state_fields.reverse(), s=>s.info.table.mux_template=id(50),
      s=>s.plan.successor.state.owner_pk=id(25), s=>s.plan.timeout.result='white',
      s=>s.row.state.fields.owner_pk=id(60), s=>s.row.state.fields.board='00'.repeat(64),
      s=>s.info.family.fee.listing.vault_hash_hex=id(60), s=>s.row.state.member='pawn', s=>s.row.status='ended',
      s=>s.me.networkMismatch=true, s=>s.me.appNetwork='testnet', s=>s.me.xonly=id(77),
      s=>s.row.current_coin.unspent=false, s=>s.proof.score=201,
    ]) {
      const s=session();
      change(s);
      await expect(reviewSeatTimeout(s)).rejects.toThrow();
      expect(s.fetchImpl).not.toHaveBeenCalled();
      expect(s.consent).not.toHaveBeenCalled();
    }
  });

  it('refuses engine rejection, missing approval, expired, evicted, stale and cancelled responses',async()=>{
    const failed=session();
    failed.fetchImpl.mockResolvedValueOnce(Response.json({checked:false,may_submit:false,error:'node refused'}));
    await expect(reviewSeatTimeout(failed)).rejects.toThrow('node refused');
    expect(failed.consent).not.toHaveBeenCalled();
    for (const change of [
      ()=>false,
      s=>{s.me.activeWalletId='other';return true;},
      s=>{s.now.mockReturnValue(96000);return true;},
      s=>{s.ctrl.abort();return true;},
      s=>{s.proof.recheck.mockRejectedValueOnce(Error('evicted'));return true;},
      s=>{s.read.mockResolvedValueOnce({row:null,daa:6204});return true;},
      s=>{s.read.mockResolvedValueOnce({row:s.row,daa:6199});return true;},
    ]) {
      const s=session();
      s.now=vi.fn(()=>1000);
      s.consent.mockImplementationOnce(async()=>change(s));
      await expect(reviewSeatTimeout(s)).rejects.toThrow();
      expect(s.fetchImpl).toHaveBeenCalledTimes(1);
      expect(s.consent).toHaveBeenCalledTimes(1);
    }
  });

  it('can only recover the observed result after restart, preserving the original timeout fee',async()=>{
    const {row,plan,info}=fixture();
    const journal=()=>createMoveJournal(row.template_hash,row.genesis_tx_id,{storage});
    let raw;
    const storage={getItem:()=>raw,setItem:(_,v)=>{raw=v;},removeItem:()=>{raw=null;}};
    const tx=transactionIdFor(seatTimeoutPlan(row,plan,info).check);
    const lost=Object.assign(new Error('offline'),{outcomeUnknown:true,txid:tx});
    await expect(journal().submit(row,plan,{},tx,async()=>{throw lost;},info)).rejects.toBe(lost);
    expect(raw).not.toMatch(/board|owner_pk|redeem|witness|signature/);
    const target=plan.outputs[0];
    const prepare=vi.fn(async()=>plan);
    const observe=vi.fn();
    const source={...row,current_coin:{...row.current_coin,value_sompi:140_000_000,unspent:false}};
    const next={address:target.address,outpoint:{transactionId:tx,index:0},utxoEntry:{amount:String(target.value_sompi),
      scriptPublicKey:{version:0,scriptPublicKey:target.script_public_key_hex},covenantId:row.covenant_id,
      blockDaaScore:'6201',isCoinbase:false}};
    const params={prepare,observe,readTable:async()=>info,utxos:async()=>[next]};
    await expect(journal().recover(source,{...params,utxos:async()=>[{...next,evicted:true}]})).rejects.toThrow();
    expect(observe).not.toHaveBeenCalled();
    await journal().recover(source,params);
    expect(prepare).toHaveBeenLastCalledWith('timeout',expect.objectContaining({coin_value_sompi:136_000_000}));
    expect(observe).toHaveBeenCalledTimes(1);
    expect(journal().read()).toBeNull();
  });
});

// Optional read-only native replay using an installed compiler registry.
// replay_blob_v2 in backend/src/toccata_oracle.rs defines this wire format.
const registry=process.env.COVEX_CHESS_TABLE_REGISTRY;
const replay=process.env.COVEX_TOCCATA_REPLAY2;
function nativeStatus(row, tx, addFeeInput = false) {
  const n=(v,w)=>{const a=Buffer.alloc(8);a.writeBigUInt64LE(BigInt(v));return a.subarray(0,w);};
  const bytes=h=>Buffer.from(h,'hex');
  const script=h=>Buffer.concat([n(h.length/2,4),bytes(h)]);
  const inp=tx.inputs[0], coin=row.current_coin;
  const wire=Buffer.concat([
    n(tx.version,2),n(tx.lockTime,8),n(0,4),n(addFeeInput ? 2 : 1,2),bytes(inp.previousOutpoint.transactionId),n(inp.previousOutpoint.index,4),
    n(inp.sequence,8),n(inp.sigOpCount,1),n(1,1),n(inp.computeBudget,2),script(inp.signatureScript),
    n(coin.value_sompi,8),n(0,2),script(p2shSpkHex(hexToBytes(coin.redeem_hex))),n(200,8),n(0,1),n(1,1),bytes(row.covenant_id),
    // Replay the router entry at input zero. A synthetic fee input uses an
    // isolated trivial lock so this test never needs a wallet or key.
    ...(addFeeInput ? [bytes(id(22)),n(1,4),n(0,8),n(0,1),n(1,1),n(11,2),script(''),n(30000000,8),n(0,2),script('51'),n(200,8),n(0,1),n(0,1)] : []),
    n(tx.outputs.length+(addFeeInput ? 1 : 0),2),
    ...tx.outputs.flatMap(out=>[n(out.amount,8),n(out.scriptPublicKey.version,2),script(out.scriptPublicKey.scriptPublicKey),
      ...(out.covenant ? [n(1,1),n(out.covenant.authorizingInput,2),bytes(out.covenant.covenantId)] : [n(0,1)])]),
    ...(addFeeInput ? [n(26000000,8),n(0,2),script('20'+id(20)+'ac'),n(0,1)] : []),n(0,2),
  ]);
  const result=spawnSync(replay,['replay2',wire.toString('hex')],{timeout:4000,env:{}});
  if (result.error) throw Error('Native chess replay unavailable.');
  return result.status;
}
it.runIf(process.env.COVEX_TEST_CHESS_TIMEOUT==='1')('replays exact timeout outputs in the native v1 engine and refuses a diverted coin',()=>{
  if (!registry || !replay) throw Error('Set COVEX_CHESS_TABLE_REGISTRY and COVEX_TOCCATA_REPLAY2 to isolated, local fixtures.');
  const tables=JSON.parse(readFileSync(registry,'utf8')).tables.filter(t=>t.open.state_len===183);
  expect(tables.length).toBeGreaterThan(0);
  for(const family of tables) {
    const {row,plan,info}=fixture(family);
    const tx=seatTimeoutPlan(row,plan,info).check.transaction;
    expect(nativeStatus(row,tx)).toBe(0);
    const output=tx.outputs[0], lock=output.scriptPublicKey.scriptPublicKey;
    output.scriptPublicKey.scriptPublicKey=p2shSpkHex(hexToBytes(row.current_coin.redeem_hex));
    expect(nativeStatus(row,tx)).toBe(1);
    output.scriptPublicKey.scriptPublicKey=lock;
    output.amount='130999999';
    expect(nativeStatus(row,tx)).toBe(1);
    output.amount='132000000';
    tx.inputs[0].sequence--;
    expect(nativeStatus(row,tx)).toBe(1);
  }
});

function payoutCase(family, status, feeBps) {
  const { row, info }=fixture(family);
  const m=family.mux, c=row.current_coin, f=row.state.fields;
  f.status=status;
  f.fee_bps=feeBps;
  row.status='ended';
  c.value_sompi=1200000000;
  row.deposit_sompi=f.deposit=c.value_sompi/2;
  const full={...f,mux_template:m.template_hash,route_templates:family.route_templates_hex};
  const redeem=fields=>m.prefix_hex+bytesToHex(encodeState(m.state_fields,fields))+m.suffix_hex;
  const script=hex=>p2shSpkHex(hexToBytes(hex));
  c.redeem_hex=redeem(full);
  c.address=addr(script(c.redeem_hex));
  const w=[m.prefix_hex,m.suffix_hex,m.entries.payout.dispatch_tag].map(pushHex).join('');
  const fee=feeBps===200 ? 24000000 : 0;
  const nf=fee ? PAYOUT_FEE : 0;
  const remaining=c.value_sompi-fee-nf;
  const result=['','white','black','draw'][status];
  const paid=(status===3 ? ['white','black'] : [result]).map(to=>({
    to, pk:f[to+'_player'], sompi:status===3 ? remaining/2 : remaining,
  }));
  const outputs=paid.map(award=>({value_sompi:award.sompi,script_public_key_hex:'20'+award.pk+'ac',covenant:null}));
  const vault=!!fee && !!family.fee?.listing;
  let successor=null;
  if (vault) outputs.unshift({value_sompi:fee,script_public_key_hex:'aa20'+f.owner_pk+'87',covenant:null});
  else if (fee) {
    successor={member:'router',state:{...full,status:status+3}};
    const next=redeem(successor.state);
    outputs.unshift({value_sompi:fee,redeem_hex:next,address:addr(script(next)),script_public_key_hex:script(next),
      covenant:{authorizing_input:0,covenant_id:row.covenant_id}});
  }
  const plan={success:true,kind:'chess',entry:'payout',tx_version:1,keyless:true,lock_time:0,signed:false,submit:false,broadcast:false,
    inputs:[{previous_outpoint:{transaction_id:c.tx_id,index:0},redeem_hex:c.redeem_hex,value_sompi:c.value_sompi,
      witness_hex:w,signature_script_hex:w+pushHex(c.redeem_hex),sig_slots:[],sequence:0,compute_budget:20}],
    outputs,successor,fee_to_vault:vault,funding_input_needed:!fee,
    payout:{result,game_value_sompi:c.value_sompi,fee_kept_sompi:fee,fee_bps:feeBps,network_fee_sompi:nf,paid}};
  return {row,plan,info};
}

it('reconstructs both chess fee destinations and refuses altered or duplicated payments before approval',()=>{
  for (const vault of [true,false]) {
    const family=familyFixture();
    family.mux.entries.payout={dispatch_tag:'d4f67d9f'};
    if (!vault) delete family.fee.listing;
    for (const status of [1,2,3]) for (const fee of [200,0]) {
      const {row,plan,info}=payoutCase(family,status,fee);
      const review=chessPayout(row,plan,info);
      expect(review.wallet).toBe(!fee);
      expect(review.vault).toBe(vault && !!fee);
      expect(plan.outputs.reduce((sum,o)=>sum+o.value_sompi,plan.payout.network_fee_sompi)).toBe(row.current_coin.value_sompi);
      for(const mutate of [
        p=>p.outputs.at(-1).value_sompi++, p=>p.outputs.push(p.outputs[0]),
        p=>p.outputs[0].script_public_key_hex='20'+id(16)+'ac', p=>p.payout.paid[0].sompi++,
        p=>p.inputs[0].previous_outpoint.index++, p=>p.inputs[0].sig_slots.push({}),
        p=>p.inputs[0].signature_script_hex+='00', p=>p.payout.result='other',
        p=>p.funding_input_needed=!p.funding_input_needed, p=>p.payout.network_fee_sompi++,
      ]) {
        const altered=structuredClone(plan);
        mutate(altered);
        expect(()=>chessPayout(row,altered,info)).toThrow();
      }
    }
  }
});

it.runIf(process.env.COVEX_TEST_CHESS_TIMEOUT==='1')('replays payouts for all game results and refuses each altered recipient in the native v1 engine',()=>{
  const families=JSON.parse(readFileSync(registry,'utf8')).tables.filter(t=>t.open.state_len===183);
  expect(families.length).toBeGreaterThan(0);
  for (const family of families) for (const status of [1,2,3]) for (const bps of [200,0]) {
    const {row,plan,info}=payoutCase(family,status,bps);
    const quote=chessPayout(row,plan,info);
    const tx=plainBroadcastBody(plan).transaction;
    expect(nativeStatus(row,tx,quote.wallet)).toBe(0);
    if (!quote.wallet) expect(nativeStatus(row,tx,true)).toBe(1);
    tx.outputs.at(-1).scriptPublicKey.scriptPublicKey='20'+id(17)+'ac';
    expect(nativeStatus(row,tx,quote.wallet)).toBe(1);
  }
});
