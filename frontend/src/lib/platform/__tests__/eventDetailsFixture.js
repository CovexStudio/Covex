// CC-63: a small creator event used by the Details tests. Not a real event.
import { blake2b } from '@noble/hashes/blake2b';
import { p2shAddressOf } from '../../claim/claimModel.js';
import { bytesToHex, hexToBytes, encodeState } from '../codec.js';

export const SRC = `pragma silverscript ^0.1.0;

// A small lock. The owner may take it back; anyone may push it on after the deadline.
contract Lock(byte[32] init_owner, int init_deadline) {
    byte[32] owner = init_owner;
    int deadline = init_deadline;

    entry take(sig s) {
        require(checkSig(s, owner));
    }

    entry push() {
        require(tx.time >= deadline);
    }
}
`;
export const OWNER = '11'.repeat(32);
export const hashOf = (hex) => bytesToHex(blake2b(hexToBytes(hex), { dkLen: 32 }));
export const SCRIPT = `6b${'20'}${OWNER}0800000000000000006c7651`;
const FIELDS = [{ name: 'owner', type: { kind: 'fixed_bytes', len: 32 } }, { name: 'deadline', type: { kind: 'int' } }];
export const STATE = bytesToHex(encodeState(FIELDS, { owner: OWNER, deadline: '700000000' }));
export function detailsFixture(over = {}) {
  const h = hashOf(SCRIPT);
  return {
    id: 'ab'.repeat(32),
    owner_address: 'kaspa:qqowner',
    owner_xonly: OWNER,
    revision: 2,
    created_at: 1796421354,
    updated_at: 1796427547,
    digest: 'cd'.repeat(32),
    listed_now: true,
    ui: { review: 'passed', version: 2, flags: [] },
    record: {
      name: 'Lock event',
      contracts: [{ name: 'Lock', source: SRC, ctor_args: [{ kind: 'bytes', data: [...hexToBytes(OWNER)], value: [...hexToBytes(OWNER)] }, { kind: 'int', data: 0, value: 0 }] }],
      roots: [{ contract: 'Lock', txid: 'ef'.repeat(32), index: 0, covenant_id: '12'.repeat(32) }],
      steps: [{ label: 'Push it on', contract: 'Lock', entry: 'push', args: [], budget: 1, fee: '3000000', when: [{ left: 'state.deadline', op: '<=', right: 'tip_daa' }, { left: 'state.phase', op: '==', right: '5' }], outputs: [{ to: 'state.owner', value: 'value-fee' }, { to: `script:aa20${h}87`, value: '1000' }] }],
      kind: { fields: [{ format: 'enum', from: 'state:phase', enum: { 5: 'Finished' } }] },
      attesters: [{ label: 'signer-1', pubkey: '22'.repeat(32), hash: 'sha256', source_url: 'https://data.example.org/a.json' }],
      ui: { files: { 'index.html': { size: 300, sha256: '33'.repeat(32) } } },
      ...over.record,
    },
    compiled: {
      Lock: { script_hex: SCRIPT, script_hash: h, address: p2shAddressOf(h), source_sha256: '44'.repeat(32), compiler_sha256: '55'.repeat(32), state_fields: FIELDS, state_len: hexToBytes(STATE).length, code_prefix_hex: '6b', code_suffix_hex: '6c7651', entries: { take: { dispatch_tag: 'aa', params: [{ name: 's', type: { kind: 'sig' } }] }, push: { dispatch_tag: 'bb', params: [] } } },
    },
    ...over,
  };
}

