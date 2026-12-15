import { describe, it, expect } from 'vitest';
import {
  requiredFeeFromError,
  nextClaimFee,
  MAX_ADAPTIVE_FEE_SOMPI,
  MAX_BROADCAST_ATTEMPTS,
} from './claimFeeRetry';

// The claim fee path is a money path: too eager and a holder pays fees they never chose,
// too timid and the claim can never broadcast at all (the fixed-2000-sompi defect this
// module exists to fix). Every branch of the decision rule is pinned here.

// The real rejection shape, as observed from a mainnet 2.0.1 node (the covenant harness
// receipts carry the same text): the exact numbers matter, the surrounding prose does not.
const NODE_FEE_REJECTION =
  'RPC Server (remote error) -> Rejected transaction '
  + '76724ed1028a7d61a23556efe5782b1506851e6e314ccbb1f46fd35eb878b8bd: transaction has '
  + '2000 fees which is under the required amount of 175500 for compute mass 1755';

// broadcast() wraps the last node error in its own message; the parser must reach inside.
const WRAPPED_REJECTION =
  `Could not reach a Kaspa node to broadcast on mainnet (${NODE_FEE_REJECTION}). `
  + 'The transaction is fully signed - use Sign & export and submit it from any node '
  + 'or block explorer.';

const SCRIPT_REJECTION =
  'RPC Server (remote error) -> Rejected transaction e6d993dab203d780: failed to verify '
  + 'the signature script: script ran, but verification failed';

describe('requiredFeeFromError - the node hint parser (twin of the Rust harness parser)', () => {
  it('extracts the exact demanded fee from a real mainnet rejection', () => {
    expect(requiredFeeFromError(NODE_FEE_REJECTION)).toBe(175500n);
  });

  it('parses the hint inside the broadcast() wrapper text', () => {
    expect(requiredFeeFromError(WRAPPED_REJECTION)).toBe(175500n);
  });

  it('returns null for a script-caused rejection (never retried into extra fees)', () => {
    expect(requiredFeeFromError(SCRIPT_REJECTION)).toBeNull();
  });

  it('returns null for empty / missing / unrelated messages', () => {
    expect(requiredFeeFromError('')).toBeNull();
    expect(requiredFeeFromError(undefined)).toBeNull();
    expect(requiredFeeFromError('connection refused')).toBeNull();
    expect(requiredFeeFromError('required amount of pending')).toBeNull();
  });
});

describe('nextClaimFee - when a rebuild is safe', () => {
  const base = {
    errorMessage: NODE_FEE_REJECTION,
    currentFee: 2000n,
    attempt: 1,
    cosigned: false,
    utxoAmountSompi: 5000000n,
  };

  it('retries a single-signer spend with EXACTLY the demanded fee', () => {
    expect(nextClaimFee(base)).toEqual({ retry: true, fee: 175500n });
  });

  it('surfaces the original error untouched when the failure is not fee-caused', () => {
    const d = nextClaimFee({ ...base, errorMessage: SCRIPT_REJECTION });
    expect(d.retry).toBe(false);
    expect(d.reason).toBeNull();
  });

  it('never silently retries a co-signed spend (the fee is committed in every signature)', () => {
    const d = nextClaimFee({ ...base, cosigned: true });
    expect(d.retry).toBe(false);
    expect(d.reason).toMatch(/co-sign/i);
    expect(d.reason).toContain('175500');
  });

  it('stops at the attempt ceiling instead of looping', () => {
    const d = nextClaimFee({ ...base, attempt: MAX_BROADCAST_ATTEMPTS });
    expect(d.retry).toBe(false);
    expect(d.reason).toMatch(/attempts/i);
  });

  it('refuses a demand at or below the fee already paid (a raise would change nothing)', () => {
    const d = nextClaimFee({ ...base, currentFee: 175500n });
    expect(d.retry).toBe(false);
    expect(d.reason).toMatch(/already/i);
  });

  it('refuses to cross the automatic-fee ceiling without the holder choosing to', () => {
    const msg = `has 2000 fees which is under the required amount of ${MAX_ADAPTIVE_FEE_SOMPI + 1n} for compute mass 9`;
    const d = nextClaimFee({ ...base, errorMessage: msg });
    expect(d.retry).toBe(false);
    expect(d.reason).toContain(`${MAX_ADAPTIVE_FEE_SOMPI}`);
  });

  it('refuses a fee that would consume the whole coin', () => {
    const d = nextClaimFee({ ...base, utxoAmountSompi: 175500n });
    expect(d.retry).toBe(false);
    expect(d.reason).toMatch(/consume/i);
  });

  it('still decides without a known coin amount (the builder floor is the backstop)', () => {
    const d = nextClaimFee({ ...base, utxoAmountSompi: null });
    expect(d).toEqual({ retry: true, fee: 175500n });
  });
});
