// deployGating.js - which covenant kinds may deploy on mainnet from the UI.
//
// The pin is PRODUCT_DEPLOY_KINDS. A second array in this file used to name
// timedecay, the oracle-escrow family, and silverscript, and its comments said
// multisig was absent while the array contained it. EnforcedDeploy keys the tile
// disable, the kind-snap, and deploy() off this export, so it has to be the
// product list. Widening the product list is the prove-or-reopen edit, with the
// local rebuilder in the same change.

import { PRODUCT_DEPLOY_KINDS } from '../productDeployAvailability.js';

/** Same set as the product deploy list. Do not copy it into a second array. */
export const MAINNET_CAPABLE_KINDS = PRODUCT_DEPLOY_KINDS;

/** Fail-closed: anything not explicitly on the product list is blocked on mainnet. */
export function isMainnetDeployBlocked(kind) {
  return !MAINNET_CAPABLE_KINDS.includes(kind);
}

/** Kinds that can route through server-assisted dev wallets. On mainnet, deploy()
 *  refuses that route. Real-member multisig and real-owner deadman skip it.
 *  timedecay and the oracle-escrow family are only on this list, so they stay gated. */
export const DEV_WALLET_KINDS = [
  'multisig', 'htlc', 'channel', 'deadman', 'timedecay',
  'oracle_enforced', 'oracle_enforced_refundable', 'oracle_escrow', 'oracle_escrow_refundable',
];

/** Historical name. Multisig and deadman have a real non-custodial signing mode.
 *  Both are on the product list, so deployReachFor returns 'mainnet' before this
 *  list is consulted. Callers that still read the list keep the same ids. */
export const NONCUSTODIAL_TESTNET_KINDS = ['multisig', 'deadman'];

/** How far a covenant kind can actually be deployed today.
 *
 *    'mainnet'           on the product list. Still subject to the backend covenant
 *                        gate, which this code cannot observe.
 *    'testnet'           non-custodial signing exists, but the kind is not on the
 *                        product list (historical id; there is no testnet to offer).
 *    'testnet-custodial' dev-wallet route only, and not on the product list.
 *    null                not a deployable kind here at all.
 *
 *  Fail-closed: an unknown kind is null, never a deploy claim. */
export function deployReachFor(kind) {
  if (!kind || typeof kind !== 'string') return null;
  if (MAINNET_CAPABLE_KINDS.includes(kind)) return 'mainnet';
  if (NONCUSTODIAL_TESTNET_KINDS.includes(kind)) return 'testnet';
  if (DEV_WALLET_KINDS.includes(kind)) return 'testnet-custodial';
  return null;
}
