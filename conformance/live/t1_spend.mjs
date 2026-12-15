import fs from 'node:fs'; import * as S from './lib/spend.mjs'; import * as T from './lib/tx.mjs'; import { keyAt } from './lib/wallet.mjs'; import * as L from './lib/ledger.mjs';
const comp = JSON.parse(fs.readFileSync('out/t1_compile.json')).body;
const TX = '7b1285f0d8c21d9955beda63c8222088e5ea00a5736e30ff02b129e142558998';
const owner = keyAt(0); const fee = 300000n;
L.assertRoom(fee);
const built = S.build({ inputs: [{ txid: TX, index: 0, amount: 100000000n, redeemHex: comp.script_hex, tagHex: '926fea0e', args: [{ sig: 0 }], sigOpCount: 1 }],
  outputs: [{ value: 100000000n - fee, spkHex: T.p2pkSpkHex(owner.xonly) }] });
fs.writeFileSync('out/t1_spend_tx.json', JSON.stringify(built.rest, null, 1));
const r = await S.broadcast(built, { via: 'covex' });
console.log('broadcast', r.status, JSON.stringify(r.body).slice(0, 600));
const txid = r.body.transactionId || r.body.tx_id;
if (txid) {
  L.add({ test: 'T1', purpose: 'engine proof: entry recover (owner signature) returns 1 KAS to owner; built+signed with SDK code, relayed via Covex /broadcast', amount_sompi: String(100000000n - fee), outflow_sompi: '0', fee_sompi: String(fee), txid, status: 'recovered (confirming)' });
  L.update(TX, { status: 'recovered via recover ' + txid.slice(0, 12) });
  const c = await S.confirm(txid); console.log('confirm', JSON.stringify(c));
  if (c.accepted) L.update(txid, { status: 'recovered (accepted)' });
}
