import { describe, expect, it, vi } from 'vitest';
import { samplePartial } from '../../partialRecovery.fixture.js';
import { reviewPartial } from '../../partialRecovery.js';
import { genesisCovenantId } from '../../gamePlay.js';
import { pendingChain } from '../../../wallet/core/pendingChain.js';
import { addSignatures, canonical, partialId, readPartial } from '../partialSpend.js';
import { cosignHandlers, signMine, statusOf, storyOf } from '../cosign.js';
import { inspectCosign, cosignBody, remainingRequest, verifyCosignCoins } from '../cosignReview.js';
import { localCoins, nodeRow } from './cosignNode.fixture.js';

const sample = samplePartial();
const { spendText, evidenceText, signatureFile, key } = sample;
const rows = () => JSON.parse(evidenceText).coins.map((c,i) => nodeRow(c.txid, c.index, c.scriptHex, c.amountSompi, c.covenantId, i < 2 ? '10' : '5'));
const open = () => readPartial(spendText);
const signed = role => JSON.parse(signatureFile(role)).signatures;
function altered(change) {
  const file = JSON.parse(spendText);
  const u = JSON.parse(file.unsigned);
  change(u);
  file.unsigned = canonical(u);
  file.id = partialId(file.unsigned);
  return readPartial(file);
}

describe('mixed Co-sign review', () => {
  it('uses the same final witnesses and funding addresses as the standalone verified exchange', async () => {
    let r = open();
    const planned = inspectCosign(r);
    const fetchImpl = vi.fn(localCoins(rows()));
    for (const role of ['alice','carol','payer']) {
      const result = await signMine(r, {
        wallet:{ signTransactionInputs:async () => ({ signatures:signed(role) }) },
        xonly:key(role), ask:async () => true, fetchImpl,
      });
      r = result.r;
    }
    const final = cosignBody(r, { checkOnly:true });
    expect(r.complete).toBe(true);
    expect(remainingRequest(r, key('bob'))).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(6); // Two previous outputs share the same lock.
    expect(inspectCosign(r, final.transaction).mass).toBe(planned.mass);
    expect(planned.fee).toBe(3000000n);
    const offline = reviewPartial(JSON.stringify({ covex_partial:1, id:r.id, unsigned:r.unsigned, sigs:r.sigs }), evidenceText);
    expect(JSON.stringify(final) === JSON.stringify(offline.checkBody())).toBe(true);
    const forged = { ...r, sigs:{ ...r.sigs, 0:'00'.repeat(64) } };
    expect(() => cosignBody(forged)).toThrow(/no longer verifies/);
    final.transaction.inputs[1].signatureScript += '00';
    expect(() => inspectCosign(r, final.transaction)).toThrow(/changed size/);
  });
  it('excludes satisfied slots even if the same signer remains needed on another input', () => {
    let r = open();
    for (const role of ['alice','bob']) r = addSignatures(r, signed(role).filter(s => s.index === 0));
    const req = remainingRequest(r, key('carol'));
    expect(req.options.signInputs.map(i => i.index)).toEqual([1]);
    expect(r.stillNeeded).toBe(3);
  });
  it('counts required slots inside a threshold once and identifies the mandatory participant', async () => {
    const r = altered(u => { delete u.slots[0].optional; });
    const status = await statusOf(r, { origin:'https://test.invalid' });
    expect(status.needed).toBe(5);
    expect(status.needed).toBe(status.still_needed);
    expect(storyOf(r, { xonly:key('alice') }).lines.join(' ')).toMatch(/including you/);
  });
  it('checks successor and generated bindings against the exact authorizing input', () => {
    const r = altered(u => {
      const c = 'cc'.repeat(32);
      u.tx.inputs[1].utxo.covenantId = c;
      const lock = u.tx.inputs[1].utxo.scriptPublicKey;
      const id = genesisCovenantId(u.tx.inputs[0].transactionId, 0, [[1,'97000000',lock.slice(4)]]);
      u.tx.outputs = [
        { scriptPublicKey:lock, value:'200000000', covenant:{ authorizingInput:1, covenantId:c } },
        { scriptPublicKey:lock, value:'97000000', covenant:{ authorizingInput:0, covenantId:id } },
      ];
    });
    expect(inspectCosign(r).outputs).toHaveLength(2);
    expect(storyOf(r).outputs.map(o => o.kind)).toEqual(['stays','new']);
  });
  it.each([
    ['a redeem mismatch', u => { const i = u.tx.inputs[1]; i.signatureScript = i.signatureScript.slice(0,-2) + '51'; }, /redeem script/],
    ['non-push arguments', u => { const i = u.tx.inputs[1]; i.signatureScript = '61' + i.signatureScript; u.slots.filter(s => s.input === 1).forEach(s => s.offset++); }, /push its arguments/],
    ['a signature inside an argument', u => {
      const i = u.tx.inputs[0];
      i.signatureScript = '42' + i.signatureScript;
      u.slots.filter(s => s.input === 0).forEach(s => s.offset++);
    }, /separate 65-byte push/],
    ['a duplicate participant', u => { u.slots[1].signer = u.slots[0].signer; }, /twice/],
    ['a wallet key assigned to a session too', u => {
      u.slots[1].signer = u.slots[0].signer;
      u.slots[1].by = 'session';
    }, /wallet and a session/],
    ['an invented successor', u => { u.tx.outputs[0].covenant = { authorizingInput:1, covenantId:'77'.repeat(32) }; }, /continues/],
    ['a repeated outpoint', u => { u.tx.inputs[1].index = 0; }, /twice/],
    ['a second amount field', u => { u.tx.outputs[0].amount = '123'; }, /conflicting/],
    ['a low fee', u => { u.tx.outputs[0].value = '299999999'; }, /too low/],
    ['unallocated value', u => { u.tx.outputs[0].value = '270000000'; }, /unallocated/],
    ['high compute budget', u => { u.tx.inputs[0].computeBudget = 2500; }, /relay mass/],
    ['a tiny output', u => { u.tx.outputs[0].value = '1'; }, /Storage mass/],
  ])('refuses %s before an approval or a node request', async (_title, change, reason) => {
    const ask = vi.fn();
    const fetchImpl = vi.fn();
    const r = altered(change);
    await expect(signMine(r, { xonly:key('alice'), ask, fetchImpl })).rejects.toThrow(reason);
    expect(ask).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it.each([
    ['missing', coins => { coins.splice(1,1); }],
    ['repeated', coins => { coins.push(coins[1]); }],
    ['DAA score', coins => { coins[0].utxoEntry.blockDaaScore = '42'; }],
    ['amount', coins => { coins[0].utxoEntry.amount = '99999999'; }],
    ['lock', coins => { coins[1].utxoEntry.scriptPublicKey.scriptPublicKey = '51'; }],
    ['version', coins => { coins[0].utxoEntry.scriptPublicKey.version = 2; }],
    ['binding', coins => { coins[1].utxoEntry.covenantId = 'ff'.repeat(32); }],
    ['fee coin', coins => { coins[2].utxoEntry.isCoinbase = true; }],
  ])('rechecks every coin before signing and refuses mismatched %s records', async (_label, change) => {
    const coins = rows();
    const wallet = { signTransactionInputs:vi.fn() };
    change(coins);
    await expect(signMine(open(), { wallet, xonly:key('alice'), ask:async () => true, fetchImpl:localCoins(coins) }))
      .rejects.toThrow(/unspent coin/);
    expect(wallet.signTransactionInputs).not.toHaveBeenCalled();
  });
  it('checks reservations again after the data arrives and cancels blocked reads', async () => {
    let spent = false;
    const spy = vi.spyOn(pendingChain,'assertAvailable').mockImplementation(() => { if (spent) throw Error('Already reserved.'); });
    try {
      const fetchImpl = async (...args) => { spent = true; return localCoins(rows())(...args); };
      await expect(verifyCosignCoins(open(), { fetchImpl })).rejects.toThrow(/reserved/);
    } finally { spy.mockRestore(); }
    const controller = new AbortController();
    const pending = verifyCosignCoins(open(), { signal:controller.signal, fetchImpl:() => new Promise(() => {}) });
    controller.abort(Error('Cancelled.'));
    await expect(pending).rejects.toThrow(/Cancelled/);
    await expect(verifyCosignCoins(open(), { fetchImpl:() => new Promise(() => {}), timeoutMs:40 })).rejects.toThrow(/time/);
  });
  it('never applies an answer that includes an unrequested signer or a rewritten transaction', async () => {
    for (const changed of [false,true]) {
      const wallet = { signTransactionInputs:async txJsonString => {
        if (!changed) return { signatures:[...signed('alice'), ...signed('payer')] };
        const tx = JSON.parse(txJsonString);
        tx.outputs[0].value = '1';
        return { signatures:signed('alice'), signedJson:JSON.stringify(tx) };
      } };
      await expect(signMine(open(), { xonly:key('alice'), wallet, ask:async () => true, fetchImpl:localCoins(rows()) }))
        .rejects.toThrow(/Unexpected|different transaction/);
    }
  });
  it('stops concurrent or stale bridge reviews when the approving account changes', async () => {
    let account = key('alice');
    let ready;
    const hold = new Promise(resolve => { ready = resolve; });
    const wallet = { signTransactionInputs:vi.fn() };
    const h = cosignHandlers({ me:() => ({ xonly:account }), ask:() => hold, getWallet:() => wallet,
      getProject:() => null, fetchImpl:localCoins(rows()) });
    const job = h['tx.cosign']({ partial:spendText });
    await expect(h['tx.cosign']({ partial:spendText })).rejects.toThrow(/current Co-sign review/);
    account = key('bob');
    ready(true);
    await expect(job).rejects.toThrow(/changed/);
    expect(wallet.signTransactionInputs).not.toHaveBeenCalled();
  });
  it('does not attach a wallet response after an edit or a concurrent signature import', async () => {
    for (const change of [
      r => { r.u.tx.outputs[0].value = '296999999'; },
      r => { r.sigs = addSignatures(r, signed('bob')).sigs; },
    ]) {
      const read = open();
      const wallet = { signTransactionInputs:vi.fn(async () => {
        change(read);
        return { signatures:signed('alice') };
      }) };
      await expect(signMine(read, { wallet, xonly:key('alice'), ask:async () => true, fetchImpl:localCoins(rows()) }))
        .rejects.toThrow(/changed during review/);
      expect(wallet.signTransactionInputs).toHaveBeenCalledTimes(1);
      expect(read.sigs[0]).toBeUndefined();
    }
  });
  it('refuses aliased slots and dropped signatures even if enough others completed the quorum', async () => {
    const r = addSignatures(open(), ['alice','bob','payer'].flatMap(signed));
    const file = { covex_partial:1, unsigned:r.unsigned, id:r.id, sigs:{ ...r.sigs, '00':r.sigs[0] } };
    expect(() => cosignBody(readPartial(file))).toThrow(/unique slot/);
    file.sigs = { ...r.sigs, 2:'11'.repeat(64) };
    const dropped = readPartial(file);
    expect(dropped.complete).toBe(true);
    expect(() => cosignBody(dropped)).toThrow(/no longer verifies/);
    const ask = vi.fn();
    await expect(signMine(dropped, { ask, xonly:key('alice') })).rejects.toThrow(/did not verify/);
    expect(ask).not.toHaveBeenCalled();
    r.u.tx.outputs[0].value = '296999999';
    expect(() => cosignBody(r)).toThrow(/changed during review/);
  });
  it('checks that a delegated response belongs to the reviewed transaction', async () => {
    const r = altered(u => { u.slots[0].by = 'session'; });
    const wallet = { signTransactionInputs:vi.fn() };
    await expect(signMine(r, { wallet, sessionSign:async () => open(), xonly:key('payer'),
      ask:async () => true, fetchImpl:localCoins(rows()) })).rejects.toThrow(/different spend/);
    expect(wallet.signTransactionInputs).not.toHaveBeenCalled();
  });
  it('requires page approval before using a session slot', async () => {
    const r = altered(u => { u.slots[0].by = 'session'; });
    const sessionSign = vi.fn();
    await expect(signMine(r, { sessionSign, xonly:key('payer'), ask:async () => false, fetchImpl:localCoins(rows()) }))
      .rejects.toThrow(/Declined/);
    expect(sessionSign).not.toHaveBeenCalled();
  });
});

it.each(['pending','spent','isSpent','reorged','evicted','replaced','unspent','isAccepted'])('refuses explicit %s conflicts on either the input or its nested node record', async flag => {
  for (const nested of [false,true]) {
    const current=rows();
    const item=nested ? current[0].utxoEntry : current[0];
    item[flag]=!['isAccepted','unspent'].includes(flag);
    await expect(verifyCosignCoins(open(),{fetchImpl:localCoins(current)})).rejects.toThrow(/unspent coin/);
  }
});
