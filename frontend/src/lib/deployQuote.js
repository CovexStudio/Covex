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

/**
 * The existing wallet plan carries numeric sompi. Only cross that boundary after checking
 * the exact atomic integer. The HTTP amount remains a decimal string all the way to Rust.
 */
export function fundingAmount(value, minimum = 1n) {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Enter a KAS amount.');
  const text = String(value).trim();
  const amount = lockedSompiFromKas(text);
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
