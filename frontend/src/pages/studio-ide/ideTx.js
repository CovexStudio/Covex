import { contractOf, planInput, planOutput, stateOfRedeem, redeemWithState, encodeState, p2pkLock } from '../../lib/platform/covenantKit.js';
import { cleanPlan, chooseFunding, summarize, walletRequest, broadcastBody, feeFor } from '../../lib/platform/txSign.js';
import { keylessBody } from '../../lib/platform/keeper.js';
import { fetchWalletCoins } from '../../lib/gamePlay.js';
import { scriptOfAddress } from '../../lib/claim/claimCall.js';
import { humanEntryLabel, defaultEntryButtonText, parseArgType, typeLabel, typeText as argTypeText, checkArgValue, lockStateView } from '../../lib/entryArgs.js';
import { apiUrl } from '../../lib/apiBase.js';

export const SAMPLE_KEY = '11'.repeat(32);

export function compiledOf(facts) {
  if (!facts?.scriptHex) return null;
  return {
    success: true,
    contract_name: facts.contract,
    script_hex: facts.scriptHex,
    abi: { contracts: { [facts.contract]: { entries: facts.entryAbi || {}, runtime_state: { fields: facts.fields || [] }, compiled: { state_span: { offset: facts.stateOffset, len: facts.stateLen } } } } },
  };
}

export function contractFrom(facts) {
  const c = compiledOf(facts);
  if (!c) return null;
  try { return contractOf(c); } catch { return null; }
}

export function stateFields(facts) {
  return (facts?.fields || []).map((f) => ({ name: f.name, type: argTypeText(f.type) }));
}

export function entryList(facts) {
  const abi = facts?.entryAbi || {};
  const names = facts?.entries?.length ? facts.entries : Object.keys(abi);
  return names.map((raw) => {
    const e = abi[raw] || {};
    const h = humanEntryLabel(raw, facts?.abiMeta || {});
    const params = (e.params || e.args || []).map((p) => {
      const text = argTypeText(p.type ?? p.kind);
      return { name: p.name || '', text, parsed: parseArgType(text), label: typeLabel(text) };
    });
    return { raw, label: h.label, role: h.role, note: h.note || '', button: defaultEntryButtonText(raw, facts?.abiMeta || {}), params, signs: params.some((p) => p.parsed.kind === 'sig'), tag: e.dispatch_tag || '' };
  });
}

export function coinOf(coin, root, facts, cid) {
  const c = coin || {};
  const txid = String(c.tx_id || c.txid || root?.txid || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(txid)) return null;
  let redeem = String(c.redeem_hex || '').toLowerCase();
  if (!redeem && root?.state_hex && facts?.scriptHex) {
    redeem = facts.scriptHex.slice(0, facts.stateOffset * 2) + root.state_hex + facts.scriptHex.slice((facts.stateOffset + facts.stateLen) * 2);
  }
  if (!redeem && facts?.scriptHex) redeem = facts.scriptHex;
  return {
    txid,
    index: Number(c.index ?? root?.index ?? 0),
    value_sompi: String(c.value_sompi ?? c.value ?? c.amount ?? root?.sompi ?? '0'),
    redeem_hex: redeem,
    covenant_id: String(c.covenant_id || root?.covenant_id || cid || '').toLowerCase(),
    daa_score: String(c.daa_score ?? c.daa ?? '0'),
    simulated: !!c.simulated,
  };
}

export function stateRows(facts, redeemHex) {
  if (!facts || !redeemHex) return { ok: false, rows: [], reason: 'No coin yet.' };
  const contract = contractFrom(facts);
  if (contract && contract.fields.length) {
    try {
      const s = stateOfRedeem(contract, redeemHex);
      return { ok: true, rows: contract.fields.map((f) => ({ name: f.name, type: argTypeText(f.type), value: String(s[f.name]) })), values: s };
    } catch { /* fall through */ }
  }
  const v = lockStateView({ redeemHex, fields: stateFields(facts), span: facts.stateLen ? { offset: facts.stateOffset, len: facts.stateLen } : null });
  return v.ok ? { ok: true, rows: v.rows.map((r) => ({ ...r, value: String(r.value) })), values: Object.fromEntries(v.rows.map((r) => [r.name, r.value])) } : { ok: false, rows: [], reason: v.reason || 'This covenant keeps no state.' };
}

function argOut(p, raw, stateFieldsList) {
  const k = p.parsed.kind;
  if (k === 'sig') return undefined;
  const ck = checkArgValue(p.parsed, raw, stateFieldsList);
  if (!ck.ok) throw new Error(p.name + ': ' + ck.reason);
  if (k === 'bool') return ck.value === 'true';
  if (k === 'string' || k === 'text') return ck.value;
  return ck.value;
}

export function spendKey(address) {
  const a = String(address || '').trim();
  if (/^[0-9a-f]{64}$/i.test(a)) return p2pkLock(a);
  let spk = '';
  try { spk = scriptOfAddress(a); } catch { spk = ''; }
  if (!spk) throw new Error('That is not a Kaspa address.');
  return String(spk).toLowerCase().replace(/^0000/, '');
}

export const quietErr = (e) => !!(e && (e.cancelled || e.code === 'USER_CANCELLED' || e.code === 4001 || /^(Closed\.|.*cancelled\.?)$/i.test(String(e.message || ''))));

export function kasSompi(text) {
  const t = String(text ?? '').trim();
  if (!/^[0-9]{1,11}(\.[0-9]{1,8})?$/.test(t)) throw new Error('Write an amount like 1.5');
  const [w, f = ''] = t.split('.');
  return BigInt(w) * 100000000n + BigInt((f + '00000000').slice(0, 8));
}

export function sompiKas(v) {
  const n = BigInt(v || 0);
  const neg = n < 0n;
  const a = neg ? -n : n;
  const f = (a % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return (neg ? '-' : '') + (a / 100000000n).toString() + (f ? '.' + f : '');
}

export function buildPlan({ facts, coin, entry, args, outputs, lockTime = '0', sequence = '0', payload = '', budget = 10, signer = '' }) {
  const contract = contractFrom(facts);
  if (!contract) throw new Error('The covenant does not compile yet.');
  if (!coin) throw new Error('There is no coin to spend yet.');
  const e = entryList(facts).find((x) => x.raw === entry);
  if (!e) throw new Error('Pick an entry.');
  const sf = stateFields(facts);
  const values = {};
  for (const p of e.params) { const v = argOut(p, args?.[p.name], sf); if (v !== undefined) values[p.name] = v; }
  const input = planInput(contract, coin, entry, values, { budget: Number(budget) || 0, signer: signer || '', sequence: Number(sequence) || 0 });
  const outs = (outputs || []).map((o, n) => {
    const amount = kasSompi(o.amount);
    if (amount <= 0n) throw new Error('Output ' + (n + 1) + ' holds nothing.');
    if (o.kind === 'same' || o.kind === 'state') {
      const redeem = o.kind === 'state' ? redeemWithState(contract, coin.redeem_hex, Object.fromEntries(Object.entries(o.state || {}).filter(([, v]) => String(v ?? '').trim() !== ''))) : coin.redeem_hex;
      return planOutput(redeem, amount, { redeem: true, covenantId: coin.covenant_id, input: 0 });
    }
    if (o.kind === 'address') return planOutput(spendKey(o.to), amount);
    if (o.kind === 'script') {
      const h = String(o.to || '').trim().toLowerCase();
      if (!h || h.length % 2 || /[^0-9a-f]/.test(h)) throw new Error('Output ' + (n + 1) + ' needs a script in hex.');
      return planOutput(h, amount);
    }
    throw new Error('Output ' + (n + 1) + ' has no kind.');
  });
  if (!outs.length) throw new Error('Add at least one output.');
  const pay = String(payload || '').trim().toLowerCase();
  if (pay && (pay.length % 2 || /[^0-9a-f]/.test(pay))) throw new Error('The payload is hex bytes.');
  const lt = String(lockTime || '0').trim() || '0';
  if (!/^[0-9]{1,20}$/.test(lt)) throw new Error('The lock time is a whole DAA score.');
  return { tx_version: 1, entry: e.label, inputs: [input], outputs: outs, lock_time: lt, payload_hex: pay };
}

export const MASS_LIMIT = 500000;
export const MASS_WARN = 400000;

export function planMass(plan) {
  let size = 94 + String(plan.payload_hex || '').length / 2;
  let compute = 0;
  for (const i of plan.inputs || []) {
    size += 52 + String(i.signature_script_hex || '').length / 2;
    compute += 1000 * (Number(i.compute_budget || 0) + (i.sig_slots || []).length) * (i.covenant_id ? 2 : 1);
  }
  for (const o of plan.outputs || []) {
    const l = String(o.script_public_key_hex || '').length / 2;
    size += 18 + l + (o.covenant ? 34 : 0);
    compute += (2 + l) * 10;
  }
  const mass = Math.max(compute + size, 2 * size);
  return { size, mass, warn: mass > MASS_WARN, over: mass > MASS_LIMIT };
}

export function planFee(plan, walletXonly) {
  const clean = cleanPlan(plan, walletXonly || SAMPLE_KEY);
  const inSum = clean.inputs.reduce((s, i) => s + BigInt(i.value_sompi), 0n);
  const outSum = clean.outputs.reduce((s, o) => s + BigInt(o.value_sompi), 0n);
  const fee0 = feeFor(clean, 0);
  return { inSum, outSum, fee: fee0, left: inSum - outSum - fee0, needsWallet: inSum - outSum < fee0, signs: clean.inputs.some((i) => i.sig_slots.length) };
}

async function post(path, body) {
  const r = await fetch(apiUrl(path), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, reply: out };
}

export async function sendBody(body, checkOnly) {
  const payload = { ...body };
  if (checkOnly) payload.check_only = true; else delete payload.check_only;
  const res = await post('/covenant/broadcast', payload);
  const txid = res.reply?.tx_id || res.reply?.transactionId || null;
  const refused = !res.ok || res.reply?.may_submit === false || res.reply?.ok === false;
  return { ...res, txid, refused, message: String(res.reply?.message || res.reply?.error || res.reply?.reason || (refused ? 'HTTP ' + res.status : 'Accepted')).slice(0, 400) };
}

export async function engineRun({ facts, entry, source, ctor, coin, outputs, args, lockTime }) {
  const contract = contractFrom(facts);
  const e = entryList(facts).find((x) => x.raw === entry);
  if (!contract || !e) throw new Error('Pick an entry.');
  const outs = (outputs || []).filter((o) => o.kind === 'same' || o.kind === 'state').map((o) => ({
    amount: Number(kasSompi(o.amount)),
    redeem_hex: o.kind === 'state' ? redeemWithState(contract, coin.redeem_hex, Object.fromEntries(Object.entries(o.state || {}).filter(([, v]) => String(v ?? '').trim() !== ''))) : coin.redeem_hex,
  }));
  if (!outs.length) outs.push({ amount: Math.max(1, Number(BigInt(coin.value_sompi) - 100000n)), redeem_hex: coin.redeem_hex });
  const values = {};
  const sf = stateFields(facts);
  for (const p of e.params) { if (p.parsed.kind === 'sig') continue; values[p.name] = argOut(p, args?.[p.name], sf); }
  const { witness } = await import('../../lib/platform/covenantKit.js');
  const w = witness(contract, entry, values);
  const base = { source, constructor_args: ctor, entry, input_amount: Number(coin.value_sompi), lock_time: Number(lockTime || 0), outputs: outs, witness_hex: w.hex };
  const res = await post('/covenant/exec', base);
  const d = res.reply || {};
  return { accepted: d.engineAccepted === true, reason: String(d.reason || d.error || (res.ok ? '' : 'HTTP ' + res.status)), signs: e.signs };
}

export async function walletSpend({ plan, wallet, project, confirm, checkOnly }) {
  const address = wallet?.address;
  if (!address) throw new Error('Connect Covex Wallet first.');
  const { xonlyOfAddress } = await import('../../lib/claim/claimModel.js');
  const xonly = xonlyOfAddress(address);
  if (!xonly) throw new Error('This wallet has no schnorr key. Use Covex Wallet.');
  const clean = cleanPlan(plan, xonly);
  const inSum = clean.inputs.reduce((s, i) => s + BigInt(i.value_sompi), 0n);
  const outSum = clean.outputs.reduce((s, o) => s + BigInt(o.value_sompi), 0n);
  const signs = clean.inputs.some((i) => i.sig_slots.length);
  if (!signs && outSum + feeFor(clean, 0) <= inSum && !clean.genesis) {
    const body = keylessBody({ ...clean, inputs: clean.inputs.map((i) => ({ ...i, compute_budget: i.compute_budget })) }, { checkOnly: false });
    if (confirm && !checkOnly) { const ok = await confirm({ rows: clean.outputs.map((o, n) => ({ n: n + 1, sompi: BigInt(o.value_sompi), to: o.covenant ? 'a covenant coin' : 'an address' })), fromWallet: 0n, networkFee: inSum - outSum, keyless: true }); if (!ok) throw new Error('Closed.'); }
    return { body, signedBy: 'nobody' };
  }
  const coins = clean.genesis || outSum >= inSum ? await fetchWalletCoins(address, xonly) : [];
  const funding = chooseFunding(clean, coins);
  const summary = summarize(clean, funding, xonly);
  if (confirm) { const ok = await confirm(summary); if (!ok) throw new Error('Closed.'); }
  const req = walletRequest(clean, funding, xonly, { project: project || 'Studio' });
  if (!req.needsWallet) throw new Error('This spend needs another key, so Covex Wallet cannot finish it alone.');
  const signed = await wallet.signTransactionInputs(req.txJsonString, req.options.signInputs, { covexReview: req.options.covexReview });
  return { body: broadcastBody(clean, req, signed, { walletAddress: address }), signedBy: 'wallet' };
}

export function encodeStateHex(facts, values) {
  const contract = contractFrom(facts);
  if (!contract) throw new Error('The covenant does not compile yet.');
  return encodeState(contract, values);
}

export function simCoinFrom(facts, base, stateValues, sompi) {
  const contract = contractFrom(facts);
  if (!contract || !base) return null;
  let redeem = base.redeem_hex;
  if (contract.fields.length && stateValues) {
    try { redeem = redeemWithState(contract, base.redeem_hex, Object.fromEntries(Object.entries(stateValues).filter(([, v]) => String(v ?? '').trim() !== ''))); } catch { redeem = base.redeem_hex; }
  }
  const stateHex = contract.stateLen ? redeem.slice(contract.stateOffset * 2, (contract.stateOffset + contract.stateLen) * 2) : '';
  return { ...base, redeem_hex: redeem, state_hex: stateHex, value_sompi: String(sompi ?? base.value_sompi), simulated: true };
}

const litOf = (type, v) => {
  const k = String(type?.kind || type || '');
  if (k === 'int' && (typeof v === 'number' || typeof v === 'bigint')) return String(v);
  if (k === 'bool' && typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string' && /^[0-9a-f]*$/i.test(v) && v.length % 2 === 0 && /byte|array/.test(k)) return '0x' + v.toLowerCase();
  return null;
};

export function sourceWithState(source, fields, state) {
  let src = String(source || '');
  const head = src.search(/\b(entry|function)\s+\w+\s*\(/);
  if (head < 0) return null;
  let top = src.slice(0, head);
  for (const f of fields || []) {
    if (!(f.name in (state || {}))) return null;
    const lit = litOf(f.type, state[f.name]);
    if (lit === null) return null;
    const re = new RegExp('(\\b[A-Za-z_][\\w\\[\\]]*\\s+' + f.name + '\\s*=\\s*)[^;]*;');
    if (!re.test(top)) return null;
    top = top.replace(re, (m, a) => a + lit + ';');
  }
  return top + src.slice(head);
}
