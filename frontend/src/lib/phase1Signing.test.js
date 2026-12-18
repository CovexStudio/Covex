import { it, expect, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { outputScriptForAddress } from './redeemer/spendSighash.js';
import { blake2b256, emptyBoard, termsFrom } from './luckyKaspian.js';
import { kitAddress, planTicket10Buy, publicKit, restTransaction, signaturesFromWallet, walletTxJson } from './luckyPlan.js';
import { mobileCovexBridge, requestPlanSignature } from './signingRequest.js';
import { signPsktWithKey } from '../wallet/ext/signPskt.js';
import { broadcastTransaction, transactionIdFor } from '../wallet/core/broadcast.js';
import { pendingChain, createPendingChain } from '../wallet/core/pendingChain.js';

it('signs two consecutive moves in the mobile bridge and spends pending change without replaying the old coin', async () => {
  const privateKey = schnorr.utils.randomPrivateKey();
  const pub = schnorr.getPublicKey(privateKey);
  const buyerAddress = encodeKaspaAddress(pub);
  const buyerScript = outputScriptForAddress(buyerAddress).scriptHex;
  const terms = termsFrom(pub, pub, blake2b256('test'), 565768305n);
  let board = emptyBoard();
  let covenant = { txid: 'ab'.repeat(32), index: 0, amount: 200000000n, scriptHex: kitAddress(publicKit(terms, board)).scriptHex };
  const stale = [{ txid: '12'.repeat(32), index: 1, amountSompi: '500000000', scriptHex: buyerScript }];
  const provider = {
    isCovex: true, getNetwork: async () => 'mainnet', requestAccounts: async () => [buyerAddress],
    signPskt: vi.fn(req => signPsktWithKey({ ...req, privateKey }).signedJson),
  };
  const host = { navigator: { userAgent: 'Mobile Safari' }, covex: provider, open: vi.fn() };
  expect(mobileCovexBridge(host)).toBe(true);
  for (let i = 0; i < 2; i++) {
    const utxos = pendingChain.merge(buyerScript, stale);
    expect(utxos).toHaveLength(1);
    if (i) expect(utxos[0].txid).toBe(covenant.txid);
    const plan = planTicket10Buy({ board, terms, covenant, utxos, buyerAddress, secretHash: blake2b256('test-' + i) });
    const signed = await requestPlanSignature(host.covex, walletTxJson(plan),
      plan.buyerIndexes.map(index => ({ index, sighashType: 1 })), {}, provider.getNetwork);
    const rest = restTransaction(plan, signaturesFromWallet(signed, plan));
    expect(rest.transaction.inputs[0].signatureScript).toBe(plan.inputs[0].signatureScriptHex);
    const transactionId = transactionIdFor(rest);
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ transactionId }) }));
    expect(await broadcastTransaction(rest, { fetchImpl })).toBe(transactionId);
    expect(fetchImpl).toHaveBeenCalledOnce();
    board = plan.next;
    const script = kitAddress(publicKit(terms, board)).scriptHex;
    const [coin] = pendingChain.merge(script, []);
    expect(coin.pending).toBe(true);
    covenant = { ...coin, amount: BigInt(coin.amountSompi) };
  }
  expect(provider.signPskt).toHaveBeenCalledTimes(2);
  expect(host.open).not.toHaveBeenCalled();
});

it('marks only P2SH inputs and drops late results after cancel or timeout', async () => {
  const signal = new AbortController();
  const tx = JSON.stringify({ inputs: ['aa20' + '99'.repeat(32) + '87', '20' + '88'.repeat(32) + 'ac']
    .map(script => ({ utxo: { scriptPublicKey: '0000' + script } })) });
  const provider = { isCovex: true, signPskt: vi.fn(() => new Promise(() => {})) };
  const sign = () => requestPlanSignature(provider, tx, [{ index: 0 }, { index: 1 }], {}, () => true, signal.signal);
  const result = sign();
  await vi.waitFor(() => expect(provider.signPskt).toHaveBeenCalledOnce());
  expect(provider.signPskt.mock.calls[0][0].options.signInputs).toEqual([{ index: 0, p2sh: true }, { index: 1 }]);
  signal.abort(new Error('Cancelled'));
  await expect(result).rejects.toThrow('Cancelled');
  vi.useFakeTimers();
  try {
    const timeout = requestPlanSignature(provider, tx, [{ index: 1 }], {}, () => true);
    const assertion = expect(timeout).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(160000);
    await assertion;
  } finally { vi.useRealTimers(); }
});

it('retires pending outputs on confirmation and expires stale spends', () => {
  let time = 0;
  const chain = createPendingChain({ now: () => time, ttl: 30 });
  const id = 'ab'.repeat(32);
  const old = { txid: 'cd'.repeat(32), index: 0 };
  chain.accepted(id, { inputs: [{ previousOutpoint: { transactionId: old.txid, index: 0 } }],
    outputs: [{ amount: '10000000', scriptPublicKey: { version: 0, scriptPublicKey: '51' } }] });
  const confirmed = { txid: id, index: 0, daaScore: 300 };
  expect(chain.merge('51', [confirmed, old])).toEqual([confirmed]);
  expect(chain.merge('51', [old])).toEqual([]);
  time += 31;
  expect(chain.merge('51', [old])).toEqual([old]);
});
