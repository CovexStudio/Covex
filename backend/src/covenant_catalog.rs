//! covenant_catalog.rs - the single source of truth for what is deployable on Covex
//! and, for any covenant, its HONEST enforcement reality. (Roadmap B4/B6.)
//!
//! `enforcement_reality` is the core anti-costume honesty mechanism the audit
//! called for: every covenant is labeled by HOW its outcome is actually enforced, so
//! the explorer/UI can show truth instead of a blanket "verified" badge, and mainnet
//! can gate the weak ones. The labels, from strongest to weakest:
//!
//!   OnChain        - Kaspa consensus enforces the spend condition (a P2SH script).
//!                    No oracle, no trust. Deterministic covenant_builder primitives
//!                    such as singlesig / hashlock / timelock / multisig are OnChain.
//!   Hybrid         - a real on-chain script gates release, but an oracle/data feed
//!                    supplies an input the script checks (e.g. an oracle Schnorr sig
//!                    verified by OpCheckSig). Trust the signer set, not pure math.
//!                    (Reserved for the on-chain-oracle-unlock work, roadmap D1.)
//!   OracleAttested - the OUTCOME is asserted by an external resolver's (real BIP340)
//!                    signature, but funds are NOT yet script-gated to it; they move
//!                    by an ordinary transaction. Trust the disclosed resolver, never Covex.
//!   Decorative     - no enforcement: a metadata/marker covenant (the legacy self-pay
//!                    + aa20 payload). The chain enforces nothing about the outcome.

use axum::{extract::Query, routing::get, Json, Router};
use std::collections::HashMap;

use crate::covenant_types::CovenantCategory;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EnforcementReality {
    OnChain,
    Hybrid,
    OracleAttested,
    Decorative,
}

impl EnforcementReality {
    pub fn as_str(&self) -> &'static str {
        match self {
            EnforcementReality::OnChain => "on-chain",
            EnforcementReality::Hybrid => "hybrid",
            EnforcementReality::OracleAttested => "oracle-attested",
            EnforcementReality::Decorative => "decorative",
        }
    }

    /// Short, honest human description of what the label guarantees.
    pub fn description(&self) -> &'static str {
        match self {
            EnforcementReality::OnChain => {
                "Kaspa consensus enforces the spend condition (script-locked). No oracle, no trust."
            }
            EnforcementReality::Hybrid => {
                "An on-chain script gates release but checks an oracle-supplied input."
            }
            EnforcementReality::OracleAttested => {
                "The outcome is asserted by an external resolver's signature; funds are not script-gated to it yet."
            }
            EnforcementReality::Decorative => {
                "Metadata only. The chain does not enforce the outcome."
            }
        }
    }
}

/// The HONEST enforcement-reality string for a covenant, applying the type-driven override
/// BEFORE falling back to the raw script. This is the single source of truth shared by the JSON
/// boundary (covenant_summary_json) and the crawler's auto-generated static page, so a crawled
/// oracle covenant's banner can never claim "on-chain" while it actually requires the Covex oracle
/// co-signature to release funds.
///
/// Order mirrors the JSON path exactly:
///   1. prediction-market / parimutuel_bid / conditional_pool / binary_oracle_select /
///      oracle_enforced / oracle_escrow (and their _refundable variants via contains()) deploy as the exact
///      35-byte aa20<hash>87 P2SH, so
///      reality_for_script() alone would flatten them to "on-chain". They are Hybrid: custody is
///      on-chain but WHICH branch releases is set by the disclosed oracle's reveal/co-signature.
///   2. else, fall back to the raw on-chain script classification.
pub fn enforcement_reality_label(covenant_type: &str, script_hex: &str) -> &'static str {
    if covenant_type == "prediction-market"
        || covenant_type.contains("parimutuel_bid")
        || covenant_type.contains("conditional_pool")
        || covenant_type.contains("binary_oracle_select")
        || covenant_type.contains("oracle_enforced")
        || covenant_type.contains("oracle_escrow")
    {
        return EnforcementReality::Hybrid.as_str();
    }
    reality_for_script(script_hex).as_str()
}

/// True iff `script_hex` is EXACTLY the Kaspa P2SH structure: OpBlake2b (0xaa) +
/// 32-byte push (0x20) + 32-byte hash + OpEqual (0x87), i.e. 35 bytes. This is the
/// only pattern we trust to mean "the chain enforces a script", because it is exact
/// and unambiguous - it is precisely what covenant_builder emits for every real
/// covenant (the redeem TYPE stays hidden in the P2SH until spend).
fn is_exact_p2sh(script_hex: &str) -> bool {
    let s = script_hex.trim().to_ascii_lowercase();
    let raw_len = s.len() / 2;
    s.starts_with("aa20") && s.ends_with("87") && raw_len == 35
}

/// Classify a covenant's HONEST enforcement reality from its on-chain script.
///
/// CONSERVATIVE BY DESIGN. OnChain is claimed ONLY for the exact P2SH structure -
/// NOT for the looser multisig/HTLC/timelock substring heuristics in
/// `from_script_ops`, which false-positive on arbitrary aa20 payload bytes.
/// Over-claiming "on-chain" is exactly the dishonesty this label exists to prevent,
/// so a genuine multisig/HTLC/timelock - which is itself P2SH-wrapped on-chain -
/// is caught by the exact-P2SH test, while a random game payload never is. The
/// remaining game/oracle classes are OracleAttested; everything else is Decorative.
pub fn reality_for_script(script_hex: &str) -> EnforcementReality {
    if is_exact_p2sh(script_hex) {
        return EnforcementReality::OnChain;
    }
    match CovenantCategory::from_script_ops(script_hex) {
        CovenantCategory::VerifiableSkill
        | CovenantCategory::Predictive
        | CovenantCategory::Oracle
        | CovenantCategory::Skill => EnforcementReality::OracleAttested,
        _ => EnforcementReality::Decorative,
    }
}

/// A deployable covenant type the wizard can build, with its honest reality and the
/// parameters it needs. The P2SH primitives are produced by covenant_builder.
pub struct CatalogEntry {
    pub id: &'static str,
    pub label: &'static str,
    pub category: &'static str,
    pub reality: EnforcementReality,
    pub builder: &'static str,
    pub params: &'static [&'static str],
    pub summary: &'static str,
    /// Which runtime deploy gate (if any) this kind is fail-closed behind. The catalog is a
    /// `const`, so it cannot call the env-reading gate functions directly; instead each entry
    /// declares WHICH gate applies and `catalog_handler` evaluates the SAME function the deploy
    /// path checks (kip10_introspection_available) at request time
    /// to surface `available` + `gated_reason`. So a client learns which kinds actually deploy
    /// today instead of discovering the gate only on a failed deploy. (GAP 6.)
    pub gate: DeployGate,
}

/// The runtime deploy gate a catalog entry is fail-closed behind, if any. Each variant maps to the
/// EXACT function the deploy path calls, so the catalog's reported availability cannot drift from
/// the real gate.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeployGate {
    /// No runtime gate: the kind always deploys (subject to the usual network/mainnet rules).
    None,
    /// Fail-closed behind `COVEX_KIP10_BOUND_ENABLED` (crate::covenant_builder::
    /// kip10_introspection_available). The KIP-10 output-bound kinds.
    Kip10Bound,
}

impl DeployGate {
    /// Evaluate this gate at request time and return `(available, gated_reason)`. `available` is
    /// true iff a deploy of the gated kind would pass its runtime gate RIGHT NOW; when false,
    /// `gated_reason` carries the SAME caller-surfaceable message the deploy path returns, so the
    /// catalog and a failed deploy never disagree.
    ///
    /// Each variant calls the EXACT function the deploy path checks:
    ///   * `Kip10Bound`   -> `kip10_introspection_available()` (env `COVEX_KIP10_BOUND_ENABLED`).
    pub fn availability(&self) -> (bool, Option<String>) {
        match self {
            DeployGate::None => (true, None),
            DeployGate::Kip10Bound => {
                match crate::covenant_builder::kip10_introspection_available() {
                    Ok(()) => (true, None),
                    Err(e) => (false, Some(e)),
                }
            }
        }
    }
}

pub const CATALOG: &[CatalogEntry] = &[
    CatalogEntry {
        id: "p2sh_singlesig",
        label: "Single-key P2SH",
        category: "P2SH Commitments",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas"],
        summary: "Funds lock to a script hash, spendable only by the key holder. The minimal real covenant.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_hashlock",
        label: "Hashlock (conditional release)",
        category: "Atomic Swaps & HTLC",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "preimage_hex"],
        summary: "Release requires revealing a secret preimage plus a signature. The HTLC building block.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_timelock",
        label: "Absolute timelock (CLTV)",
        category: "Vesting & Timelocks",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "lock_daa"],
        summary: "Funds are spendable only once the chain DAA score reaches lock_daa. Vesting, dispute windows.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_multisig",
        label: "N-of-M multisig",
        category: "Multi-sig",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "pubkeys_hex", "required"],
        summary: "Release requires `required` of M listed keys. DAO treasuries, 2-of-3 escrow.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_htlc",
        label: "HTLC (atomic swap)",
        category: "Atomic Swaps & HTLC",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "preimage_hex", "lock_daa", "receiver_pubkey_hex", "sender_pubkey_hex"],
        summary: "Receiver claims by revealing a preimage; sender refunds after a timelock. Cross-party / cross-chain atomic swaps.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_deadman",
        label: "Dead-man's switch / inheritance",
        category: "Vesting & Timelocks",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "pubkeys_hex", "lock_daa"],
        summary: "The owner spends or refreshes at any time; the heir can claim only after the timelock DAA, so funds pass on if the owner goes silent. No oracle.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_rcsv",
        label: "Relative timelock (CSV)",
        category: "Vesting & Timelocks",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "lock_daa"],
        summary: "Spendable only once the funds have aged a relative number of units, via OpCheckSequenceVerify on the input sequence. Node-enforced (BIP68): the node rejects an early spend.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_timedecay",
        label: "Time-decaying multisig",
        category: "Vesting & Timelocks",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "pubkeys", "req_now", "req_after", "lock_daa"],
        summary: "req_now-of-n now, relaxing to req_after-of-n after an absolute DAA deadline (OpCheckLockTimeVerify). Treasury recovery / inheritance: a high quorum spends immediately, a lower quorum unlocks after the timeout. Two real multisigs spliced into an IF/ELSE - node-enforced on both branches.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_parimutuel_bid",
        label: "Parimutuel ticket",
        category: "Conditional Outcome",
        reality: EnforcementReality::Hybrid,
        builder: "covenant_builder",
        params: &["stake_kas", "hash_a_hex", "hash_b_hex", "side", "participants", "lock_daa", "fee_bps"],
        summary: "One ticket in a frozen YES/NO parimutuel. A named attestor publishes two hashes and reveals one secret. Every ticket is spent together and the script constrains the settlement outputs; the reveal selects the outcome and a relayer may broadcast without a fresh winner signature. The ticket owner can refund after a relative delay if the market never settles. No creator key.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_binary_oracle_select",
        label: "Conditional outcome",
        category: "Conditional Outcome",
        reality: EnforcementReality::Hybrid,
        builder: "covenant_builder",
        params: &["stake_kas", "hash_a_hex", "hash_b_hex", "pubkeys_hex", "lock_daa", "refund_pubkey_hex"],
        summary: "Two pools: a named resolver publishes YES and NO blake2b hashes at open and reveals exactly one secret after the event. The matching side key claims; a silent resolver refunds after a relative delay. Custody is on-chain; which branch wins is attested. Mainnet requires the published hashes, never deployer-held secrets.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_conditional_pool",
        label: "Conditional pool",
        category: "Conditional Outcome",
        reality: EnforcementReality::Hybrid,
        builder: "covenant_builder",
        params: &["stake_kas", "hash_a_hex", "hash_b_hex", "side", "lock_daa", "winner_pubkey_hex", "fee_sompi"],
        summary: "Two-ticket pool: one YES ticket and one NO ticket settle together. The winning ticket's owner receives both stakes minus a baked fee, bound on-chain (two inputs, one output). A named resolver publishes two hashes and reveals one. A silent resolver refunds each ticket after a relative delay. v1 is exactly two tickets per settlement.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "oracle_enforced",
        label: "Oracle-enforced (on-chain co-sign)",
        category: "Verifiable Games (Oracle)",
        reality: EnforcementReality::Hybrid,
        builder: "covenant_builder",
        params: &["stake_kas", "outcome_type"],
        summary: "A 2-of-2 of [oracle, winner]. The chain requires the disclosed oracle's co-signature, and the oracle co-signs only a verified outcome - on-chain-enforced oracle resolution.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "oracle_escrow",
        label: "Oracle escrow (2-player pot)",
        category: "Verifiable Games (Oracle)",
        reality: EnforcementReality::Hybrid,
        builder: "covenant_builder",
        params: &["stake_kas", "outcome_type", "player_a_pubkey", "player_b_pubkey"],
        summary: "A 2-player pot the chain releases only to the oracle-declared winner: requires the oracle co-signature AND the winning player's signature on their branch.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "oracle_enforced_refundable",
        label: "Oracle-enforced + timeout refund (on-chain co-sign)",
        category: "Verifiable Games (Oracle)",
        reality: EnforcementReality::Hybrid,
        builder: "covenant_builder",
        params: &["stake_kas", "outcome_type", "lock_daa", "refund_pubkey_hex"],
        summary: "Like oracle_enforced (a 2-of-2 of [oracle, winner] the chain co-signs), but wrapped with a relative-timelock (CSV) refund branch so the funder reclaims the stake if the oracle ever goes silent. Closes the frozen-funds risk of a mandatory oracle co-signature with no timeout.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "oracle_escrow_refundable",
        label: "Oracle escrow + timeout refund (2-player pot)",
        category: "Verifiable Games (Oracle)",
        reality: EnforcementReality::Hybrid,
        builder: "covenant_builder",
        params: &["stake_kas", "outcome_type", "player_a_pubkey", "player_b_pubkey", "lock_daa", "refund_pubkey_hex"],
        summary: "Like oracle_escrow (a 2-player pot the chain releases only to the oracle-declared winner), but wrapped with a relative-timelock (CSV) refund branch so the funder reclaims the pot if the oracle ever goes silent. Closes the frozen-funds risk of the non-refundable form.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_winner_bound",
        label: "Winner-takes-all (output-bound, KIP-10)",
        category: "P2SH Commitments",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "winner_pubkey_hex", "fee_sompi", "require_sig"],
        summary: "The pot can ONLY ever flow to the winner: the spend is valid only if the tx has exactly one input and exactly one output paying (input amount - fee) to the winner's P2PK address, enforced on-chain by the KIP-10 introspection opcodes (OpTxInputCount / OpTxOutputCount / OpTxOutputAmount / OpTxOutputSpk). Any redirect, skim, or multi-UTXO sweep spend is consensus-rejected. No oracle and no Covex key are in the path. KIP-10 is live on Kaspa mainnet since Crescendo; these kinds are gated behind COVEX_KIP10_BOUND_ENABLED until their lock/redirect-reject/valid-spend e2e is run.",
        gate: DeployGate::Kip10Bound,
    },
    CatalogEntry {
        id: "p2sh_escrow_bound",
        label: "2-party escrow (output-bound + CSV refund, KIP-10)",
        category: "P2SH Commitments",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "pubkeys_hex", "fee_sompi", "lock_daa", "refund_pubkey_hex"],
        summary: "Either party claims the pot to THEMSELVES (party A or party B, each authorizing their own claim), with the released amount + recipient bound on-chain by KIP-10 introspection so neither can redirect it; a relative-timelock (CSV) refund returns the funds to the funder if neither claim happens. No oracle and no Covex key. Gated behind COVEX_KIP10_BOUND_ENABLED until the e2e is run.",
        gate: DeployGate::Kip10Bound,
    },
    CatalogEntry {
        id: "p2sh_zk_market_escrow",
        label: "ZK Market escrow (Groth16 bounty + CSV refund)",
        category: "Verifiable Games",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "vk_hex", "lock_daa", "refund_pubkey_hex"],
        summary: "Bounty lock. The prove path is Groth16 (OpZkPrecompile). No operator key. Timeout refunds the poster.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_zk_chess_event",
        label: "Kaspa Chess Event (Groth16 winner + CSV 50/50)",
        category: "Verifiable Games",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "p1_pubkey_hex", "p2_pubkey_hex", "match_id_hex", "lock_daa", "stake_sompi"],
        summary: "Equal-stake chess pot. Winner branch is Groth16 (fail-closed until a verifying key that binds pot id, both keys, stake, and winner is baked). Timeout is a relative timelock that refunds each baked seat 50/50. No operator key. No 2-of-2 on the win path.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_whitelist",
        label: "Pay list",
        category: "P2SH Commitments",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "pubkeys_hex", "fee_sompi"],
        summary: "The owner signs. One output receives the input amount minus a baked fee, and that output must pay one of the listed keys. Any other destination is rejected.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "p2sh_keep",
        label: "Refreshing lock",
        category: "P2SH Commitments",
        reality: EnforcementReality::OnChain,
        builder: "covenant_builder",
        params: &["stake_kas", "fee_sompi"],
        summary: "The owner signs. The spend has one input and one output. The output script is this same lock, and the output amount is the input amount minus a fee baked into the script. A redirect or a second output is rejected.",
        gate: DeployGate::None,
    },
    CatalogEntry {
        id: "silverscript_marker",
        label: "SilverScript / metadata covenant",
        category: "General",
        reality: EnforcementReality::Decorative,
        builder: "signer",
        params: &["script_hex"],
        summary: "A metadata/marker covenant. The chain does not enforce the outcome. Not for value at stake.",
        gate: DeployGate::None,
    },
];

/// The CATALOG category for a deploy-record kind string, so a covenant deployed through
/// Covex is indexed under its REAL category (a timelock is 'Vesting & Timelocks') instead
/// of the opaque 'P2SH Commitments' bucket that exists for scripts we cannot see into.
///
/// Accepts BOTH kind vocabularies the deploy paths hold at insert time: the request-spec
/// names parse_redeem_spec takes ("relative_timelock", "oracle_enforced") and the persisted
/// `RedeemKind::kind_str()` stems ("rcsv", "oracle:2"), with or without the ':param' tail.
/// A stem with no CATALOG row (including every unknown string) falls back to
/// 'P2SH Commitments': claiming less is always safe, inventing a category never is.
pub fn category_for_deploy_kind(kind: &str) -> &'static str {
    let stem = kind.split(':').next().unwrap_or(kind);
    let id = match stem {
        "singlesig" => "p2sh_singlesig",
        "hashlock" => "p2sh_hashlock",
        "timelock" => "p2sh_timelock",
        "multisig" => "p2sh_multisig",
        "htlc" => "p2sh_htlc",
        "deadman" => "p2sh_deadman",
        "relative_timelock" | "rcsv" => "p2sh_rcsv",
        "timedecay" => "p2sh_timedecay",
        "oracle" | "oracle_enforced" => "oracle_enforced",
        "oracle_escrow" => "oracle_escrow",
        "oracle_enforced_refundable" => "oracle_enforced_refundable",
        "oracle_escrow_refundable" => "oracle_escrow_refundable",
        "winner_bound" => "p2sh_winner_bound",
        "escrow_bound" => "p2sh_escrow_bound",
        "zk_chess_event" => "p2sh_zk_chess_event",
        "zk_market_escrow" => "p2sh_zk_market_escrow",
        "keep" => "p2sh_keep",
        "whitelist" => "p2sh_whitelist",
        _ => return "P2SH Commitments",
    };
    CATALOG
        .iter()
        .find(|e| e.id == id)
        .map(|e| e.category)
        .unwrap_or("P2SH Commitments")
}

/// Catalog kinds the deploy path fail-closes (fully, or as-advertised) on MAINNET. Returns a
/// caller-surfaceable reason when `catalog_id` is frozen for mainnet, else None. This names only
/// WHICH kinds are frozen (a catalog-side domain fact); the network half of the predicate reuses
/// the SAME `covenant_builder::is_mainnet` the deploy handler uses, so the catalog can never claim
/// available for a kind a real mainnet deploy would reject.
fn mainnet_freeze_reason(catalog_id: &str) -> Option<&'static str> {
    if catalog_id.starts_with("oracle") {
        // p2sh_deploy_handler: is_mainnet && kind.starts_with("oracle") -> frozen.
        Some("Frozen on mainnet: an oracle / Covex key is still in the payout path, so funds are not yet trustless. Deploy on a testnet, or use a deterministic primitive (timelock/hashlock/multisig/htlc) on mainnet.")
    } else if catalog_id == "p2sh_zk_market_escrow" || catalog_id == "p2sh_zk_chess_event" {
        Some("ZK kinds are parked. Use a parimutuel ticket with a named attestor hashlock.")
    } else if catalog_id == "p2sh_timedecay" {
        // p2sh_deploy_handler: is_mainnet && kind == "timedecay" -> frozen (fund-stranding).
        Some("Frozen on mainnet: no wallet spend path can redeem a timedecay covenant yet, so locked funds would be stranded. Deploy on a testnet.")
    } else {
        None
    }
}

async fn catalog_handler(Query(params): Query<HashMap<String, String>>) -> Json<serde_json::Value> {
    // Availability is network-scoped (P7): on mainnet the deploy path fail-closes oracle-*,
    // timedecay, and binary_oracle_select self-resolve, so the catalog must say so. Reuse the SAME
    // is_mainnet predicate the deploy handler uses; default to testnet-12 when unspecified so the
    // historic testnet output is preserved.
    let default_net = crate::covenant_builder::default_network();
    let network = params
        .get("network")
        .map(|s| s.as_str())
        .unwrap_or(&default_net);
    let on_mainnet = crate::covenant_builder::is_mainnet(network);

    let entries: Vec<serde_json::Value> = CATALOG
        .iter()
        .map(|e| {
            // GAP 6: surface whether this kind actually deploys today, derived from the SAME
            // runtime gate the deploy path checks (not from prose). `available=false` means a
            // deploy would be rejected right now; `gated_reason` carries why.
            let (mut available, mut gated_reason) = e.gate.availability();
            // Network-scoped mainnet freeze layered on top (only tightens, never loosens).
            if on_mainnet {
                if let Some(reason) = mainnet_freeze_reason(e.id) {
                    available = false;
                    gated_reason = Some(reason.to_string());
                }
            }
            serde_json::json!({
                "id": e.id,
                "label": e.label,
                "category": e.category,
                "enforcement_reality": e.reality.as_str(),
                "reality_description": e.reality.description(),
                "builder": e.builder,
                "params": e.params,
                "summary": e.summary,
                "available": available,
                "gated_reason": gated_reason,
            })
        })
        .collect();
    Json(serde_json::json!({
        "network": network,
        "realities": [
            { "id": "on-chain", "description": EnforcementReality::OnChain.description() },
            { "id": "hybrid", "description": EnforcementReality::Hybrid.description() },
            { "id": "oracle-attested", "description": EnforcementReality::OracleAttested.description() },
            { "id": "decorative", "description": EnforcementReality::Decorative.description() },
        ],
        "catalog": entries,
    }))
}

pub fn catalog_routes() -> Router {
    Router::new().route("/covenant/catalog", get(catalog_handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `category_for_deploy_kind` must answer with the CATALOG's own category for every
    /// builder-deployable kind, through BOTH vocabularies a deploy path holds at insert
    /// time (the request-spec name and the persisted `kind_str()` stem, ':param' tail
    /// included). The census guards vacuity: if the pair list rots away from the CATALOG,
    /// the count catches it before the loop passes over nothing.
    #[test]
    fn category_for_deploy_kind_agrees_with_the_catalog() {
        // (request-spec kind, kind_str()-shaped kind, catalog id)
        let pairs = [
            ("singlesig", "singlesig", "p2sh_singlesig"),
            ("hashlock", "hashlock", "p2sh_hashlock"),
            ("timelock", "timelock:110524301", "p2sh_timelock"),
            ("multisig", "multisig:3", "p2sh_multisig"),
            ("htlc", "htlc:86400", "p2sh_htlc"),
            ("deadman", "deadman:110524301", "p2sh_deadman"),
            ("relative_timelock", "rcsv:600", "p2sh_rcsv"),
            ("timedecay", "timedecay:3:2:1:110524301", "p2sh_timedecay"),
            ("oracle_enforced", "oracle:2", "oracle_enforced"),
            ("oracle_escrow", "oracle_escrow", "oracle_escrow"),
            (
                "oracle_enforced_refundable",
                "oracle_enforced_refundable:600",
                "oracle_enforced_refundable",
            ),
            (
                "oracle_escrow_refundable",
                "oracle_escrow_refundable:600",
                "oracle_escrow_refundable",
            ),
            ("winner_bound", "winner_bound:1", "p2sh_winner_bound"),
            ("escrow_bound", "escrow_bound:600", "p2sh_escrow_bound"),
        ];
        let mut graded = 0usize;
        for (spec_kind, stored_kind, id) in pairs {
            let entry = CATALOG
                .iter()
                .find(|e| e.id == id)
                .unwrap_or_else(|| panic!("catalog id {id} has no CATALOG row"));
            assert_eq!(
                category_for_deploy_kind(spec_kind),
                entry.category,
                "request-spec kind {spec_kind} must map to {id}'s category"
            );
            assert_eq!(
                category_for_deploy_kind(stored_kind),
                entry.category,
                "stored kind {stored_kind} must map to {id}'s category"
            );
            graded += 1;
        }
        assert_eq!(graded, 14, "expected all 14 builder kinds graded");
        // Anything unrecognized claims the least: the opaque commitment bucket.
        for unknown in ["", "unknown", "p2sh-commitment", "brand_new_kind:7"] {
            assert_eq!(category_for_deploy_kind(unknown), "P2SH Commitments");
        }
    }

    #[test]
    fn real_p2sh_is_onchain() {
        // The exact aa20<32-byte hash>87 P2SH pattern (what covenant_builder emits).
        let hash = "11".repeat(32);
        let p2sh = format!("aa20{hash}87");
        assert_eq!(reality_for_script(&p2sh), EnforcementReality::OnChain);
    }

    /// enforcement_reality_label is the single source of truth shared by the JSON boundary AND
    /// the crawler's auto-generated static page. An oracle-resolved covenant whose stored script
    /// is the exact 35-byte aa20<hash>87 P2SH must read "hybrid" through this helper, NEVER
    /// "on-chain": custody is on-chain but the Covex oracle co-signature releases the funds. This
    /// is exactly the banner the crawler page must show.
    #[test]
    fn enforcement_reality_label_overrides_oracle_types_to_hybrid() {
        let hash = "44".repeat(32);
        let p2sh = format!("aa20{hash}87");
        // Control: script alone is on-chain.
        assert_eq!(reality_for_script(&p2sh), EnforcementReality::OnChain);

        // Every outcome-attested kind (and refundable variants) overrides to hybrid.
        for ctype in [
            "prediction-market",
            "p2sh_parimutuel_bid",
            "p2sh_conditional_pool",
            "p2sh-binary_oracle_select",
            "oracle_enforced",
            "oracle_enforced_refundable",
            "oracle_escrow",
            "oracle_escrow_refundable",
        ] {
            assert_eq!(
                enforcement_reality_label(ctype, &p2sh),
                "hybrid",
                "{ctype} must read hybrid, not on-chain, through the shared label helper"
            );
        }

        // A plain script-only covenant still reads on-chain (no over-claiming hybrid).
        assert_eq!(enforcement_reality_label("hashlock", &p2sh), "on-chain");
    }

    #[test]
    fn malformed_length_aa20_87_is_not_onchain() {
        // A valid Kaspa P2SH is EXACTLY 35 bytes (the 0x20 push is fixed-width). A 34- or
        // 36-byte aa20..87 is malformed and must NEVER be labeled OnChain (the OnChain
        // label is the honesty-critical one - it claims "the chain enforces this").
        let short = format!("aa20{}87", "11".repeat(31)); // 34 bytes
        let long = format!("aa20{}87", "11".repeat(33)); // 36 bytes
        assert_ne!(reality_for_script(&short), EnforcementReality::OnChain);
        assert_ne!(reality_for_script(&long), EnforcementReality::OnChain);
    }

    #[test]
    fn game_payload_is_oracle_attested_not_onchain() {
        // A long aa20 game payload with an OP_1 marker classifies as VerifiableSkill.
        let payload = format!("aa20{}51{}", "ab".repeat(50), "cd".repeat(20));
        let r = reality_for_script(&payload);
        assert!(
            matches!(
                r,
                EnforcementReality::OracleAttested | EnforcementReality::Decorative
            ),
            "a game payload must never be labeled OnChain (got {:?})",
            r
        );
        assert_ne!(r, EnforcementReality::OnChain);
    }

    #[test]
    fn empty_or_plain_is_decorative() {
        assert_eq!(reality_for_script(""), EnforcementReality::Decorative);
    }

    #[test]
    fn loose_heuristic_payload_is_never_onchain() {
        // A long aa20 payload containing the very bytes the loose multisig/HTLC/timelock
        // substring heuristics look for (ae, a8, b1, 51, repeated 21) but which is NOT
        // the exact P2SH structure. It must NEVER be labeled on-chain.
        let payload = format!("aa20{}", "ae512121a8b1cdef".repeat(8));
        assert_ne!(reality_for_script(&payload), EnforcementReality::OnChain);
    }

    #[test]
    fn catalog_has_the_four_onchain_primitives() {
        let onchain: Vec<&str> = CATALOG
            .iter()
            .filter(|e| e.reality == EnforcementReality::OnChain)
            .map(|e| e.id)
            .collect();
        for id in [
            "p2sh_singlesig",
            "p2sh_hashlock",
            "p2sh_timelock",
            "p2sh_multisig",
        ] {
            assert!(onchain.contains(&id), "missing OnChain primitive {id}");
        }
    }

    /// Drift guard: every LISTED covenant_builder RedeemKind variant must have a CATALOG row, so
    /// a deployable covenant type can never go missing from the explorer/wizard. The deferred
    /// kinds (Channel) keep their builder plumbing but are intentionally NOT
    /// cataloged for the MVP, so they are excluded here. BinaryOracleSelect is cataloged.
    #[test]
    fn catalog_has_an_entry_for_every_builder_kind() {
        use crate::covenant_builder::RedeemKind;
        let a = [1u8; 32];
        let kinds = [
            RedeemKind::SingleSig { xonly_pubkey: a },
            RedeemKind::HashLock {
                hash: a,
                xonly_pubkey: a,
            },
            RedeemKind::Timelock {
                lock_daa: 1,
                xonly_pubkey: a,
            },
            RedeemKind::Multisig {
                pubkeys: vec![a, a],
                required: 2,
            },
            RedeemKind::Htlc {
                hash: a,
                receiver_pubkey: a,
                lock_daa: 1,
                sender_pubkey: a,
            },
            RedeemKind::OracleEnforced {
                oracle: a,
                winner: a,
            },
            RedeemKind::OracleEscrow {
                oracle: a,
                player_a: a,
                player_b: a,
            },
            RedeemKind::Deadman {
                owner: a,
                heir: a,
                lock_daa: 1,
            },
            RedeemKind::RelativeTimelock {
                min_sequence: 1,
                xonly_pubkey: a,
            },
            RedeemKind::TimeDecay {
                pubkeys: vec![a, a],
                req_now: 2,
                req_after: 1,
                lock_daa: 1,
            },
            RedeemKind::BinaryOracleSelect {
                h_a: a,
                winner_a: a,
                h_b: a,
                winner_b: a,
                min_sequence: 1,
                refund: a,
            },
            RedeemKind::ConditionalPool {
                owner: a,
                side: 0,
                h_a: a,
                h_b: a,
                fee_pk: a,
                fee_sompi: 600_000,
                min_sequence: 1,
            },
            RedeemKind::OracleEnforcedRefundable {
                oracle: a,
                winner: a,
                min_sequence: 1,
                refund: a,
            },
            RedeemKind::OracleEscrowRefundable {
                oracle: a,
                player_a: a,
                player_b: a,
                min_sequence: 1,
                refund: a,
            },
            RedeemKind::WinnerTakesAllBound {
                winner: a,
                fee_sompi: 10_000,
                require_sig: true,
            },
            RedeemKind::EscrowBound {
                party_a: a,
                party_b: a,
                fee_sompi: 10_000,
                min_sequence: 1,
                refund: a,
            },
            RedeemKind::ZkChessEvent {
                match_id: a,
                p1: a,
                p2: a,
                stake_sompi: 100_000_000,
                min_sequence: 1,
                fee_sompi: 0,
            },
            RedeemKind::ZkMarketEscrow {
                vk: vec![1, 2, 3],
                public_inputs: vec![],
                fee_to_pubkey: a,
                tx_fee_sompi: 10_000,
                min_sequence: 1,
                refund: a,
            },
            RedeemKind::Keep {
                owner: a,
                fee_sompi: 100_000,
            },
            RedeemKind::Whitelist {
                owner: a,
                recipients: vec![a],
                fee_sompi: 100_000,
            },
        ];
        let ids: Vec<&str> = CATALOG.iter().map(|e| e.id).collect();
        for k in &kinds {
            assert!(
                ids.contains(&k.catalog_id()),
                "CATALOG has no entry for builder kind '{}'",
                k.catalog_id()
            );
        }
    }

    /// GAP 6 (builder honesty): the catalog declares a `gate` for every kind that is fail-closed
    /// behind a runtime deploy gate, and ONLY those. The KIP-10 output-bound kinds carry
    /// `Kip10Bound`, and everything else is
    /// ungated. This is the structural half of the honesty fix (the availability VALUE is asserted
    /// separately, below, against the live gate functions).
    #[test]
    fn gated_kinds_declare_the_right_gate() {
        let gate_of = |id: &str| {
            CATALOG
                .iter()
                .find(|e| e.id == id)
                .unwrap_or_else(|| panic!("catalog missing {id}"))
                .gate
        };
        assert_eq!(gate_of("p2sh_winner_bound"), DeployGate::Kip10Bound);
        assert_eq!(gate_of("p2sh_escrow_bound"), DeployGate::Kip10Bound);
        // No OTHER kind is gated: an ungated kind must always report available.
        for e in CATALOG.iter() {
            if !matches!(e.id, "p2sh_winner_bound" | "p2sh_escrow_bound") {
                assert_eq!(
                    e.gate,
                    DeployGate::None,
                    "{} must be ungated (DeployGate::None)",
                    e.id
                );
                let (available, reason) = e.gate.availability();
                assert!(available, "ungated {} must always be available", e.id);
                assert!(
                    reason.is_none(),
                    "ungated {} must have no gated_reason",
                    e.id
                );
            }
        }
    }

    /// GAP 6: `DeployGate::availability()` is wired to the SAME env-reading functions the deploy
    /// path checks, so the catalog's reported availability tracks the real gate. With the gate env
    /// OFF, the bound kinds report unavailable with a reason; flipping the env ON flips the
    /// verdict. (Env-global test: save + restore the var; mirrors the covenant_builder gate tests.)
    #[test]
    fn gate_availability_tracks_the_runtime_env_gates() {
        // COVEX_KIP10_BOUND_ENABLED is process-global and this test CLEARS it, which used to race
        // covenant_builder's catalog round-trip test (in a different module, same process, same
        // variable) and make it flake. Take the crate-wide deploy-gate guard, which also restores
        // the variable on drop rather than only on the success path.
        let _env = crate::covenant_builder::deploy_gate_env_guard();

        // Gate OFF -> gated kinds are unavailable, each with a non-empty reason.
        std::env::remove_var("COVEX_KIP10_BOUND_ENABLED");
        let (kip_avail, kip_reason) = DeployGate::Kip10Bound.availability();
        assert!(
            !kip_avail,
            "Kip10Bound must be unavailable when the env flag is off"
        );
        assert!(
            kip_reason.map(|r| !r.is_empty()).unwrap_or(false),
            "an unavailable gate must carry a non-empty reason"
        );

        // Gate ON -> gated kinds become available.
        std::env::set_var("COVEX_KIP10_BOUND_ENABLED", "1");
        let (kip_avail, kip_reason) = DeployGate::Kip10Bound.availability();
        assert!(
            kip_avail,
            "Kip10Bound must be available when COVEX_KIP10_BOUND_ENABLED=1"
        );
        assert!(
            kip_reason.is_none(),
            "an available ungated-by-mainnet kind has no reason"
        );
        // No manual restore: `_env` puts the variable back on drop, including on an unwind.
    }
}
