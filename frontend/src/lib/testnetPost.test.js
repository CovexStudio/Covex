import { describe, expect, it } from 'vitest';
import { AMOUNT_REDEEM_HEX } from './covenantTx.js';
import { decideTestnetPost, readPost, rememberPost, TESTNET_POST_ENABLED } from './testnetPost.js';

describe('testnet post', () => {
  it('stays off and rejects mainnet, a missing signature, and any other script', () => {
    expect(TESTNET_POST_ENABLED).toBe(false);
    const off = decideTestnetPost();
    expect(off.ok).toBe(false);
    expect(off.submitted).toBe(false);
    expect(off.broadcast).toBe(false);
    expect(off.reason).toContain('No node is connected');
    expect(off.reason).toContain('does not submit');
    const mainnet = decideTestnetPost({
      enabled: true,
      network: 'mainnet',
      scriptHex: AMOUNT_REDEEM_HEX,
      signature: 'aa',
    });
    expect(mainnet.ok).toBe(true);
    expect(mainnet.submitted).toBe(false);
    expect(mainnet.reason).toContain('No node is connected');
    const unsigned = decideTestnetPost({
      enabled: true,
      network: 'testnet',
      scriptHex: AMOUNT_REDEEM_HEX,
      signature: '   ',
    });
    expect(unsigned.ok).toBe(false);
    expect(unsigned.reason).toContain('signature is required');
    const other = decideTestnetPost({
      enabled: true,
      network: 'testnet',
      scriptHex: '00',
      signature: 'aa',
    });
    expect(other.ok).toBe(false);
    expect(other.reason).toContain('not the named amount-state redeem');
    const ready = decideTestnetPost({
      enabled: true,
      network: 'testnet',
      scriptHex: AMOUNT_REDEEM_HEX,
      signature: 'aa',
    });
    expect(ready.ok).toBe(true);
    expect(ready.submitted).toBe(false);
    expect(ready.broadcast).toBe(false);
    expect(ready.reason).toContain('No node is connected');
    expect(ready.reason).toContain('does not submit');
  });

  it('round-trips a posted id without decoding extra state', () => {
    const id = '07'.repeat(32);
    const saved = rememberPost({}, {
      covenantId: id,
      txId: 'ab'.repeat(32),
      scriptHash: 'cd'.repeat(32),
      address: 'kaspa:qqexample',
    });
    expect(saved.ok).toBe(true);
    const found = readPost(saved.store, id);
    expect(found.ok).toBe(true);
    expect(found.record.txId).toBe('ab'.repeat(32));
    expect(found.sentence).toContain('does not decode extra state');
    expect(readPost(saved.store, '00'.repeat(32)).ok).toBe(false);
  });
});
