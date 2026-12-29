import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { ADDRESS_VERSION, encodeKaspaAddress } from '../../lib/multiparty/kaspaAddress.js';

// Synthetic public output derived from the exact program in the test.
export function recoveryLockFixture(redeemHex) {
  const digest = blake2b(hexToBytes(redeemHex),{dkLen:32});
  return {
    address:encodeKaspaAddress(digest,{version:ADDRESS_VERSION.SCRIPT_HASH}),
    scriptHex:'aa20'+bytesToHex(digest)+'87',
  };
}
