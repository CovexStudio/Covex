// Build, sign and (optionally) broadcast a covenant spend directly with our own code ("engine proof").
import fs from 'node:fs';
import * as T from './tx.mjs'; import { keyAt } from './wallet.mjs'; import { post, kaspaApi } from './api.mjs'; import * as L from './ledger.mjs';
// inputs: [{ txid, index, amount, redeemHex, tagHex, args: [ {sig: keyIndex} | {hex} | {int} ], sequence, sigOpCount } | { txid,index,amount, p2pk: keyIndex }]
// args are listed in the order they must be PUSHED (first pushed first).
export function scriptNum(n) {
  n = BigInt(n); if (n === 0n) return '';
  const neg = n < 0n; let a = neg ? -n : n; const out = [];
  while (a > 0n) { out.push(Number(a & 0xffn)); a >>= 8n; }
  if (out[out.length - 1] & 0x80) out.push(neg ? 0x80 : 0); else if (neg) out[out.length - 1] |= 0x80;
  return T.hex(out);
}
export function pushInt(n) { n = BigInt(n); if (n === 0n) return '00'; if (n >= 1n && n <= 16n) return T.hex([0x50 + Number(n)]); if (n === -1n) return '4f'; return T.push(scriptNum(n)); }
export function build({ version = 0, inputs, outputs, lockTime = 0, payloadHex = '' }) {
  const tx = { version, lockTime, gas: 0, payloadHex,
    inputs: inputs.map((x) => ({ txid: x.txid, index: x.index, amount: BigInt(x.amount), sequence: x.sequence || 0, sigOpCount: x.sigOpCount ?? 1,
      spkHex: x.p2pk !== undefined ? T.p2pkSpkHex(keyAt(x.p2pk).xonly) : T.p2shSpkHex(x.redeemHex), spkVersion: 0 })),
    outputs: outputs.map((o) => ({ value: BigInt(o.value), spkHex: o.spkHex, spkVersion: 0 })) };
  const sigScripts = inputs.map((x, i) => {
    const h = T.sighash(tx, i);
    if (x.p2pk !== undefined) { const k = keyAt(x.p2pk); return T.push(T.signHash(k._hex, h) + '01'); }
    let s = '';
    for (const a of x.args || []) {
      if (a.sig !== undefined) { const k = keyAt(a.sig); const sig = T.signHash(k._hex, h); if (!T.verifySig(k.xonly, h, sig)) throw new Error('self-verify failed'); s += T.push(sig + '01'); }
      else if (a.int !== undefined) s += pushInt(a.int);
      else if (a.raw !== undefined) s += a.raw;
      else s += T.push(a.hex);
    }
    if (x.tagHex) s += T.push(x.tagHex);
    return s + T.push(x.redeemHex);
  });
  const inSum = tx.inputs.reduce((a, b) => a + b.amount, 0n), outSum = tx.outputs.reduce((a, b) => a + b.value, 0n);
  return { tx, sigScripts, rest: T.restTx(tx, sigScripts), fee: inSum - outSum };
}
export async function broadcast(built, { via = 'covex' } = {}) {
  const body = { transaction: built.rest, allowOrphan: false };
  if (via === 'covex') return post('/broadcast', { network: 'mainnet', ...body });
  return kaspaApi('/transactions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
export async function confirm(txid, tries = 12) {
  for (let i = 0; i < tries; i++) {
    const r = await kaspaApi('/transactions/' + txid);
    if (r.status === 200 && r.body && r.body.is_accepted) return { accepted: true, block_time: r.body.block_time, accepting: r.body.accepting_block_hash };
    await new Promise((res) => setTimeout(res, 5000));
  }
  return { accepted: false };
}
