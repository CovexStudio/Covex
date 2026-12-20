// spendStory.js (wallet stream). What a spend does, in plain words, for the Covex page review
// and the co-sign page: from where, to where, how much, which covenant rule, which state
// changes, and who still has to sign. Read from the transaction every wallet signs (never from
// what a site says it does); the event's compiled contracts only give names to what is there.
import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes } from './codec.js';
import { contractOf, readPushes, readCall, stateOfRedeem } from './covenantKit.js';
import { addressFromScriptHex } from '../../wallet/core/txReview.js';
import { sighashWords } from '../../wallet/core/sighash.js';
import { kas } from './txSign.js';

const low = (v) => String(v ?? '').trim().toLowerCase();
const P2PK = /^20([0-9a-f]{64})ac$/;
const P2PK_ECDSA = /^21(0[23][0-9a-f]{64})ab$/;
const P2SH = /^aa20[0-9a-f]{64}87$/;

export function shortAddress(a) {
  const s = String(a || '');
  if (s.length <= 22) return s;
  return `${s.slice(0, 12)}…${s.slice(-6)}`;
}

/** Which of the event's compiled contracts a redeem script is a coin of. */
export function contractForRedeem(project, redeemHex) {
  const r = low(redeemHex);
  // A compiled script can carry just an ABI and the exact initial bytes.
  // Prefer those bytes to a less specific state-prefix match.
  for (const [name, c] of Object.entries(project?.compiled || {})) {
    if (r && low(c?.script_hex) === r) {
      try { return { name, contract:contractOf({ ...c, contract_name:name }) }; }
      catch { return { name, contract:null }; }
    }
  }
  for (const [name, c] of Object.entries(project?.compiled || {})) {
    const pre = low(c.code_prefix_hex);
    const suf = low(c.code_suffix_hex);
    if (!pre && !suf) continue;
    if (r.length === pre.length + suf.length + 2 * Number(c.state_len || 0) && r.startsWith(pre) && r.endsWith(suf)) {
      try { return { name, contract: contractOf({ ...c, contract_name: name }) }; } catch { return { name, contract: null }; }
    }
  }
  // A coin still holding its first state has the compiled address of its contract.
  const addr = addressFromScriptHex(`aa20${bytesToHex(blake2b(hexToBytes(r), { dkLen: 32 }))}87`);
  for (const [name, c] of Object.entries(project?.compiled || {})) {
    if (c.address && c.address === addr) {
      try { return { name, contract: contractOf({ ...c, contract_name: name }) }; } catch { return { name, contract: null }; }
    }
  }
  return null;
}

function valueText(v) {
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return bytesToHex(v);
  if (Array.isArray(v)) return `[${v.map(valueText).join(', ')}]`;
  if (v && typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function words(name) {
  return String(name || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').trim().toLowerCase();
}

/**
 * @param {object} a
 * @param {object} a.tx            the wallet-shaped transaction (txSign.walletRequest txJsonString, parsed)
 * @param {number} a.planInputs    number of contract inputs
 * @param {number[]} [a.contractInputs] exact positions for interleaved transactions
 * @param {Array}  [a.slots]       signature slots { input, signer, sighash, scheme, signed }
 * @param {object} [a.project]     the event (for contract names and state)
 * @param {string} [a.walletXonly] this person's key, to say "your wallet"
 * @param {string} [a.entry]       the rule the site names, used only when the script cannot be read
 * @param {Array}  [a.outRedeems]  redeem scripts of outputs where known (to show the new state)
 */
export function spendStory({ tx, planInputs, contractInputs, slots = [], counts = [], project = null, walletXonly = '', entry = '', outRedeems = [] }) {
  const me = low(walletXonly);
  const inputs = tx.inputs.map((inp, i) => {
    const spk = low(String(inp.utxo?.scriptPublicKey || '').slice(4));
    const address = addressFromScriptHex(spk);
    const amount = BigInt(inp.utxo?.amount ?? 0);
    if (!(contractInputs ? contractInputs.includes(i) : i < planInputs) || !P2SH.test(spk)) {
      const k = P2PK.exec(spk);
      const yours = !!k && k[1] === me;
      return { i, kind: 'wallet', yours, address, amount };
    }
    const items = readPushes(low(inp.signatureScript));
    const redeem = items.length && items[items.length - 1].data ? bytesToHex(items[items.length - 1].data) : '';
    const found = redeem ? contractForRedeem(project, redeem) : null;
    let call = null;
    let state = null;
    if (found?.contract) {
      try {
        const decoded = readCall(found.contract, low(inp.signatureScript));
        if (decoded?.redeemHex === redeem) call = decoded;
      } catch { call = null; }
      try { state = stateOfRedeem(found.contract, redeem); } catch { state = null; }
    }
    return { i, kind: 'covenant', address, amount, redeem, contract: found?.name || '', call, state, covenantId: low(inp.utxo?.covenantId || '') };
  });
  const keyNames = new Map();
  for (const x of inputs) {
    if (!x.state) continue;
    for (const [k, v] of Object.entries(x.state)) {
      const h = v instanceof Uint8Array ? bytesToHex(v) : typeof v === 'string' ? low(v) : '';
      if (/^[0-9a-f]{64}$/.test(h) && !keyNames.has(h)) keyNames.set(h, `the ${words(k)} key of ${x.contract}`);
    }
  }
  const outputs = tx.outputs.map((o, n) => {
    const spk = low(String(o.scriptPublicKey || '').slice(4));
    const amount = BigInt(o.value ?? 0);
    const address = addressFromScriptHex(spk);
    const k = P2PK.exec(spk);
    if (k) {
      const who = k[1] === me ? 'your wallet' : keyNames.get(k[1]) ? `${keyNames.get(k[1])} (${shortAddress(address)})` : shortAddress(address);
      return { n, kind: k[1] === me ? 'yours' : 'key', who, amount, address };
    }
    if (P2PK_ECDSA.test(spk)) return { n, kind: 'key', who: shortAddress(address), amount, address };
    if (P2SH.test(spk)) {
      const cid = low(o.covenant?.covenantId || '');
      const previous = inputs[o.covenant?.authorizingInput];
      const from = cid && previous?.covenantId === cid ? previous : null;
      const redeem = low(outRedeems[n] || '');
      const found = redeem ? contractForRedeem(project, redeem) : null;
      let changes = [];
      if (from?.state && found?.contract && found.name === from.contract) {
        try {
          const next = stateOfRedeem(found.contract, redeem);
          changes = Object.keys(next).filter((f) => valueText(next[f]) !== valueText(from.state[f])).map((f) => `${words(f)} from ${valueText(from.state[f])} to ${valueText(next[f])}`);
        } catch { changes = []; }
      }
      if (from) return { n, kind: 'stays', who: from.contract || 'the same covenant', amount, address, changes };
      if (cid) return { n, kind: 'new', who: found?.name || from?.contract || 'covenant', amount, address };
      return { n, kind: 'script', who: found?.name ? `a ${found.name} coin` : `the script address ${shortAddress(address)}`, amount, address };
    }
    return { n, kind: 'unknown', who: 'a script Covex cannot read', amount, address };
  });

  const lines = [];
  const covIns = inputs.filter((x) => x.kind === 'covenant');
  const rules = [...new Set(covIns.map((x) => (x.call ? `the ${words(x.call.entry)} rule of ${x.contract}` : '')).filter(Boolean))];
  if (rules.length) lines.push(`This spend runs ${rules.join(' and ')}. The covenant checks that rule on chain.`);
  else if (entry) lines.push(`The event calls this step ${words(entry)}. Covex could not read the rule from the coin, so check the amounts below.`);
  for (const x of covIns) {
    if (covIns.length > 1 || !x.call) lines.push(x.call
      ? `Coin ${x.i + 1} selects the ${words(x.call.entry)} rule of ${x.contract}.`
      : `Coin ${x.i + 1} has an unrecognized branch. Verify the rule and arguments independently before signing.`);
    lines.push(`It takes ${kas(x.amount)} from ${x.contract ? `the ${x.contract} coin` : 'a covenant coin'} at ${shortAddress(x.address)}.`);
  }
  const fromWallets = inputs.filter((x) => x.kind === 'wallet');
  const mineIn = fromWallets.filter((x) => x.yours).reduce((s, x) => s + x.amount, 0n);
  const otherIn = fromWallets.filter((x) => !x.yours);
  if (mineIn > 0n) lines.push(`It takes ${kas(mineIn)} from your wallet.`);
  for (const x of otherIn) lines.push(`It takes ${kas(x.amount)} from the wallet ${shortAddress(x.address)}.`);
  for (const o of outputs) {
    if (o.kind === 'yours') lines.push(`It pays ${kas(o.amount)} to your wallet.`);
    else if (o.kind === 'key') lines.push(`It pays ${kas(o.amount)} to ${o.who}.`);
    else if (o.kind === 'stays') lines.push(`It keeps ${kas(o.amount)} locked in ${o.who}${o.changes?.length ? `, and changes ${o.changes.join(', ')}` : ''}.`);
    else if (o.kind === 'new') lines.push(`It starts a new ${o.who} coin with ${kas(o.amount)}.`);
    else if (o.kind === 'script') lines.push(`It locks ${kas(o.amount)} into ${o.who}.`);
    else lines.push(`It sends ${kas(o.amount)} to a script Covex cannot read. Only sign if you know what it is.`);
  }
  const totalIn = inputs.reduce((s, x) => s + x.amount, 0n);
  const totalOut = outputs.reduce((s, o) => s + o.amount, 0n);
  const fee = totalIn - totalOut;
  lines.push(`The network fee is ${kas(fee < 0n ? 0n : fee)}.`);

  const signers = [];
  const seen = new Map();
  for (const s of slots) {
    const x = s.signer.length === 66 ? s.signer.slice(2) : s.signer;
    const name = x === me ? 'you' : keyNames.get(x) || shortAddress(addressFromScriptHex(`20${x}ac`));
    const row = seen.get(x) || { key: x, name, signed: 0, total: 0, kinds: new Set() };
    row.total += 1;
    if (s.signed) row.signed += 1;
    row.kinds.add(s.sighash || 1);
    seen.set(x, row);
  }
  for (const r of seen.values()) signers.push({ ...r, done: r.signed === r.total, kinds: [...r.kinds] });
  const counted = new Set((counts || []).map((c) => c.input));
  const fixed = signers.filter((r) => slots.some((s) => !counted.has(s.input) && (s.signer.length === 66 ? s.signer.slice(2) : s.signer) === r.key));
  if (fixed.length > 1 || fixed.some((r) => r.key !== me)) {
    const parts = fixed.map((r) => `${r.name} (${r.done ? 'signed' : 'waiting'})`);
    lines.push(`It needs signatures from ${parts.join(', ')}.`);
  }
  for (const c of counts || []) {
    const names = slots.filter((s) => s.input === c.input).map((s) => {
      const x = s.signer.length === 66 ? s.signer.slice(2) : s.signer;
      const name = x === me ? 'you' : keyNames.get(x) || shortAddress(addressFromScriptHex(`20${x}ac`));
      return `${name}${s.signed ? ' (signed)' : ''}`;
    });
    const required = slots.filter(s => s.input === c.input).flatMap((s, i) => s.optional ? [] : [names[i]]);
    const count = required.length && required.length <= c.min ? `${c.min} of ${c.of} signatures including ${required.join(', ')}` : `any ${c.min} of ${c.of} signatures`;
    lines.push(`Coin ${c.input + 1} needs ${count}, from ${names.join(', ')}. ${c.have} ${c.have === 1 ? 'is' : 'are'} in.`);
  }
  const special = slots.filter((s) => (s.sighash || 1) !== 1 && (s.signer.length === 66 ? s.signer.slice(2) : s.signer) === me);
  for (const s of special) {
    const w = sighashWords(s.sighash, { inputIndex: s.input, outputCount: outputs.length });
    lines.push(`Your signature on coin ${s.input + 1}: ${w.text}`);
  }
  return { lines, inputs, outputs, signers, fee: fee < 0n ? 0n : fee, totalIn, totalOut };
}
