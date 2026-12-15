import fs from 'node:fs'; import * as S from './lib/spend.mjs'; import * as T from './lib/tx.mjs'; import { keyAt } from './lib/wallet.mjs'; import * as L from './lib/ledger.mjs';
const mode = process.argv[2] || 'good';
const meta = JSON.parse(fs.readFileSync('out/t4_meta.json'));
const deps = ['453afdf2bf089463073a87463dcbf8cf1202cfbed2d92863a0198a4bf11df06b', '621c4351a32940a9cfb6d8e370fa69297df5d23a3f285179a48b212c0cb8b276', 'e8e6e86f2bdd6ae4850a98665a0b3603fea36629d8c33dba0db1574c138ff5df', '822bdae450484e3cc5d44b28a394466c5c2834466a4277d53ce35e944924debb'];
const comps = [0, 1, 2, 3].map((i) => JSON.parse(fs.readFileSync(`out/t4_p${i}_compile.json`)).body);
const outcome = 1; const all = BigInt(meta.total1 + meta.total2); const winTotal = BigInt(outcome === 1 ? meta.total1 : meta.total2);
const expected = meta.P.map((p, i) => ({ ...p, i })).filter((p) => p.pool === outcome).sort((a, b) => a.oi - b.oi).map((p) => {
  const gross = BigInt(p.amt) * all / winTotal; const net = gross - gross * BigInt(meta.feeBps) / 10000n; return { pos: p.i, holder: p.h, gross, net };
});
console.log('expected payouts', expected.map((e) => `p${e.pos} -> idx${e.holder}: gross ${e.gross} net ${e.net}`).join(' | '));
let outputs = expected.map((e) => ({ value: e.net, spkHex: T.p2pkSpkHex(keyAt(e.holder).xonly) }));
if (mode === 'bad-amount') outputs[0].value -= 100000n, outputs[1].value += 100000n;
const tag = comps[0].contract.entries.find((e) => e.name === 'settle').dispatch_tag;
const inputs = deps.map((txid, i) => ({ txid, index: 0, amount: BigInt(meta.P[i].amt), redeemHex: comps[i].script_hex, tagHex: tag, args: [{ sig: 2 }, { int: outcome }], sigOpCount: 1 }));
const built = S.build({ inputs, outputs });
const fee = built.fee; L.assertRoom(fee);
console.log('inputs', inputs.length, 'outputs', outputs.length, 'fee', fee.toString(), 'sum out', outputs.reduce((s, o) => s + o.value, 0n).toString());
const r = await S.broadcast(built); console.log(mode, r.status, JSON.stringify(r.body).slice(0, 400));
fs.writeFileSync(`out/t4_settle_${mode}.json`, JSON.stringify({ expected: expected.map((e) => ({ ...e, gross: String(e.gross), net: String(e.net) })), rest: built.rest, resp: r }, null, 1));
const id = r.body.transactionId;
if (id && mode !== 'good') console.log('!!! NEGATIVE ACCEPTED');
if (id) { L.add({ test: 'T4', purpose: `engine proof: one settlement spends all 4 positions (pool 1 wins); payouts ${expected.map((e) => `p${e.pos} ${Number(e.net) / 1e8}`).join(', ')} KAS match the expected math`, amount_sompi: String(outputs.reduce((s, o) => s + o.value, 0n)), outflow_sompi: '0', fee_sompi: String(fee), txid: id, status: 'paid out to wallet idx0 + idx1' });
  for (const d of deps) L.update(d, { status: 'settled ' + id.slice(0, 12) });
  console.log(JSON.stringify(await S.confirm(id))); }
