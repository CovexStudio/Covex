import { safeUint, uint64 } from './exactUint.js';
import { exactKasFromSompi, fundingAmount } from './deployQuote.js';

// Kaspa SEQUENCE_LOCK_TIME_MASK is 0x00000000ffffffff. Do not silently
// truncate the requested delay to its low 32 bits or enable sequence flags.
export function relativeBlocks(value, maximum = 0xffffffff) {
  const count = safeUint(value);
  if (!count || count > maximum) {
    throw new Error(`Enter a whole number of blocks from 1 to ${maximum}.`);
  }
  return count;
}

export const ABS_LOCK_KINDS = ['timelock', 'htlc', 'channel', 'deadman', 'timedecay'];

export function lockDeadline(tip, blocks) {
  const height = safeUint(tip);
  const delta = safeUint(blocks);
  if (!height || !delta || !Number.isSafeInteger(height + delta)) return null;
  return height + delta;
}

export function checkedDelay(spec) {
  if (spec.lock_daa !== undefined && !ABS_LOCK_KINDS.includes(spec.kind)) {
    relativeBlocks(spec.lock_daa);
  }
  return spec;
}

export function readLockBalance(reply, address, network) {
  if (!reply || reply.success === false || (reply.network != null && reply.network !== network) ||
      (reply.address != null && reply.address !== address)) return null;
  const amount = uint64(reply.balance_sompi ?? reply.balance);
  if (amount === null || (reply.balance !== undefined && uint64(reply.balance) !== amount) ||
      (reply.balance_sompi !== undefined && uint64(reply.balance_sompi) !== amount)) return null;
  return amount;
}

// The original 0.001 KAS headroom is a convenience estimate. The debit
// quote and wallet verifier still determine the actual fee.
export function maxLockStake(balance) {
  const amount = uint64(balance);
  if (amount === null) throw new Error('Could not read your balance to compute Max. Enter an amount manually.');
  if (amount <= 100000n) throw new Error('Balance is too low to lock after leaving fee headroom.');
  return fundingAmount(exactKasFromSompi(amount - 100000n)).stakeKas;
}
