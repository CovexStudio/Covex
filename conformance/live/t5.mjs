import fs from 'node:fs'; import { keyAt } from './lib/wallet.mjs'; import { post } from './lib/api.mjs'; import * as T from './lib/tx.mjs'; import * as S from './lib/spend.mjs'; import * as L from './lib/ledger.mjs';
const step = process.argv[2];
const b = (x) => Array.from(Buffer.from(x, 'hex')); const arg = (kind, v) => ({ kind, value: v, data: v });
const O = keyAt(0);
if (step === 'compile') {
  const nonce = Date.now() % 1000000;
  const f = await post('/compile', { source: fs.readFileSync('covenants/t5_first.sil', 'utf8'), constructor_args: [arg('bytes', b(O.xonly)), arg('int', 500000), arg('int', nonce)] });
  await new Promise((r) => setTimeout(r, 4000));
  const firstSpk = '0000' + T.p2shSpkHex(f.body.script_hex);
  const s = await post('/compile', { source: fs.readFileSync('covenants/t5_second.sil', 'utf8'), constructor_args: [arg('bytes', b(O.xonly)), arg('bytes', b(firstSpk)), arg('int', nonce)] });
  fs.writeFileSync('out/t5_first_compile.json', JSON.stringify(f, null, 1)); fs.writeFileSync('out/t5_second_compile.json', JSON.stringify(s, null, 1));
  console.log(f.body.success, s.body.success, f.body.script_hex?.length / 2, s.body.script_hex?.length / 2, JSON.stringify(s.body).slice(0, s.body.success ? 0 : 600));
} else {
  const [firstTx, secondTx] = process.argv.slice(3);
  const f = JSON.parse(fs.readFileSync('out/t5_first_compile.json')).body, s = JSON.parse(fs.readFileSync('out/t5_second_compile.json')).body;
  const tag = (c, n) => c.contract.entries.find((e) => e.name === n).dispatch_tag;
  const amt = 50000000n, fee = 400000n; L.assertRoom(fee);
  let built;
  if (step === 'second-alone') built = S.build({ inputs: [{ txid: secondTx, index: 0, amount: amt, redeemHex: s.script_hex, tagHex: tag(s, 'pair'), args: [], sigOpCount: 1 }], outputs: [{ value: amt - fee, spkHex: T.p2pkSpkHex(O.xonly) }] });
  else built = S.build({ inputs: [
    { txid: firstTx, index: 0, amount: amt, redeemHex: f.script_hex, tagHex: tag(f, 'pair'), args: [], sigOpCount: 1 },
    { txid: secondTx, index: 0, amount: amt, redeemHex: s.script_hex, tagHex: tag(s, 'pair'), args: [], sigOpCount: 1 }],
    outputs: [{ value: amt * 2n - fee, spkHex: T.p2pkSpkHex(O.xonly) }] });
  const r = await S.broadcast(built); console.log(step, r.status, JSON.stringify(r.body).slice(0, 400));
  fs.writeFileSync(`out/t5_${step}.json`, JSON.stringify({ rest: built.rest, resp: r }, null, 1));
  const id = r.body.transactionId;
  if (id && step !== 'combined') console.log('!!! NEGATIVE ACCEPTED');
  if (id) { L.add({ test: 'T5', purpose: 'engine proof: combined spend of two different covenants in one transaction (each entry checks the other coin is present); pays owner the sum', amount_sompi: String(amt * 2n - fee), outflow_sompi: '0', fee_sompi: String(fee), txid: id, status: 'recovered' });
    L.update(firstTx, { status: 'spent by combined ' + id.slice(0, 12) }); L.update(secondTx, { status: 'spent by combined ' + id.slice(0, 12) });
    console.log(JSON.stringify(await S.confirm(id))); }
}
