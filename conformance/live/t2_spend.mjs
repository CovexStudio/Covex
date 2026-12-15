import fs from 'node:fs'; import * as S from './lib/spend.mjs'; import * as T from './lib/tx.mjs'; import { keyAt } from './lib/wallet.mjs'; import * as L from './lib/ledger.mjs';
const comp = JSON.parse(fs.readFileSync('out/t2_compile.json')).body; const R = comp.script_hex;
const ctor = JSON.parse(fs.readFileSync('covenants/t2_entries.ctor.json')); const AFTER = ctor[2].data;
const tags = Object.fromEntries(comp.contract.entries.map((e) => [e.name, e.dispatch_tag]));
const owner = keyAt(0); const ownerSpk = T.p2pkSpkHex(owner.xonly); const lockSpk = T.p2shSpkHex(R);
const secret = fs.readFileSync('out/t2_secret.hex', 'utf8').trim();
const [step, txid, amountArg] = process.argv.slice(2); const amount = BigInt(amountArg || 100000000);
const fee = 300000n; L.assertRoom(fee);
let spec, purpose, expectFail = false, lockTime = 0;
if (step === 'keep') { spec = { tag: 'keep', args: [] }; purpose = 'engine proof: entry keep (no signature) moves the coin to the same covenant script (continuation)'; }
if (step === 'payBack') { spec = { tag: 'payBack', args: [] }; purpose = 'engine proof: entry payBack (no signature) pays the coin to the owner'; }
if (step === 'reveal-bad') { spec = { tag: 'reveal', args: [{ sig: 0 }, { hex: 'deadbeef' }] }; expectFail = true; }
if (step === 'reveal') { spec = { tag: 'reveal', args: [{ sig: 0 }, { hex: secret }] }; purpose = 'engine proof: entry reveal (preimage + owner signature) pays the owner'; }
if (step === 'later-early') { spec = { tag: 'later', args: [{ sig: 0 }] }; lockTime = AFTER - 1; expectFail = true; }
if (step === 'later') { spec = { tag: 'later', args: [{ sig: 0 }] }; lockTime = AFTER; purpose = 'engine proof: entry later (DAA lock + owner signature) pays the owner'; }
const out = step === 'keep' ? lockSpk : ownerSpk;
const built = S.build({ lockTime, inputs: [{ txid, index: 0, amount, redeemHex: R, tagHex: tags[spec.tag], args: spec.args, sigOpCount: 1 }], outputs: [{ value: amount - fee, spkHex: out }] });
const r = await S.broadcast(built, { via: 'covex' });
console.log(step, 'broadcast', r.status, JSON.stringify(r.body).slice(0, 500));
fs.writeFileSync(`out/t2_${step}_${txid.slice(0, 8)}.json`, JSON.stringify({ rest: built.rest, resp: r }, null, 1));
const id = r.body.transactionId || r.body.tx_id;
if (id && expectFail) console.log('!!! NEGATIVE TEST WAS ACCEPTED');
if (id) {
  L.add({ test: 'T2', purpose, amount_sompi: String(amount - fee), outflow_sompi: '0', fee_sompi: String(fee), txid: id, status: step === 'keep' ? 'locked (continued in covenant)' : 'recovered (confirming)' });
  L.update(txid, { status: `spent by ${step} ${id.slice(0, 12)}` });
  const c = await S.confirm(id); console.log('confirm', JSON.stringify(c));
  if (c.accepted) L.update(id, { status: step === 'keep' ? 'locked (continued, accepted)' : 'recovered (accepted)' });
}
