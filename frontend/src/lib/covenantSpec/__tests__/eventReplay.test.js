import { describe, expect, it } from 'vitest';
import { hexToBytes, push, bytesToHex, num8 } from '../../platform/codec.js';
import counter from '../../claim/__tests__/fixtures/compile-counter.json';
import { historyStep, p2shOf } from '../instanceProof.js';
import { indexedValues, transactionTotals } from '../indexedValues.js';
import { compareStep, describeHop, priorPublication } from '../eventReplay.js';

const id = n => n.toString(16).padStart(64, '0');
const cid = id(101);
const genesis = { txid:id(1), index:1 };
const input = (n, index = 0) => ({ index, previous_outpoint_hash:id(n), previous_outpoint_index:1 });
const receipt = (n, inputs, outputs) => ({ transaction_id:id(n), is_accepted:true, inputs, outputs });

describe('Exact historical accounting', () => {
  const valid = () => receipt(4, [
    { ...input(2, 1), previous_outpoint_resolved:{amount:'9007199254741002'} },
    { ...input(3), previous_outpoint_resolved:{amount:'10'} },
  ], [
    {index:1,script_public_key:'51',amount:'9007199254740993'},
    {index:0,script_public_key:'52',amount:'18'},
  ]);
  const fee = tx => transactionTotals(indexedValues(tx, id(4))).fee;
  it('uses exact sompi, every output and explicit positions in unsorted receipts', () => {
    const tx = valid();
    expect(fee(tx)).toBe('1');
    tx.outputs[1].amount='19';
    expect(fee(tx)).toBe('0');
  });
  it.each([
    ['missing acceptance', tx => { tx.is_accepted=false; }],
    ['wrong transaction', tx => { tx.transaction_id=id(5); }],
    ['duplicate input', tx => { tx.inputs[1].previous_outpoint_hash=id(2); }],
    ['repeated output index', tx => { tx.outputs[0].index=0; }],
    ['missing position', tx => { delete tx.inputs[0].index; }],
    ['missing output value', tx => { delete tx.outputs[0].amount; }],
    ['unsafe integer', tx => { tx.inputs[0].previous_outpoint_resolved.amount=9007199254741002; }],
    ['fractional', tx => { tx.inputs[1].previous_outpoint_resolved.amount='1.1'; }],
    ['inconsistent input total', tx => { tx.outputs[1].amount=20; }],
    ['truncated count', tx => { tx.inputs_count=3; }],
    ['wrong resolved reference', tx => { tx.inputs[0].previous_outpoint_resolved.index=0; }],
    ['missing fee input value', tx => { delete tx.inputs[1].previous_outpoint_resolved; }],
    ['oversized view', tx => { tx.outputs = Array.from({length:257},(_,index) => ({index,script_public_key:'51',amount:'1'})); }],
  ])('does not infer a fee for %s', (_, mutate) => {
    const tx = valid(); mutate(tx);
    expect(fee(tx)).toBeNull();
  });
});

// Reuse a real compiled two-entry program. All inputs are synthetic index
// receipts. No signature is generated and no VM execution is implied.
const abi = Object.values(counter.abi.contracts)[0];
const version = {
  source_sha256:id(202), source_url:'/covenant-src/v/'+id(202)+'.sil', compiled_template_hash:id(201),
  checks:[{ok:true,want:id(202),got:id(202)}, {ok:true,want:id(201),got:id(201)}],
  verified:true, template_hash:id(201), contract:'Counter', state_fields:['count','owner'],
  prefix_hex:counter.script_hex.slice(0,2), state_len:42, suffix_hex:counter.script_hex.slice(86), abi:abi.entries,
};
const script = n => version.prefix_hex + '08' + bytesToHex(num8(n)) + counter.script_hex.slice(20);
const witness = (n, tag = abi.entries.bump.dispatch_tag) => '005104' + tag + bytesToHex(push(hexToBytes(script(n))));
const context = { versions:[version], templateHash:id(201), current:{tx_id:id(3),index:1}, redeem:script(3) };
function tx(n) {
  return receipt(n, [{...input(n-1), signature_script:witness(n-1)}], [
    {index:1,amount:String(1000-10*n),script_public_key:p2shOf(script(n)),covenant_id:cid,covenant_authorizing_input:0},
    {index:0,amount:'8',script_public_key:'51'},
  ]);
}
function load(raw, ctx = context) {
  const txid = raw.transaction_id;
  const hop = historyStep(raw,{txid,index:1},genesis,cid);
  return {...describeHop(raw,hop,ctx),txid};
}
describe('Linked event replay', () => {
  it('matches exact outpoints, witnessed selector and state bytes across three hops', () => {
    const steps = [1,2,3].map(n => load(tx(n)));
    const v = compareStep(steps[1],steps);
    expect(v.prev.code.branch).toBe('bump');
    expect(v.changed).toEqual(['count']);
    expect(v.prev.index).toBe(0);
    expect(v.successor).toBe(2);
    expect(v.delta).toBe('-10');
    expect(v.totals).toEqual({fee:'2',totalIn:'990',totalOut:'988'});
    expect(compareStep(steps[2],steps).changed).toEqual(['count']);
    expect(JSON.stringify(steps)).not.toContain('signature_script');
    expect(JSON.stringify(steps)).not.toContain(script(2));
  });
  it('withholds the fee, entry and state difference across a gap', () => {
    const steps = [load(tx(1)),load(tx(3))];
    const v = compareStep(steps[1],steps);
    expect(v.prev.code).toBeNull();
    expect(v.totals.fee).toBeNull();
    expect(v.delta).toBeNull();
    expect(v.stateChanged).toBeNull();
  });
  it('separates the event change from the network fee with an extra input before it', () => {
    const raw = tx(2);
    raw.inputs = [input(77),{...raw.inputs[0],index:1}];
    raw.outputs[0].covenant_authorizing_input = 1;
    const run = () => { const step = load(raw); return compareStep(step,[step,load(tx(1))]); };
    expect(run().totals.fee).toBeNull();
    raw.inputs[0].previous_outpoint_resolved = {amount:20};
    expect(run().totals.fee).toBe('22');
    expect(run().prev.code.branch).toBe('bump');
    expect(run().delta).toBe('-10');
    raw.inputs[1].previous_outpoint_resolved = {amount:999};
    expect(run().totals.fee).toBeNull();
    expect(run().prev).toBeNull();
  });
  it.each([
    ['different previous script', r => { r.inputs[0].signature_script = witness(4); }],
    ['wrong selector', r => { r.inputs[0].signature_script = witness(1,'ffffffff'); }],
    ['wrong arity', r => { r.inputs[0].signature_script = witness(1).slice(2); }],
    ['missing witness', r => { delete r.inputs[0].signature_script; }],
    ['trailing opcode', r => { r.inputs[0].signature_script += '76'; }],
    ['truncated script', r => { r.inputs[0].signature_script = witness(1).slice(0,-2); }],
    ['malformed authorizing input', r => { r.outputs[0].covenant_authorizing_input = 'x'; }],
    ['unavailable binding', r => { delete r.outputs[0].covenant_id; }],
    ['incomplete positions', r => { r.outputs.shift(); r.outputs[0].index=1; }],
  ])('does not attribute an entry for %s', (_, mutate) => {
    const raw = tx(2); mutate(raw);
    const step = load(raw);
    expect(compareStep(step,[load(tx(1)),step]).prev?.code?.branch || null).toBeNull();
  });
  it('requires a unique verified program and an unambiguous entry tag', () => {
    for (const versions of [[version,version], [{...version,verified:false}],
      [{...version,abi:{...abi.entries,secondBump:abi.entries.bump}}]]) {
      const step = load(tx(2), {...context,versions});
      expect(compareStep(step,[load(tx(1)),step]).prev?.code?.branch || null).toBeNull();
    }
  });
  it('does not continue into a personal wallet when the genesis output number is unavailable', () => {
    const row = historyStep(tx(1), genesis, {txid:id(1),index:null},cid);
    expect(row.previous).toBeNull();
    expect(row.isOrigin).toBe(false);
  });
});

describe('Index representations and chronology', () => {
  it('accepts a precise light previous output but refuses disagreements with resolved data', () => {
    const raw = tx(2);
    raw.inputs[0].previous_outpoint_amount = '990';
    expect(load(raw).fee).toBe('2');
    raw.inputs[0].previous_outpoint_resolved = { amount:991 };
    expect(load(raw).fee).toBeNull();
    raw.inputs[0].previous_outpoint_amount = 1.5;
    expect(load(raw).fee).toBeNull();
  });
  it('separates dated project uploads from claims about the interface used', () => {
    const log = [{kind:'ui',version:2,at:101},{kind:'deploy',rev:3,at:103},{kind:'ui',version:4,at:105}];
    expect(priorPublication(log,104500)).toEqual({upload:{number:2,time:101000},deployment:{number:3,time:103000}});
    expect(priorPublication(log,101700)).toBeNull();
    expect(priorPublication(log,99000)).toBeNull();
    expect(priorPublication(log,null)).toBeNull();
    expect(priorPublication([...log,{kind:'ui',at:101,version:5}],104000).upload).toBeNull();
  });
});
