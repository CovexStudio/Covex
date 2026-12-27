import { broadcastBody, cleanPlan, walletRequest } from './platform/txSign.js';
import { describe, expect, it, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { signPsktWithKey } from '../wallet/ext/signPskt.js';
import { verifyPlanSignatures } from './verifyPlanSignatures.js';
import { boundedApproval, boundedPayment, paymentSompi, withWalletApproval } from './signingRequest.js';

function mixedSpend(scheme = 'schnorr') {
  const privateKey = schnorr.utils.randomPrivateKey();
  const pub = schnorr.getPublicKey(privateKey);
  const address = encodeKaspaAddress(pub);
  const mine = '000020' + Buffer.from(pub).toString('hex') + 'ac';
  const signInputs = [{ index: 0, p2sh: true, scheme, sighashType: 1 }, { index: 1, sighashType: 1 }];
  const txJsonString = JSON.stringify({
    version: 1,
    inputs: ['0000aa20' + '99'.repeat(32) + '87', mine].map((scriptPublicKey, i) => ({
      transactionId: 'aa'.repeat(32), index: i, computeBudget: 10, sequence: '0',
      utxo: { amount: '100000000', scriptPublicKey },
    })),
    outputs: [{ value: '198000000', scriptPublicKey: mine }],
  });
  const result = signPsktWithKey({ privateKey, txJsonString, options: { signInputs } });
  return { txJsonString, signInputs, address, answer: result.signedJson };
}

describe('wallet answer verification before assembly', () => {
  it.each(['schnorr', 'ecdsa'])('verifies a %s script input mixed with funding', scheme => {
    const spend = mixedSpend(scheme);
    expect(() => verifyPlanSignatures(spend)).not.toThrow();
    expect(() => verifyPlanSignatures({ ...spend, address: mixedSpend().address })).toThrow(/invalid signature/);
  });
  it('identifies the affected input without echoing any signature, key or untrusted label', () => {
    const spend = mixedSpend();
    const inputs = JSON.parse(spend.answer).inputs;
    const items = inputs.map(({ partialSigs }, index) => {
      const [[pubkeyHex, signatureHex]] = Object.entries(partialSigs);
      return { index, pubkeyHex, signatureHex };
    });
    const [contract, funding] = items;
    const refusal = (change, expected) => {
      let error;
      try { verifyPlanSignatures({ ...spend, ...change }); } catch (e) { error = e; }
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(expected);
      expect(error.message).not.toMatch(/untrusted|[0-9a-f]{20}|kaspa:/i);
    };
    refusal({ answer:{ signatures:[contract] } }, /incomplete.*input 2/i);
    refusal({ answer:{ signatures:[funding, funding] } }, /input 2.*duplicate/i);
    refusal({ signInputs:[spend.signInputs[0]], answer:{ signatures:[funding] } }, /unexpected.*input 2/i);
    refusal({ answer:{ signatures:[contract, { index:'untrusted label' }] } }, /unexpected.*input 2/i);
    refusal({ answer:{ signatures:[{ ...contract, scheme:'untrusted scheme' }] } }, /input 1.*different signature type/i);
    refusal({ answer:{ signatures:[{ ...funding, sighashType:2 }] } }, /input 2.*different signature type/i);
    refusal({ answer:{ signatures:[{ ...funding, index:0 }] } }, /input 1.*invalid signature/i);
    refusal({ address:mixedSpend().address }, /input 1.*invalid signature/i);
  });
  it('refuses another transaction even with valid signatures for the original', () => {
    const spend = mixedSpend();
    const answer = JSON.parse(spend.answer);
    answer.outputs[0].value = '197999999';
    expect(() => verifyPlanSignatures({ ...spend, answer })).toThrow(/different transaction/);
  });
  it('requires every intended signature once', () => {
    const spend = mixedSpend();
    const answer = JSON.parse(spend.answer);
    const pub = Object.keys(answer.inputs[1].partialSigs)[0];
    const signatureHex = answer.inputs[1].partialSigs[pub];
    delete answer.inputs[0].partialSigs;
    expect(() => verifyPlanSignatures({ ...spend, answer })).toThrow(/incomplete/);
    const item = { index: 1, signatureHex };
    expect(() => verifyPlanSignatures({ ...spend, answer: { signatures: [item, item] } })).toThrow(/duplicate/);
    answer.inputs[0].partialSigs = { [pub]: signatureHex };
    expect(() => verifyPlanSignatures({ ...spend, answer })).toThrow(/invalid signature/);
  });
});

describe('single wallet approval', () => {
  it('cancels the current request once and ignores its late answer during a retry', async () => {
    const active = { current: null };
    const controller = new AbortController();
    const cancel = vi.fn();
    let release;
    const pending = withWalletApproval(active, () => new Promise(resolve => { release = resolve; }), { signal: controller.signal, cancel });
    await expect(withWalletApproval(active, () => 1)).rejects.toThrow(/request is open/);
    controller.abort(new Error('Account changed.'));
    await expect(pending).rejects.toThrow('Account changed');
    expect(cancel).toHaveBeenCalledOnce();
    const second = withWalletApproval(active, () => 2);
    release(1);
    expect(await second).toBe(2);
    expect(active.current).toBeNull();
  });
  it('expires a late reply even when the suspended browser has not run its timers', async () => {
    vi.useFakeTimers();
    try {
      const current = { current: null };
      const cancel = vi.fn();
      let release;
      const p = withWalletApproval(current, () => new Promise(resolve => { release = resolve; }), { timeoutMs: 1000, cancel });
      vi.setSystemTime(Date.now() + 1500);
      release('expired');
      await expect(p).rejects.toThrow(/expired/);
      expect(cancel).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('refuses pre-cancelled work before any wallet request', async () => {
    const controller = new AbortController();
    controller.abort(new Error('Cancelled'));
    const fn = vi.fn();
    await expect(boundedApproval(fn, 1000, 'timeout', controller.signal)).rejects.toThrow('Cancelled');
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('wallet payment boundaries', () => {
  it('refuses negative and overprecise amounts instead of silently turning them into a different payment', () => {
    for (const bad of ['-0.1', '-1.1', '0', '0.000000001', '5.000000009', '1.2.3', '1e8', '90071992.54740992']) {
      expect(() => paymentSompi(bad)).toThrow();
    }
    expect(paymentSompi(1e-8)).toBe(1n);
    expect(paymentSompi('90071992.54740991')).toBe(9007199254740991n);
  });
  it('blocks network mismatches before the wallet is called', async () => {
    const submit = vi.fn();
    await expect(boundedPayment({ current: null }, () => { throw new Error('Network mismatch'); }, submit)).rejects.toThrow('Network mismatch');
    expect(submit).not.toHaveBeenCalled();
  });
  it('reports uncertainty if a wallet already received a payment request and never replies', async () => {
    vi.useFakeTimers();
    try {
      const active = { current: null };
      const submit = vi.fn(() => new Promise(() => {}));
      const p = boundedPayment(active, () => true, submit, 1000);
      const check = expect(p).rejects.toMatchObject({ outcomeUnknown:true });
      await vi.advanceTimersByTimeAsync(1000);
      await check;
      expect(submit).toHaveBeenCalledOnce();
      expect(active.current).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe('creator plan integer precision', () => {
  const me = '10'.repeat(32);
  const plan = {
    inputs: [{
      previous_outpoint: { transaction_id: '11'.repeat(32), index: 0 },
      sequence: '4294967297', value_sompi: '120000000', compute_budget: 1,
      signature_script_hex: '41' + '00'.repeat(65) + '0151', redeem_hex: '51',
      sig_slots: [{ witness_offset: 1 }],
    }],
    outputs: [{ script_public_key_hex: '51', value_sompi: '119999000' }],
    lock_time: '9007199254740991',
  };
  it('preserves sequence bits above 32 and lock time from plan to signed transaction body', () => {
    const cleaned = cleanPlan(plan, me);
    const req = walletRequest(cleaned, { coins: [], change: 0n }, me);
    expect(JSON.parse(req.txJsonString).inputs[0].sequence).toBe('4294967297');
    const { transaction } = broadcastBody(cleaned, req, { signatures: [{ index: 0, signatureHex: 'ac'.repeat(64) }] });
    expect(transaction.inputs[0].sequence).toBe(4294967297);
    expect(transaction.lockTime).toBe(Number.MAX_SAFE_INTEGER);
  });
  it('rejects invalid numbers and unsafe rounded values before approval', () => {
    for (const bad of [1.5, 'abc', -1, '1e8', '9007199254740993']) {
      expect(() => cleanPlan({ ...plan, inputs: [{ ...plan.inputs[0], sequence: bad }] }, me)).toThrow(/sequence/);
      expect(() => cleanPlan({ ...plan, lock_time: bad }, me)).toThrow(/lock time/);
    }
    const withAmount = value_sompi => ({ ...plan, outputs: [{ ...plan.outputs[0], value_sompi }] });
    expect(() => cleanPlan(withAmount(2 ** 53), me)).toThrow(/decimal string/);
    expect(cleanPlan(withAmount('9007199254740993'), me).outputs[0].value_sompi).toBe('9007199254740993');
  });
});
