// Honest resolution-trust CLASSIFIER, extracted from components/TrustBadge.jsx
// so that file only exports components (react-refresh/only-export-components).
// Driven by the covenant's server-computed `enforcement_reality`
// (covex_catalog::reality_for_script): the chain either enforces the spend
// condition (on-chain), an external resolver asserts the outcome, or it is a
// metadata-only marker. We never imply enforcement that is not there - a plain
// self-pay covenant reads "Metadata", not "On-chain script".
//
// THIS FILE HOLDS NO BADGE WORD AND NO HUE. It answers "what is this covenant"
// with a `kind` plus an honest description, and takes the rendered word from
// lib/enforcement-palette.js (KIND_LABEL / KIND_TO_BADGE). That split is the fix
// for the defect where a new classifier branch minted a fifth badge word in a
// sixth colour: a branch added here can only reuse one of the three words, because
// there is no label literal in this file to copy. Four kinds, three words:
//   onchain -> on-chain, hybrid|oracle -> resolver-attested,
//   decorative -> metadata.
// Everything the three words do NOT say lives in `desc`, which is where a real
// distinction belongs. The two proof-settled kinds (fullzk, onchainzk) went with
// the covenant kinds they classified on 2026-09-07.

import { KIND_LABEL, KIND_TO_BADGE } from './enforcement-palette.js';

// Build the returned shape from a kind plus its honest description, so `label`
// and `badge` can only ever come from the vocabulary module.
const info = (kind, desc) => ({ kind, label: KIND_LABEL[kind], badge: KIND_TO_BADGE[kind], desc });

// A single binary_oracle_select covenant is one LEG of a parimutuel market, not a
// bare on-chain primitive: its custody is script-locked but WHICH side wins is set by
// the secret the deployer-bound resolver reveals. It must read as a market, never "no trust".
const isMarketLeg = (covenant) => /binary_oracle_select|parimutuel_bid|conditional_pool/.test(covenant?.covenant_type || '');

// Accepts EITHER (covenant) for back-compat, OR (covenant, { reality }) where the explicit
// reality overrides what we would derive.
export function trustInfo(covenant, opts) {
  const explicitReality = opts && opts.reality;
  const reality = explicitReality || covenant?.enforcement_reality;

  // Parimutuel markets are a hybrid: custody and payout constraints are on-chain,
  // but WHICH outcome wins is set by the single committed secret the named attestor
  // reveals. Never claim "no trust".
  if (!explicitReality && (covenant?.covenant_type === 'prediction-market' || isMarketLeg(covenant))) {
    return info(
      'hybrid',
      'On-chain custody, attestor-decided: every ticket is script-locked, but the revealed secret selects the outcome. The covenant does not bind every settlement input to a funded roster ticket. Covex will not broadcast a settlement. Locked buyers keep the refund path. Inspect the named attestor. Not trustless.',
    );
  }
  if (reality === 'on-chain') {
    return info(
      'onchain',
      'Kaspa consensus enforces the spend condition (script-locked). No oracle, no trust.',
    );
  }
  // The hybrid KIND keeps its own description because the distinction is real: the
  // redeem script commits the resolver key, so the chain checks the co-signature. That
  // distinction belongs in this sentence, not in a fifth badge word or a fifth colour,
  // so the badge reads resolver-attested like every other resolver-dependent kind.
  if (reality === 'hybrid') {
    return info(
      'hybrid',
      'An on-chain script holds custody, but release depends on an externally supplied input the DAG cannot decide, such as a committed secret reveal or a configured attestor signature. Kaspa checks only what this covenant encodes. Inspect the exact script, disclosed provider, bound hashes or keys, and timeout path. The outcome input is not trustless.',
    );
  }
  if (reality === 'oracle-attested') {
    return info(
      'oracle',
      'An off-chain attestation asserts the outcome. This label does not prove the redeem script checks that assertion, so funds are not script-gated to it. Inspect the exact record for the attestor identity, key or committed hashes, integration status, and recovery path. The asserted outcome is not trustless.',
    );
  }
  if (reality === 'decorative') {
    return info('decorative', 'The DAG does not enforce this covenant outcome. Not for real value.');
  }
  // Fallback for older API responses that predate enforcement_reality. The category and
  // covenant type are the only signals left, and the strongest thing they can honestly
  // support is a resolver attestation: nothing in the product verifies a proof any more,
  // so a row that once carried a proof-settled label reads as resolver-attested at best.
  const cat = `${covenant?.category || ''} ${covenant?.covenant_type || ''}`.toLowerCase();
  if (/oracle|chess|turn_timer|range|merkle|game|predict/.test(cat)) {
    return info(
      'oracle',
      'An off-chain attestation is associated with this record. This fallback does not prove the redeem script checks it, so funds are not script-gated to the assertion. Inspect the exact record for the provider, key or committed hashes, status, and recovery path. The asserted outcome is not trustless.',
    );
  }
  return info('decorative', 'The DAG does not enforce this covenant outcome.');
}
