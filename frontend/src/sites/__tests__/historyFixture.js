import { schnorr } from '@noble/curves/secp256k1';
import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

const source = 'test:v2:KAS-USD:';
const testKey = new Uint8Array(32).fill(44);
const x = bytesToHex(schnorr.getPublicKey(testKey));
export const event = {
  redeem_hex: source.length.toString(16) + bytesToHex(utf8ToBytes(source)) + '20' + x + 'd7',
  ctor_values: { sender_pk: x },
};
export function sample(time = 20, price = 3000000, number = 2, domain = source) {
  const message = domain + [price, 78, time, number].join(':');
  const digest = blake2b(utf8ToBytes(message), { dkLen: 32 });
  return { message, signature: bytesToHex(schnorr.sign(digest, testKey, new Uint8Array(32))) };
}
