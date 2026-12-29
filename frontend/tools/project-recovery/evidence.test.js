import { afterEach, describe, expect, it, vi } from 'vitest';
import { matchSingleCoin, readProjectEvidence, MAX_RECORD } from './evidence.js';
import { groupSpend, readGroupProject } from './group.js';
import { example, exportProject, simulationKeys } from '../../src/lib/logicProject.js';
import { encodeKaspaAddress } from '../../src/lib/multiparty/kaspaAddress.js';
import { hexToBytes } from '@noble/hashes/utils';

const sample = () => ({
  network:'mainnet',
  observation:{schema:'covex.unspent.v1',tipHash:'cd'.repeat(32),tipDaaScore:'9007199254740993',
    observedAtMs:Date.now(),synced:true},
  coins:[{txid:'ab'.repeat(32),index:5,amountSompi:'9007199254740993',version:0,
    scriptHex:'aa20'+'ef'.repeat(32)+'87',isCoinbase:false,covenantId:null,unspent:true,blockDaaScore:'9007199254740992'}],
});
afterEach(()=>vi.useRealTimers());

describe('Independent observations for offline project recovery',()=>{
  it('requires one exact coin and permits either manual form of a version zero locking script',()=>{
    const record = sample(), row = record.coins[0], text = JSON.stringify(record);
    expect(matchSingleCoin(text,row).summary).toContain(record.observation.tipHash);
    expect(matchSingleCoin(text,{...row,scriptHex:'0000'+row.scriptHex}).summary).toContain(record.observation.tipDaaScore);
    for(const delta of [{index:4},{txid:'12'.repeat(32)},{amountSompi:'9007199254740992'},
      {scriptHex:'aa20'+'12'.repeat(32)+'87'}]) {
      expect(()=>matchSingleCoin(text,{...row,...delta})).toThrow(/differs/);
    }
    expect(()=>readProjectEvidence(text,2)).toThrow();
    record.coins.push({...row});
    expect(()=>readProjectEvidence(JSON.stringify(record),2)).toThrow(/repeats/);
  });
  it.each([
    ['no observation', data=>delete data.observation],
    ['no synced state', data=>delete data.observation.synced],
    ['unsynchronized', data=>data.observation.synced=false],
    ['wrong network', data=>data.network='testnet'],
    ['invalid schema', data=>data.observation.schema='covex.unspent.v2'],
    ['invalid tip', data=>data.observation.tipHash='00'.repeat(32)],
    ['timestamp string', data=>data.observation.observedAtMs=String(Date.now())],
    ['date too new', data=>data.observation.observedAtMs+=900000],
    ['date too old', data=>data.observation.observedAtMs-=900000],
    ['too large tip', data=>data.observation.tipDaaScore='18446744073709551616'],
    ['coin above tip', data=>data.coins[0].blockDaaScore='9007199254740994'],
    ['no previous score', data=>delete data.coins[0].blockDaaScore],
    ['spent', data=>data.coins[0].unspent=false],
    ['missing status', data=>delete data.coins[0].unspent],
    ['unknown field', data=>data.coins[0].spent=true],
    ['changed binding', data=>data.coins[0].covenantId='ab'.repeat(32)],
    ['coinbase', data=>data.coins[0].isCoinbase=true],
    ['decimal index', data=>data.coins[0].index=0.1],
    ['unknown version', data=>data.coins[0].version=1],
    ['rounded amount', data=>data.coins[0].amountSompi=10],
  ])('refuses %s', (_name, update)=>{
    const data=sample();update(data);
    expect(()=>readProjectEvidence(JSON.stringify(data),1)).toThrow();
  });
  it('refuses duplicate fields, noncanonical numbers and oversized JSON',()=>{
    const text=JSON.stringify(sample());
    for(const corrupt of [
      text.replace('"unspent":true','"unspent":false,"unspent":true'),
      text.replace('"index":5','"index":5.0000000000000000001'),
      text.replace('"synced":true','"synced":false,"s\\u0079nced":true'),
      ' '.repeat(MAX_RECORD)+text,
    ]) expect(()=>readProjectEvidence(corrupt,1)).toThrow();
  });
  it('invalidates an observation permanently on clock rollback and at the exact deadline',()=>{
    vi.useFakeTimers();
    const data = sample();
    const {snapshot}=readProjectEvidence(JSON.stringify(data),1);
    vi.setSystemTime(data.observation.observedAtMs+899999);
    snapshot.assertCurrent();
    vi.setSystemTime(data.observation.observedAtMs+900000);
    expect(snapshot.assertCurrent).toThrow(/expired/);
    vi.setSystemTime(data.observation.observedAtMs);
    expect(snapshot.assertCurrent).toThrow(/expired/);
    const restarted = readProjectEvidence(JSON.stringify(data),1).snapshot;
    vi.setSystemTime(data.observation.observedAtMs-1);
    expect(restarted.assertCurrent).toThrow(/clock/);
    vi.setSystemTime(data.observation.observedAtMs+1);
    expect(restarted.assertCurrent).toThrow(/clock/);
  });
  it('retires current reviews once when a delayed timer loses the race to an action',()=>{
    vi.useFakeTimers();
    const data = sample();
    const {snapshot}=readProjectEvidence(JSON.stringify(data),1);
    const changed = vi.fn(), closed = vi.fn();
    snapshot.watch(closed)();
    snapshot.watch(changed);
    vi.setSystemTime(data.observation.observedAtMs-1);
    expect(snapshot.assertCurrent).toThrow(/clock/);
    expect(changed).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/clock/));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(900001);
    expect(snapshot.assertCurrent).toThrow(/expired/);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
  });
  it('does not re-enable a timed out review after the system clock is corrected',()=>{
    vi.useFakeTimers();
    const data = sample();
    const {snapshot}=readProjectEvidence(JSON.stringify(data),1);
    const changed = vi.fn();
    snapshot.watch(changed);
    vi.advanceTimersByTime(899999);
    expect(changed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(changed).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/expired/));
    vi.setSystemTime(data.observation.observedAtMs+1);
    expect(snapshot.assertCurrent).toThrow(/expired/);
    expect(()=>snapshot.watch(changed)).toThrow(/expired/);
  });
  it('keeps the unsigned identity stable on a fresh recheck and blocks stale grouped operations',()=>{
    vi.useFakeTimers();
    const keys = simulationKeys().pub;
    const project = example('vault','mainnet');
    project.actors.forEach(x=>{x.publicKey=keys[x.id];});
    const source=exportProject(project),recipient=encodeKaspaAddress(hexToBytes(keys.d));
    const data=sample();
    data.coins[0].scriptHex=readGroupProject(source).program.lock;
    data.coins[0].amountSompi='100000000';
    data.coins.push({...data.coins[0],index:6});
    const rows=data.coins.map(({txid,index,amountSompi})=>({source,branch:0,txid,index,amountSompi}));
    const open=()=>groupSpend(rows,JSON.stringify(data),recipient);
    const first=open();
    const command=first.request(first.wanted[0],first.id);
    expect(command.options.signInputs.map(i=>i.index)).toEqual([0,1]);
    expect(JSON.stringify(command)).not.toContain(data.observation.tipHash);
    vi.setSystemTime(data.observation.observedAtMs+900000);
    for (const action of [()=>first.request(first.wanted[0],first.id),()=>first.merge('{}'),
      ()=>first.partial(first.id),()=>first.assemble({},first.id),open]) expect(action).toThrow(/expired/);
    data.observation.observedAtMs=Date.now();
    data.observation.tipHash='da'.repeat(32);
    data.coins.reverse();
    const refreshed=open();
    expect(refreshed.id).toBe(first.id);
    expect(refreshed.review).toEqual(first.review);
    data.coins[1].unspent=false;
    expect(open).toThrow(/spent/);
  });
});
