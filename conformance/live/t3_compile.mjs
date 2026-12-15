// usage: node t3_compile.mjs <round> <deadlineOffsetDaa>
import fs from 'node:fs'; import { keyAt } from './lib/wallet.mjs'; import * as T from './lib/tx.mjs'; import { post } from './lib/api.mjs';
const [round, off] = process.argv.slice(2);
const A = keyAt(0), B = keyAt(1), Rf = keyAt(2);
const b = (x) => Array.from(Buffer.from(x, 'hex'));
const arg = (kind, v) => ({ kind, value: v, data: v });
const daa = Number((await (await fetch('https://api.kaspa.org/info/blockdag')).json()).virtualDaaScore);
const stake = 100000000, fee = 500000, nonce = Date.now() % 1000000, deadline = daa + Number(off);
const potCtor = [arg('bytes', b(A.xonly)), arg('bytes', b(B.xonly)), arg('bytes', b(Rf.xonly)), arg('int', stake), arg('int', fee), arg('int', deadline), arg('int', nonce)];
const pot = await post('/compile', { source: fs.readFileSync('covenants/t3_pot.sil', 'utf8'), constructor_args: potCtor });
if (!pot.body.success) { console.log(JSON.stringify(pot.body).slice(0, 800)); process.exit(1); }
const potSpkFull = '0000' + T.p2shSpkHex(pot.body.script_hex);
const openCtor = [arg('bytes', b(A.xonly)), arg('bytes', b(B.xonly)), arg('int', stake), arg('bytes', b(potSpkFull)), arg('int', nonce)];
await new Promise((r) => setTimeout(r, 4000));
const open = await post('/compile', { source: fs.readFileSync('covenants/t3_open.sil', 'utf8'), constructor_args: openCtor });
if (!open.body.success) { console.log(JSON.stringify(open.body).slice(0, 800)); process.exit(1); }
fs.writeFileSync(`out/t3_${round}_pot_compile.json`, JSON.stringify(pot, null, 1));
fs.writeFileSync(`out/t3_${round}_open_compile.json`, JSON.stringify(open, null, 1));
fs.writeFileSync(`out/t3_${round}_meta.json`, JSON.stringify({ stake, fee, deadline, nonce, daaAtCompile: daa, A: A.address, B: B.address, referee: Rf.address }, null, 1));
console.log('round', round, 'pot', pot.body.script_hex.length / 2, 'B', 'open', open.body.script_hex.length / 2, 'B deadline', deadline, 'now', daa);
for (const e of [...pot.body.contract.entries, ...open.body.contract.entries]) console.log(e.name, e.dispatch_tag, e.args.map((x) => x.name).join(','));
