// Fund a compiled redeem through Covex's own wallet-signed deploy API (prepare-deploy -> local sighash check -> sign -> submit-deploy).
// usage: node deploy.mjs <compile.json> <stake_kas> <test> <purpose> [keyIndex] [--submit]
import fs from 'node:fs'; import { post } from './lib/api.mjs'; import { keyAt } from './lib/wallet.mjs';
import * as T from './lib/tx.mjs'; import * as L from './lib/ledger.mjs';
const [cfile, stake, test, purpose, idxArg] = process.argv.slice(2);
const submit = process.argv.includes('--submit');
const idx = Number(idxArg && !idxArg.startsWith('--') ? idxArg : 0);
const comp = JSON.parse(fs.readFileSync(cfile, 'utf8')).body;
const k = keyAt(idx);
const stakeSompi = BigInt(Math.round(Number(stake) * 1e8));
L.assertRoom(stakeSompi + 1000000n);
const prep = await post('/covenant/p2sh/prepare-deploy', { network: 'mainnet', deployer_addr: k.address, stake_kas: Number(stake), redeem: { kind: 'silverscript', redeem_script_hex: comp.script_hex } });
const tag = cfile.replace(/.*\//, '').replace('.json', '');
fs.writeFileSync(`out/${tag}_prepare.json`, JSON.stringify(prep, null, 1));
const b = prep.body;
if (!b.success) { console.log('PREPARE REFUSED', prep.status, JSON.stringify(b).slice(0, 800)); process.exit(2); }
const plan = b.deploy_plan || b.plan || b;
console.log('prepare keys', Object.keys(b).join(','));
const p = plan;
// local checks
const mySpk = T.p2pkSpkHex(k.xonly);
const lockSpk = T.p2shSpkHex(comp.script_hex);
const outs = p.outputs.map((o) => ({ value: BigInt(o.value_sompi), spkHex: o.script_public_key_hex.slice(4), spkVersion: o.script_public_key_version }));
if (outs[0].spkHex !== lockSpk || outs[0].value !== stakeSompi) throw new Error('output 0 is not our lock/stake');
for (const o of outs.slice(1)) if (o.spkHex !== mySpk) throw new Error('extra output is not our own address');
const inSum = p.inputs.reduce((s, x) => s + BigInt(x.amount_sompi), 0n), outSum = outs.reduce((s, o) => s + o.value, 0n);
const fee = inSum - outSum;
if (fee > 5000000n) throw new Error('fee too high ' + fee);
for (const x of p.inputs) if (x.prev_script_public_key_hex.slice(4) !== mySpk) throw new Error('input not ours');
if (p.payload_hex !== 'aa20' + T.hex(T.blake2b256(T.unhex(comp.script_hex))) + comp.script_hex) console.log('WARN payload differs from aa20||hash||redeem');
const tx = { version: p.version, lockTime: p.lock_time, gas: p.gas, payloadHex: p.payload_hex,
  inputs: p.inputs.map((x) => ({ txid: x.transaction_id, index: x.index, amount: BigInt(x.amount_sompi), sequence: 0, sigOpCount: x.sig_op_count, spkHex: x.prev_script_public_key_hex.slice(4), spkVersion: 0 })),
  outputs: outs };
const sigs = [];
for (const inp of b.inputs) {
  const mine = T.sighash(tx, inp.index);
  if (mine !== inp.sighash) throw new Error(`sighash mismatch on input ${inp.index}: server ${inp.sighash} local ${mine}`);
  sigs.push({ index: inp.index, signature_hex: T.signHash(k._hex, mine) });
}
console.log(`plan ok: lock ${stakeSompi} sompi to ${p.p2sh_address}, fee ${fee} sompi, inputs ${p.inputs.length}, local sighash == server sighash`);
if (!submit) { console.log('dry run, not submitted'); process.exit(0); }
const sub = await post('/covenant/p2sh/submit-deploy', { session_id: b.session_id, signatures: sigs });
fs.writeFileSync(`out/${tag}_submit.json`, JSON.stringify(sub, null, 1));
console.log('submit', sub.status, JSON.stringify(sub.body).slice(0, 1200));
const txid = sub.body.deploy_tx_id || sub.body.tx_id || sub.body.transaction_id || sub.body.txid || sub.body.transactionId;
if (txid) L.add({ test, purpose, amount_sompi: String(stakeSompi), outflow_sompi: String(stakeSompi), fee_sompi: String(fee), txid, status: 'locked (submitted, confirming)', lock_address: p.p2sh_address, redeem_hex: comp.script_hex, key_index: idx });
