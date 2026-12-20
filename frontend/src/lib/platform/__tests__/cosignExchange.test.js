import { describe, it, expect, vi } from 'vitest';
import { samplePartial } from '../../partialRecovery.fixture.js';
import { reviewPartial } from '../../partialRecovery.js';
import { canonical, partialId, readPartial, addSignatures } from '../partialSpend.js';
import { signMine } from '../cosign.js';
import { exchangeAccounts, signingRequestFile, signatureReplyFile, importSignatureReply } from '../cosignExchange.js';
import { localCoins, nodeRow } from './cosignNode.fixture.js';

const { spendText, evidenceText, signatureFile, key } = samplePartial();
const open = () => readPartial(spendText);
const alice = key('alice');
const reply = () => JSON.parse(signatureFile('alice'));
const rows = JSON.parse(evidenceText).coins.map((c,i) =>
  nodeRow(c.txid,c.index,c.scriptHex,c.amountSompi,c.covenantId,i < 2 ? '10':'5'));

describe('detached Co-sign files', () => {
  it('round-trips the established public request and reply with the independent offline reader', () => {
    const offline = reviewPartial(spendText, evidenceText);
    const initial = { ...open(), slot:'hosted' };
    const request = signingRequestFile(initial, alice);
    expect(JSON.stringify(request) === JSON.stringify(offline.request(alice))).toBe(true);
    expect(request.options.signInputs.map(s => s.index)).toEqual([0,1]);
    const one = importSignatureReply(initial, alice, signatureFile('alice'));
    expect(one.slot).toBeUndefined();
    expect(one.unsigned === initial.unsigned).toBe(true);
    const returned = signatureReplyFile(one, alice);
    const after = offline.merge(JSON.stringify(returned));
    expect(JSON.stringify(after.partial().sigs) === JSON.stringify(one.sigs)).toBe(true);
    expect(exchangeAccounts(one).signed).toEqual([alice]);
    expect(() => importSignatureReply(one, alice, signatureFile('alice'))).toThrow(/No outstanding/);
    const two = importSignatureReply(one, key('bob'), signatureFile('bob'));
    expect(exchangeAccounts(two).waiting).toEqual([key('payer')]);
    expect(() => signingRequestFile(two, key('carol'))).toThrow(/No outstanding/);
    const last = importSignatureReply(two, key('payer'), signatureFile('payer'));
    expect(last.complete).toBe(true);
    expect(exchangeAccounts(last).waiting).toEqual([]);
  });

  it.each([
    ['different spend', f => { f.id = '0'.repeat(64); }],
    ['wrong key', f => { f.signatures[1].pubkeyHex = key('bob'); }],
    ['wrong index', f => { f.signatures[0].index = '0'; }],
    ['repeated input', f => { f.signatures[1] = f.signatures[0]; }],
    ['unrequested type', f => { f.signatures[1].sighashType = 129; }],
    ['unrequested scheme', f => { f.signatures[0].scheme = 'ecdsa'; }],
    ['incomplete reply', f => { f.signatures.pop(); }],
    ['unknown field', f => { f.signedJson = '{}'; }],
    ['invalid signature', f => { f.signatures[1].signatureHex = '11'.repeat(64); }],
  ])('refuses the whole file for %s', (_label, change) => {
    const read = open(), f = reply();
    change(f);
    expect(() => importSignatureReply(read, alice, JSON.stringify(f))).toThrow();
    expect(Object.keys(read.sigs)).toHaveLength(0);
  });

  it('rejects a signature transplanted to changed outputs even with an updated file ID', () => {
    const file = JSON.parse(spendText);
    const tx = JSON.parse(file.unsigned);
    tx.tx.outputs[0].value = '296999999';
    file.unsigned = canonical(tx);
    file.id = partialId(file.unsigned);
    expect(() => importSignatureReply(readPartial(file), alice, JSON.stringify({ ...reply(), id:file.id }))).toThrow(/invalid signature/);
  });

  it('never promotes a delegated slot to an ordinary wallet request', async () => {
    const file = JSON.parse(spendText);
    const u = JSON.parse(file.unsigned);
    for (const slot of u.slots) if (slot.signer === alice) slot.by = 'session';
    file.unsigned = canonical(u);
    file.id = partialId(file.unsigned);
    const read = readPartial(file);
    expect(exchangeAccounts(read).waiting).not.toContain(alice);
    expect(() => signingRequestFile(read, alice)).toThrow(/No outstanding/);
    const wallet = { signTransactionInputs:vi.fn() };
    await expect(signMine(read, {
      xonly:key('payer'), wallet, ask:async () => true, fetchImpl:localCoins(rows),
      sessionSign:async copy => addSignatures(copy, JSON.parse(signatureFile('payer')).signatures),
    })).rejects.toThrow(/outside its assigned slots/);
    expect(wallet.signTransactionInputs).not.toHaveBeenCalled();
  });
});
