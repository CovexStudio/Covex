// catalogIndex.js - the DEPLOYMENT-REACH vocabulary: how far a covenant kind can actually be
// deployed today, in the words every surface must use to say it. NO React, NO fetches, NO
// side effects.
//
// WHAT THIS MODULE USED TO BE. It indexed two hand-written frontend registries (the 24
// older starter galleries) into one browsable grid for
// /studio: normalization, category grouping, enforcement-tier facets, text search, combined
// filtering, pagination, and status derivation (working today vs preview-only stub). All of
// that is gone with the surfaces it fed. The starter registry and both browsers
// (components/TemplateGrid.jsx, components/CovenantCatalog.jsx) were deleted by owner
// directive on 2026-08-10, so /studio is backend-driven and there is no local registry left to
// index. The indexing code is deleted rather than left exported and unused: a dead export is
// how a deleted surface quietly comes back.
//
// WHAT SURVIVES, AND WHY IT HAS TO. The deploy-reach vocabulary is the honesty core and it
// still has live callers: the /studio cards render it, components/DeployReach.jsx paints it,
// and lib/studioListing.js decides what may be listed at all from it. Every value is DERIVED
// from current product availability, separately from the protocol capability inventory.
// A recognized script alone does not establish an available funding and recovery flow.
import { isProductDeployAvailable } from './productDeployAvailability.js';
import { deployReachFor } from './multiparty/deployGating.js';

export const DEPLOY_MAINNET = 'mainnet';
export const DEPLOY_TESTNET = 'testnet';
export const DEPLOY_TESTNET_CUSTODIAL = 'testnet-custodial';
export const DEPLOY_SANDBOX = 'sandbox';

export const DEPLOY_COPY = {
  [DEPLOY_MAINNET]: {
    label: 'Deploys on Kaspa',
    cta: 'Deploy this covenant',
    // The backend covenant gate is a second, independent condition. It is an operator
    // environment fact this code cannot observe, so it is stated as a requirement and
    // never as something already satisfied.
    detail:
      'Your key signs the funding transaction in your browser, so the deploy is non-custodial. It also needs the operator to have enabled compiled covenant deploys.',
    aria:
      'Deploys on Kaspa: non-custodial, signed in your browser, and additionally requires compiled covenant deploys to be enabled by the operator.',
  },
  // MAINNET ONLY (owner directive 2026-08-10): the two gated reaches below used to offer a
  // testnet path (self-signed for the first, server-assisted dev wallets for the second).
  // Covex serves exactly one network now and the backend refuses every other, so those
  // offers would be dead buttons. The reach ids keep their historical names because the
  // gating tests and studio listing filter pin them; the COPY tells the present truth:
  // these kinds have no live deploy path. No CTA promises a path that does not exist.
  [DEPLOY_TESTNET]: {
    label: 'Not yet on the live network',
    cta: 'Preview in sandbox',
    detail:
      'This covenant kind can be signed in a browser, but Covex does not fund it on Kaspa. Deploys stay disabled.',
    aria:
      'Not yet on the live network: Covex does not fund it, and deploys are disabled.',
  },
  [DEPLOY_TESTNET_CUSTODIAL]: {
    label: 'Preview only',
    cta: 'Preview in sandbox',
    detail:
      'An honest preview of the primitive. It has no live deploy path yet. Covex does not fund it on Kaspa.',
    aria:
      'Preview only: no live deploy path yet. Covex does not fund it on Kaspa.',
  },
  [DEPLOY_SANDBOX]: {
    label: 'Sandbox and preview only',
    cta: 'Open in sandbox',
    detail:
      'No deploy flow has shipped for this one. Opening it loads the spec into the sandbox, where you can inspect and simulate it. It does not put a covenant on chain.',
    aria:
      'Sandbox and preview only: no deploy flow has shipped, so this opens the spec in the sandbox and cannot put a covenant on chain.',
  },
};

/** The honest reach of a covenant KIND, as the full rendered shape, so no surface re-derives
 *  the wording. `canDeploy` is the one boolean a UI needs to decide whether a deploy
 *  affordance is honest to show at all. Fail-closed: a kind the gating data does not
 *  recognise is DEPLOY_SANDBOX, never a deploy claim. */
export function kindDeployment(kind) {
  const declared = deployReachFor(kind);
  const key = isProductDeployAvailable(kind) ? DEPLOY_MAINNET
    : declared ? DEPLOY_TESTNET_CUSTODIAL : DEPLOY_SANDBOX;
  // MAINNET ONLY: the gated reaches (historical 'testnet'/'testnet-custodial' ids) have no
  // live deploy path, so canDeploy true for them would be a test-cemented overclaim. Only
  // the mainnet reach may show a deploy affordance.
  return { key, canDeploy: key === DEPLOY_MAINNET, ...DEPLOY_COPY[key] };
}
