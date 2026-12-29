import { afterEach, expect, it, vi } from 'vitest';
import { readTreasury, treasuryBalance, treasuryHistory, treasuryInflow } from './treasuryReads.js';
import { pacedFetch } from './edgeReadPace.js';

vi.mock('./edgeReadPace.js', () => ({ pacedFetch: vi.fn(), isNodeBusy: status => status === 503 }));

const tx = '1c'.repeat(32);
const payment = { event_type:'tier_upgraded', covenant_id:tx, network:'mainnet', detail:'PRO', amount_kaspa:15 };
const stats = summary => Response.json({ network:'mainnet', summary });
const history = (...events) => treasuryHistory(Response.json({ events }));
const legacy = token => new Response('{"summary":{"treasury_inflow_kas":'+token+'}}');

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('binds a u64 balance to the expected address and network without Number loss', async () => {
  const valid = { network:'mainnet', address:'expected', balance:0 };
  const read = delta => treasuryBalance(Response.json({ ...valid, ...delta }), 'expected');
  expect(await read({})).toBe(0n);
  expect(await treasuryBalance(new Response('{"network":"mainnet","address":"expected","balance":9007199254740993}'), 'expected')).toBe(9007199254740993n);
  expect(await read({ balance:'18446744073709551615' })).toBe(18446744073709551615n);
  for (const delta of [{address:'foreign'}, {network:'other'}, {network:undefined}, {balance:-1}, {balance:0.1},
    {balance:'18446744073709551616'}, {error:'failed'}, {success:false}, {stale:true}]) {
    expect(await read(delta)).toBeNull();
  }
  expect(await treasuryBalance(Response.json(valid,{status:500}), 'expected')).toBeNull();
});

it('uses the exact cumulative sum including zero and refuses to replace malformed exact evidence', async () => {
  const read = treasury_inflow_sompi => treasuryInflow(stats({ treasury_inflow_kas:11, treasury_inflow_sompi }));
  expect(await read('0')).toBe(0n);
  expect(await read('18446744073709551616')).toBe(18446744073709551616n);
  for (const bad of [false, null, '', '12.3', '010', -1, '1'.repeat(39)]) expect(await read(bad)).toBeNull();
  const summary = { treasury_inflow_kas: 11 };
  for (const error of [{network:'all'},{ok:false},{error:'invalid'},{stale:true}]) {
    expect(await treasuryInflow(Response.json({summary, ...error}))).toBeNull();
  }
  expect(await treasuryInflow(Response.json({summary}, {status:500}))).toBeNull();
});

it('keeps eight legacy places and rejects malformed or sub-sompi input', async () => {
  for (const [token, expected] of [['1e-8',1n], ['300.00000001',30000000001n], ['1.2e-7',12n],
    ['0.000000009',null], ['1.000000000000000001',null], ['-1',null], ['1e-9',null]]) {
    expect(await treasuryInflow(legacy(token))).toBe(expected);
  }
});

it('separates no events from unavailable history and never manufactures receipt amounts', async () => {
  expect(await history({event_type:'deployed'})).toEqual([]);
  expect(await history(payment, payment)).toBe(false);
  for (const delta of [{network:'other'}, {covenant_id:'invalid'}, {error:'error'}, {detail:null}]) {
    expect(await history({...payment, ...delta})).toBe(false);
  }
  expect(await treasuryHistory(Response.json({events:[]},{status:500}))).toBe(false);
  expect(await history(payment)).toMatchObject([{sompi:1500000000n}]);
  expect(await history({...payment, amount_sompi:null})).toMatchObject([{sompi:null}]);
  expect(await history({...payment, amount_sompi:'9007199254740993'})).toMatchObject([{sompi:9007199254740993n}]);
});

it('cancels the previous view and ignores late completion after cancellation or body timeout', async () => {
  vi.useFakeTimers();
  for (const cancel of [true,false]) {
    const receive = vi.fn();
    let finish;
    const body = new Promise(resolve => { finish = resolve; });
    pacedFetch.mockResolvedValueOnce({ok:true});
    const stop = readTreasury('/test', () => body, receive, () => 'unavailable');
    const signal = pacedFetch.mock.calls.at(-1)[1].signal;
    await vi.advanceTimersByTimeAsync(1);
    if (cancel) stop();
    await vi.advanceTimersByTimeAsync(30000);
    expect(signal.aborted).toBe(true);
    finish(123n);
    await vi.advanceTimersByTimeAsync(1);
    expect(receive.mock.calls).toEqual(cancel ? [] : [['unavailable']]);
  }
});
