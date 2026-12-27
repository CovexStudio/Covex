import { describe, expect, it, vi } from 'vitest';
import { kasOfSompi } from '../extract.js';
import { acceptedOutput, asSompi, checkedCompilation, historyStep, instanceIndex, instanceLock,
  makeTransactionReader, matchContract, outputIndex, p2shOf, sameProgram } from '../instanceProof.js';
import { ctorArgsFor } from '../../legacySourceMatch.js';

const txid = 'a4'.repeat(32);
const other = 'b7'.repeat(32);
const pin = '19'.repeat(32);
const cid = '21'.repeat(32);
const archive = {
  source_sha256:cid, source_url:'/covenant-src/v/' + cid + '.sil',
  compiled_template_hash:pin, pin_template_hash:pin,
  checks:[{ok:true,want:cid,got:cid},{ok:true,want:pin,got:pin}],
};
const script = '010151';
const lock = p2shOf(script);
const build = { success: true, compiler: 'silverscript', compiler_release: 'pinned', compiler_sha256: pin,
  script_hex: script, p2sh_script_hex: lock, abi: { contracts: { Hold: { compiled: {
    state_span: { offset: 1, len: 1 }, bytecode: [1, 1, 81],
  } } } } };
const row = { genesis_tx_id: other, current_coin: { tx_id: txid, index: 0 },
  template_hash: lock.slice(4, -2), redeem_hex: '010251' };
const point = { txid, index: 2 };
const genesis = { txid: other, index: 1 };
const tx = { transaction_id: txid, is_accepted: true, outputs: [
  { index: '2', script_public_key: lock, amount: '18446744073709551615' },
  { index: 1, script_public_key: '51', amount: 10 },
] };
describe('Covenant evidence', () => {
  it('only accepts exact bytes with an explicit length including zero state', () => {
    expect(sameProgram('0151','01',0,'51')).toBe(true);
    expect(sameProgram('010051','01',0,'51')).toBe(false);
    expect(sameProgram('0151','01',undefined,'51')).toBe(false);
    for (const invalid of ['0','5g',null,'','0a0',[],22]) expect(p2shOf(invalid)).toBe('');
  });
  it('binds identical workers to their originating table', () => {
    const worker = { ...archive, verified: true, prefix_hex: '01', state_len: 1, suffix_hex: '51' };
    const tables = [txid,other].map(h => ({ ...archive, verified:true, template_hash:h,
      compiled_template_hash:h, pin_template_hash:h, checks:[archive.checks[0],{ok:true,want:h,got:h}],
      table:{}, linked:[worker] }));
    expect(matchContract(tables, script)).toBeNull();
    expect(matchContract(tables, script,other).version).toBe(tables[1]);
    expect(matchContract(tables, script,pin)).toBeNull();
    expect(matchContract([{ ...worker, verified: false }], script)).toBeNull();
  });
  it('rejects a failed archive even when its byte pattern or one linked worker matches', () => {
    const worker = { ...archive, verified: true, prefix_hex: '01', state_len: 1, suffix_hex: '51' };
    const bad = { ...worker, legacy: true, pin_template_hash: pin, compiled_template_hash: other };
    const naked = { verified:true, prefix_hex:'01', state_len:1, suffix_hex:'51' };
    expect(matchContract([naked], script)).toBeNull();
    expect(matchContract([{ linked:[worker] }], script)).toBeNull();
    expect(matchContract([bad], script)).toBeNull();
    expect(matchContract([{...bad, verified:false, linked:[worker]}], script)).toBeNull();
    expect(matchContract([{...bad, compiled_template_hash:pin, checks:[{ok:false}]}], script)).toBeNull();
    expect(matchContract([{...bad, compiled_template_hash:pin, checks:archive.checks}], script)).not.toBeNull();
  });
  it('uses the exact accepted outpoint and rejects another output or ID', () => {
    expect(acceptedOutput(tx,txid,2)).toBe(tx.outputs[0]);
    expect(acceptedOutput(tx,txid,0)).toBeNull();
    expect(acceptedOutput(tx,other,2)).toBeNull();
    expect(acceptedOutput({ ...tx, is_accepted: false },txid,2)).toBeNull();
    expect(acceptedOutput({ ...tx, outputs: [...tx.outputs,tx.outputs[0]] },txid,2)).toBeNull();
    expect(instanceIndex(row)).toBeNull();
    expect(instanceIndex({ ...row, genesis_outpoint_index: 2 })).toBe(2);
    expect(instanceIndex({ ...row, genesis_tx_id: txid })).toBe(0);
    for (const bad of [false,null,undefined,-1,1.1,'1.2','1e2','02',4294967296]) expect(outputIndex(bad)).toBeNull();
  });
  it('requires exact source compiler identity, lock, genesis digest and declared state extent', () => {
    expect(checkedCompilation(build,pin).lock).toBe(lock);
    for (const change of [{compiler_sha256:''},{compiler:'argent'},{compiler_release:'latest'},{p2sh_script_hex:'51'},{success:false}]) {
      expect(checkedCompilation({ ...build, ...change },pin)).toBeNull();
    }
    expect(instanceLock(build,pin,row)).toBe(lock);
    expect(instanceLock(build,pin,{ ...row,redeem_hex:'010252' })).toBeNull();
    expect(instanceLock(build,pin,{ ...row,template_hash:other })).toBeNull();
    expect(instanceLock(build,pin,{ ...row,genesis_tx_id:txid })).toBeNull();
    expect(instanceLock({ ...build,abi:null },pin,row)).toBeNull();
    expect(instanceLock({ ...build,abi:null },pin,{ ...row,redeem_hex:script })).toBe(lock);
  });
  it('never rounds constructor bytes, numbers, indexes or sompi', () => {
    const params = [{ type:'int',name:'n' },{ type:'byte[2]',name:'b' }];
    const valid = { n:2,b:[1,2] };
    expect(ctorArgsFor(params, valid)).toHaveLength(2);
    for (const change of [{n:1.9},{n:true},{n:'9007199254740993'},{b:[1]},{b:[0,-1]},{b:[256,0]}]) {
      expect(ctorArgsFor(params,{ ...valid,...change })).toBeNull();
    }
    expect(asSompi('18446744073709551615')).toBe('18446744073709551615');
    expect(asSompi('18446744073709551616')).toBeNull();
    expect(asSompi(9007199254740992)).toBeNull();
    expect(kasOfSompi('18446744073709551615')).toBe('184,467,440,737.09551615 KAS');
    expect(kasOfSompi(-1)).toBe('-0.00000001 KAS');
  });
  it('stops at ambiguous parents, follows authorizing inputs and keeps fee unknown without values', () => {
    const inputs=[0,1].map((index)=>({index,previous_outpoint_hash:String(index+1).repeat(64),previous_outpoint_index:'3'}));
    const incoming = { ...tx,inputs };
    const ambiguous = historyStep(incoming,point,genesis,cid);
    expect(ambiguous.previous).toBeNull();
    expect(ambiguous.fee).toBeNull();
    expect(ambiguous.value).toBe('18446744073709551615');
    const chosen = { ...incoming, outputs: [{...tx.outputs[0],covenant_id:cid,covenant_authorizing_input:'1'}] };
    expect(historyStep(chosen,point,genesis,cid).previous).toMatchObject({txid:'2'.repeat(64),index:3});
    expect(()=>historyStep(chosen,point,genesis,other)).toThrow(/different covenant/);
  });
  it('withholds fees for an otherwise valid receipt with missing output positions', () => {
    const inputs=[{index:0,previous_outpoint_hash:'1'.repeat(64),previous_outpoint_index:'3'}];
    const incoming = { ...tx,inputs };
    const simple={ ...incoming, outputs:[{...tx.outputs[0],amount:'101'}],
      inputs:[{...inputs[0],previous_outpoint_resolved:{amount:'110'}}] };
    expect(historyStep(simple,point,genesis,cid).fee).toBeNull();
  });
  it('calculates the exact fee when every position is present', () => {
    const simple = { ...tx, outputs:[{...tx.outputs[0],amount:'101',index:0}],
      inputs:[{index:0,previous_outpoint_hash:'1'.repeat(64),previous_outpoint_index:'3',previous_outpoint_resolved:{amount:'110'}}] };
    expect(historyStep(simple,{...point,index:0},genesis,cid).fee).toBe('9');
  });
  it('coalesces reads and never caches failed or misattributed lookups',async()=>{
    const fetchImpl=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({...tx,transaction_id:other})})
      .mockResolvedValue({ok:true,json:async()=>tx});
    const read=makeTransactionReader('https://index.invalid',fetchImpl);
    await expect(read(txid)).rejects.toThrow(/acceptance/);
    const [a,b]=await Promise.all([read(txid),read(txid)]);
    expect(a).toBe(b);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
