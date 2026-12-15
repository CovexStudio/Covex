// zkmarket/escrowSource.js - renders the SilverScript DECLARED-LOGIC source for a
// ZK Market job (docs/ZK-MARKET.md, Generators). Pure string work: no React, no
// fetches, unit-tested in isolation.
//
// THE DIRECTIVE GRAMMAR IS THE BACKEND'S, BYTE FOR BYTE. backend/src/compiler.rs
// parse_dsl reads the resolution mode from ';; ── Resolution: <Word>' (the '── '
// prefix is LITERAL U+2500 box-drawing characters, never em dashes; only the first
// word is inspected, and a word containing "zk" declares the zk mode), the proof
// verifier from ';; Verifier: <key>', the covenant name from 'Covenant <word> {',
// and outcome branches from 'Outcome::<Name> => { ... }' whose bodies carry
// VerifyPayout(source, recipient, amount) with three DISTINCT identifiers. The
// RESOLUTION_PREFIX constant is imported from lib/silverSource.js so there is one
// spelling of the directive in the tree, not two that can drift apart.
//
// HONESTY: this source is DECLARED logic. The compile pipeline does not enforce it;
// the compiled bytecode carries no proof check at all. The ENFORCED artifact for a
// ZK Market job is always the zk_market_escrow redeem kind chosen at deploy time,
// which inherits both zk_game_settle consensus gates (KIP-16 precompile + ceremony
// gate) and is refused on mainnet until the owner clears it. Every surface that
// shows this source must label which is which; the generated header comment says it
// inside the source itself, so even a copy-pasted snippet keeps the truth attached.

import { RESOLUTION_PREFIX } from '../silverSource';

/**
 * The job id reduced to the identifier-safe short form used in the covenant name.
 * parse_dsl's name regex is `Covenant\s+(\w+)\s*\{`, so the name must stay \w+ only;
 * uuid hyphens and any other separators are stripped, and an absent id renders as
 * 'draft' (the job-creation modal previews the source before a job row exists).
 */
export function shortJobId(id) {
  const s = String(id ?? '').replace(/[^0-9A-Za-z_]/g, '');
  return s ? s.slice(0, 12) : 'draft';
}

/**
 * Render the declared-logic SilverScript source for a ZK Market job.
 *
 * @param {object} job - accepts the backend row shape (snake_case) with camelCase
 *   fallbacks: { id, circuit_id, vk_hash }. Missing fields degrade to placeholders
 *   so a partially-filled creation modal still previews a parseable covenant.
 * @returns {string}
 */
export function renderEscrowSource(job = {}) {
  const rawCircuit = String(job.circuit_id ?? job.circuitId ?? '').trim();
  // Keep the directive single-line and identifier-shaped; the circuit id lands
  // inside the Resolution comment, whose FIRST word ('ZK') is what parse_dsl reads.
  const circuit = (rawCircuit || 'unknown_circuit').replace(/[^\w.-]/g, '_');
  const vk = String(job.vk_hash ?? job.vkHash ?? '').trim();
  const name = `ZkMarketJob_${shortJobId(job.id ?? job.job_id)}`;

  const lines = [
    ';; ZK Market escrow - DECLARED logic only. This source compiles to display',
    ';; metadata; the bytecode enforces no proof check. The ENFORCED artifact is the',
    ';; zk_market_escrow redeem kind chosen at deploy time, which is consensus-gated',
    ';; (KIP-16 precompile + ceremony gate) and refused on mainnet until the owner',
    ';; clears it. See docs/ZK-MARKET.md.',
    `Covenant ${name} {`,
    `  ${RESOLUTION_PREFIX} ZK Proof (${circuit})`,
    ...(vk ? [`  ;; Verifier: ${vk}`] : []),
    '  fee: 0',
    '  Outcome::Proved => { VerifyPayout(treasury, prover, bounty) }',
    '  Outcome::Expired => { VerifyPayout(treasury, creator, refund) }',
    '}',
  ];
  return lines.join('\n');
}
