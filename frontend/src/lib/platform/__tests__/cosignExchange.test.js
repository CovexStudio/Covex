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

  it('refuses duplicate IDs and rounded or repeated input indexes before using any reply', () => {
    const read = open(), original = JSON.stringify(reply());
    for (const wire of [
      original.replace('"id":','"\\u0069d":"other","id":'),
      original.replace('"index":0','"index":1,"index":0'),
      original.replace('"index":1','"index":1.00000000000000001'),
    ]) {
      expect(wire).not.toEqual(original);
      expect(JSON.parse(wire)).toEqual(JSON.parse(original));
      expect(() => importSignatureReply(read, alice, wire)).toThrow(/Duplicate|exact integer/);
      expect(read.sigs).toEqual({});
    }
  });

  it('enforces the reply limit in encoded bytes for pasted JSON', () => {
    const original = JSON.stringify({ id:'é'.repeat(32768), signatures:[] });
    expect(original.length).toBeLessThan(65536);
    expect(() => importSignatureReply(open(), alice, original)).toThrow(/64 KiB/);
  });

  it('rejects a signature transplanted to changed outputs even with an updated file ID', () => {
    const file = JSON.parse(spendText);
    const tx = JSON.parse(file.unsigned);
    tx.tx.outputs[0].value = '296999999';
    file.unsigned = canonical(tx);
    file.id = partialId(file.unsigned);
    expect(() => importSignatureReply(readPartial(file), alice, JSON.stringify({ ...reply(), id:file.id }))).toThrow(/invalid signature/);
  });

  it('resumes a participant across inputs with either a fresh-only or cumulative reply', () => {
    const file = reply();
    const saved = addSignatures(open(), file.signatures.slice(0,1));
    const outstanding = signingRequestFile(saved, alice);
    expect(outstanding.options.signInputs.map(i => i.index)).toEqual([1]);
    const fresh = { id:file.id, signatures:file.signatures.slice(1) };
    const signed = importSignatureReply(saved, alice, JSON.stringify(fresh));
    const cumulative = signatureReplyFile(signed, alice);
    expect(cumulative.signatures).toEqual(file.signatures);
    const resumed = importSignatureReply(saved, alice, JSON.stringify(cumulative));
    expect(resumed.sigs).toEqual(signed.sigs);
    expect(Object.keys(resumed.sigs)).toHaveLength(2);
    expect(resumed.stillNeeded).toBe(3);
    expect(() => importSignatureReply(resumed, alice, JSON.stringify(cumulative))).toThrow(/No outstanding/);
  });

  it.each([
    ['replacement', f => { f.signatures[0].signatureHex = '11'.repeat(64); }],
    ['duplicate', f => f.signatures.push(f.signatures[0])],
    ['missing input', f => f.signatures.pop()],
    ['other account', f => { f.signatures[0].pubkeyHex = key('bob'); }],
    ['different hash type', f => { f.signatures[0].sighashType = 129; }],
  ])('refuses a cumulative %s without changing the saved copy', (_label, change) => {
    const file = reply();
    const saved = addSignatures(open(), file.signatures.slice(0,1));
    const before = { ...saved.sigs };
    change(file);
    expect(() => importSignatureReply(saved, alice, JSON.stringify(file))).toThrow();
    expect(saved.sigs).toEqual(before);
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
