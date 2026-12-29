import { contractOf, planInput, planOutput, stateOfRedeem, redeemWithState, encodeState, p2pkLock } from '../../lib/platform/covenantKit.js';
import { cleanPlan, walletRequest, keylessRequest, feeFor } from '../../lib/platform/txSign.js';
import { planFunding, reviewSpend } from '../../lib/platform/spendIntent.js';
import { boundedApproval } from '../../lib/approvalWindow.js';
import { scriptOfAddress } from '../../lib/claim/claimCall.js';
import { humanEntryLabel, defaultEntryButtonText, parseArgType, typeLabel, typeText as argTypeText, checkArgValue, lockStateView } from '../../lib/entryArgs.js';
import { whole, replayTransition } from '../../lib/platform/boundReplay.js';
import { submitCovenantSpend } from '../../lib/submitCovenantSpend.js';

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
    covenant_id: String(c.covenant_id ?? root?.covenant_id ?? (c.simulated ? cid : null) ?? '').toLowerCase(),
    daa_score: c.daa_score ?? c.daa ?? null,
    observed: !!c.observed,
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
  let spk;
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

function outputRows(contract, coin, outputs) {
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
  return outs;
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
  const input = planInput(contract, coin, entry, values, { budget: Number(whole(budget, 'Compute budget', 65535n)),
    signer: signer || '', sequence: Number(whole(sequence, 'Sequence', BigInt(Number.MAX_SAFE_INTEGER))) });
  const outs = outputRows(contract, coin, outputs);
  const pay = String(payload || '').trim().toLowerCase();
  if (pay && (pay.length % 2 || /[^0-9a-f]/.test(pay))) throw new Error('The payload is hex bytes.');
  const lt = whole(lockTime, 'Lock time');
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

export async function sendBody(body, checkOnly, signal, accountAddress) {
  const payload = { ...body };
  if (checkOnly) payload.check_only = true; else delete payload.check_only;
  const reply = await submitCovenantSpend(payload, { signal, accountAddress });
  return { ok: true, reply, txid: checkOnly ? null : reply.txid, refused: false,
    message: checkOnly ? 'Engine check passed. Nothing was sent.' : 'Accepted by the node. Awaiting confirmation.' };
}

export async function engineRun({ facts, compiled, entry, coin, outputs, args, lockTime, sequence, payload, budget }, options) {
  const contract = compiled ? contractOf(compiled) : contractFrom(facts);
  if (!contract?.entries?.[entry] || !coin?.redeem_hex) throw new Error('Select a coin and a compiled entry.');
  const result = await replayTransition({ contract, entry, coin, args, lockTime, sequence, payload, budget,
    outputs: outputRows(contract, coin, outputs) }, options);
  return { ...result, signs: contract.entries[entry].params.some(p => p.type.kind === 'sig') };
}

export async function walletSpend({ plan, wallet, project, confirm, checkOnly, signal, fetchImpl, readCoins, fromPage }) {
  const address = wallet?.address;
  const provider = wallet?.activeWalletId;
  if (!address) throw new Error('Connect Covex Wallet first.');
  const current = () => {
    signal?.throwIfAborted();
    if (wallet.address !== address || wallet.activeWalletId !== provider || wallet.networkMismatch ||
        (wallet.appNetwork && wallet.appNetwork !== 'mainnet')) {
      throw new Error('The active wallet or network changed. Start another review.');
    }
  };
  current();
  const { xonlyOfAddress } = await import('../../lib/claim/claimModel.js');
  const xonly = xonlyOfAddress(address);
  if (!xonly) throw new Error('Connect the Covex Wallet account for this transaction.');
  current();
  const clean = cleanPlan(plan, xonly);
  const funding = await planFunding(clean, address, xonly, signal, readCoins);
  const keyless = !funding.coins.length && !clean.inputs.some(i => i.sig_slots.length);
  const req = keyless ? keylessRequest(clean, funding, xonly) :
    walletRequest(clean, funding, xonly, { project: project || 'Studio' });
  if (!keyless && !req.needsWallet) throw new Error('This spend needs another signer. Open Co-sign.');
  const reviewed = await reviewSpend({ plan: clean, request: req, funding, address, xonly }, { signal, fetchImpl });
  current();
  if (typeof confirm !== 'function' || !(await boundedApproval(
    () => confirm({ ...reviewed.summary, address, keyless, checkOnly, fromPage }),
    120000, 'Review expired. Check your inputs and try again.', signal
  ))) throw new Error('Declined in Studio.');
  current();
  await reviewed.recheck();
  current();
  const signed = keyless ? null : await boundedApproval(() => wallet.signTransactionInputs(req.txJsonString,
    req.options.signInputs, { covexReview: req.options.covexReview }, signal),
    180000, 'Signature expired. Open your wallet to check its status.', signal);
  current();
  return { body: reviewed.finish(signed), signedBy: keyless ? 'nobody' : 'wallet', genesisId: req.genesisId };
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
    redeem = redeemWithState(contract, base.redeem_hex, Object.fromEntries(Object.entries(stateValues).filter(([, v]) => String(v ?? '').trim() !== '')));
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
