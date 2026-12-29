import { guestAdapter } from './vprogModel.js';
import { proofReadiness } from './vprogVerification.js';

// Current local policy. No configuration, project data, proof claims, provider
// result or chain observations can promote an operation in this release.
const proof = proofReadiness();
const closed = (observed, owner, next_check) => Object.freeze({
  enabled_for_new_value:false, observed, owner, next_check,
});

export const vprogDenials = Object.freeze({
  'vProg.proofForValue':closed(proof.reason, 'Protocol', proof.nextCheck),
  'vProg.deposit':closed(
    'The local model has no independently validated mainnet exit.',
    'Recovery', 'Verify every independent exit and its data dependencies before reviewing deposits.'),
  'vProg.publishForValue':closed(
    'Publication is unavailable for this local model. ' + guestAdapter.reason,
    'Studio', 'Reproduce a native guest build and compare it with a supported runtime and network.'),
  'vProg.settlement':closed(
    'A local receipt cannot establish an accepted or settled payment.',
    'Wallet', 'Verify ordered state, exact fees and effects, explicit approval and replay on a supported network.'),
  'vProg.withdrawal':closed(
    'The fictional recovery kit cannot authorize a withdrawal.',
    'Recovery', 'Verify the exact exit rights and outputs independently without Covex or the provider.'),
});

export function denyValueRequest(action) {
  if (typeof action === 'string' && Object.hasOwn(vprogDenials,action)) {
    const policy = vprogDenials[action];
    throw Object.assign(new Error(policy.observed+' '+policy.next_check),
      {code:'VPROG_DISABLED', capability:action});
  }
}
