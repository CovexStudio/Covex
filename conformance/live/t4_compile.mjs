import fs from 'node:fs'; import { keyAt } from './lib/wallet.mjs'; import { post } from './lib/api.mjs';
const b = (x) => Array.from(Buffer.from(x, 'hex')); const arg = (kind, v) => ({ kind, value: v, data: v });
const daa = Number((await (await fetch('https://api.kaspa.org/info/blockdag')).json()).virtualDaaScore);
const R = keyAt(2);
// positions: holder key index, pool, amount (sompi), index among that pool's winners, funder key index
const P = [ { h: 0, pool: 1, amt: 100000000, oi: 0, f: 0 }, { h: 1, pool: 1, amt: 50000000, oi: 1, f: 1 }, { h: 0, pool: 2, amt: 50000000, oi: 0, f: 0 }, { h: 3, pool: 2, amt: 100000000, oi: 1, f: 0 } ];
const total1 = P.filter((p) => p.pool === 1).reduce((s, p) => s + p.amt, 0), total2 = P.filter((p) => p.pool === 2).reduce((s, p) => s + p.amt, 0);
const count1 = P.filter((p) => p.pool === 1).length, count2 = P.filter((p) => p.pool === 2).length;
const feeBps = 50, deadline = daa + 36000, nonce = Date.now() % 1000000;
const src = fs.readFileSync('covenants/t4_position.sil', 'utf8');
for (const [i, p] of P.entries()) {
  const k = keyAt(p.h);
  const ctor = [arg('bytes', b(k.xonly)), arg('bytes', b(R.xonly)), arg('int', p.pool), arg('int', p.amt), arg('int', total1), arg('int', total2), arg('int', count1), arg('int', count2), arg('int', p.oi), arg('int', feeBps), arg('int', deadline), arg('int', nonce + i)];
  const r = await post('/compile', { source: src, constructor_args: ctor });
  if (!r.body.success) { console.log(JSON.stringify(r.body).slice(0, 900)); process.exit(1); }
  fs.writeFileSync(`out/t4_p${i}_compile.json`, JSON.stringify(r, null, 1));
  console.log('p' + i, r.body.script_hex.length / 2, 'bytes', r.body.contract.entries.map((e) => e.name + ':' + e.dispatch_tag + '(' + e.args.map((a) => a.name).join(',') + ')').join(' '));
  await new Promise((res) => setTimeout(res, 4000));
}
fs.writeFileSync('out/t4_meta.json', JSON.stringify({ P, total1, total2, count1, count2, feeBps, deadline, daa }, null, 1));
