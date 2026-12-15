import { describe, expect, it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { attestOk, attestDigest, attestDigestHex, messageBytes, merkleLeaf, merkleFold, batchOk, normalizeAttesters, checkedItems } from '../attest.js';
import { bytesToHex, hexToBytes } from '../codec.js';
import { blake2b } from '@noble/hashes/blake2b';
import { sha256 } from '@noble/hashes/sha256';

// A throwaway test signer generated here: secret key 32 bytes of 0x07. Not any real attester.
const SK = new Uint8Array(32).fill(7);
const PK = bytesToHex(schnorr.getPublicKey(SK));
// The four leaf batch root of the shared fixture (default tags, blake2b256); the server test asserts the same value.
const BATCH_ROOT = '41570c0cc1a1633dd54a0b3d29a727d99d224cb305a441e7a59d21d3aca80e93';
const MSG = 'test-attest:v1:ALPHA:12345:1796406522:42';
const sign = (m, hash = 'blake2b256') => bytesToHex(schnorr.sign(attestDigest(m, hash), SK, new Uint8Array(32)));

describe('attester signatures (any declared signer)', () => {
  it('checks a message the test key signed and refuses a changed one', () => {
    const SIG = sign(MSG);
    expect(PK).toBe('989c0b76cb563971fdc9bef31ec06c3560f3249d6ee9e5d83c57625596e05f6f');
    // Same bytes as the Rust test of the backend.
    expect(SIG).toBe('7b6e775c3875e25b0f669fa6026c6b17a47128a7338536908dc96084e29cb57f90fe85542d5882e4afa601bd107c4612fc33514e3134a2dba1285203a21cb6b3');
    expect(attestOk(MSG, SIG, PK)).toBe(true);
    expect(attestOk(MSG.replace('12345', '12346'), SIG, PK)).toBe(false);
    expect(attestOk(MSG, SIG, '11'.repeat(32))).toBe(false);
    expect(attestDigestHex(MSG)).toHaveLength(64);
  });
  it('supports sha256 when the creator declares it', () => {
    const s = sign(MSG, 'sha256');
    expect(attestOk(MSG, s, PK, 'sha256')).toBe(true);
    expect(attestOk(MSG, s, PK, 'blake2b256')).toBe(false);
    expect(attestOk(MSG, s, PK, 'md5')).toBe(false);
  });
  it('splits a message only on the separator the creator declares', () => {
    expect(messageBytes('a|b', '|').parts_hex).toEqual(['61', '62']);
    expect(messageBytes('a:b').parts_hex).toBeUndefined();
  });
  it('folds a merkle proof with domain separated leaves and nodes', () => {
    const l = merkleLeaf('a');
    const r = merkleLeaf('b');
    const root = merkleFold(l, [{ side: 'right', hash: r }]);
    expect(merkleFold(r, [{ side: 'left', hash: l }])).toBe(root);
    expect(root).not.toBe(merkleFold(r, [{ side: 'right', hash: l }]));
    expect(merkleFold(l, [{ side: 'right', hash: r }], 'sha256')).not.toBe(root);
  });
  it('keeps only items that check, under the declared prefix and hash', () => {
    const a = normalizeAttesters([{ label: 't', pubkey: PK, prefix: 'test-attest:', separator: ':' }])[0];
    const items = checkedItems([{ message: MSG, signature: sign(MSG) }, { message: 'other:1', signature: sign('other:1') }, { message: MSG, signature: '00'.repeat(64) }], a);
    expect(items).toHaveLength(1);
    expect(items[0].parts_hex[2]).toBe(bytesToHex(new TextEncoder().encode('ALPHA')));
  });
  it('checks declarations like the server', () => {
    const ok = normalizeAttesters([{ label: 'signer-1', pubkey: PK, source_url: 'https://data.example.org/signed.json', items_path: 'data.rows', message_field: 'body.text', signature_field: 'proof.sig', hash: 'sha256' }]);
    expect(ok[0]).toMatchObject({ hash: 'sha256', items_path: 'data.rows', message_field: 'body.text' });
    expect(() => normalizeAttesters([{ label: 'k', pubkey: PK, source_url: 'http://x.y/z' }])).toThrow(/https/);
    expect(() => normalizeAttesters([{ label: 'k', pubkey: PK, source_url: 'https://127.0.0.1/z' }])).toThrow(/https/);
    expect(() => normalizeAttesters([{ label: 'k', pubkey: PK, hash: 'md5' }])).toThrow(/blake2b256 or sha256/);
    expect(() => normalizeAttesters([{ label: 'k', pubkey: PK, items_path: 'a..b' }])).toThrow(/paths/);
    expect(() => normalizeAttesters([{ label: 'k', pubkey: PK, separator: '::' }])).toThrow(/separator/);
    expect(() => normalizeAttesters([{ label: 'k', pubkey: 'zz' }])).toThrow(/32 bytes/);
  });
});

describe('attester batch proofs (declared tags, hash and paths)', () => {
  const H = (hash, b) => (hash === 'sha256' ? sha256(b) : blake2b(b, { dkLen: 32 }));
  const build = (hash, lt, nt) => {
    const msgs = [0, 1, 2, 3].map((i) => `test-attest:v1:ALPHA:${100 + i}:1796406522:${i}`);
    const leaves = msgs.map((m) => merkleLeaf(m, hash, lt));
    const node = (l, r) => bytesToHex(H(hash, new Uint8Array([...hexToBytes(nt), ...hexToBytes(l), ...hexToBytes(r)])));
    const n01 = node(leaves[0], leaves[1]);
    const n23 = node(leaves[2], leaves[3]);
    return { msgs, leaves, n01, n23, root: node(n01, n23) };
  };
  it('matches the server vector for the default tags', () => {
    expect(build('blake2b256', '00', '01').root).toBe(BATCH_ROOT);
  });
  for (const [hash, lt, nt, signed] of [['blake2b256', '00', '01', 'raw'], ['sha256', '6c', '6e6f6465', 'hash']]) {
    it(`accepts a leaf that folds to a signed root (${hash}, ${signed})`, () => {
      const { msgs, leaves, n01, n23, root } = build(hash, lt, nt);
      const digest = signed === 'hash' ? H(hash, hexToBytes(root)) : hexToBytes(root);
      const rsig = bytesToHex(schnorr.sign(digest, SK, new Uint8Array(32)));
      const a = normalizeAttesters([{ label: 'b', pubkey: PK, hash, prefix: 'test-attest:', proof_field: 'proof', index_field: 'n', root_field: 'batch.root', root_signature_field: 'batch.sig', leaf_tag: lt, node_tag: nt, root_signed_as: signed }])[0];
      expect(a.batch).toMatchObject({ leaf_tag: lt, node_tag: nt, root_signed_as: signed });
      expect(merkleFold(leaves[1], [leaves[0], n23], hash, nt, 1)).toBe(root);
      expect(merkleFold(leaves[1], [leaves[0], n23], hash, nt, null)).toBe(null);
      const b2 = { root, root_signature: rsig, proof: [{ hash: leaves[3], side: 'right' }, { hash: n01, side: 'left' }] };
      expect(batchOk(msgs[2], b2, a)).toBe(true);
      expect(batchOk(msgs[3], b2, a)).toBe(false);
      expect(batchOk(msgs[2], b2, { ...a, batch: { ...a.batch, leaf_tag: 'ff' } })).toBe(false);
      expect(batchOk(msgs[2], b2, { ...a, pubkey: bytesToHex(schnorr.getPublicKey(new Uint8Array(32).fill(9))) })).toBe(false);
      const items = checkedItems([{ message: msgs[2], batch: b2 }, { message: msgs[1], batch: { root, root_signature: rsig, proof: [leaves[0], n23], index: 1 } }, { message: msgs[3], batch: b2 }], a);
      expect(items.map((i) => i.message)).toEqual([msgs[2], msgs[1]]);
      expect(items[0].batch.leaf).toBe(leaves[2]);
      expect(items[0].signature).toBeUndefined();
      // Without a declared batch the same items do not count.
      expect(checkedItems([{ message: msgs[2], batch: b2 }], { ...a, batch: undefined })).toHaveLength(0);
    });
  }
  it('refuses malformed batch declarations', () => {
    expect(() => normalizeAttesters([{ label: 'b', pubkey: PK, proof_field: 'p', leaf_tag: 'zz' }])).toThrow(/batch proof/);
    expect(() => normalizeAttesters([{ label: 'b', pubkey: PK, proof_field: 'p', root_signed_as: 'twice' }])).toThrow(/batch proof/);
    expect(() => normalizeAttesters([{ label: 'b', pubkey: PK, proof_field: 'a..b' }])).toThrow(/batch proof/);
    expect(normalizeAttesters([{ label: 'b', pubkey: PK }])[0].batch).toBeUndefined();
    const once = normalizeAttesters([{ label: 'b', pubkey: PK, proof_field: 'p', root_field: 'r', node_tag: 'aa' }]);
    expect(normalizeAttesters(once)).toEqual(once);
    expect(normalizeAttesters([{ label: 'b', pubkey: PK, proof_field: '', root_field: 'root', leaf_tag: '00' }])[0].batch).toBeUndefined();
    expect(merkleFold('00'.repeat(32), new Array(33).fill({ hash: '00'.repeat(32), side: 'left' }))).toBe(null);
  });
});
