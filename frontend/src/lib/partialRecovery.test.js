import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { reviewPartial } from './partialRecovery.js';
import { samplePartial } from './partialRecovery.fixture.js';
import { canonical, partialId } from './platform/partialSpend.js';

const sample = samplePartial();
const { spendText, evidenceText, key, signatureFile, signedCopy } = sample;
const open = () => reviewPartial(spendText, evidenceText);

function edited(edit) {
  const p = JSON.parse(spendText);
  const tx = JSON.parse(p.unsigned);
  const evidence = JSON.parse(evidenceText);
  edit(tx, evidence);
  p.unsigned = canonical(tx);
  p.id = evidence.spendId = partialId(p.unsigned);
  return () => reviewPartial(JSON.stringify(p), JSON.stringify(evidence));
}

describe('offline Co-sign reconstruction', () => {
  it('rebuilds two real Treasury fixture inputs with separate 2 of 3 thresholds and one fee coin', () => {
    const start = open();
    expect(start.needed).toBe(5);
    expect(start.counts.map(c => c.min)).toEqual([2,2]);
    expect(start.fee).toBe('3000000');
    expect(start.request(key('alice')).options.signInputs.map(s => s.index)).toEqual([0,1]);
    expect(start.request(key('payer')).options.signInputs).toEqual([{ index:2, sighashType:1 }]);
    const one = start.merge(signatureFile('alice'));
    expect(() => one.checkBody()).toThrow(/Additional signatures/);
    const two = one.merge(signedCopy('carol'));
    expect(two.needed).toBe(1);
    const complete = two.merge(signatureFile('payer'));
    const rebuilt = reviewPartial(JSON.stringify(complete.partial()), evidenceText);
    const body = rebuilt.checkBody();
    expect(body.check_only).toBe(true);
    expect(body.transaction.inputs).toHaveLength(3);
    expect(body.transaction.outputs[0].amount).toBe('297000000');
    expect(body.transaction.inputs[2].signatureScript).toHaveLength(132);
    expect(body.source_addresses[2]).toBe(start.inputs[2].address);
    expect(start.needed).toBe(5);
  });
  it('does not request surplus signatures on a slot whose quorum has been met', () => {
    const forFirst = role => {
      const file = JSON.parse(signatureFile(role));
      file.signatures = file.signatures.filter(s => s.index === 0);
      return JSON.stringify(file);
    };
    const merged = open().merge(forFirst('alice')).merge(forFirst('bob'));
    expect(merged.request(key('carol')).options.signInputs.map(s => s.index)).toEqual([1]);
    expect(merged.needed).toBe(3);
  });
  it('refuses different, duplicate or invalid responses without mutating the working file', () => {
    const one = open().merge(signatureFile('alice'));
    expect(() => one.merge(signedCopy('alice'))).toThrow(/conflicts|No new/);
    const wrong = JSON.parse(signatureFile('bob'));
    wrong.id = 'ff'.repeat(32);
    expect(() => one.merge(JSON.stringify(wrong))).toThrow(/different spend/);
    const bad = JSON.parse(signatureFile('bob'));
    bad.signatures[1].signatureHex = '00'.repeat(64);
    expect(() => one.merge(JSON.stringify(bad))).toThrow(/does not verify/);
    const badCopy = JSON.parse(signedCopy('carol'));
    badCopy.sigs[0] = '00'.repeat(64);
    expect(() => one.merge(JSON.stringify(badCopy))).toThrow(/invalid/);
    expect(one.needed).toBe(3);
  });
  it.each([
    ['unexpected fields', u => { u.slots[2].index = 42; }],
    ['wrong DAA format', u => { u.tx.inputs[1].utxo.blockDaaScore = 'NaN'; }],
    ['new covenant binding', u => { u.meta.genesis_ids = { 0:'cc'.repeat(32) }; }],
    ['network', (_u,c) => { c.network = 'testnet'; }],
    ['wrong amount', (_u,c) => { c.coins[0].amountSompi = '10'; }],
    ['repeated coin', (_u,c) => { c.coins[1].index = 0; }],
    ['wrong lock', (_u,c) => { c.coins[1].scriptHex = '51'; }],
    ['wrong redeem', u => { const i = u.tx.inputs[1]; i.signatureScript = i.signatureScript.slice(0,-2) + '51'; }],
    ['unsafe fee', u => { u.tx.outputs[0].value = '12000000'; }],
    ['unsafe sequence', u => { u.tx.inputs[0].sequence = '9007199254740993'; }],
    ['hidden argument', u => { u.tx.inputs[1].signatureScript += '05' + '99'.repeat(5); }],
    ['different signer', u => { u.slots[2].signer = key('payee'); }],
    ['double-counted signer', u => { u.slots[0].signer = u.slots[1].signer; }],
    ['different binding', u => { u.tx.outputs[0].covenant = { authorizingInput:1, covenantId:'ee'.repeat(32) }; }],
    ['alternate commitment', u => { u.slots[1].sighash = 4; }],
    ['surprise payload', u => { u.tx.payload = '00'; }],
  ])('refuses an altered or unsupported %s even with a recomputed file ID', (_name, update) => {
    expect(edited(update)).toThrow();
  });
});

// Independent execution of all three inputs. This test encoder is only for
// the unbound synthetic fixture, using backend/src/toccata_oracle.rs replay_blob_v2.
const replay = process.env.COVEX_TOCCATA_REPLAY2 || '../backend/toccata-engine/target/debug/toccata-replay2';
function runInput(tx, index) {
  const num = (value, size) => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt(value));
    return bytes.subarray(0, size);
  };
  const hex = h => Buffer.from(h, 'hex');
  const data = h => [num(h.length / 2, 4), hex(h)];
  const prev = JSON.parse(JSON.parse(spendText).unsigned).tx.inputs;
  const wire = Buffer.concat([
    num(tx.version, 2), num(tx.lockTime, 8), ...data(tx.payload), num(tx.inputs.length, 2),
    ...tx.inputs.flatMap((i, k) => {
      const coin = prev[k].utxo;
      return [
        hex(i.previousOutpoint.transactionId), num(i.previousOutpoint.index, 4), num(i.sequence, 8),
        num(i.sigOpCount, 1), num(1, 1), num(i.computeBudget, 2), ...data(i.signatureScript),
        num(coin.amount, 8), num(0, 2), ...data(coin.scriptPublicKey.slice(4)),
        num(coin.blockDaaScore, 8), num(0, 1), num(0, 1),
      ];
    }),
    num(tx.outputs.length, 2),
    ...tx.outputs.flatMap(o => [num(o.amount, 8), num(0, 2), ...data(o.scriptPublicKey.scriptPublicKey), num(0, 1)]),
    num(index, 2),
  ]);
  const result = spawnSync(replay, ['replay2-stdin'], { input:wire, timeout:5000, stdio:'pipe', env:{} });
  if (result.error || ![0,1].includes(result.status)) throw Error('Could not run the local replay engine.');
  return result.status === 0;
}

it.skipIf(!existsSync(replay))('executes both Treasury witnesses and the fee signature in the local VM and rejects changed payments', () => {
  const finished = open().merge(signatureFile('alice')).merge(signedCopy('carol')).merge(signatureFile('payer'));
  const { transaction } = finished.checkBody();
  for (const index of [0,1,2]) expect(runInput(transaction, index)).toBe(true);
  transaction.outputs[0].amount = String(BigInt(transaction.outputs[0].amount) - 1n);
  for (const index of [0,1,2]) expect(runInput(transaction, index)).toBe(false);
});

describe('O4 and D6 current offline evidence',()=>{
  it('refuses old evidence without an independently observed unspent snapshot',()=>{
    const old=JSON.parse(evidenceText);
    delete old.observation;
    for(const c of old.coins) { delete c.unspent; delete c.blockDaaScore; }
    expect(()=>reviewPartial(spendText,JSON.stringify(old))).toThrow(/current|fresh|unspent/i);
  });
  it('rejects duplicate keys in the spend, independent status, coin amount and signature reply',()=>{
    const duplicate=(text,key,value)=>text.replace('{','{"'+key+'":'+JSON.stringify(value)+',');
    expect(()=>reviewPartial(duplicate(spendText,'id','ff'.repeat(32)),evidenceText)).toThrow();
    expect(()=>reviewPartial(spendText,duplicate(evidenceText,'network','testnet'))).toThrow();
    expect(()=>reviewPartial(spendText,evidenceText.replace('"amountSompi":','"amountSompi":"1","amountSompi":'))).toThrow();
    expect(()=>reviewPartial(spendText,evidenceText.replace('"index":0','"index":0.0000000000000000000000'))).toThrow();
    expect(()=>open().merge(duplicate(signatureFile('alice'),'signatures',[]))).toThrow();
  });
  it.each(['spent contract','spent fee','missing status','old','future','offline','no tip','wrong score','outdated tip','unknown version'])(
    'rejects %s without losing the source',mode=>{
      const data=JSON.parse(evidenceText);
      const observation=data.observation;
      if(mode==='spent contract') data.coins[0].unspent=false;
      if(mode==='spent fee') data.coins[2].unspent=false;
      if(mode==='missing status') delete data.coins[1].unspent;
      if(mode==='old') observation.observedAtMs=Date.now()-900001;
      if(mode==='future') observation.observedAtMs=Date.now()+60000;
      if(mode==='offline') observation.synced=false;
      if(mode==='no tip') observation.tipHash='00'.repeat(32);
      if(mode==='wrong score') data.coins[0].blockDaaScore='999';
      if(mode==='outdated tip') observation.tipDaaScore='1';
      if(mode==='unknown version') observation.schema='future';
      expect(()=>reviewPartial(spendText,JSON.stringify(data))).toThrow();
      expect(open().needed).toBe(5);
    });
  it('expires request, merge and final actions while preserving the original signed file',()=>{
    const clock=vi.spyOn(Date,'now');
    try {
      const now=Date.now();
      clock.mockReturnValue(now);
      const start=open();
      const done=start.merge(signatureFile('alice')).merge(signedCopy('carol')).merge(signatureFile('payer'));
      const original=JSON.stringify(done.partial());
      clock.mockReturnValue(now+900000);
      expect(()=>start.request(key('alice'))).toThrow(/expired/i);
      expect(()=>start.merge(signatureFile('alice'))).toThrow(/expired/i);
      expect(()=>done.checkBody()).toThrow(/expired/i);
      expect(JSON.stringify(done.partial())).toBe(original);
      clock.mockReturnValue(now);
      expect(()=>done.checkBody()).toThrow(/expired|clock/i);
      const refreshed=JSON.parse(evidenceText);
      refreshed.observation.observedAtMs=now;
      const renewed=reviewPartial(original, JSON.stringify(refreshed));
      expect(renewed.checkBody().check_only).toBe(true);
      refreshed.coins[0].unspent=false;
      expect(()=>reviewPartial(original,JSON.stringify(refreshed))).toThrow(/spent/i);
    } finally { clock.mockRestore(); }
  });
});
