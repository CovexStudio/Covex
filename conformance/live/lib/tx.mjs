// Independent port of Kaspa SIG_HASH_ALL sighash (v0 and v1) + P2SH helpers + REST tx shape.
import { blake2b } from '@noble/hashes/blake2b';
import { schnorr } from '@noble/curves/secp256k1';
const TSH_KEY = new TextEncoder().encode('TransactionSigningHash');
const tsh = (m) => blake2b(m, { dkLen: 32, key: TSH_KEY });
export const hex = (b) => Buffer.from(b).toString('hex');
export const unhex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(Number(n)); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(Number(n)); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const cat = (...a) => Buffer.concat(a.map((x) => Buffer.from(x)));
const vb = (b) => cat(u64(b.length), b);

export function blake2b256(bytes) { return blake2b(bytes, { dkLen: 32 }); }
export function p2shSpkHex(redeemHex) { return 'aa20' + hex(blake2b256(unhex(redeemHex))) + '87'; }
export function p2pkSpkHex(xonlyHex) { return '20' + xonlyHex + 'ac'; }

// tx = { version, inputs:[{txid,index,amount,sequence,sigOpCount,spkHex,spkVersion}], outputs:[{value,spkHex,spkVersion,covenant?}], lockTime, gas, payloadHex }
export function sighash(tx, i) {
  const v = tx.version || 0;
  const ins = tx.inputs, outs = tx.outputs;
  const payload = unhex(tx.payloadHex || '');
  const payloadHash = payload.length ? tsh(vb(payload)) : new Uint8Array(32);
  const prevOutputsHash = tsh(cat(...ins.map((x) => cat(unhex(x.txid), u32(x.index)))));
  const sequencesHash = tsh(cat(...ins.map((x) => u64(x.sequence || 0))));
  const sigOpCountsHash = tsh(Uint8Array.from(ins.map((x) => x.sigOpCount ?? 1)));
  const outputsHash = tsh(cat(...outs.map((o) => {
    const body = cat(u64(o.value), u16(o.spkVersion || 0), vb(unhex(o.spkHex)));
    if (v < 1) return body;
    if (!o.covenant) return cat(body, Uint8Array.of(0));
    return cat(body, Uint8Array.of(1), u16(o.covenant.authorizingInput), unhex(o.covenant.covenantId));
  })));
  const me = ins[i];
  const head = v < 1 ? [u16(v), prevOutputsHash, sequencesHash, sigOpCountsHash] : [u16(v), prevOutputsHash, sequencesHash];
  const spent = v < 1 ? [u64(me.amount), u64(me.sequence || 0), Uint8Array.of(me.sigOpCount ?? 1)] : [u64(me.amount), u64(me.sequence || 0)];
  return hex(tsh(cat(...head, unhex(me.txid), u32(me.index), u16(me.spkVersion || 0), vb(unhex(me.spkHex)), ...spent,
    outputsHash, u64(tx.lockTime || 0), new Uint8Array(20), u64(tx.gas || 0), payloadHash, Uint8Array.of(1))));
}
export function signHash(privHex, sighashHex) { return hex(schnorr.sign(unhex(sighashHex), unhex(privHex))); }
export function verifySig(xonlyHex, sighashHex, sigHex) { return schnorr.verify(unhex(sigHex), unhex(sighashHex), unhex(xonlyHex)); }

// minimal script push
export function push(h) {
  const b = unhex(h); const n = b.length;
  if (n === 0) return '00';
  if (n === 1 && b[0] >= 1 && b[0] <= 16) return hex([0x50 + b[0]]);
  if (n <= 75) return hex([n]) + h;
  if (n <= 255) return '4c' + hex([n]) + h;
  if (n <= 65535) { const l = Buffer.alloc(2); l.writeUInt16LE(n); return '4d' + hex(l) + h; }
  const l = Buffer.alloc(4); l.writeUInt32LE(n); return '4e' + hex(l) + h;
}
export function restTx(tx, sigScripts) {
  return {
    version: tx.version || 0,
    inputs: tx.inputs.map((x, k) => ({ previousOutpoint: { transactionId: x.txid, index: x.index }, signatureScript: sigScripts[k], sequence: x.sequence || 0, sigOpCount: x.sigOpCount ?? 1 })),
    outputs: tx.outputs.map((o) => ({ amount: Number(o.value), scriptPublicKey: { version: o.spkVersion || 0, scriptPublicKey: o.spkHex } })),
    lockTime: tx.lockTime || 0, subnetworkId: '0000000000000000000000000000000000000000', payload: tx.payloadHex || '',
  };
}
