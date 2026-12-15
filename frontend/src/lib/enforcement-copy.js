// Single source of truth for honesty / enforcement-reality copy.
//
// Sacred palette (mirrored from pages/Readme.jsx and components/ui/Badge.jsx):
//   on-chain        = consensus-enforced, zero trust
//   hybrid          = an on-chain script gates release, but release depends on an
//                     input the chain itself cannot decide (a conditional-outcome
//                     covenant's revealed outcome secret or an attestor signature).
//   oracle-attested = an off-chain outcome assertion; this label alone does not
//                     establish that the script checks it
//
// Honest model: release may depend on a committed secret reveal or a configured
// attestor signature, according to the exact covenant. The record must disclose
// the provider and the hashes or keys that the script actually binds.
//
// TWO TIERS ARE GONE, on purpose. full-zk and on-chain-zk described proof-settled covenants.
// The proving and verifying tooling was removed on 2026-08-12 and the proof-settled covenant
// kinds on 2026-09-07, so nothing in the product verifies a proof any more. A reality string
// nothing can produce is not a tier, it is a claim, so both were deleted rather than reworded.
// The four surviving realities are the four the backend enum can emit.
//
// Every word here is load-bearing. Do not soften "consensus-enforced", "co-signed" or
// "off-chain". No em dashes.

import { BADGE_TEXT } from './enforcement-palette.js';

export const REALITY_HEADLINE = {
  'on-chain':        'Consensus-enforced on Kaspa',
  'hybrid':          'On-chain custody, conditional release',
  'oracle-attested': 'Outcome asserted off chain',
};

export const REALITY_BODY = {
  'on-chain':
    'Funds are locked in the exact P2SH commitment. Kaspa consensus runs the redeem script and releases the money only if its conditions are met. No third party can move it, the DAG is the referee.',
  'hybrid':
    'An on-chain script holds custody, but release depends on an externally supplied input the DAG cannot decide, such as a committed secret reveal or a configured attestor signature. Kaspa checks only the hashes, keys, payout constraints, and timeout branches encoded by that covenant. Inspect the exact script, the disclosed provider, and the recovery path. Custody is enforced on chain, but the outcome input is not trustless.',
  'oracle-attested':
    'An off-chain attestation asserts an event or data result. This label is derived from the indexed record and does not prove the redeem script checks the assertion, so funds are not script-gated to it. Inspect the exact record for the attestor identity, key or committed hashes, integration status, and recovery path. The transaction may settle on Kaspa, but the asserted outcome is not trustless.',
};

// BADGE LABELS ARE NOT WRITTEN HERE. This dictionary maps each server reality onto
// one of the three canonical badge words in lib/enforcement-palette.js, which is the
// single source of truth for badge TEXT and HUE. It used to hold five hand-written
// labels of its own, none of which matched what the Explorer card or the covenant
// page actually rendered for the same covenant one click apart. The
// per-tier differences those labels were trying to carry live in REALITY_HEADLINE,
// REALITY_BODY and REALITY_VERB below, which are prose and may say anything true.
export const REALITY_BADGE_LABEL = {
  'on-chain':        BADGE_TEXT['on-chain'],
  'hybrid':          BADGE_TEXT['resolver-attested'],
  'oracle-attested': BADGE_TEXT['resolver-attested'],
};

export const REALITY_VERB = {
  'on-chain':        'Enforced by Kaspa consensus',
  'hybrid':          'On-chain script, conditional release',
  'oracle-attested': 'Asserted off chain',
};

const ORACLE_NOTE = {
  'hybrid':
    'Release depends on the off-chain outcome input specified by this covenant, such as a committed secret or configured attestor signature. Inspect the bound hashes, keys, provider, and timeout before relying on it.',
  'oracle-attested':
    'The indexed record reports an off-chain assertion. Confirm who made it and whether the actual redeem script checks it before relying on the result.',
};

export const KNOWN_REALITIES = new Set(['on-chain', 'hybrid', 'oracle-attested']);

// Canonical honesty vocabulary for the resolver-dependent tiers.
// These exact phrases (compared case-insensitively) must appear in EVERY surface that
// describes the tier: REALITY_BODY here, trustInfo.js descs, and TransparencyModal's
// REALITY_UI table. A vitest suite (lib/__tests__/realityCopyAgreement.test.js) pins the
// agreement, so the three sources cannot drift apart on what these tiers honestly are: an
// an off-chain dependency, an instruction to inspect the exact artifact, and the
// fact that the result is not trustless. One pin carries a backend fact:
//   - oracle-attested pins 'not script-gated': the backend applies this label from script
//     shape (covenant_catalog.rs reality_for_script), never from a proven resolver-key
//     commitment; the kinds whose redeem script DOES commit the resolver key
//     (oracle_enforced / oracle_escrow / binary_oracle_select) are labelled hybrid by
//     enforcement_reality_label. So this tier's copy must never claim the DAG checks the
//     attestation.
export const REALITY_VOCAB = {
  'hybrid': [
    'externally supplied input',
    'inspect the exact script',
    'not trustless',
  ],
  'oracle-attested': [
    'off-chain attestation',
    'inspect the exact record',
    'not trustless',
    'not script-gated',
  ],
};

// ── Mainnet non-custodial redeem guard (EnforcedDeploy) ──
// HONESTY RULE: never point users at a signing path that does not exist. This guard
// fires only when the wallet-strategy path above it did NOT apply, so by the time a
// user reads this copy the covenant either is not a single-signer kind or their
// wallet is not sign-capable. Covex Wallet signs those spends in this browser.
// Other extensions cannot sign covenant inputs (signMessage is the personal-message
// hash domain, cryptographically unusable as a tx-input signature). The path that
// always exists without Covex is the recovery bundle + the
// offline cold-recovery tool (served at /tools/cold-recovery/ as one self-contained file
// the user saves to their own disk) against any Kaspa node. The repo file
// tools/recover-covenant.mjs is real but the repository is not public today, so user copy
// must never point there: for a user without repo access that path does not exist. Pinned
// by __tests__/mainnetRedeemGuardCopy.test.js so a dead-end referral cannot quietly return.
export const MAINNET_REDEEM_GUARD_COPY =
  'Your key never leaves this device. This covenant type cannot be redeemed in this browser yet. This browser can spend a single-key, hashlock, timelock, relative-timelock, multisig, htlc, channel, dead-man, time-decaying, conditional-outcome, or ticket-refund covenant. Or spend it without Covex using your recovery bundle with the offline cold-recovery tool (served at /tools/cold-recovery/; save a local copy to your own disk) and any Kaspa node. Your wallet signs those spends. Other extensions cannot sign covenant inputs, so an extension is not a path for this covenant.';

// SAME HONESTY RULE, second failure mode: a refusal must name the blocker it actually hit.
// The guard above is the LAST branch of EnforcedDeploy.redeem(), so it also caught the case
// where the covenant kind was fine and the page simply had nothing to sign with. Measured on
// /claim with no wallet attached: a covenant the same page labels "singlesig" was refused with
// "This covenant type cannot be redeemed non-custodially yet", a sentence that lists single-key
// covenants as redeemable one clause later, and the real blocker (no wallet connected and no
// local signing key, so nothing here can produce a signature) was never mentioned. This copy
// names that blocker, and points only at paths that exist from /claim: the wallet popup, which
// covers exactly the single-signer kinds the wallet-strategy branch handles, and the recovery
// bundle + the served offline tool. Pinned by __tests__/redeemRefusalCopy.test.js.
export const NO_SIGNER_REDEEM_GUARD_COPY =
  'Your key never leaves this device. Nothing here can sign this spend: no wallet is connected and no local signing key is loaded, so the covenant type is not what is blocking it. Connect Covex Wallet from the header, then click Redeem again. It signs single-key, hashlock, timelock, relative-timelock, multisig, htlc, channel, dead-man, time-decaying, conditional-outcome, and ticket-refund covenant spends in this browser. Or spend it without Covex using your recovery bundle with the offline cold-recovery tool (served at /tools/cold-recovery/; save a local copy to your own disk) and any Kaspa node. Other extensions cannot sign covenant inputs, so an extension that only signs messages is not a path.';

// Which of the two refusals the mainnet fall-through shows. Fail-closed direction: the
// no-signer copy is only honest when the wallet popup can actually sign this kind, so
// anything else keeps the kind-based text rather than referring a user to a signing path
// that does not cover their covenant.
export function redeemRefusalCopy({ hasSigner, kindWalletSignable }) {
  return (!hasSigner && kindWalletSignable) ? NO_SIGNER_REDEEM_GUARD_COPY : MAINNET_REDEEM_GUARD_COPY;
}

export function enforcementSummary(reality) {
  const key = KNOWN_REALITIES.has(reality) ? reality : 'on-chain';
  return {
    headline: REALITY_HEADLINE[key],
    body: REALITY_BODY[key],
    badge: REALITY_BADGE_LABEL[key],
    oracleNote: ORACLE_NOTE[key] || '',
  };
}
