// The numbers shown before a deploy signature. Integer sompi only, so a fee
// cannot be rounded into a different debit.

function asSompi(value, label) {
  if (typeof value === 'bigint') {
    if (value < 0n) throw new Error(`${label} was negative. Nothing was signed.`);
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`${label} was not a whole number of sompi. Nothing was signed.`);
    }
    return BigInt(value);
  }
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) throw new Error(`${label} was not a whole number of sompi. Nothing was signed.`);
  return BigInt(text);
}

/** Eight decimal places, no grouping, so 447000 sompi renders as 0.00447000. */
export function exactKasFromSompi(sompi) {
  const n = asSompi(sompi, 'amount');
  const whole = n / 100000000n;
  const frac = (n % 100000000n).toString().padStart(8, '0');
  return `${whole}.${frac}`;
}

/** locked_kas from the API, read as text so 1.0 cannot drift through a float. */
export function lockedSompiFromKas(kas) {
  const text = String(kas ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  const frac8 = `${frac}00000000`.slice(0, 8);
  return (BigInt(whole) * 100000000n) + BigInt(frac8);
}

/**
 * Debit is the sompi that leaves the funding address: the locked amount plus
 * the fee the transaction actually pays (inputs minus outputs). That fee is
 * what the screen shows, including sompi a dust change folded into the fee.
 */
export function deployDebitQuote(plan, stakeSompi) {
  if (!plan || !Array.isArray(plan.inputs) || plan.inputs.length === 0 || !Array.isArray(plan.outputs) || plan.outputs.length === 0) {
    throw new Error('The prepare did not include the fee. Nothing was signed.');
  }
  const stake = asSompi(stakeSompi, 'amount');
  if (stake <= 0n) throw new Error('Amount was not usable. Nothing was signed.');
  let inputSum = 0n;
  for (const row of plan.inputs) inputSum += asSompi(row && row.amount_sompi, 'input');
  let outputSum = 0n;
  for (const row of plan.outputs) outputSum += asSompi(row && row.value_sompi, 'output');
  if (asSompi(plan.outputs[0].value_sompi, 'lock output') !== stake) {
    throw new Error('The lock output does not match the amount. Nothing was signed.');
  }
  asSompi(plan.fee_sompi, 'network fee');
  const fee = inputSum - outputSum;
  if (fee <= 0n) throw new Error('The network fee was not positive. Nothing was signed.');
  const change = outputSum - stake;
  const debit = inputSum - change;
  if (debit !== stake + fee) throw new Error('The debit did not match the fee. Nothing was signed.');
  return {
    stakeSompi: stake.toString(),
    feeSompi: fee.toString(),
    debitSompi: debit.toString(),
  };
}
