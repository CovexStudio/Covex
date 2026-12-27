// The numbers shown before a deploy signature. Integer sompi only, so a fee
// cannot be rounded into a different debit.

import { uint64 } from './exactUint.js';

function asSompi(value, label) {
  const n = uint64(value);
  if (n === null) throw new Error(`${label} was not a whole number of sompi in range. Nothing was signed.`);
  return n;
}

/** Eight decimal places, no grouping, so 447000 sompi renders as 0.00447000. */
export function exactKasFromSompi(sompi) {
  const n = asSompi(sompi, 'amount');
  const whole = n / 100000000n;
  const frac = (n % 100000000n).toString().padStart(8, '0');
  return `${whole}.${frac}`;
}

/** Parse exact KAS text. Legacy numeric responses may only stand for integer KAS. */
export function lockedSompiFromKas(kas) {
  if (typeof kas !== 'string' && !Number.isSafeInteger(kas)) return null;
  const text = String(kas).trim();
  if (!/^\d{1,12}(\.\d{1,8})?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  const frac8 = `${frac}00000000`.slice(0, 8);
  const amount = BigInt(whole) * 100000000n + BigInt(frac8);
  return amount <= (1n << 64n) - 1n ? amount : null;
}

/** Legacy APIs sometimes return a numeric KAS price. Read its shortest
 * decimal representation only if every digit survives the sompi conversion.
 * Expand tiny numbers lexically to avoid rounding a ninth place away. */
export function legacyKasDecimal(value) {
  if (!Number.isFinite(value) || value < 0 || Object.is(value, -0)) return null;
  let text = String(value);
  const tiny = /^(\d)(?:\.(\d+))?e-([78])$/.exec(text);
  if (tiny) text = '0.' + '0'.repeat(Number(tiny[3]) - 1) + tiny[1] + (tiny[2] || '');
  const n = lockedSompiFromKas(text);
  return n !== null && n <= BigInt(Number.MAX_SAFE_INTEGER) ? text : null;
}

/**
 * The existing wallet plan carries numeric sompi. Only cross that boundary after checking
 * the exact atomic integer. The HTTP amount remains a decimal string all the way to Rust.
 */
export function fundingAmount(value, minimum = 1n) {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Enter a KAS amount.');
  const amount = lockedSompiFromKas(value);
  if (amount === null) throw new Error('Use a decimal KAS amount with at most 8 decimal places.');
  if (amount <= 0n || amount < minimum) throw new Error('Enter at least ' + exactKasFromSompi(minimum) + ' KAS.');
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('This funding form needs a smaller amount to preserve exact sompi in the wallet plan.');
  }
  return { stakeKas: exactKasFromSompi(amount), stakeSompi: Number(amount) };
}

/**
 * Debit is the sompi that leaves the funding address: the locked amount plus
 * the fee the transaction actually pays (inputs minus outputs). That fee is
 * what the screen shows, including sompi a dust change folded into the fee.
 */
export function deployDebitQuote(plan, stakeSompi, rebuilt) {
  if (!plan || !Array.isArray(plan.inputs) || plan.inputs.length === 0 || !Array.isArray(plan.outputs) || plan.outputs.length === 0) {
    throw new Error('The prepare did not include the fee. Nothing was signed.');
  }
  const stake = asSompi(stakeSompi, 'amount');
  if (stake <= 0n) throw new Error('Amount was not usable. Nothing was signed.');
  // This form only supports wallet-owned inputs, a single covenant and
  // optional change to the same key. reviewedFunding verifies the scripts.
  if (plan.outputs.length > 2 || (rebuilt && (rebuilt.outputs.length !== plan.outputs.length ||
      rebuilt.inputs.length !== plan.inputs.length))) {
    throw new Error('Unexpected funding inputs or outputs. Review again.');
  }
  let inputSum = 0n;
  for (const row of plan.inputs) {
    const n = asSompi(row?.amount_sompi, 'input');
    if (!n) throw new Error('The funding coin was empty.');
    inputSum = asSompi(inputSum + n, 'input total');
  }
  const values = plan.outputs.map((row, i) => {
    const value = asSompi(row?.value_sompi, 'output');
    if (!value || (rebuilt && value !== asSompi(rebuilt.outputs[i]?.amount, 'rebuilt output'))) {
      throw new Error('A funding output changed. Review again.');
    }
    return value;
  });
  if (values[0] !== stake) {
    throw new Error('The lock output does not match the amount. Nothing was signed.');
  }
  const stated = asSompi(plan.fee_sompi, 'network fee');
  const change = values[1] ?? 0n;
  const fee = inputSum - stake - change;
  // Legacy prepare-deploy drops positive change below DUST_THRESHOLD
  // (10,000 sompi). Show the actual fee and refuse any other discrepancy.
  const folded = fee - stated;
  if (!stated || folded < 0n || folded >= 10000n || (change && folded)) {
    throw new Error('The network fee does not match the funding outputs. Review again.');
  }
  const debit = inputSum - change;
  return {
    changeSompi: change.toString(),
    platformSompi: '0',
    stakeSompi: stake.toString(),
    feeSompi: fee.toString(),
    debitSompi: debit.toString(),
  };
}
