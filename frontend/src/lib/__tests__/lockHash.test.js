import { describe, expect, it } from 'vitest';
import { decodeKaspaAddress, encodeKaspaAddress, ADDRESS_VERSION } from '../multiparty/kaspaAddress.js';
import { indexedLockOpensHolding, lockHashFromAddress, lockHashFromScript, recordLockHash } from '../lockHash.js';

const LOCK = '6111fe522aedc4012bb32c171fe43e4c78b3b0c69e6395d60a971cf7c04d438c';
const SCRIPT = `aa20${LOCK}87`;
const STORED = '514b33276ace58735c233c6386c1246339101421';
const ADDRESS = 'kaspa:pps3rljj9tkugqftkvkpw8ly8ex83vasc60x89wkp2t3ea7qf4pccvn4c896q';

describe('lock hash from the locking script', () => {
  it('reads the 32-byte hash and ignores the stored 20-byte field', () => {
    expect(lockHashFromScript(SCRIPT)).toBe(LOCK);
    expect(lockHashFromScript(`AA20${LOCK.toUpperCase()}87`)).toBe(LOCK);
    expect(lockHashFromScript('')).toBe('');
    expect(lockHashFromScript(STORED)).toBe('');
    expect(recordLockHash({ script_hex: SCRIPT, script_hash: STORED })).toBe(LOCK);
    expect(recordLockHash({ script_hash: 'indexed-hash' })).toBe('indexed-hash');
  });

  it('matches the indexed covenant address payload', () => {
    const decoded = decodeKaspaAddress(ADDRESS);
    const payload = Array.from(decoded.payload, (b) => b.toString(16).padStart(2, '0')).join('');
    expect(decoded.version).toBe(ADDRESS_VERSION.SCRIPT_HASH);
    expect(payload).toBe(LOCK);
    expect(payload).not.toBe(STORED);
  });

  it('reads a version 8 payload as a lock hash and ignores anything else', () => {
    const bytes = (hex) => Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16)));
    const other = 'cd'.repeat(32);
    const otherAddr = encodeKaspaAddress(bytes(other), { version: ADDRESS_VERSION.SCRIPT_HASH });
    expect(lockHashFromAddress(ADDRESS)).toBe(LOCK);
    expect(lockHashFromAddress(otherAddr)).toBe(other);
    expect(lockHashFromAddress('')).toBe('');
    expect(lockHashFromAddress('kaspa:qqnotanaddress')).toBe('');
    expect(indexedLockOpensHolding({ script_hex: SCRIPT }, otherAddr)).toBe(false);
    expect(indexedLockOpensHolding({ script_hex: SCRIPT }, ADDRESS)).toBe(true);
    expect(indexedLockOpensHolding({ script_hex: SCRIPT }, '')).toBe(true);
    expect(indexedLockOpensHolding({ script_hex: '' }, otherAddr)).toBe(true);
    expect(indexedLockOpensHolding({}, null)).toBe(true);
  });
});
