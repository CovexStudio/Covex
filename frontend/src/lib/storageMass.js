// storageMass.js - KIP-9 storage mass the way the Kaspa node computes it (rusty-kaspa
// consensus/core/src/mass/mod.rs, calc_storage_mass with UTXO plurality).
//
// Every coin counts as ceil((63 + script length + 32 when it carries a covenant id) / 100)
// storage units. A plain P2PK or P2SH coin is one unit; a covenant P2SH coin is two, so it
// weighs 4 x C / value instead of C / value (C = 10^12, values in sompi). The node refuses a
// transaction whose storage mass is over 500,000. This model gives exactly 595,981 for the chess
// create the node refused in wallet run 02 (0.1 KAS game coin, 0.2 KAS table coin, change).
//
// The site checks every transaction it builds against this before the wallet is asked to sign,
// so a transaction the network would refuse never reaches the wallet.
export const STORAGE_MASS_C = 1000000000000n;
export const MAX_STORAGE_MASS = 500000;
/** What a Covex minimum is sized for: 20% under the node limit. */
export const SAFE_STORAGE_MASS = 400000;
export const P2SH_SCRIPT_LEN = 35;
export const P2PK_SCRIPT_LEN = 34;
const UTXO_CONST_STORAGE = 63;
const UTXO_UNIT_SIZE = 100;
const HASH_SIZE = 32;

/** Storage units of one coin from its script length in bytes and whether it carries a covenant id. */
export function plurality(scriptLen, covenant = false) {
  return Math.ceil((UTXO_CONST_STORAGE + Number(scriptLen) + (covenant ? HASH_SIZE : 0)) / UTXO_UNIT_SIZE);
}

function cellOf(c) {
  const amount = BigInt(c.value);
  const len = c.scriptLen ?? (c.scriptHex != null ? String(c.scriptHex).length / 2 : P2SH_SCRIPT_LEN);
  return { p: BigInt(c.plurality ?? plurality(len, !!c.covenant)), amount };
}

/**
 * Storage mass from the coins a transaction spends and creates.
 * Each coin is { value (sompi), scriptLen or scriptHex, covenant (bool) } or { value, plurality }.
 * Infinity when a value is zero or there is no input (the node cannot compute it either).
 */
export function storageMass(inputs, outputs) {
  const C = STORAGE_MASS_C;
  const ins = inputs.map(cellOf);
  const outs = outputs.map(cellOf);
  if (!ins.length || ins.some((c) => c.amount <= 0n) || outs.some((c) => c.amount <= 0n)) return Infinity;
  let outsP = 0n;
  let harmOuts = 0n;
  for (const { p, amount } of outs) { outsP += p; harmOuts += (C * p * p) / amount; }
  const insP = ins.reduce((s, c) => s + c.p, 0n);
  // KIP-9 relaxed formula: |O| = 1, or |I| = 1, or |O| = |I| = 2 (counted in storage units).
  const relaxed = outsP === 1n || (ins.length <= 2 && (insP === 1n || (outsP === 2n && insP === 2n)));
  if (relaxed) {
    const harmIns = ins.reduce((s, { p, amount }) => s + (C * p * p) / amount, 0n);
    return Number(harmOuts > harmIns ? harmOuts - harmIns : 0n);
  }
  const sum = ins.reduce((s, c) => s + c.amount, 0n);
  let mean = sum / insP;
  if (mean < 1n) mean = 1n;
  const arith = insP * (C / mean);
  return Number(harmOuts > arith ? harmOuts - arith : 0n);
}

const scriptOf = (spk) => {
  const h = String(spk || '').toLowerCase();
  // signPskt JSON carries the script version in front ("0000" + script).
  return h.length % 2 === 0 && h.startsWith('0000') ? h.slice(4) : h;
};
const isP2sh = (h) => h.length === 70 && h.startsWith('aa20') && h.endsWith('87');

/**
 * Storage mass of a signPskt request transaction ({ inputs: [{ utxo }], outputs: [{ value,
 * scriptPublicKey, covenant }] }). An input P2SH coin without a named covenant id is counted as a
 * covenant coin: that can only lower the result, so this check never refuses what the node takes.
 */
export function txStorageMass(tx) {
  const t = typeof tx === 'string' ? JSON.parse(tx) : tx;
  const inputs = (t?.inputs || []).map((i) => {
    const s = scriptOf(i?.utxo?.scriptPublicKey);
    return { value: i?.utxo?.amount ?? 0, scriptLen: s ? s.length / 2 : P2SH_SCRIPT_LEN, covenant: !!i?.utxo?.covenantId || isP2sh(s) };
  });
  const outputs = (t?.outputs || []).map((o) => {
    const s = scriptOf(o?.scriptPublicKey);
    return { value: o?.value ?? 0, scriptLen: s.length / 2, covenant: !!o?.covenant };
  });
  return storageMass(inputs, outputs);
}

/** Throws before signing when the network would refuse the transaction for its storage mass. */
export function assertStorageMass(tx, { what = 'This transaction', hint = '' } = {}) {
  const m = txStorageMass(tx);
  if (m > MAX_STORAGE_MASS) {
    const n = Number.isFinite(m) ? m.toLocaleString('en-US') : 'too high to compute';
    throw new Error(`${what} would be refused by the Kaspa network: its storage mass is ${n}, over the limit of 500,000, because an output is too small.${hint ? ` ${hint}` : ''} Nothing was signed or sent.`);
  }
  return m;
}
