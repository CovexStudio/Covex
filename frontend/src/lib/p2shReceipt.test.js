import spendFixture from '../../../backend/tests/fixtures/reviewed-spend.json';
import { describe, expect, it, vi } from 'vitest';
import { apiUrl } from './apiBase.js';
import { reviewedFixture } from './__tests__/spendReceiptFixture.js';
import { postSubmitSigned, prepareWalletSpend, reviewWalletSpend } from './p2shSubmit.js';
import { createPendingChain } from '../wallet/core/pendingChain.js';
import { ALT_REDEEM_HEX, OTHER_XONLY, DEPLOYER_ADDR } from './redeemer/__tests__/walletSignerFixtures.js';

const endpoint = apiUrl('/covenant/p2sh/submit-signed');
const ok = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });
function fixture(storage) {
  const { prep, body, intent } = reviewedFixture();
  const chain = createPendingChain({storage});
  const reviewed = reviewWalletSpend(prep, intent, chain);
  const receipt = { success: true, spend_tx_id: reviewed.txid, local_record: 'saved' };
  const submit = (fetchImpl, opts) => postSubmitSigned(endpoint, body, { prep, intent, reviewed, chain, fetchImpl, ...opts });
  return { prep, body, intent, chain, reviewed, receipt, submit };
}

describe('one-recipient prepared spends', () => {
  it('pins the public single-input transaction without retaining signing data', () => {
    const { reviewed } = fixture();
    const {txid, transaction} = reviewed;
    expect({txid, transaction}).toEqual(spendFixture);
  });
  it('matches Rust spend_tx_id and preserves an unsaved receipt', async () => {
    const { submit, receipt, chain, reviewed } = fixture();
    receipt.local_record = 'unsaved';
    const send = vi.fn(async () => ok(receipt));
    await expect(submit(send)).resolves.toEqual(receipt);
    expect(() => chain.assertAvailable(reviewed.transaction.inputs)).toThrow(/already in use/);
    await expect(submit(send)).rejects.toThrow(/already in use/);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it.each([
    {permission: 'network'}, {permission: 'address'}, {permission: 'tx'}, {permission: 'outpoint'},
    {permission: 'branch'}, {permission: 'fee'}, {permission: 'amount'}, {permission: 'coinAmount'},
    {permission: 'redeem'}, {permission: 'kind'}, {permission: 'signer'}, {permission: 'payload'},
    {permission: 'digest'}, {permission: 'split'}, {permission: 'lock'}, {permission: 'version'},
  ])('stops $permission disagreement before requesting any signature', ({permission}) => {
    const { intent, prep, chain } = fixture();
    const plan = prep.spend_plan;
    switch (permission) {
      case 'network': intent.networkId = 'unknown'; break;
      case 'address': intent.intendedDest = DEPLOYER_ADDR; break;
      case 'tx': intent.transactionId = 'ab'.repeat(32); break;
      case 'outpoint': intent.index = 1; break;
      case 'branch': intent.branch = 'refund'; break;
      case 'fee': plan.fee_sompi++; plan.output_amount_sompi--; break;
      case 'amount': plan.input.amount_sompi = 2 ** 53; break;
      case 'coinAmount': intent.amountSompi++; break;
      case 'redeem': intent.redeemHex = ALT_REDEEM_HEX; break;
      case 'kind': intent.kind = 'rcsv'; break;
      case 'signer': intent.signerXonly = OTHER_XONLY; prep.signer_xonly = OTHER_XONLY; break;
      case 'payload': plan.payload_hex = ''; break;
      case 'digest': prep.sighash = 'ae'.repeat(32); break;
      case 'split': prep.split = {}; break;
      case 'lock': intent.lockAddress = DEPLOYER_ADDR; break;
      case 'version': plan.version = 1; break;
    }
    expect(() => reviewWalletSpend(prep, intent, chain)).toThrow();
  });
  it('requires an independently matching funding address when no original script is stored', () => {
    const { prep, intent, chain } = fixture();
    const lockAddress = prep.p2sh_address;
    delete intent.redeemHex;
    expect(() => reviewWalletSpend(prep, intent, chain)).toThrow();
    expect(reviewWalletSpend(prep, { ...intent, lockAddress }, chain).txid).toMatch(/^[a-f0-9]{64}$/);
  });
  it.each(['invalid', 'switched', 'session', 'cancel', 'mutated', 'second', 'index'])('refuses %s after wallet return', async reason => {
    const { submit, body, prep, chain, reviewed } = fixture();
    const send = vi.fn();
    const opts = {};
    if (reason === 'invalid') body.signature_hex = body.signatures[0].signature_hex = '11'.repeat(64);
    if (reason === 'switched') opts.requireCurrent = () => { throw new Error('Changed account'); };
    if (reason === 'session') body.session_id += 'other';
    if (reason === 'cancel') opts.signal = AbortSignal.abort();
    if (reason === 'mutated') prep.spend_plan.input.index++;
    if (reason === 'second') body.signatures.push(body.signatures[0]);
    if (reason === 'index') body.signatures[0].index = 1;
    await expect(submit(send, opts)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(() => chain.assertAvailable(reviewed.transaction.inputs)).not.toThrow();
  });
  it.each(['transport', 'timeout', 'status', 'wrong id', 'missing', 'conflicting', 'malformed', 'false success'])('reserves the outpoint on %s and lets another tab detect the wait', async reason => {
    const saved = new Map();
    const storage = { getItem: key => saved.get(key), setItem: (key, val) => saved.set(key, val) };
    const { submit, receipt, reviewed, body } = fixture(storage);
    const send = vi.fn(async () => {
      if (reason === 'transport') throw new TypeError('fetch failed');
      if (reason === 'timeout') return new Promise(() => {});
      if (reason === 'status') return ok(receipt, 502);
      if (reason === 'wrong id') return ok({ ...receipt, spend_tx_id: 'a'.repeat(64) });
      if (reason === 'missing') return ok({success:true});
      if (reason === 'conflicting') return ok({ ...receipt, txid: 'ab'.repeat(32) });
      if (reason === 'false success') return ok({ ...receipt, success: 'true' });
      return ok(null);
    });
    await expect(submit(send, {timeoutMs: 20})).rejects.toMatchObject({outcomeUnknown: true, txid: reviewed.txid});
    expect(() => createPendingChain({storage}).assertAvailable(reviewed.transaction.inputs)).toThrow(/already in use/);
    expect(Array.from(saved.values()).join('')).not.toContain(body.signature_hex);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it.each([{accepted:false}, {submitted:'false'}, {outcome_unknown:true}, {submitted_tx_id:'11'.repeat(32)},
    {error:'declined'}, {status:'failed'}])('quarantines contradictory receipts %j', async patch => {
    const {submit, receipt, reviewed} = fixture();
    const send = vi.fn(async () => ok({...receipt,...patch}));
    await expect(submit(send)).rejects.toMatchObject({outcomeUnknown:true, txid:reviewed.txid});
    await expect(submit(send)).rejects.toThrow(/already in use/);
    expect(send).toHaveBeenCalledOnce();
  });
  it('sends one request only when identical submissions overlap', async () => {
    const { submit, receipt } = fixture();
    const send = vi.fn(async () => ok(receipt));
    const results = await Promise.allSettled([submit(send), submit(send)]);
    expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('bounds preparation and refuses a different network before sending', async () => {
    const prepare = apiUrl('/covenant/p2sh/prepare-spend');
    const fetchImpl = vi.fn(async () => new Promise(() => {}));
    await expect(prepareWalletSpend(prepare, {network: 'testnet'}, {fetchImpl})).rejects.toThrow(/network/);
    await expect(prepareWalletSpend(prepare, {network: 'mainnet'}, {fetchImpl, timeoutMs: 10})).rejects.toThrow(/time/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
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
    const { submit } = fixture();
    const send = vi.fn(async () => new Response(text, { status }));
    await expect(submit(send)).rejects.toMatchObject({ outcomeUnknown:true });
    await expect(submit(send)).rejects.toThrow(/already in use/);
    expect(send).toHaveBeenCalledOnce();
  }
});
it('releases the input only after an exact no-dispatch reply', async () => {
  const { submit, reviewed, chain } = fixture();
  const send = vi.fn(async () => Response.json(stale));
  await expect(submit(send)).rejects.toMatchObject({ message:stale.error, nodeVerdict:true });
  expect(() => chain.assertAvailable(reviewed.transaction.inputs)).not.toThrow();
  expect(send).toHaveBeenCalledOnce();
});
