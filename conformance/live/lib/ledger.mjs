import fs from 'node:fs';
const F = new URL('../ledger.json', import.meta.url);
const MD = new URL('../LEDGER.md', import.meta.url);
export const CAP_SOMPI = 50n * 100000000n;
export function load() { try { return JSON.parse(fs.readFileSync(F, 'utf8')); } catch { return []; } }
// gross outflow: every sompi locked into a covenant or paid to a non-wallet script, plus every fee paid by the wallet
export function grossOutflow(rows = load()) { return rows.reduce((s, r) => s + BigInt(r.outflow_sompi || 0) + BigInt(r.fee_sompi || 0), 0n); }
export function assertRoom(extraSompi) {
  const g = grossOutflow();
  if (g + BigInt(extraSompi) > CAP_SOMPI) throw new Error(`CAP: gross ${g} + ${extraSompi} would exceed 50 KAS`);
  return g;
}
const kas = (s) => (Number(BigInt(s)) / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
export function add(row) {
  const rows = load(); row.time = row.time || new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Copenhagen' }).slice(0, 16);
  rows.push(row); fs.writeFileSync(F, JSON.stringify(rows, null, 1)); render(rows); return row;
}
export function update(txid, patch) { const rows = load(); for (const r of rows) if (r.txid === txid) Object.assign(r, patch); fs.writeFileSync(F, JSON.stringify(rows, null, 1)); render(rows); }
export function render(rows = load()) {
  const head = fs.readFileSync(MD, 'utf8').split('\n| time CET |')[0];
  let s = head + '\n| time CET | test | purpose | amount KAS | fee KAS | txid | status |\n|---|---|---|---|---|---|---|\n';
  for (const r of rows) s += `| ${r.time} | ${r.test} | ${r.purpose} | ${kas(r.amount_sompi || 0)} | ${kas(r.fee_sompi || 0)} | ${r.txid} | ${r.status} |\n`;
  s += `\nGross outflow counted against the cap (locks + payments out + fees): ${kas(grossOutflow(rows))} KAS of 50.\n`;
  fs.writeFileSync(MD, s);
}
