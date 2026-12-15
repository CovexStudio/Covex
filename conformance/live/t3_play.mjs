// usage: node t3_play.mjs <round> join <openTx> | win <A|B> <potTx> | refund <potTx> | refund-early <potTx>
import fs from 'node:fs'; import * as S from './lib/spend.mjs'; import * as T from './lib/tx.mjs'; import { keyAt } from './lib/wallet.mjs'; import { kaspaApi } from './lib/api.mjs'; import * as L from './lib/ledger.mjs';
const [round, step, ...rest] = process.argv.slice(2);
const pot = JSON.parse(fs.readFileSync(`out/t3_${round}_pot_compile.json`)).body, open = JSON.parse(fs.readFileSync(`out/t3_${round}_open_compile.json`)).body;
const meta = JSON.parse(fs.readFileSync(`out/t3_${round}_meta.json`));
const tag = (c, n) => c.contract.entries.find((e) => e.name === n).dispatch_tag;
const A = keyAt(0), B = keyAt(1);
const potSpk = T.p2shSpkHex(pot.script_hex);
const stake = BigInt(meta.stake);
let built, purpose, status, outflow = '0', expectFail = false; const fee = 400000n; L.assertRoom(fee + stake);
if (step === 'join') {
  const openTx = rest[0];
  const u = (await kaspaApi(`/addresses/${B.address}/utxos`)).body.sort((x, y) => Number(BigInt(y.utxoEntry.amount) - BigInt(x.utxoEntry.amount)))[0];
  const bIn = BigInt(u.utxoEntry.amount);
  built = S.build({ inputs: [
    { txid: openTx, index: 0, amount: stake, redeemHex: open.script_hex, tagHex: tag(open, 'join'), args: [{ sig: 1 }], sigOpCount: 1 },
    { txid: u.outpoint.transactionId, index: u.outpoint.index, amount: bIn, p2pk: 1, sigOpCount: 1 }],
    outputs: [{ value: stake * 2n, spkHex: potSpk }, { value: bIn - stake - fee, spkHex: T.p2pkSpkHex(B.xonly) }] });
  purpose = `engine proof: side B joins with an equal 1 KAS (2 inputs: covenant entry join + B's own coin) into the shared lock, ${round}`; status = 'locked (shared lock 2 KAS)'; outflow = String(stake);
} else if (step === 'win') {
  const [who, potTx] = rest; const W = who === 'A' ? A : B;
  built = S.build({ inputs: [{ txid: potTx, index: 0, amount: stake * 2n, redeemHex: pot.script_hex, tagHex: tag(pot, who === 'A' ? 'winA' : 'winB'), args: [{ sig: 2 }], sigOpCount: 1 }],
    outputs: [{ value: stake * 2n - fee, spkHex: T.p2pkSpkHex(W.xonly) }] });
  purpose = `engine proof: attested result pays side ${who} the whole 2 KAS (entry win${who}, referee signature), ${round}`; status = 'paid out to wallet idx' + (who === 'A' ? 0 : 1);
} else if (step.startsWith('refund')) {
  const potTx = rest[0]; const lockTime = step === 'refund-early' ? meta.deadline - 1 : meta.deadline; expectFail = step === 'refund-early';
  const half = fee / 2n;
  built = S.build({ lockTime, inputs: [{ txid: potTx, index: 0, amount: stake * 2n, redeemHex: pot.script_hex, tagHex: tag(pot, 'refund'), args: [], sigOpCount: 1 }],
    outputs: [{ value: stake - half, spkHex: T.p2pkSpkHex(A.xonly) }, { value: stake - half, spkHex: T.p2pkSpkHex(B.xonly) }] });
  purpose = `engine proof: after the deadline each side gets its stake back (entry refund, no signature, 2 enforced outputs), ${round}`; status = 'recovered (split to idx0 + idx1)';
}
const r = await S.broadcast(built); console.log(step, r.status, JSON.stringify(r.body).slice(0, 400));
fs.writeFileSync(`out/t3_${round}_${step}.json`, JSON.stringify({ rest: built.rest, resp: r }, null, 1));
const id = r.body.transactionId;
if (id && expectFail) console.log('!!! NEGATIVE TEST ACCEPTED');
if (id) { L.add({ test: 'T3', purpose, amount_sompi: String(step === 'join' ? stake * 2n : stake * 2n - fee), outflow_sompi: outflow, fee_sompi: String(fee), txid: id, status });
  if (rest[rest.length - 1] && /^[0-9a-f]{64}$/.test(rest[rest.length - 1])) L.update(rest[rest.length - 1], { status: `spent by ${step} ${id.slice(0, 12)}` });
  console.log(JSON.stringify(await S.confirm(id))); }
