import fundingFixture from '../../../backend/tests/fixtures/reviewed-funding.json';
import { describe, it, expect, vi } from 'vitest';
import { deployPlan, deployOpts, encodeKaspaAddress, signDigests } from './redeemer/__tests__/walletSignerFixtures.js';
import { deployPlanSighashes } from './redeemer/spendSighash.js';
import { prepareFunding, reviewedFunding, submitPreparedDeploy } from './deploySubmission.js';
import { fundingAmount, exactKasFromSompi } from './deployQuote.js';
import { createPendingChain } from '../wallet/core/pendingChain.js';

function setup() {
  const plan = deployPlan();
  const intent = deployOpts(plan);
  const bytes = plan.outputs[0].script_public_key_hex.slice(8, -2).match(/../g).map(h => parseInt(h, 16));
  const address = encodeKaspaAddress('kaspa', 8, Uint8Array.from(bytes));
  const prep = { success: true, session_id: 'mock', deploy_plan: plan,
    redeem_script_hex: plan.redeem_hex, p2sh_address: address, stake_sompi: intent.stakeSompi };
  const signatures = signDigests(deployPlanSighashes(plan, intent));
  const { transaction, txid } = reviewedFunding(prep, intent);
  const receipt = { success: true, deploy_tx_id: txid, outpoint: txid + ':0', p2sh_address: address,
    locked_sompi: intent.stakeSompi, locked_kas_exact: exactKasFromSompi(intent.stakeSompi), redeem_script_hex: plan.redeem_hex };
  const chain = createPendingChain();
  const submit = (fetchImpl, opts) => submitPreparedDeploy('/mock', prep, intent, signatures, { chain, fetchImpl, ...opts });
  return { prep, intent, signatures, transaction, txid, receipt, chain, submit };
}

describe('decimal amounts and locally matched P2SH funding', () => {
  it('refuses rounded or partial KAS amounts before signing', () => {
    for (const amount of ['0', '1e5', '12kas', '10.123456789', '90071992.54740992', [1], true]) {
      expect(() => fundingAmount(amount)).toThrow();
    }
    expect(fundingAmount('90071992.54740991')).toEqual({ stakeKas: '90071992.54740991', stakeSompi: Number.MAX_SAFE_INTEGER });
    expect(fundingAmount('0.00000001').stakeSompi).toBe(1);
    expect(() => fundingAmount('0.99999999', 100000000n)).toThrow(/at least/);
  });
  it('verifies a two-input transaction, sends the reviewed signatures once, and retains accepted change', async () => {
    const { signatures, receipt, submit, transaction, chain, txid } = setup();
    expect({ transaction, txid }).toEqual(fundingFixture);
    const send = vi.fn(async () => Response.json(receipt));
    await expect(submit(send)).resolves.toEqual(receipt);
    expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({ session_id: 'mock', signatures });
    expect(chain.merge(transaction.outputs[1].scriptPublicKey.scriptPublicKey, [])[0]).toMatchObject({ txid, index: 1, pending: true });
    await expect(submit(send)).rejects.toThrow(/already in use/);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it.each([
    {tx_id:'99'.repeat(32)}, {submitted:'false'}, {accepted:0}, {rejected:true},
    { success: false }, { deploy_tx_id: 'f'.repeat(64) }, { transactionId: 'e'.repeat(64) },
    { outpoint: null }, { redeem_script_hex: '51' }, { p2sh_address: 'another' },
    { locked_sompi: 42 }, { locked_kas_exact: '10.000000001' },
  ])('does not trust a conflicting server reply %j', async (edit) => {
    const { submit, receipt, txid, chain, transaction } = setup();
    const send = vi.fn(async () => Response.json({ ...receipt, ...edit }));
    await expect(submit(send)).rejects.toMatchObject({ outcomeUnknown: true, txid });
    expect(() => chain.assertAvailable(transaction.inputs)).toThrow(/already in use/);
    expect(chain.merge(transaction.outputs[0].scriptPublicKey.scriptPublicKey, [])).toEqual([]);
    await expect(submit(send)).rejects.toThrow(/already in use/);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('blocks competing sends while the first one is in flight, then reconciles a lost reply as unknown', async () => {
    const { submit, txid } = setup();
    let fail;
    const pending = new Promise((_, no) => { fail = no; });
    const send = vi.fn(() => pending);
    const first = submit(send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await expect(submit(send)).rejects.toThrow(/already in use/);
    fail(new Error('offline'));
    await expect(first).rejects.toMatchObject({ txid, outcomeUnknown: true });
    expect(send).toHaveBeenCalledOnce();
  });
  it('never sends after cancellation, a changed review, or a wrong signature', async () => {
    const { submit, signatures, prep } = setup();
    const send = vi.fn();
    const controller = new AbortController();
    controller.abort();
    await expect(submit(send, { signal: controller.signal })).rejects.toThrow(/cancelled/);
    await expect(submit(send, { requireCurrent: () => { throw new Error('Changed account'); } })).rejects.toThrow(/account/);
    signatures[0].signature_hex = signatures[1].signature_hex;
    await expect(submit(send)).rejects.toThrow(/signature/i);
    prep.stake_sompi += 1;
    await expect(submit(send)).rejects.toThrow(/amount/);
    expect(send).not.toHaveBeenCalled();
  });
  it('aborts an unresponsive request and discards late receipts', async () => {
    const { submit, receipt, txid } = setup();
    vi.useFakeTimers();
    try {
      let resolve;
      const send = vi.fn(() => new Promise(ok => { resolve = ok; }));
      const test = expect(submit(send)).rejects.toMatchObject({ outcomeUnknown: true, txid });
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      await vi.advanceTimersByTimeAsync(25001);
      await test;
      expect(send.mock.calls[0][1].signal.aborted).toBe(true);
      resolve(Response.json(receipt));
      await expect(submit(send)).rejects.toThrow(/already in use/);
    } finally { vi.useRealTimers(); }
  });
});

describe('Funding preparation stops before approval', () => {
  it.each(['headers','body'])('bounds the %s even with transport cancellation unavailable', async stage => {
    vi.useFakeTimers();
    const held=Promise.withResolvers();
    try {
      const fetchImpl=vi.fn(()=>stage==='headers'?held.promise:{ok:true,json:()=>held.promise});
      const result=expect(prepareFunding('/local',{}, {fetchImpl})).rejects.toThrow(/expired/);
      await vi.advanceTimersByTimeAsync(15001);
      await result;
      expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally { held.resolve({success:true}); vi.useRealTimers(); }
  });

  it('cancels without a second request',async()=>{
    const c=new AbortController();
    const fetchImpl=vi.fn(()=>new Promise(()=>{}));
    const result=prepareFunding('/local',{}, {fetchImpl,signal:c.signal});
    c.abort();
    await expect(result).rejects.toMatchObject({name:'AbortError'});
    expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

it('retains a creator receipt after a lost reply across fresh input journals', async()=>{
  const rows=new Map();
  vi.stubGlobal('localStorage',{getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)});
  try {
    const first=setup();
    first.intent.creatorFunding=true;
    const lost=vi.fn(async()=>{throw new Error('offline');});
    await expect(first.submit(lost)).rejects.toMatchObject({outcomeUnknown:true,txid:first.txid});
    const second=setup();
    second.intent.creatorFunding=true;
    await expect(second.submit(lost)).rejects.toMatchObject({outcomeUnknown:true,txid:first.txid});
    expect(lost).toHaveBeenCalledOnce();
    expect([...rows.values()]).toEqual([first.txid]);
  } finally { vi.unstubAllGlobals(); }
});

const stale = {
  error: 'Chain freshness could not be verified. No transaction submitted. Refresh chain status before another attempt.',
  success: false, accepted: false, submitted: false,
};
it('keeps the input reserved on ambiguous freshness replies', async () => {
  for (const [text, status] of [
    [JSON.stringify(stale), 504],
    [JSON.stringify({ ...stale, accepted: true }), 200],
    [JSON.stringify({ ...stale, tx_id: 'fa'.repeat(32) }), 200],
    ['{"submitted":true,' + JSON.stringify(stale).slice(1), 200],
    [JSON.stringify({ ...stale, error: 'No transaction submitted.' }), 200],
  ]) {
    const { submit } = setup();
    const send = vi.fn(async () => new Response(text, { status }));
    await expect(submit(send)).rejects.toMatchObject({ outcomeUnknown:true });
    await expect(submit(send)).rejects.toThrow(/already in use/);
    expect(send).toHaveBeenCalledOnce();
  }
});
it('clears only this creator receipt after a verified pre-dispatch refusal', async () => {
  const rows = new Map();
  vi.stubGlobal('localStorage', {
    getItem: k => rows.get(k) ?? null,
    setItem: (k,v) => rows.set(k,v),
    removeItem: k => rows.delete(k),
  });
  try {
    const { submit, chain, intent, transaction } = setup();
    intent.creatorFunding = true;
    const send = vi.fn(async () => Response.json(stale));
    await expect(submit(send)).rejects.toMatchObject({ message:stale.error, nodeVerdict:true });
    expect(() => chain.assertAvailable(transaction.inputs)).not.toThrow();
    expect(rows.size).toBe(0);
    expect(send).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});
