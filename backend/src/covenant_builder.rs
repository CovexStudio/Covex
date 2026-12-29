//! covenant_builder.rs - real Kaspa pay-to-script-hash (P2SH) covenant construction.
//! (Roadmap B3: the custody primitive every real covenant builds on.)
//!
//! Until now every Covex "deploy" was a self-payment whose only covenant content
//! was an inert `aa20` metadata payload - nothing ever locked to a script, and the
//! funded output paid straight back to the deployer (signer.rs Output 0 ==
//! deployer_script). This module builds REAL P2SH covenants: funds lock to
//! blake2b256(redeem_script) and can only be moved by satisfying the redeem script.
//! The locking script `pay_to_script_hash_script` emits is exactly the
//! `aa20 <32-byte hash> 87` pattern the crawler/classifier already recognizes as P2SH.
//!
//! ## Signing a P2SH spend
//! `calc_schnorr_signature_hash` commits to the spent UTXO's script public key,
//! which for a P2SH output is the wrapper, not the redeem script. The satisfier
//! is `OpData65 <sig||sighashtype>` plus any extra pushes, then the redeem script.
//! Production spends set the payload to `SPEND_MARKER_PAYLOAD`. That payload is
//! non-empty, so this vendored 0.15.0 sighash matches kaspad 2.0.1.
//! `builder_production_sighash_spends_on_v2_oracle` is the will-spend proof on
//! toccata-exec. An empty native payload hashes as `ZERO_HASH` only on v2.
//! `run_spend_generic` still signs that empty shape, and a true result there is
//! not a v2 spend.

use axum::{routing::post, Extension, Json, Router};
use kaspa_addresses::{Address, Prefix};
use kaspa_consensus_core::hashing::sighash::{calc_schnorr_signature_hash, SigHashReusedValues};
use kaspa_consensus_core::hashing::sighash_type::SIG_HASH_ALL;
use kaspa_consensus_core::sign::sign_with_multiple_v2;
use kaspa_consensus_core::subnets::SubnetworkId;
use kaspa_consensus_core::tx::{
    ScriptPublicKey, ScriptVec, SignableTransaction, Transaction, TransactionInput,
    TransactionOutpoint, TransactionOutput, UtxoEntry,
};
use kaspa_rpc_core::api::rpc::RpcApi;
use kaspa_rpc_core::RpcTransaction;
use kaspa_txscript::opcodes::codes::{
    Op2, OpAdd, OpBlake2b, OpCheckLockTimeVerify, OpCheckSequenceVerify, OpCheckSig,
    OpCheckSigVerify, OpElse, OpEndIf, OpEqual, OpEqualVerify, OpFalse, OpGreaterThanOrEqual, OpIf,
    OpSHA256, OpSwap, OpTrue, OpVerify,
};
use kaspa_txscript::script_builder::ScriptBuilder;
use kaspa_wrpc_client::KaspaRpcClient;
use serde::Deserialize;
use std::sync::{Arc, Mutex};
use tracing::{info, warn};

use crate::db;
use crate::dev_wallets;

pub type BResult<T> = Result<T, String>;
#[cfg(test)]
pub use crate::zk_market_escrow::redeem_zk_market_escrow;
pub use crate::zk_market_escrow::{
    parse_zk_market_escrow, zk_market_payout_binding_fr_bytes, zk_market_payout_spk_from_address,
    MARKET_FEE_SOMPI,
};

/// Historic flat floor (0.0001 KAS). No broadcastable transaction is priced by this alone
/// any more - see the mass-based fee block below - but it survives as the LOWER bound so no
/// fee can ever be smaller than what every earlier deploy paid.
const TX_FEE: u64 = 10_000;

/// Payload on every covenant spend this builder assembles. Non-empty, so the
/// vendored 0.15.0 sighash matches kaspad 2.0.1. An empty native payload hashes
/// as `ZERO_HASH` only on that engine.
pub const SPEND_MARKER_PAYLOAD: &[u8] = b"covex-p2sh-spend";

/// Change outputs at or below this are folded into the fee instead of being emitted: a
/// change smaller than what it costs to spend is not worth a UTXO (and could trip the
/// node's dust relay rule). Deliberately NOT tied to the mass-based fee: folding change
/// up to a ~0.003 KAS fee would silently eat real money as "dust".
pub(crate) const DUST_THRESHOLD: u64 = TX_FEE;

// ── Mass-based minimum fees ──────────────────────────────────────────────────────────────
//
// WHY, dated and specific: on 2026-08-18 the node rejected a real 1-input covenant deploy as
// "not standard: transaction has 20000 fees which is under the required amount of 211500 for
// compute mass 2115". The flat TX_FEE scaling priced transactions by COUNTING inputs and
// outputs; the node prices them by COMPUTE MASS, and the two differ by an order of magnitude
// the moment sig-ops enter (one sig-op is 1000 grams - half the mass of that whole deploy).
//
// The arithmetic below is the vendored consensus calculator's, restated over the SHAPE of a
// transaction (byte lengths and sig-op counts) so a fee can be priced before signatures
// exist. Two facts pin it to reality rather than to hope, both enforced in tests:
//   - fee_mass_matches_vendored_calculator: this arithmetic equals
//     MassCalculator::calc_tx_compute_mass on a constructed transaction, so it cannot drift
//     from the consensus copy silently;
//   - fee_reproduces_the_rejected_deploy: the rejected deploy's shape prices to EXACTLY
//     mass 2115 - the node's own number - and its minimum fee covers the node's 211500.
//
// The RATE is how many sompi this node demands per gram: 211500 / 2115 = 100, read straight
// off the rejection. Overridable by env because relay policy is the node's to change, and a
// changed node must be answerable with a restart rather than a rebuild.
const MASS_PER_TX_BYTE: u64 = 1;
const MASS_PER_SCRIPT_PUB_KEY_BYTE: u64 = 10;
const MASS_PER_SIG_OP: u64 = 1_000;
/// Schnorr signature script: one push of 65 bytes (64-byte sig + sighash type).
const P2PK_SIGSCRIPT_BYTES: u64 = 66;

fn fee_rate_sompi_per_gram() -> u64 {
    std::env::var("COVEX_FEE_SOMPI_PER_GRAM")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|v| *v > 0)
        .unwrap_or(100)
}

/// Compute mass of a transaction SHAPE, per the vendored consensus formula.
/// `inputs` carries (signature_script_len, sig_op_count) per input; `output_spk_lens` the
/// script (not spk-envelope) length per output; `payload_len` the tx payload bytes.
fn compute_mass_for_shape(inputs: &[(u64, u64)], output_spk_lens: &[u64], payload_len: u64) -> u64 {
    // transaction_estimated_serialized_size, term for term.
    let mut size: u64 = 2 + 8 + 8 + 8 + 20 + 8 + 32 + 8 + payload_len;
    for (sig_len, _) in inputs {
        size += 32 + 4 + 8 + sig_len + 8;
    }
    for spk in output_spk_lens {
        size += 8 + 2 + 8 + spk;
    }
    let spk_mass: u64 = output_spk_lens
        .iter()
        .map(|l| (2 + l) * MASS_PER_SCRIPT_PUB_KEY_BYTE)
        .sum();
    let sigops_mass: u64 = inputs.iter().map(|(_, ops)| ops * MASS_PER_SIG_OP).sum();
    size * MASS_PER_TX_BYTE + spk_mass + sigops_mass
}

/// The minimum fee this node will relay for a given compute mass, floored at TX_FEE and
/// with a 25% margin so a small drift in relay policy degrades to a slightly higher fee
/// rather than a rejected broadcast (too HIGH becomes smaller change; too LOW is a dead tx).
fn min_standard_fee(mass: u64) -> u64 {
    let exact = mass.saturating_mul(fee_rate_sompi_per_gram());
    exact.saturating_add(exact / 4).max(TX_FEE)
}

/// The covenant kinds this builder can lock funds into. Each maps to a redeem
/// script that is genuinely enforced by Kaspa consensus (no oracle, no silverc).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RedeemKind {
    /// `<xonly_pubkey> OpCheckSig` - spendable only by the holder of the key.
    /// The minimal real P2SH (proves the lock/spend pipeline end to end).
    SingleSig { xonly_pubkey: [u8; 32] },
    /// `OpBlake2b <hash> OpEqualVerify <xonly_pubkey> OpCheckSig` - conditional
    /// release: spend requires revealing a preimage P with blake2b256(P)==hash
    /// AND a valid signature. The building block for HTLC / commit-reveal escrow.
    HashLock {
        hash: [u8; 32],
        xonly_pubkey: [u8; 32],
    },
    /// `<lock_daa> OpCheckLockTimeVerify <xonly_pubkey> OpCheckSig` - an absolute
    /// timelock (vesting cliff / dispute window): spendable only once the chain DAA
    /// score reaches `lock_daa`, then by the key holder. (No OpDrop: Kaspa's CLTV pops
    /// its operand, unlike Bitcoin's.)
    Timelock {
        lock_daa: u64,
        xonly_pubkey: [u8; 32],
    },
    /// N-of-M multisig (`OP_required <pk..> OP_total OpCheckMultiSig`): spend
    /// requires `required` of the listed keys. DAO treasuries, 2-of-3 escrow.
    Multisig {
        pubkeys: Vec<[u8; 32]>,
        required: usize,
    },
    /// HTLC (atomic swap): either the RECEIVER claims by revealing a preimage +
    /// signing, OR the SENDER refunds after `lock_daa` by signing. The two halves of
    /// a cross-chain or cross-party atomic swap.
    Htlc {
        hash: [u8; 32],
        receiver_pubkey: [u8; 32],
        lock_daa: u64,
        sender_pubkey: [u8; 32],
    },
    /// Trustless 2-player state-channel pot (no oracle key): `OP_IF <p1> OpCheckSigVerify
    /// <p2> OpCheckSig OP_ELSE <lock_daa> OpCheckLockTimeVerify <p1> OpCheckSig OP_ENDIF`.
    /// IF = cooperative 2-of-2 close (pays the agreed winner); ELSE = funder refund after
    /// `lock_daa`. Covex is never in the payout path.
    Channel {
        p1: [u8; 32],
        p2: [u8; 32],
        lock_daa: u64,
    },
    /// Oracle-enforced payout (D1): a 2-of-2 multisig of `[oracle, winner]`, so the chain
    /// itself requires the disclosed oracle's co-signature on the winner's claim.
    OracleEnforced { oracle: [u8; 32], winner: [u8; 32] },
    /// Oracle-enforced 2-player escrow / game pot: `<oracle> OpCheckSigVerify OP_IF
    /// <player_a> OpCheckSig OP_ELSE <player_b> OpCheckSig OP_ENDIF`. The chain requires
    /// the oracle's co-signature AND the winning player's signature on their branch.
    OracleEscrow {
        oracle: [u8; 32],
        player_a: [u8; 32],
        player_b: [u8; 32],
    },
    /// Dead-man's-switch / inheritance: `OP_IF <owner> OpCheckSig OP_ELSE <lock_daa>
    /// OpCheckLockTimeVerify <heir> OpCheckSig OP_ENDIF`. The owner spends/refreshes at any
    /// time; the heir can claim only once the chain reaches `lock_daa`. No oracle.
    Deadman {
        owner: [u8; 32],
        heir: [u8; 32],
        lock_daa: u64,
    },
    /// Relative timelock (CSV): `<min_sequence> OpCheckSequenceVerify <xonly> OpCheckSig`.
    /// Node-enforced (BIP68): a live TN12 spend of a fresh UTXO is rejected with
    /// "one of the transaction sequence locks conditions was not met".
    RelativeTimelock {
        min_sequence: u64,
        xonly_pubkey: [u8; 32],
    },
    /// Time-decaying multisig: `req_now`-of-n now, `req_after`-of-n after `lock_daa`
    /// (req_after < req_now). Treasury recovery / inheritance. Built via
    /// redeem_timedecay_multisig (two real multisigs spliced into an IF/ELSE).
    TimeDecay {
        pubkeys: Vec<[u8; 32]>,
        req_now: usize,
        req_after: usize,
        lock_daa: u64,
    },
    /// Binary outcome selector - the per-match unit of a parimutuel bundle. Two hashlock
    /// branches gate the two outcomes, with a relative-timelock refund tail:
    /// `OP_IF OpBlake2b <h_a> OpEqualVerify <winner_a> OpCheckSig OP_ELSE OP_IF OpBlake2b
    /// <h_b> OpEqualVerify <winner_b> OpCheckSig OP_ELSE <min_sequence> OpCheckSequenceVerify
    /// <refund> OpCheckSig OP_ENDIF OP_ENDIF`. An outcome oracle commits to H_A and H_B up
    /// front and reveals EXACTLY ONE secret at resolution: reveal s_A => winner_a claims;
    /// reveal s_B => winner_b claims; if neither is ever revealed, the refund key reclaims
    /// once the UTXO ages `min_sequence` units (BIP68). No Covex key is in the redeem - the
    /// oracle only distributes a secret, it never signs a payout, so this is pure on-chain.
    BinaryOracleSelect {
        h_a: [u8; 32],
        winner_a: [u8; 32],
        h_b: [u8; 32],
        winner_b: [u8; 32],
        min_sequence: u64,
        refund: [u8; 32],
    },
    /// Two-ticket conditional pool. One YES ticket and one NO ticket settle together:
    /// the winning ticket's owner receives both stakes minus a baked fee, bound by
    /// KIP-10 (two inputs, one output). `side` 0 claims with hash A, side 1 with hash B.
    /// The losing ticket is spent on the concede branch (winning preimage + fee-sink
    /// signature) so losers cannot grief. Silent resolver: CSV refund to `owner`.
    /// v1 is exactly two tickets per settlement. Not an N-bettor shared cell.
    ConditionalPool {
        owner: [u8; 32],
        side: u8,
        h_a: [u8; 32],
        h_b: [u8; 32],
        fee_pk: [u8; 32],
        fee_sompi: u64,
        min_sequence: u64,
    },
    /// Refundable oracle-enforced 2-of-2 (oracle + winner): the existing `OracleEnforced` 2-of-2
    /// wrapped in an outer OP_IF, plus an OP_ELSE relative-timelock (CSV) refund branch so the
    /// funder can reclaim if the oracle ever goes silent. Fixes the frozen-funds risk of the
    /// non-refundable form (a mandatory oracle co-signature with no timeout). Additive: existing
    /// `OracleEnforced` covenants are untouched.
    OracleEnforcedRefundable {
        oracle: [u8; 32],
        winner: [u8; 32],
        min_sequence: u64,
        refund: [u8; 32],
    },
    /// Refundable oracle-enforced 2-player escrow / game pot: the existing `OracleEscrow`
    /// (`<oracle> CheckSigVerify IF <a> CheckSig ELSE <b> CheckSig ENDIF`) wrapped in an outer
    /// OP_IF, plus an OP_ELSE relative-timelock (CSV) refund branch so the funder can reclaim if
    /// the oracle ever goes silent. Fixes the frozen-funds risk of the non-refundable form.
    /// Additive: existing `OracleEscrow` covenants are untouched.
    OracleEscrowRefundable {
        oracle: [u8; 32],
        player_a: [u8; 32],
        player_b: [u8; 32],
        min_sequence: u64,
        refund: [u8; 32],
    },
    ParimutuelBid {
        params: crate::parimutuel_script::ParimutuelParams,
    },
    /// Trustless WINNER-TAKES-ALL via KIP-10 introspection (no oracle, no Covex key). The spend is
    /// valid only if there is EXACTLY ONE output and output[0] pays exactly (input amount - fee) to
    /// the winner's P2PK scriptPublicKey, enforced ON-CHAIN by OpTxOutputCount (0xb4) /
    /// OpTxInputAmount (0xbe) / OpTxOutputAmount (0xc2) / OpTxOutputSpk (0xc3). The pot can only ever
    /// flow to `winner`; a redirect/skim spend is consensus-rejected. KIP-10 is Crescendo-live on
    /// mainnet. `require_sig` true also requires the winner's OpCheckSig (recommended; mirrors the
    /// SilverScript escrow primitive). Gated by `kip10_introspection_available()`.
    WinnerTakesAllBound {
        winner: [u8; 32],
        fee_sompi: u64,
        require_sig: bool,
    },
    /// Trustless 2-party escrow with output binding + CSV refund tail (no oracle). IF = pay
    /// output[0] = (input amount - fee) to party_a, signed by A; ELSE IF = pay party_b, signed by B;
    /// ELSE = a relative-timelock (CSV) refund to `refund`. Each payout branch binds output[0]
    /// amount + spk via KIP-10 introspection, so neither party can redirect the pot and a silent
    /// dispute is resolved by the timeout refund. Gated by `kip10_introspection_available()`.
    EscrowBound {
        party_a: [u8; 32],
        party_b: [u8; 32],
        fee_sompi: u64,
        min_sequence: u64,
        refund: [u8; 32],
    },
    /// Kaspa Chess Event: Groth16 winner claim (unsatisfiable until a real VK) + CSV 50/50.
    ZkChessEvent {
        match_id: [u8; 32],
        p1: [u8; 32],
        p2: [u8; 32],
        stake_sompi: u64,
        min_sequence: u64,
        fee_sompi: u64,
    },
    /// ZK Market bounty: Groth16 proof branch (no CheckSig) + CSV refund to the poster.
    ZkMarketEscrow {
        vk: Vec<u8>,
        public_inputs: Vec<[u8; 32]>,
        fee_to_pubkey: [u8; 32],
        tx_fee_sompi: u64,
        min_sequence: u64,
        refund: [u8; 32],
    },
    /// Refreshing lock. The owner signs, and the only output is this same script
    /// with the input amount minus `fee_sompi`.
    Keep { owner: [u8; 32], fee_sompi: u64 },
    /// Pay list. The owner signs. The sole output pays one of the listed keys
    /// the input amount minus `fee_sompi`.
    Whitelist {
        owner: [u8; 32],
        recipients: Vec<[u8; 32]>,
        fee_sompi: u64,
    },
}

// ── KIP-10 transaction-introspection opcode BYTES (Crescendo-live on Kaspa mainnet since May 2025).
// kaspa-txscript 0.15.0 predates the named constants (it maps these as OpUnknown180/185/190/194/195,
// returning InvalidOpcode), so the builder splices the raw bytes.
// The LIVE node engine (TN10/TN12/mainnet) implements them; the builder only needs to emit them.
// Bytes cross-checked against KIP-10, rusty-kaspa master opcodes/mod.rs, and disassembler.rs.
/// `OpTxInputCount` (`0xb3`): pushes the number of inputs (used to bind "exactly one input").
/// Byte confirmed against disassembler.rs:247, which names 0xb3 OpTxInputCount.
pub const OP_TX_INPUT_COUNT: u8 = 0xb3;
/// `OpTxOutputCount` (`0xb4`): pushes the number of outputs (used to bind "exactly one output").
pub const OP_TX_OUTPUT_COUNT: u8 = 0xb4;
/// `OpTxInputIndex` (`0xb9`): pushes the index of the input being validated.
pub const OP_TX_INPUT_INDEX: u8 = 0xb9;
/// `OpTxInputAmount` (`0xbe`): pops an i32 index, pushes inputs[index].amount (sompi).
pub const OP_TX_INPUT_AMOUNT: u8 = 0xbe;
/// `OpTxOutputAmount` (`0xc2`): pops an i32 index, pushes outputs[index].amount (sompi).
pub const OP_TX_OUTPUT_AMOUNT: u8 = 0xc2;
/// `OpTxOutputSpk` (`0xc3`): pops an i32 index, pushes outputs[index].scriptPublicKey BYTES
/// (version-prefixed serialization, NOT a hash). Per the on-chain TN12 golden vector the pushed
/// form is [version_u16_LE][raw script], NO length prefix (spec section 4 / R1, resolved 2026-06-25).
pub const OP_TX_OUTPUT_SPK: u8 = 0xc3;

/// `OpSub` (`0x94`): pop b, pop a, push a-b. Used for (input amount - fee).
pub const OP_SUB_BYTE: u8 = 0x94;
/// `OpNumEqualVerify` (`0x9d`): pop two numbers, fail the script unless equal. Used to bind the
/// output amount to (input amount - fee). (OpNumEqual `0x9c` leaves a bool; we use the Verify form.)
pub const OP_NUM_EQUAL_VERIFY: u8 = 0x9d;
/// `OpEqual` (`0x87`): pop two byte strings, push their equality bool (the trailing SPK-bind result).
pub const OP_EQUAL_BYTE: u8 = 0x87;
/// `OpEqualVerify` (`0x88`): pop two byte strings, fail unless equal (the SPK bind in the signed form).
pub const OP_EQUAL_VERIFY_BYTE: u8 = 0x88;

/// The DEPLOY-GATE environment variables. Each is read at request time by
/// `kip10_introspection_available`, so a test that wants a deterministic answer from the gate
/// must own the whole set for its whole body. One entry today (the on-chain proof kinds and
/// their gate were deleted on 2026-09-07); the array stays so a future gate joins this guard
/// instead of inventing its own.
#[cfg(test)]
pub const DEPLOY_GATE_ENV_VARS: [&str; 1] = ["COVEX_KIP10_BOUND_ENABLED"];

/// Serializes every TEST that reads or mutates a deploy-gate env var.
///
/// THE BUG THIS FIXES, precisely. The process environment is one global and `cargo test` runs the
/// whole crate's tests on parallel threads of ONE process, so
/// `every_catalog_builder_kind_round_trips_through_shared_builder` (which sets
/// COVEX_KIP10_BOUND_ENABLED=1 and then spends milliseconds building all 14 catalog kinds) raced
/// `kip10_bound_deploy_gate_is_fail_closed` and `covenant_catalog`'s
/// `gate_availability_tracks_the_runtime_env_gates`, both of which `remove_var` the same name.
/// Whichever sibling won mid-loop turned the gate back off under the round-trip test's feet and
/// it failed with "KIP-10 output-bound covenants are not enabled yet" - intermittently, only
/// under parallelism, and never in isolation. One lock covers every name in the set rather than
/// one lock per name, so a test holding only one can never slip through.
///
/// The lock lives at module scope because the racing tests are in two different modules, so a
/// lock inside `mod tests` could not reach both. It is not a retry, an `#[ignore]`, or a
/// serial-only run of the whole suite: the suite still runs fully parallel and only the handful
/// of env-owning tests take turns.
#[cfg(test)]
pub static DEPLOY_GATE_ENV_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// RAII owner of the deploy-gate environment for the duration of one test.
///
/// Holds `DEPLOY_GATE_ENV_TEST_LOCK` and restores every variable to its pre-test value on
/// drop - INCLUDING on an unwind, which hand-rolled save/restore-at-the-end code cannot do. That
/// second property matters as much as the lock: before this, a test that panicked between its
/// `set_var` and its restore leaked `COVEX_KIP10_BOUND_ENABLED=1` into every test that ran after
/// it, converting one real failure into a cascade of unrelated ones.
#[cfg(test)]
pub struct DeployGateEnvGuard {
    _lock: std::sync::MutexGuard<'static, ()>,
    saved: [(&'static str, Option<String>); 1],
}

#[cfg(test)]
impl Drop for DeployGateEnvGuard {
    fn drop(&mut self) {
        for (key, value) in &self.saved {
            match value {
                Some(v) => std::env::set_var(key, v),
                None => std::env::remove_var(key),
            }
        }
    }
}

/// Take the deploy-gate environment for this test. Poisoning is tolerated (`into_inner`) so one
/// failing test does not cascade into "everything that touches the env also failed".
///
/// Every variable is CLEARED on entry, so a value exported in the developer's or CI's shell
/// cannot silently make a fail-closed assertion vacuous.
#[cfg(test)]
pub fn deploy_gate_env_guard() -> DeployGateEnvGuard {
    let lock = DEPLOY_GATE_ENV_TEST_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let saved = DEPLOY_GATE_ENV_VARS.map(|key| (key, std::env::var(key).ok()));
    for key in DEPLOY_GATE_ENV_VARS {
        std::env::remove_var(key);
    }
    DeployGateEnvGuard { _lock: lock, saved }
}

/// The DEPLOY/build gate for the KIP-10 output-binding kinds (WinnerTakesAllBound / EscrowBound).
/// KIP-10 introspection is Crescendo-live on mainnet, so these kinds need NO mainnet freeze. BUT
/// this build emits the opcodes via raw-byte splice (the vendored
/// kaspa-txscript 0.15 cannot NAME them and its engine rejects them as InvalidOpcode), and no full
/// TN12 e2e (lock -> redirect-reject -> valid-spend) has yet been run for THESE kinds. So the gate is
/// FAIL-CLOSED by default and opens only when the operator sets COVEX_KIP10_BOUND_ENABLED truthy,
/// after running the section-5/section-7 e2e. The byte layout itself is pinned by the unit tests +
/// the on-chain TN12 SPK golden vector cited in docs/KIP10_DETERMINISTIC_COVENANTS_SPEC.md. Returns
/// Ok(()) when a bound-kind deploy may proceed, else a caller-surfaceable error.
pub fn kip10_introspection_available() -> BResult<()> {
    let enabled = std::env::var("COVEX_KIP10_BOUND_ENABLED")
        .map(|v| {
            let v = v.trim().to_ascii_lowercase();
            v == "1" || v == "true" || v == "yes" || v == "on"
        })
        .unwrap_or(false);
    if !enabled {
        return Err(
            "KIP-10 output-bound covenants are not enabled yet (set COVEX_KIP10_BOUND_ENABLED=1 once the TN12 lock/redirect-reject/valid-spend e2e has been run). The builder + byte layout are ready; the live spend e2e for these kinds is the remaining gate."
                .to_string(),
        );
    }
    Ok(())
}

/// On-stack reconstruction of the version-prefixed scriptPublicKey for a standard P2PK lock to
/// `xonly`, pushed as ONE canonical data item so an `OpEqual` against `OpTxOutputSpk` (0xc3) binds
/// the output recipient. Per the on-chain TN12 golden vector (spec section 4, resolved 2026-06-25),
/// OpTxOutputSpk pushes `[version_u16_LE][raw script]` with NO length prefix, so this builds:
///   version_u16_LE (2 bytes, 0x0000 for a standard P2PK) || 0x20 || xonly(32) || 0xac  (36 bytes).
/// Worked golden vector: x-only d83d04fa... -> 000020d83d04fa...ac, proven by spend
/// 0e10765e3a218fd4756e9785e90c95f82108d9a731adbc758f10db3d7e21061a (the with-length and bare-script
/// forms were consensus-rejected). The build splices the canonical data push via push_data_raw.
pub fn push_p2pk_spk(out: &mut Vec<u8>, xonly: &[u8; 32]) -> BResult<()> {
    let mut spk: Vec<u8> = Vec::with_capacity(36);
    spk.extend_from_slice(&0u16.to_le_bytes()); // version 0, little-endian (the OpTxOutputSpk form).
    spk.push(0x20); // OpData32: a 32-byte data push (the x-only pubkey).
    spk.extend_from_slice(xonly);
    spk.push(OpCheckSig); // 0xac, completing the P2PK script.
    push_data_raw(out, &spk)
}

pub(crate) fn p2sh_sigscript(redeem: Vec<u8>, satisfier: Vec<u8>) -> Result<Vec<u8>, String> {
    match kaspa_txscript::pay_to_script_hash_signature_script(redeem.clone(), satisfier.clone()) {
        Ok(v) => Ok(v),
        Err(_) => {
            let mut out = satisfier;
            let n = redeem.len();
            if n < 76 {
                out.push(n as u8);
            } else if n <= 255 {
                out.push(0x4c);
                out.push(n as u8);
            } else if n <= 65_535 {
                out.push(0x4d);
                out.extend_from_slice(&(n as u16).to_le_bytes());
            } else {
                out.push(0x4e);
                out.extend_from_slice(&(n as u32).to_le_bytes());
            }
            out.extend_from_slice(&redeem);
            Ok(out)
        }
    }
}

impl RedeemKind {
    /// Serialize this kind into its Kaspa redeem script bytes (the single source of truth;
    /// the deploy handler and the spend path both route through here).
    pub fn redeem_script(&self) -> BResult<Vec<u8>> {
        match self {
            RedeemKind::SingleSig { xonly_pubkey } => redeem_singlesig(xonly_pubkey),
            RedeemKind::HashLock { hash, xonly_pubkey } => redeem_hashlock(hash, xonly_pubkey),
            RedeemKind::Timelock {
                lock_daa,
                xonly_pubkey,
            } => redeem_timelock(*lock_daa, xonly_pubkey),
            RedeemKind::Multisig { pubkeys, required } => redeem_multisig(pubkeys, *required),
            RedeemKind::Htlc {
                hash,
                receiver_pubkey,
                lock_daa,
                sender_pubkey,
            } => redeem_htlc(hash, receiver_pubkey, *lock_daa, sender_pubkey),
            RedeemKind::Channel { p1, p2, lock_daa } => redeem_channel(p1, p2, *lock_daa),
            RedeemKind::OracleEnforced { oracle, winner } => {
                redeem_multisig(&[*oracle, *winner], 2)
            }
            RedeemKind::OracleEscrow {
                oracle,
                player_a,
                player_b,
            } => redeem_oracle_escrow(oracle, player_a, player_b),
            RedeemKind::Deadman {
                owner,
                heir,
                lock_daa,
            } => redeem_deadman(owner, heir, *lock_daa),
            RedeemKind::RelativeTimelock {
                min_sequence,
                xonly_pubkey,
            } => redeem_relative_timelock(*min_sequence, xonly_pubkey),
            RedeemKind::TimeDecay {
                pubkeys,
                req_now,
                req_after,
                lock_daa,
            } => redeem_timedecay_multisig(pubkeys, *req_now, *req_after, *lock_daa),
            RedeemKind::BinaryOracleSelect {
                h_a,
                winner_a,
                h_b,
                winner_b,
                min_sequence,
                refund,
            } => redeem_binary_oracle_select(h_a, winner_a, h_b, winner_b, *min_sequence, refund),
            RedeemKind::ConditionalPool {
                owner,
                side,
                h_a,
                h_b,
                fee_pk,
                fee_sompi,
                min_sequence,
            } => redeem_conditional_pool(owner, *side, h_a, h_b, fee_pk, *fee_sompi, *min_sequence),
            RedeemKind::OracleEnforcedRefundable {
                oracle,
                winner,
                min_sequence,
                refund,
            } => redeem_oracle_enforced_refundable(oracle, winner, *min_sequence, refund),
            RedeemKind::ParimutuelBid { params } => {
                crate::parimutuel_script::redeem_parimutuel_bid(params)
            }
            RedeemKind::OracleEscrowRefundable {
                oracle,
                player_a,
                player_b,
                min_sequence,
                refund,
            } => redeem_oracle_escrow_refundable(oracle, player_a, player_b, *min_sequence, refund),
            RedeemKind::WinnerTakesAllBound {
                winner,
                fee_sompi,
                require_sig,
            } => redeem_winner_takes_all_bound(winner, *fee_sompi, *require_sig),
            RedeemKind::EscrowBound {
                party_a,
                party_b,
                fee_sompi,
                min_sequence,
                refund,
            } => redeem_escrow_bound(party_a, party_b, *fee_sompi, *min_sequence, refund),
            RedeemKind::ZkChessEvent {
                match_id,
                p1,
                p2,
                stake_sompi,
                min_sequence,
                fee_sompi,
            } => crate::zk_chess_event::redeem_zk_chess_event(
                match_id,
                p1,
                p2,
                *stake_sompi,
                *min_sequence,
                *fee_sompi,
            ),
            RedeemKind::ZkMarketEscrow {
                vk,
                public_inputs,
                fee_to_pubkey,
                tx_fee_sompi,
                min_sequence,
                refund,
            } => crate::zk_market_escrow::redeem_zk_market_escrow(
                vk,
                public_inputs,
                fee_to_pubkey,
                *tx_fee_sompi,
                *min_sequence,
                refund,
            ),
            RedeemKind::Keep { owner, fee_sompi } => {
                crate::continuation::redeem_keep(owner, *fee_sompi)
            }
            RedeemKind::Whitelist {
                owner,
                recipients,
                fee_sompi,
            } => crate::continuation::redeem_whitelist(owner, recipients, *fee_sompi),
        }
    }

    /// The canonical `redeem_kind` string persisted with the covenant. Numeric params
    /// (lock DAA, multisig member total) ride after a ':' so the spend path can rebuild
    /// tx.lock_time / the input sig_op_count. This is the exact inverse of the deploy
    /// dispatch (kept byte-identical so existing rows keep round-tripping).
    pub fn kind_str(&self) -> String {
        match self {
            RedeemKind::SingleSig { .. } => "singlesig".to_string(),
            RedeemKind::HashLock { .. } => "hashlock".to_string(),
            RedeemKind::Timelock { lock_daa, .. } => format!("timelock:{lock_daa}"),
            RedeemKind::Multisig { pubkeys, .. } => format!("multisig:{}", pubkeys.len()),
            RedeemKind::Htlc { lock_daa, .. } => format!("htlc:{lock_daa}"),
            RedeemKind::Channel { lock_daa, .. } => format!("channel:{lock_daa}"),
            RedeemKind::OracleEnforced { .. } => "oracle:2".to_string(),
            RedeemKind::OracleEscrow { .. } => "oracle_escrow".to_string(),
            RedeemKind::Deadman { lock_daa, .. } => format!("deadman:{lock_daa}"),
            RedeemKind::RelativeTimelock { min_sequence, .. } => format!("rcsv:{min_sequence}"),
            RedeemKind::TimeDecay {
                pubkeys,
                req_now,
                req_after,
                lock_daa,
            } => {
                format!(
                    "timedecay:{}:{req_now}:{req_after}:{lock_daa}",
                    pubkeys.len()
                )
            }
            RedeemKind::BinaryOracleSelect { min_sequence, .. } => {
                format!("binary_oracle_select:{min_sequence}")
            }
            RedeemKind::ConditionalPool {
                min_sequence, side, ..
            } => {
                format!("conditional_pool:{side}:{min_sequence}")
            }
            RedeemKind::OracleEnforcedRefundable { min_sequence, .. } => {
                format!("oracle_enforced_refundable:{min_sequence}")
            }
            RedeemKind::OracleEscrowRefundable { min_sequence, .. } => {
                format!("oracle_escrow_refundable:{min_sequence}")
            }
            // require_sig rides after the ':' so the spend path rebuilds sig_op_count (1 if signed,
            // 0 for the pure output-binding form). "winner_bound:1" = A2 (signed), ":0" = A1.
            RedeemKind::ParimutuelBid { params } => {
                format!("parimutuel_bid:{}", params.min_sequence)
            }
            RedeemKind::WinnerTakesAllBound { require_sig, .. } => {
                format!("winner_bound:{}", if *require_sig { 1 } else { 0 })
            }
            RedeemKind::EscrowBound { min_sequence, .. } => {
                format!("escrow_bound:{min_sequence}")
            }
            RedeemKind::ZkChessEvent { min_sequence, .. } => {
                format!("zk_chess_event:{min_sequence}")
            }
            RedeemKind::ZkMarketEscrow { min_sequence, .. } => {
                format!("zk_market_escrow:{min_sequence}")
            }
            RedeemKind::Keep { fee_sompi, .. } => format!("keep:{fee_sompi}"),
            RedeemKind::Whitelist { fee_sompi, .. } => format!("whitelist:{fee_sompi}"),
        }
    }

    /// The `covenant_catalog::CATALOG` id for this kind. The match is exhaustive, so
    /// adding a RedeemKind variant forces giving it a catalog id - and the catalog test
    /// `catalog_has_an_entry_for_every_builder_kind` then forces an actual CATALOG row,
    /// so a deployable kind can never silently go missing from the explorer/wizard.
    // Exercised by the catalog completeness test, not called in the non-test build.
    #[allow(dead_code)]
    pub fn catalog_id(&self) -> &'static str {
        match self {
            RedeemKind::SingleSig { .. } => "p2sh_singlesig",
            RedeemKind::HashLock { .. } => "p2sh_hashlock",
            RedeemKind::Timelock { .. } => "p2sh_timelock",
            RedeemKind::Multisig { .. } => "p2sh_multisig",
            RedeemKind::Htlc { .. } => "p2sh_htlc",
            RedeemKind::Channel { .. } => "p2sh_channel",
            RedeemKind::OracleEnforced { .. } => "oracle_enforced",
            RedeemKind::OracleEscrow { .. } => "oracle_escrow",
            RedeemKind::Deadman { .. } => "p2sh_deadman",
            RedeemKind::RelativeTimelock { .. } => "p2sh_rcsv",
            RedeemKind::TimeDecay { .. } => "p2sh_timedecay",
            RedeemKind::BinaryOracleSelect { .. } => "p2sh_binary_oracle_select",
            RedeemKind::ConditionalPool { .. } => "p2sh_conditional_pool",
            RedeemKind::OracleEnforcedRefundable { .. } => "oracle_enforced_refundable",
            RedeemKind::OracleEscrowRefundable { .. } => "oracle_escrow_refundable",
            RedeemKind::ParimutuelBid { .. } => "p2sh_parimutuel_bid",
            RedeemKind::WinnerTakesAllBound { .. } => "p2sh_winner_bound",
            RedeemKind::EscrowBound { .. } => "p2sh_escrow_bound",
            RedeemKind::ZkChessEvent { .. } => "p2sh_zk_chess_event",
            RedeemKind::ZkMarketEscrow { .. } => "p2sh_zk_market_escrow",
            RedeemKind::Keep { .. } => "p2sh_keep",
            RedeemKind::Whitelist { .. } => "p2sh_whitelist",
        }
    }
}

/// A covenant's spend-time shape, recovered from the persisted `redeem_kind` string
/// alone (the member pubkeys live in the redeem script, fetched separately). This is the
/// single place the spend `sig_op_count` rule lives: every spend path (custodial /spend and
/// non-custodial prepare-spend) derives the count from here, so the consensus-critical value
/// can never drift between the handlers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpendKind {
    SingleSig,
    HashLock,
    Timelock {
        lock_daa: u64,
    },
    Multisig {
        total: u8,
    },
    Htlc {
        lock_daa: u64,
    },
    Channel {
        lock_daa: u64,
    },
    /// `oracle:N` - the oracle-enforced N-of-N multisig (the oracle is one of the N).
    OracleEnforced {
        total: u8,
    },
    OracleEscrow,
    /// `deadman:N` - dead-man's-switch.
    Deadman {
        lock_daa: u64,
    },
    /// `rcsv:N` - relative timelock; the spend input's sequence must be >= N.
    RelativeTimelock {
        min_sequence: u64,
    },
    /// `timedecay:{n}:{req_now}:{req_after}:{lock_daa}` - n members; sig_op_count = 2*n
    /// (two multisigs). The spend handler reads req_now/req_after/lock_daa directly.
    TimeDecay {
        n: u8,
    },
    /// `binary_oracle_select:N` - two hashlock branches + a CSV refund. sig_op_count = 3
    /// (one CheckSig per branch); the refund branch needs the spend input's sequence >= N.
    BinaryOracleSelect {
        min_sequence: u64,
    },
    ParimutuelBid,
    /// `conditional_pool:{side}:{N}` - two-ticket pool. Static sig ops: owner+feeSink on
    /// claim, feeSink on concede, owner on refund = 4.
    ConditionalPool {
        min_sequence: u64,
    },
    /// `oracle_enforced_refundable:N` - the oracle_enforced 2-of-2 wrapped in OP_IF with a CSV
    /// refund ELSE. sig_op_count = 3 (CheckMultiSig counts 2 for [oracle, winner], + 1 refund
    /// CheckSig); the refund branch needs the spend input's sequence >= N.
    OracleEnforcedRefundable {
        min_sequence: u64,
    },
    /// `oracle_escrow_refundable:N` - the oracle_escrow logic wrapped in OP_IF with a CSV refund
    /// ELSE. sig_op_count = 4 (oracle CheckSigVerify + player_a CheckSig + player_b CheckSig +
    /// refund CheckSig); the refund branch needs the spend input's sequence >= N.
    OracleEscrowRefundable {
        min_sequence: u64,
    },
    /// `winner_bound:S` - KIP-10 output-bound winner-takes-all. The introspection opcodes are NOT
    /// sig ops, so sig_op_count is 1 when require_sig (S==1, the A2 form with the trailing winner
    /// OpCheckSig) or 0 for the pure output-binding A1 form (S==0).
    WinnerBound {
        require_sig: bool,
    },
    /// `escrow_bound:N` - KIP-10 output-bound 2-party escrow. IF [bind + A CheckSig] ELSE IF [bind +
    /// B CheckSig] ELSE [CSV refund CheckSig] = 3 static sig ops (one per branch; the introspection
    /// opcodes are NOT sig ops). The refund branch needs the spend input's sequence >= N.
    EscrowBound {
        min_sequence: u64,
    },
    ZkChessEvent {
        min_sequence: u64,
    },
    ZkMarketEscrow {
        min_sequence: u64,
    },
    Keep,
    Whitelist,
}

impl SpendKind {
    /// Parse the persisted `redeem_kind` string (e.g. `singlesig`, `multisig:3`,
    /// `channel:8000`, `oracle:2`, `oracle_escrow`). Numeric params ride after ':'.
    /// Returns `None` for an unrecognized or malformed kind.
    pub fn parse(kind_str: &str) -> Option<SpendKind> {
        let (base, param) = kind_str
            .split_once(':')
            .map_or((kind_str, None), |(b, p)| (b, Some(p)));
        match base {
            "singlesig" => Some(SpendKind::SingleSig),
            "hashlock" => Some(SpendKind::HashLock),
            "timelock" => Some(SpendKind::Timelock {
                lock_daa: param?.parse().ok()?,
            }),
            "multisig" => Some(SpendKind::Multisig {
                total: param?.parse().ok()?,
            }),
            "htlc" => Some(SpendKind::Htlc {
                lock_daa: param?.parse().ok()?,
            }),
            "channel" => Some(SpendKind::Channel {
                lock_daa: param?.parse().ok()?,
            }),
            "oracle" => Some(SpendKind::OracleEnforced {
                total: param.and_then(|s| s.parse().ok()).unwrap_or(2),
            }),
            "oracle_escrow" => Some(SpendKind::OracleEscrow),
            "deadman" => Some(SpendKind::Deadman {
                lock_daa: param?.parse().ok()?,
            }),
            "rcsv" => Some(SpendKind::RelativeTimelock {
                min_sequence: param?.parse().ok()?,
            }),
            "timedecay" => Some(SpendKind::TimeDecay {
                n: param?.split(':').next()?.parse().ok()?,
            }),
            "binary_oracle_select" => Some(SpendKind::BinaryOracleSelect {
                min_sequence: param?.parse().ok()?,
            }),
            "conditional_pool" => {
                // "conditional_pool:{side}:{seq}" - seq is the last colon field.
                let seq = kind_str.rsplit(':').next()?.parse().ok()?;
                Some(SpendKind::ConditionalPool { min_sequence: seq })
            }
            "oracle_enforced_refundable" => Some(SpendKind::OracleEnforcedRefundable {
                min_sequence: param?.parse().ok()?,
            }),
            "oracle_escrow_refundable" => Some(SpendKind::OracleEscrowRefundable {
                min_sequence: param?.parse().ok()?,
            }),
            "parimutuel_bid" => Some(SpendKind::ParimutuelBid),
            "winner_bound" => Some(SpendKind::WinnerBound {
                // "winner_bound:1" = A2 (winner OpCheckSig), ":0" = A1 (pure output binding).
                require_sig: param.map(|p| p == "1").unwrap_or(true),
            }),
            "zk_chess_event" => Some(SpendKind::ZkChessEvent {
                min_sequence: param?.parse().ok()?,
            }),
            "zk_market_escrow" => Some(SpendKind::ZkMarketEscrow {
                min_sequence: param?.parse().ok()?,
            }),
            "escrow_bound" => Some(SpendKind::EscrowBound {
                min_sequence: param?.parse().ok()?,
            }),
            "keep" => Some(SpendKind::Keep),
            "whitelist" => Some(SpendKind::Whitelist),
            _ => None,
        }
    }

    /// The input `sig_op_count` to commit in the spend's sighash. Kaspa STATICALLY sums
    /// sig-ops over the WHOLE redeem script (every CheckSig / CheckSigVerify counts as one,
    /// every CheckMultiSig as one per listed pubkey) across ALL IF/ELSE arms, not just the
    /// executed branch, and requires declared == calculated; any mismatch (too low OR too
    /// high) is rejected by the node as WrongSigOpCount.
    pub fn sig_op_count(&self) -> u8 {
        match self {
            SpendKind::SingleSig | SpendKind::HashLock | SpendKind::Timelock { .. } => 1,
            // IF <hash> CheckSig (claim) ELSE CLTV <sender> CheckSig (refund) ENDIF = 2 static
            // sig ops (one CheckSig per branch). Declaring 1 made EVERY HTLC spend fail
            // WrongSigOpCount(1, 2) on a covenant node and permanently locked the funds.
            SpendKind::Htlc { .. } => 2,
            SpendKind::Multisig { total } => *total,
            SpendKind::Channel { .. } => 3,
            SpendKind::OracleEnforced { total } => *total,
            SpendKind::OracleEscrow => 3,
            // IF <owner> CheckSig  ELSE  CLTV <heir> CheckSig  ENDIF = 2 static sig ops.
            SpendKind::Deadman { .. } => 2,
            SpendKind::RelativeTimelock { .. } => 1,
            // IF CheckSig / ELSE IF CheckSig / ELSE CSV CheckSig = 3 static sig ops (one per branch).
            SpendKind::BinaryOracleSelect { .. } => 3,
            SpendKind::ParimutuelBid => 1,
            // claim: owner CheckSigVerify + feeSink CheckSig; concede: feeSink CheckSig;
            // refund: owner CheckSig. Static sum across all arms = 4.
            SpendKind::ConditionalPool { .. } => 4,
            // IF [2-of-2 multisig = 2 sig ops] ELSE [CSV refund CheckSig = 1] = 3 static sig ops.
            SpendKind::OracleEnforcedRefundable { .. } => 3,
            // IF [oracle CheckSigVerify + a CheckSig + b CheckSig = 3] ELSE [CSV refund CheckSig = 1] = 4.
            SpendKind::OracleEscrowRefundable { .. } => 4,
            // KIP-10 output binding uses only introspection opcodes (NOT sig ops). A2 adds the winner
            // OpCheckSig (1); A1 is pure output binding (0).
            SpendKind::WinnerBound { require_sig } => {
                if *require_sig {
                    1
                } else {
                    0
                }
            }
            // IF [bind + A CheckSig = 1] ELSE IF [bind + B CheckSig = 1] ELSE [CSV refund CheckSig = 1] = 3.
            SpendKind::EscrowBound { .. } => 3,
            SpendKind::ZkChessEvent { .. } => 2,
            SpendKind::ZkMarketEscrow { .. } => 200,
            // Two multisigs (IF + ELSE), each counting one sig-op per listed pubkey.
            SpendKind::TimeDecay { n } => 2 * *n,
            SpendKind::Keep | SpendKind::Whitelist => 1,
        }
    }
}

/// Redeem script for a single-signature P2SH covenant: `<xonly_pubkey> OpCheckSig`.
pub fn redeem_singlesig(xonly_pubkey: &[u8; 32]) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_data(xonly_pubkey)
        .map_err(|e| format!("redeem singlesig add_data: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("redeem singlesig add_op: {e}"))?;
    Ok(b.drain())
}

/// Redeem script for a hashlock covenant:
/// `OpBlake2b <hash32> OpEqualVerify <xonly_pubkey> OpCheckSig`.
/// To spend, the satisfier must push the signature then the preimage (preimage on
/// top, so OpBlake2b consumes it first), then the redeem script.
pub fn redeem_hashlock(hash32: &[u8; 32], xonly_pubkey: &[u8; 32]) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_op(OpBlake2b)
        .map_err(|e| format!("redeem hashlock OpBlake2b: {e}"))?;
    b.add_data(hash32)
        .map_err(|e| format!("redeem hashlock hash: {e}"))?;
    b.add_op(OpEqualVerify)
        .map_err(|e| format!("redeem hashlock OpEqualVerify: {e}"))?;
    b.add_data(xonly_pubkey)
        .map_err(|e| format!("redeem hashlock pubkey: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("redeem hashlock OpCheckSig: {e}"))?;
    Ok(b.drain())
}

/// Redeem script for an absolute timelock:
/// `<lock_daa> OpCheckLockTimeVerify <xonly_pubkey> OpCheckSig`.
/// NOTE: Kaspa's OpCheckLockTimeVerify POPS the lock-time value off the stack
/// (unlike Bitcoin's CLTV, which leaves it), so there is NO OpDrop here - adding one
/// would drop the signature and the spend would fail (caught by the engine test).
/// To spend, the spend tx must set `lock_time >= lock_daa` (same DAA type, i.e. both
/// below LOCK_TIME_THRESHOLD), the input sequence must be non-final, and the chain
/// must have reached lock_daa (else the node treats the tx as non-final).
pub fn redeem_timelock(lock_daa: u64, xonly_pubkey: &[u8; 32]) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_lock_time(lock_daa)
        .map_err(|e| format!("redeem timelock add_lock_time: {e}"))?;
    b.add_op(OpCheckLockTimeVerify)
        .map_err(|e| format!("redeem timelock CLTV: {e}"))?;
    b.add_data(xonly_pubkey)
        .map_err(|e| format!("redeem timelock pubkey: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("redeem timelock OpCheckSig: {e}"))?;
    Ok(b.drain())
}

/// Redeem script for a RELATIVE timelock (CSV): `<min_sequence> OpCheckSequenceVerify
/// <xonly> OpCheckSig`. The CSV opcode requires the spend input's `sequence` field to
/// encode a relative lock >= `min_sequence`. Like Kaspa's CLTV, OpCheckSequenceVerify POPS
/// its operand, so there is NO OpDrop. The engine test proves the OPCODE comparison, and a
/// live TN12 e2e CONFIRMED the node enforces the aging delay (BIP68): spending a fresh UTXO
/// is rejected with "one of the transaction sequence locks conditions was not met".
pub fn redeem_relative_timelock(min_sequence: u64, xonly_pubkey: &[u8; 32]) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_lock_time(min_sequence)
        .map_err(|e| format!("rel-timelock add seq: {e}"))?;
    b.add_op(OpCheckSequenceVerify)
        .map_err(|e| format!("rel-timelock CSV: {e}"))?;
    b.add_data(xonly_pubkey)
        .map_err(|e| format!("rel-timelock pubkey: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("rel-timelock OpCheckSig: {e}"))?;
    Ok(b.drain())
}

/// Redeem script for a BINARY OUTCOME SELECTOR - the per-match unit of a parimutuel
/// bundle. Two hashlock branches gate the two outcomes, and a relative-timelock tail
/// returns the funds if neither secret is ever revealed:
///   `OP_IF  OpBlake2b <h_a> OpEqualVerify <winner_a> OpCheckSig
///    OP_ELSE OP_IF OpBlake2b <h_b> OpEqualVerify <winner_b> OpCheckSig
///            OP_ELSE <min_sequence> OpCheckSequenceVerify <refund> OpCheckSig OP_ENDIF OP_ENDIF`.
/// An outcome oracle commits to H_A, H_B at market creation and reveals EXACTLY ONE secret at
/// resolution: revealing s_A (blake2b256(s_A)==h_a) lets winner_a claim; revealing s_B lets
/// winner_b claim; if the oracle stays silent, the refund key reclaims once the UTXO has aged
/// `min_sequence` units (BIP68, node-enforced). Crucially each branch ALSO requires a specific
/// key's OpCheckSig, so a publicly-revealed secret does NOT let the wrong party take a branch.
/// No Covex key is in the redeem - the chain alone enforces who can spend, so this is pure
/// on-chain. Like CLTV/CSV elsewhere, OpCheckSequenceVerify pops its operand, so NO OpDrop.
pub fn redeem_binary_oracle_select(
    h_a: &[u8; 32],
    winner_a: &[u8; 32],
    h_b: &[u8; 32],
    winner_b: &[u8; 32],
    min_sequence: u64,
    refund: &[u8; 32],
) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    // Branch A (outer IF): reveal preimage of H_A, signed by winner_a.
    b.add_op(OpIf)
        .map_err(|e| format!("bos OpIf(outer): {e}"))?;
    b.add_op(OpBlake2b)
        .map_err(|e| format!("bos OpBlake2b(a): {e}"))?;
    b.add_data(h_a).map_err(|e| format!("bos h_a: {e}"))?;
    b.add_op(OpEqualVerify)
        .map_err(|e| format!("bos OpEqualVerify(a): {e}"))?;
    b.add_data(winner_a)
        .map_err(|e| format!("bos winner_a: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("bos OpCheckSig(a): {e}"))?;
    b.add_op(OpElse)
        .map_err(|e| format!("bos OpElse(outer): {e}"))?;
    // Branch B (inner IF): reveal preimage of H_B, signed by winner_b.
    b.add_op(OpIf)
        .map_err(|e| format!("bos OpIf(inner): {e}"))?;
    b.add_op(OpBlake2b)
        .map_err(|e| format!("bos OpBlake2b(b): {e}"))?;
    b.add_data(h_b).map_err(|e| format!("bos h_b: {e}"))?;
    b.add_op(OpEqualVerify)
        .map_err(|e| format!("bos OpEqualVerify(b): {e}"))?;
    b.add_data(winner_b)
        .map_err(|e| format!("bos winner_b: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("bos OpCheckSig(b): {e}"))?;
    b.add_op(OpElse)
        .map_err(|e| format!("bos OpElse(inner): {e}"))?;
    // Refund (inner ELSE): relative timelock to the refund key.
    b.add_lock_time(min_sequence)
        .map_err(|e| format!("bos add seq: {e}"))?;
    b.add_op(OpCheckSequenceVerify)
        .map_err(|e| format!("bos CSV: {e}"))?;
    b.add_data(refund).map_err(|e| format!("bos refund: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("bos OpCheckSig(refund): {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("bos OpEndIf(inner): {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("bos OpEndIf(outer): {e}"))?;
    Ok(b.drain())
}

/// Two inputs, one output of (in0+in1-fee). Optionally bind output[0] SPK to `recipient`.
fn emit_two_ticket_binding(
    out: &mut Vec<u8>,
    fee_sompi: u64,
    recipient: Option<&[u8; 32]>,
) -> BResult<()> {
    out.push(OP_TX_INPUT_COUNT);
    push_i64_raw(out, 2)?;
    out.push(OP_NUM_EQUAL_VERIFY);
    out.push(OP_TX_OUTPUT_COUNT);
    push_i64_raw(out, 1)?;
    out.push(OP_NUM_EQUAL_VERIFY);
    push_i64_raw(out, 0)?;
    out.push(OP_TX_INPUT_AMOUNT);
    push_i64_raw(out, 1)?;
    out.push(OP_TX_INPUT_AMOUNT);
    out.push(OP_ADD_BYTE);
    push_i64_raw(out, fee_sompi as i64)?;
    out.push(OP_SUB_BYTE);
    push_index0(out)?;
    out.push(OP_TX_OUTPUT_AMOUNT);
    out.push(OP_NUM_EQUAL_VERIFY);
    if let Some(pk) = recipient {
        push_index0(out)?;
        out.push(OP_TX_OUTPUT_SPK);
        push_p2pk_spk(out, pk)?;
        out.push(OP_EQUAL_VERIFY_BYTE);
    }
    Ok(())
}

fn push_i64_raw(out: &mut Vec<u8>, n: i64) -> BResult<()> {
    let mut b = ScriptBuilder::new();
    b.add_i64(n).map_err(|e| format!("push i64 {n}: {e}"))?;
    out.extend_from_slice(&b.drain());
    Ok(())
}

pub const OP_ADD_BYTE: u8 = 0x93;

/// Two-ticket pool redeem. IF claim
/// ELSE IF concede (lose hash which is the winning preimage + fee-sink + 2-in/1-out amount)
/// ELSE CSV refund to owner.
pub fn redeem_conditional_pool(
    owner: &[u8; 32],
    side: u8,
    h_a: &[u8; 32],
    h_b: &[u8; 32],
    fee_pk: &[u8; 32],
    fee_sompi: u64,
    min_sequence: u64,
) -> BResult<Vec<u8>> {
    if side > 1 {
        return Err("conditional_pool side must be 0 (YES) or 1 (NO)".into());
    }
    if fee_sompi >= i64::MAX as u64 {
        return Err("fee_sompi exceeds the signed-amount range".into());
    }
    let (win_h, lose_h) = if side == 0 { (h_a, h_b) } else { (h_b, h_a) };
    let mut r: Vec<u8> = Vec::new();
    r.push(OpIf);
    r.push(OpBlake2b);
    push_data_raw(&mut r, win_h)?;
    r.push(OpEqualVerify);
    emit_two_ticket_binding(&mut r, fee_sompi, Some(owner))?;
    push_data_raw(&mut r, owner)?;
    r.push(OpCheckSigVerify);
    push_data_raw(&mut r, fee_pk)?;
    r.push(OpCheckSig);
    r.push(OpElse);
    r.push(OpIf);
    r.push(OpBlake2b);
    push_data_raw(&mut r, lose_h)?;
    r.push(OpEqualVerify);
    emit_two_ticket_binding(&mut r, fee_sompi, None)?;
    push_data_raw(&mut r, fee_pk)?;
    r.push(OpCheckSig);
    r.push(OpElse);
    {
        let mut b = ScriptBuilder::new();
        b.add_lock_time(min_sequence)
            .map_err(|e| format!("conditional_pool add seq: {e}"))?;
        r.extend_from_slice(&b.drain());
    }
    r.push(OpCheckSequenceVerify);
    push_data_raw(&mut r, owner)?;
    r.push(OpCheckSig);
    r.push(OpEndIf);
    r.push(OpEndIf);
    Ok(r)
}

/// Push a data item with the canonical push opcode (`OpData1..75`, then `OpPushData1/2/4`) and
/// splice the bytes into a script that is being assembled by hand. The KIP-10 bound builders need
/// this because they interleave raw opcode bytes the vendored ScriptBuilder cannot name; the push
/// encoding itself stays identical to every other redeem builder.
pub(crate) fn push_data_raw(out: &mut Vec<u8>, data: &[u8]) -> BResult<()> {
    // Reuse the audited ScriptBuilder canonical-push for arbitrary-length data (handles OpData1..75
    // and OpPushData1/2/4), then splice its bytes in. This keeps long-data encoding identical to
    // every other redeem builder while letting the caller interleave raw opcode bytes.
    let mut b = ScriptBuilder::new();
    b.add_data(data)
        .map_err(|e| format!("push_data ({} bytes): {e}", data.len()))?;
    out.extend_from_slice(&b.drain());
    Ok(())
}

// ── KIP-10 output-binding builders (WinnerTakesAllBound / EscrowBound) ───────────────────────────
// These EMIT the KIP-10 introspection opcodes (0xb4 / 0xbe / 0xc2 / 0xc3) via raw-byte splice so
// the covenant enforces WHO IS PAID (amount + recipient spk), not just who may spend. The byte layout follows docs/KIP10_DETERMINISTIC_COVENANTS_SPEC.md section 2,
// the SilverScript escrow primitive, and the on-chain TN12 SPK golden vector (section 4 / R1).

/// Push the integer 0 as the i32 INDEX operand the amount/spk opcodes pop. For index 0 the minimal
/// script-number is the empty push (OP_0 == OpFalse == 0x00), which the opcode reads as i32 0
/// (spec section 1 item 3 / R5). We splice via the audited ScriptBuilder add_i64 so the encoding is
/// identical to every other number push.
pub(crate) fn push_index0(out: &mut Vec<u8>) -> BResult<()> {
    let mut b = ScriptBuilder::new();
    b.add_i64(0)
        .map_err(|e| format!("kip10 push index 0: {e}"))?;
    out.extend_from_slice(&b.drain());
    Ok(())
}

/// Emit the output[0]-binding asserts shared by every bound branch (spec section 2):
///   OpTxOutputCount NUM(1) OpNumEqualVerify          ; exactly one output (no skim) - REQUIRED
///   OpTxInputIndex OpTxInputAmount PUSH(fee) OpSub    ; inputs[thisIdx].amount - fee
///   NUM(0) OpTxOutputAmount OpNumEqualVerify          ; require outputs[0].amount == amount - fee
///   NUM(0) OpTxOutputSpk PUSH(P2PK_SPK(recipient))    ; outputs[0].scriptPublicKey
///   <eq_op>                                           ; OpEqual (A1, leaves bool) or OpEqualVerify
/// The leading exactly-one-output bind is the change/skim defense (spec R2) and is NEVER dropped.
/// `eq_op` is OP_EQUAL (0x87) for the trailing-result A1 form, or OP_EQUAL_VERIFY (0x88) when a
/// signature check follows (A2 / escrow branches).
fn emit_output_binding(
    out: &mut Vec<u8>,
    fee_sompi: u64,
    recipient: &[u8; 32],
    eq_op: u8,
) -> BResult<()> {
    // OpTxInputCount NUM(1) OpNumEqualVerify  (exactly one INPUT).
    //
    // WHY THIS IS FIRST, AND WHY IT WAS MISSING. Everything below binds outputs[0] against
    // `inputs[thisInputIndex].amount`, which is PER-INPUT: each input carries its own copy of this
    // script and each copy checks its own amount. With only the output-count assert, two UTXOs of
    // EQUAL VALUE sitting at the same bound P2SH address (a top-up, a second deposit, a re-fund;
    // `allow_topups` is a real config field) could be swept into ONE transaction with a single
    // output of `amount - fee`. Both copies of the script would see one output of the right size
    // and both would pass, while a whole UTXO's value silently became miner fee. In the A1 form
    // (`require_sig: false`) no signature is needed either, so anyone could build that sweep and
    // the value would go to whichever miner included it.
    //
    // Binding the input count closes it: the script now refuses to be one of several inputs at all.
    // Found by the hostile critic audit, 2026-08-10.
    out.push(OP_TX_INPUT_COUNT);
    {
        let mut b = ScriptBuilder::new();
        b.add_i64(1).map_err(|e| format!("kip10 push 1: {e}"))?;
        out.extend_from_slice(&b.drain());
    }
    out.push(OP_NUM_EQUAL_VERIFY);
    // OpTxOutputCount NUM(1) OpNumEqualVerify  (exactly one output - the skim defense).
    out.push(OP_TX_OUTPUT_COUNT);
    {
        let mut b = ScriptBuilder::new();
        b.add_i64(1).map_err(|e| format!("kip10 push 1: {e}"))?;
        out.extend_from_slice(&b.drain());
    }
    out.push(OP_NUM_EQUAL_VERIFY);
    // OpTxInputIndex OpTxInputAmount  -> inputs[thisIdx].amount.
    out.push(OP_TX_INPUT_INDEX);
    out.push(OP_TX_INPUT_AMOUNT);
    // PUSH(fee) OpSub  -> amount - fee.
    {
        let mut b = ScriptBuilder::new();
        b.add_i64(fee_sompi as i64)
            .map_err(|e| format!("kip10 push fee: {e}"))?;
        out.extend_from_slice(&b.drain());
    }
    out.push(OP_SUB_BYTE);
    // NUM(0) OpTxOutputAmount OpNumEqualVerify  -> require outputs[0].amount == amount - fee.
    push_index0(out)?;
    out.push(OP_TX_OUTPUT_AMOUNT);
    out.push(OP_NUM_EQUAL_VERIFY);
    // NUM(0) OpTxOutputSpk PUSH(P2PK_SPK(recipient)) <eq_op>  -> bind outputs[0].spk to recipient.
    push_index0(out)?;
    out.push(OP_TX_OUTPUT_SPK);
    push_p2pk_spk(out, recipient)?;
    out.push(eq_op);
    Ok(())
}

/// Walk ONE script element at `i`: a canonical data push (0x01-0x4b, or OP_PUSHDATA1/2/4) or a
/// single-byte opcode. Returns (payload if it was a data push, index of the next element). A push
/// whose declared length runs past the script returns None (malformed). This is a linear walker,
/// not an executor: it exists so structural parsers below never mistake a byte INSIDE a pushed
/// key or hash for an opcode.
pub(crate) fn script_op_at(r: &[u8], i: usize) -> Option<(Option<&[u8]>, usize)> {
    let op = *r.get(i)?;
    let (start, len): (usize, usize) = match op {
        0x01..=0x4b => (i + 1, op as usize),
        0x4c => (i + 2, *r.get(i + 1)? as usize),
        0x4d => (
            i + 3,
            u16::from_le_bytes([*r.get(i + 1)?, *r.get(i + 2)?]) as usize,
        ),
        0x4e => (
            i + 5,
            u32::from_le_bytes([
                *r.get(i + 1)?,
                *r.get(i + 2)?,
                *r.get(i + 3)?,
                *r.get(i + 4)?,
            ]) as usize,
        ),
        _ => return Some((None, i + 1)),
    };
    let end = start.checked_add(len)?;
    if end > r.len() {
        return None;
    }
    Some((Some(&r[start..end]), end))
}

/// Decode the script number one element represents, exactly as ScriptBuilder::add_i64 emits it:
/// OP_0 (0x00), OP_1NEGATE (0x4f), OP_1..OP_16 (0x51..0x60), or a minimal signed little-endian
/// data push of 1..=8 bytes (top bit of the last byte is the sign). Anything else is None.
pub(crate) fn script_number_of(op: u8, payload: Option<&[u8]>) -> Option<i64> {
    if let Some(p) = payload {
        if p.is_empty() || p.len() > 8 {
            return None;
        }
        let mut v: i64 = 0;
        for (k, &b) in p.iter().enumerate() {
            if k == p.len() - 1 {
                v |= ((b & 0x7f) as i64) << (8 * k as u32);
                if b & 0x80 != 0 {
                    v = -v;
                }
            } else {
                v |= (b as i64) << (8 * k as u32);
            }
        }
        Some(v)
    } else {
        match op {
            0x00 => Some(0),
            0x4f => Some(-1),
            0x51..=0x60 => Some((op - 0x50) as i64),
            _ => None,
        }
    }
}

/// Parse every KIP-10 output-binding block out of a bound redeem, in script order. Each block is
/// the exact choreography emit_output_binding writes: `... OpTxInputAmount PUSH(fee) OpSub ...
/// OpTxOutputSpk PUSH36(000020<recipient>ac) ...`. Returns one (baked fee, bound recipient) per
/// block: winner_bound has 1; escrow_bound has 2, branch A first. The spend path MUST build the
/// transaction from these values - the redeem commits them, so a different fee or destination
/// signs a spend consensus is guaranteed to reject (critic F4). Fails closed on any structural
/// surprise: this feeds a real spend, so a guess is worse than a refusal.
pub fn parse_bound_bindings(redeem: &[u8]) -> BResult<Vec<(u64, [u8; 32])>> {
    let mut out: Vec<(u64, [u8; 32])> = Vec::new();
    let mut pending_fee: Option<u64> = None;
    let mut i = 0usize;
    while i < redeem.len() {
        let op = redeem[i];
        let (_, next) =
            script_op_at(redeem, i).ok_or_else(|| format!("malformed push at byte {i}"))?;
        if op == OP_TX_INPUT_AMOUNT {
            // emit_output_binding: OpTxInputAmount PUSH(fee) OpSub.
            let (fee_payload, after_fee) = script_op_at(redeem, next)
                .ok_or_else(|| "truncated fee push after OpTxInputAmount".to_string())?;
            let fee = script_number_of(redeem[next], fee_payload)
                .ok_or_else(|| "unreadable baked-fee push after OpTxInputAmount".to_string())?;
            if fee < 0 {
                // The F5 wrap shape (u64 fee cast to a negative i64). Deployed = unspendable.
                return Err(format!(
                    "the baked fee decodes negative ({fee}); this covenant is unspendable as deployed"
                ));
            }
            if redeem.get(after_fee) != Some(&OP_SUB_BYTE) {
                return Err("expected OpSub after the baked-fee push".to_string());
            }
            if pending_fee.replace(fee as u64).is_some() {
                return Err("two amount binds with no recipient bind between them".to_string());
            }
            i = after_fee + 1;
            continue;
        }
        if op == OP_TX_OUTPUT_SPK {
            let (spk_payload, after_spk) = script_op_at(redeem, next)
                .ok_or_else(|| "truncated spk push after OpTxOutputSpk".to_string())?;
            let p = spk_payload
                .ok_or_else(|| "expected a data push after OpTxOutputSpk".to_string())?;
            if p.len() != 36 || p[0] != 0x00 || p[1] != 0x00 || p[2] != 0x20 || p[35] != 0xac {
                return Err("the bound spk push is not a 36-byte P2PK spk".to_string());
            }
            let fee = pending_fee
                .take()
                .ok_or_else(|| "recipient bind with no amount bind before it".to_string())?;
            let mut key = [0u8; 32];
            key.copy_from_slice(&p[3..35]);
            out.push((fee, key));
            i = after_spk;
            continue;
        }
        i = next;
    }
    if pending_fee.is_some() {
        return Err("amount bind with no recipient bind after it".to_string());
    }
    Ok(out)
}

/// Redeem script for a trustless WINNER-TAKES-ALL covenant bound by KIP-10 introspection (spec
/// section 2(a)). The pot can only ever flow to `winner`. `require_sig` true (A2, recommended)
/// requires the winner's OpCheckSig after the output binding; false (A1) is pure output binding
/// (anyone can relay the payout, but only to the winner). `fee_sompi` is the exact baked miner fee
/// (the input/output delta); a wrong fee makes the pot unspendable (safe-fail), never redirectable.
pub fn redeem_winner_takes_all_bound(
    winner: &[u8; 32],
    fee_sompi: u64,
    require_sig: bool,
) -> BResult<Vec<u8>> {
    let mut r: Vec<u8> = Vec::new();
    if require_sig {
        // A2: output binding (OpEqualVerify) then PUSH(winner) OpCheckSig (leaves the sig result).
        emit_output_binding(&mut r, fee_sompi, winner, OP_EQUAL_VERIFY_BYTE)?;
        push_data_raw(&mut r, winner)?;
        r.push(OpCheckSig);
    } else {
        // A1: output binding ending in OpEqual, whose TRUE/FALSE is the script result.
        emit_output_binding(&mut r, fee_sompi, winner, OP_EQUAL_BYTE)?;
    }
    Ok(r)
}

/// Redeem script for a trustless 2-party ESCROW bound by KIP-10 introspection + a CSV refund tail
/// (spec section 2(b)). IF = pay output[0] = (amount - fee) to party_a, signed by A; ELSE IF = pay
/// party_b, signed by B; ELSE = a relative-timelock (CSV) refund to `refund`. Each payout branch
/// binds output[0] amount + spk so neither party can redirect the pot; the refund prevents frozen
/// funds. Like every CSV builder, OpCheckSequenceVerify pops its operand (no OpDrop). sig_op_count =
/// 3 (one OpCheckSig per branch), identical to BinaryOracleSelect.
pub fn redeem_escrow_bound(
    party_a: &[u8; 32],
    party_b: &[u8; 32],
    fee_sompi: u64,
    min_sequence: u64,
    refund: &[u8; 32],
) -> BResult<Vec<u8>> {
    let mut r: Vec<u8> = Vec::new();
    // Branch A (outer IF): bind output[0] -> party_a, signed by A.
    r.push(OpIf);
    emit_output_binding(&mut r, fee_sompi, party_a, OP_EQUAL_VERIFY_BYTE)?;
    push_data_raw(&mut r, party_a)?;
    r.push(OpCheckSig);
    r.push(OpElse);
    // Branch B (inner IF): bind output[0] -> party_b, signed by B.
    r.push(OpIf);
    emit_output_binding(&mut r, fee_sompi, party_b, OP_EQUAL_VERIFY_BYTE)?;
    push_data_raw(&mut r, party_b)?;
    r.push(OpCheckSig);
    r.push(OpElse);
    // Refund (inner ELSE): relative timelock to the funder. CSV pops its operand (no OpDrop).
    {
        let mut b = ScriptBuilder::new();
        b.add_lock_time(min_sequence)
            .map_err(|e| format!("escrow_bound add seq: {e}"))?;
        r.extend_from_slice(&b.drain());
    }
    r.push(OpCheckSequenceVerify);
    push_data_raw(&mut r, refund)?;
    r.push(OpCheckSig);
    r.push(OpEndIf); // close inner IF.
    r.push(OpEndIf); // close outer IF.
    Ok(r)
}

/// Redeem script for an N-of-M multisig, built by kaspa-txscript:
/// `OP_required <pk1> .. <pkM> OP_M OpCheckMultiSig`. To spend, the satisfier must
/// push exactly `required` signatures in the same relative order as their pubkeys.
pub fn redeem_multisig(pubkeys: &[[u8; 32]], required: usize) -> BResult<Vec<u8>> {
    kaspa_txscript::multisig_redeem_script(pubkeys.iter(), required)
        .map_err(|e| format!("multisig redeem: {e:?}"))
}

/// Build the input `idx` signature_script for a multisig P2SH spend: `required`
/// OpData65 signatures (in `keypairs` order, which MUST match pubkey order in the
/// redeem) followed by a push of the redeem script.
pub fn build_p2sh_multisig_signature_script(
    signable: &SignableTransaction,
    idx: usize,
    keypairs: &[secp256k1::Keypair],
    redeem: &[u8],
) -> BResult<Vec<u8>> {
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), idx, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice())
        .map_err(|e| format!("sighash->msg: {e}"))?;
    let mut satisfier: Vec<u8> = Vec::new();
    for kp in keypairs {
        let sig: [u8; 64] = *kp.sign_schnorr(msg).as_ref();
        satisfier.extend(
            std::iter::once(65u8)
                .chain(sig)
                .chain([SIG_HASH_ALL.to_u8()]),
        );
    }
    p2sh_sigscript(redeem.to_vec(), satisfier)
        .map_err(|e| format!("p2sh multisig signature script: {e}"))
}

/// Redeem script for a TIME-DECAYING multisig (threshold relaxes after a timeout):
/// `OP_IF <req_now-of-n multisig> OP_ELSE <lock_daa> OpCheckLockTimeVerify
/// <req_after-of-n multisig> OP_ENDIF`. Before `lock_daa`, `req_now` of the N keys are
/// needed; once the chain reaches `lock_daa`, only `req_after` are (req_after < req_now).
/// Treasury recovery / inheritance: e.g. 3-of-5 normally, 2-of-5 if keyholders are lost.
/// Each branch is a real kaspa-txscript multisig, spliced into the IF/ELSE. Like CLTV
/// elsewhere, OpCheckLockTimeVerify pops its operand, so no OpDrop.
pub fn redeem_timedecay_multisig(
    pubkeys: &[[u8; 32]],
    req_now: usize,
    req_after: usize,
    lock_daa: u64,
) -> BResult<Vec<u8>> {
    let ms_now = redeem_multisig(pubkeys, req_now)?;
    let ms_after = redeem_multisig(pubkeys, req_after)?;
    // Encode the CLTV lock value exactly as redeem_timelock does (a sub-builder), then
    // splice everything into the IF/ELSE around the two multisig sub-scripts.
    let mut ltb = ScriptBuilder::new();
    ltb.add_lock_time(lock_daa)
        .map_err(|e| format!("timedecay add_lock_time: {e}"))?;
    let lt_bytes = ltb.drain();
    let mut r: Vec<u8> = Vec::new();
    r.push(OpIf);
    r.extend_from_slice(&ms_now);
    r.push(OpElse);
    r.extend_from_slice(&lt_bytes);
    r.push(OpCheckLockTimeVerify);
    r.extend_from_slice(&ms_after);
    r.push(OpEndIf);
    Ok(r)
}

/// Build the input `idx` signature_script for a time-decaying multisig spend.
/// `after_timeout`=false takes the IF branch (req_now sigs + OP_TRUE); `after_timeout`=true
/// takes the ELSE branch (req_after sigs + OP_FALSE) and the spend tx must set
/// `lock_time >= lock_daa` with a non-final input sequence. `keypairs` are the signing
/// members IN PUBKEY ORDER (req_now of them for IF, req_after for ELSE).
pub fn build_timedecay_signature_script(
    signable: &SignableTransaction,
    idx: usize,
    keypairs: &[secp256k1::Keypair],
    redeem: &[u8],
    after_timeout: bool,
) -> BResult<Vec<u8>> {
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), idx, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice())
        .map_err(|e| format!("sighash->msg: {e}"))?;
    let mut satisfier: Vec<u8> = Vec::new();
    for kp in keypairs {
        let sig: [u8; 64] = *kp.sign_schnorr(msg).as_ref();
        satisfier.extend(push65(&sig));
    }
    satisfier.push(if after_timeout { OpFalse } else { OpTrue });
    p2sh_sigscript(redeem.to_vec(), satisfier)
        .map_err(|e| format!("timedecay signature script: {e}"))
}

/// Redeem script for a THREE-RUNG time-decay multisig ladder (the two-rung form above,
/// extended one level): `req_now`-of-N anytime; `req_mid`-of-N once the chain reaches
/// `lock_mid_daa`; `req_late`-of-N once it reaches `lock_late_daa`.
///   `OP_IF <req_now-of-N multisig>
///    OP_ELSE OP_IF <lock_mid_daa> OpCheckLockTimeVerify <req_mid-of-N multisig>
///            OP_ELSE <lock_late_daa> OpCheckLockTimeVerify <req_late-of-N multisig>
///            OP_ENDIF OP_ENDIF`
/// Satisfier selector convention (matches the binary-select nesting): the OUTER selector
/// is pushed LAST. Rung 0 = `sigs.. OP_TRUE`; rung 1 = `sigs.. OP_TRUE OP_FALSE`;
/// rung 2 = `sigs.. OP_FALSE OP_FALSE`. The deepest rung is the standard-opcode escape
/// hatch: one surviving key after `lock_late_daa` can always sweep.
// Family A builder: reached from the covenant kit tests only until wallet exposure
// (expansion phase 5), so it reads as dead code in the non-test build - by design.
#[allow(dead_code)]
pub fn redeem_timedecay_ladder(
    pubkeys: &[[u8; 32]],
    req_now: usize,
    req_mid: usize,
    lock_mid_daa: u64,
    req_late: usize,
    lock_late_daa: u64,
) -> BResult<Vec<u8>> {
    if !(req_late >= 1 && req_late < req_mid && req_mid < req_now) {
        return Err(format!(
            "ladder thresholds must strictly decay: now {req_now} > mid {req_mid} > late {req_late} >= 1"
        ));
    }
    if lock_late_daa <= lock_mid_daa {
        return Err(format!(
            "ladder locks must strictly rise: late {lock_late_daa} <= mid {lock_mid_daa}"
        ));
    }
    let ms_now = redeem_multisig(pubkeys, req_now)?;
    let ms_mid = redeem_multisig(pubkeys, req_mid)?;
    let ms_late = redeem_multisig(pubkeys, req_late)?;
    let mut mid_lock = ScriptBuilder::new();
    mid_lock
        .add_lock_time(lock_mid_daa)
        .map_err(|e| format!("ladder mid add_lock_time: {e}"))?;
    let mut late_lock = ScriptBuilder::new();
    late_lock
        .add_lock_time(lock_late_daa)
        .map_err(|e| format!("ladder late add_lock_time: {e}"))?;
    let mut r: Vec<u8> = Vec::new();
    r.push(OpIf);
    r.extend_from_slice(&ms_now);
    r.push(OpElse);
    r.push(OpIf);
    r.extend_from_slice(&mid_lock.drain());
    r.push(OpCheckLockTimeVerify);
    r.extend_from_slice(&ms_mid);
    r.push(OpElse);
    r.extend_from_slice(&late_lock.drain());
    r.push(OpCheckLockTimeVerify);
    r.extend_from_slice(&ms_late);
    r.push(OpEndIf);
    r.push(OpEndIf);
    Ok(r)
}

/// Redeem script for an INHERITANCE LADDER: the owner key spends anytime; once the chain
/// reaches `heirs_daa`, `heirs_required` of the heir keys can; once it reaches
/// `executor_daa`, the executor key alone can (the escape hatch, so lost heir keys can
/// never strand the estate).
///   `OP_IF <owner> OpCheckSig
///    OP_ELSE OP_IF <heirs_daa> OpCheckLockTimeVerify <heirs_required-of-N multisig>
///            OP_ELSE <executor_daa> OpCheckLockTimeVerify <executor> OpCheckSig
///            OP_ENDIF OP_ENDIF`
/// Same selector convention as the timedecay ladder: outer selector pushed last.
// Family A builder: reached from the covenant kit tests only until wallet exposure
// (expansion phase 5), so it reads as dead code in the non-test build - by design.
#[allow(dead_code)]
pub fn redeem_inheritance_ladder(
    owner: &[u8; 32],
    heirs: &[[u8; 32]],
    heirs_required: usize,
    heirs_daa: u64,
    executor: &[u8; 32],
    executor_daa: u64,
) -> BResult<Vec<u8>> {
    if executor_daa <= heirs_daa {
        return Err(format!(
            "executor fallback {executor_daa} must open after the heirs' {heirs_daa}"
        ));
    }
    let ms_heirs = redeem_multisig(heirs, heirs_required)?;
    let mut heirs_lock = ScriptBuilder::new();
    heirs_lock
        .add_lock_time(heirs_daa)
        .map_err(|e| format!("inheritance heirs add_lock_time: {e}"))?;
    let mut exec_lock = ScriptBuilder::new();
    exec_lock
        .add_lock_time(executor_daa)
        .map_err(|e| format!("inheritance executor add_lock_time: {e}"))?;
    let mut owner_push = ScriptBuilder::new();
    owner_push
        .add_data(owner)
        .map_err(|e| format!("inheritance owner: {e}"))?;
    let mut exec_push = ScriptBuilder::new();
    exec_push
        .add_data(executor)
        .map_err(|e| format!("inheritance executor key: {e}"))?;
    let mut r: Vec<u8> = Vec::new();
    r.push(OpIf);
    r.extend_from_slice(&owner_push.drain());
    r.push(OpCheckSig);
    r.push(OpElse);
    r.push(OpIf);
    r.extend_from_slice(&heirs_lock.drain());
    r.push(OpCheckLockTimeVerify);
    r.extend_from_slice(&ms_heirs);
    r.push(OpElse);
    r.extend_from_slice(&exec_lock.drain());
    r.push(OpCheckLockTimeVerify);
    r.extend_from_slice(&exec_push.drain());
    r.push(OpCheckSig);
    r.push(OpEndIf);
    r.push(OpEndIf);
    Ok(r)
}

/// Redeem script for a COSIGNER ESCAPE HATCH: user+cosigner 2-of-2 anytime, OR the user
/// alone once the UTXO has aged `min_sequence` units (BIP68 relative lock, the channel
/// shape with CSV instead of CLTV - a cosigner service that vanishes can never freeze
/// the user's funds):
///   `OP_IF <user> OpCheckSigVerify <cosigner> OpCheckSig
///    OP_ELSE <min_sequence> OpCheckSequenceVerify <user> OpCheckSig OP_ENDIF`.
/// Cooperative satisfier: `<sig_cosigner> <sig_user> OP_TRUE`; solo satisfier:
/// `<sig_user> OP_FALSE` with the input sequence set to `min_sequence`.
// Family A builder: reached from the covenant kit tests only until wallet exposure
// (expansion phase 5), so it reads as dead code in the non-test build - by design.
#[allow(dead_code)]
pub fn redeem_cosigner_escape(
    user: &[u8; 32],
    cosigner: &[u8; 32],
    min_sequence: u64,
) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_op(OpIf).map_err(|e| format!("cosigner OpIf: {e}"))?;
    b.add_data(user)
        .map_err(|e| format!("cosigner user: {e}"))?;
    b.add_op(OpCheckSigVerify)
        .map_err(|e| format!("cosigner user CheckSigVerify: {e}"))?;
    b.add_data(cosigner)
        .map_err(|e| format!("cosigner cosigner: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("cosigner CheckSig: {e}"))?;
    b.add_op(OpElse)
        .map_err(|e| format!("cosigner OpElse: {e}"))?;
    b.add_lock_time(min_sequence)
        .map_err(|e| format!("cosigner add seq: {e}"))?;
    b.add_op(OpCheckSequenceVerify)
        .map_err(|e| format!("cosigner CSV: {e}"))?;
    b.add_data(user)
        .map_err(|e| format!("cosigner solo user: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("cosigner solo CheckSig: {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("cosigner OpEndIf: {e}"))?;
    Ok(b.drain())
}

/// Redeem script for ONE VESTING TRANCHE: the beneficiary can spend once the chain
/// reaches `unlock_daa`; the clawback key can spend anytime before (and, honestly, after,
/// until the beneficiary claims - script logic cannot express "only before"). This is
/// byte-for-byte the switch shape (`redeem_deadman`) deployed in the vesting pattern;
/// a schedule is k of these UTXOs with rising unlock heights.
// Family A builder: reached from the covenant kit tests only until wallet exposure
// (expansion phase 5), so it reads as dead code in the non-test build - by design.
#[allow(dead_code)]
pub fn redeem_vesting_tranche(
    clawback: &[u8; 32],
    beneficiary: &[u8; 32],
    unlock_daa: u64,
) -> BResult<Vec<u8>> {
    redeem_deadman(clawback, beneficiary, unlock_daa)
}

/// Redeem script for a CANCELABLE PAYMENT: the sender can revoke until the receiver
/// claims after `claim_daa` (the switch shape with the sender in the anytime branch).
/// The race is documented, not hidden: after `claim_daa` BOTH branches are live until
/// one of them spends.
// Family A builder: reached from the covenant kit tests only until wallet exposure
// (expansion phase 5), so it reads as dead code in the non-test build - by design.
#[allow(dead_code)]
pub fn redeem_cancelable_payment(
    sender: &[u8; 32],
    receiver: &[u8; 32],
    claim_daa: u64,
) -> BResult<Vec<u8>> {
    redeem_deadman(sender, receiver, claim_daa)
}

/// Build the input `idx` signature_script for a ladder spend (timedecay or inheritance).
/// `rung` 0 = the anytime branch, 1 = the mid branch (spend tx lock_time >= its CLTV),
/// 2 = the deepest branch. `keypairs` are the signers IN PUBKEY ORDER for that rung's
/// multisig.
// Family A builder: reached from the covenant kit tests only until wallet exposure
// (expansion phase 5), so it reads as dead code in the non-test build - by design.
#[allow(dead_code)]
pub fn build_ladder_signature_script(
    signable: &SignableTransaction,
    idx: usize,
    keypairs: &[secp256k1::Keypair],
    redeem: &[u8],
    rung: u8,
) -> BResult<Vec<u8>> {
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), idx, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice())
        .map_err(|e| format!("sighash->msg: {e}"))?;
    let mut satisfier: Vec<u8> = Vec::new();
    for kp in keypairs {
        let sig: [u8; 64] = *kp.sign_schnorr(msg).as_ref();
        satisfier.extend(push65(&sig));
    }
    match rung {
        0 => satisfier.push(OpTrue),
        1 => {
            satisfier.push(OpTrue);
            satisfier.push(OpFalse);
        }
        2 => {
            satisfier.push(OpFalse);
            satisfier.push(OpFalse);
        }
        other => return Err(format!("ladder rung must be 0, 1 or 2, got {other}")),
    }
    p2sh_sigscript(redeem.to_vec(), satisfier).map_err(|e| format!("ladder signature script: {e}"))
}

/// Build the input `idx` signature_script for a cosigner-escape spend.
/// `cooperative`=true: user + cosigner co-sign (satisfier `<sig_cosigner> <sig_user>
/// OP_TRUE`). `cooperative`=false: the user alone (satisfier `<sig_user> OP_FALSE`); the
/// spend input's sequence must encode a relative lock >= the redeem's `min_sequence`.
// Family A builder: reached from the covenant kit tests only until wallet exposure
// (expansion phase 5), so it reads as dead code in the non-test build - by design.
#[allow(dead_code)]
pub fn build_cosigner_escape_signature_script(
    signable: &SignableTransaction,
    idx: usize,
    user: &secp256k1::Keypair,
    cosigner: Option<&secp256k1::Keypair>,
    redeem: &[u8],
    cooperative: bool,
) -> BResult<Vec<u8>> {
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), idx, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice())
        .map_err(|e| format!("sighash->msg: {e}"))?;
    let user_sig: [u8; 64] = *user.sign_schnorr(msg).as_ref();
    let mut satisfier: Vec<u8> = Vec::new();
    if cooperative {
        let co = cosigner.ok_or("cooperative spend needs the cosigner keypair")?;
        let co_sig: [u8; 64] = *co.sign_schnorr(msg).as_ref();
        satisfier.extend(push65(&co_sig));
        satisfier.extend(push65(&user_sig));
        satisfier.push(OpTrue);
    } else {
        satisfier.extend(push65(&user_sig));
        satisfier.push(OpFalse);
    }
    p2sh_sigscript(redeem.to_vec(), satisfier)
        .map_err(|e| format!("cosigner signature script: {e}"))
}

/// Redeem script for an N-ARY ORACLE SELECTOR (family B of the expansion roster): the
/// k-branch generalization of the binary select. Each branch is gated on a distinct
/// commit-reveal preimage AND that branch's winner key, and a relative-timelock tail
/// refunds a silent oracle. k is 2..=4 (script size stays small and the selector
/// convention stays readable). Branch i's satisfier pushes `<sig_i> <preimage_i>` then
/// the selectors: branch 1 = OP_TRUE; branch i>1 = OP_TRUE then i-1 OP_FALSEs (outer
/// selector pushed last); the refund tail = k OP_FALSEs with the input sequence set to
/// `min_sequence`. Like the binary form, a publicly revealed secret alone never lets
/// the wrong key claim: every branch also demands its winner's signature.
// Family B builder: reached from the covenant kit tests only until wallet exposure
// (expansion phase 5), so it reads as dead code in the non-test build - by design.
#[allow(dead_code)]
pub fn redeem_nary_oracle_selector(
    hashlocks: &[[u8; 32]],
    winners: &[[u8; 32]],
    min_sequence: u64,
    refund: &[u8; 32],
) -> BResult<Vec<u8>> {
    if hashlocks.len() != winners.len() {
        return Err(format!(
            "selector needs one winner per hashlock: {} vs {}",
            hashlocks.len(),
            winners.len()
        ));
    }
    if !(2..=4).contains(&hashlocks.len()) {
        return Err(format!(
            "selector supports 2..=4 branches, got {}",
            hashlocks.len()
        ));
    }
    let mut r: Vec<u8> = Vec::new();
    for (h, w) in hashlocks.iter().zip(winners.iter()) {
        let mut b = ScriptBuilder::new();
        b.add_op(OpIf).map_err(|e| format!("selector OpIf: {e}"))?;
        b.add_op(OpBlake2b)
            .map_err(|e| format!("selector OpBlake2b: {e}"))?;
        b.add_data(h).map_err(|e| format!("selector hash: {e}"))?;
        b.add_op(OpEqualVerify)
            .map_err(|e| format!("selector OpEqualVerify: {e}"))?;
        b.add_data(w).map_err(|e| format!("selector winner: {e}"))?;
        b.add_op(OpCheckSig)
            .map_err(|e| format!("selector OpCheckSig: {e}"))?;
        b.add_op(OpElse)
            .map_err(|e| format!("selector OpElse: {e}"))?;
        r.extend_from_slice(&b.drain());
    }
    let mut tail = ScriptBuilder::new();
    tail.add_lock_time(min_sequence)
        .map_err(|e| format!("selector add seq: {e}"))?;
    tail.add_op(OpCheckSequenceVerify)
        .map_err(|e| format!("selector CSV: {e}"))?;
    tail.add_data(refund)
        .map_err(|e| format!("selector refund: {e}"))?;
    tail.add_op(OpCheckSig)
        .map_err(|e| format!("selector refund OpCheckSig: {e}"))?;
    r.extend_from_slice(&tail.drain());
    r.extend(std::iter::repeat_n(OpEndIf, hashlocks.len()));
    Ok(r)
}

/// Redeem script for an EQUIVOCATION-SLASHING BOND: the bond is spendable by ANYONE who
/// presents preimages of BOTH outcome hashlocks - which can only exist if the committed
/// oracle equivocated (revealed both secrets). The slash branch carries NO signature by
/// design: any observer can execute the slash, and (stated honestly, same as the open
/// puzzle) the claim is mempool-snipeable - the covenant guarantees an equivocating
/// oracle LOSES the bond, not who ends up holding it. The OP_ELSE branch is the
/// poster's standard-opcode escape hatch: reclaim after the UTXO ages `min_sequence`
/// units. Slash satisfier: `<preimage_b> <preimage_a> OP_TRUE`; reclaim:
/// `<sig> OP_FALSE`.
#[allow(dead_code)]
pub fn redeem_equivocation_slash(
    h_a: &[u8; 32],
    h_b: &[u8; 32],
    min_sequence: u64,
    poster: &[u8; 32],
) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_op(OpIf).map_err(|e| format!("slash OpIf: {e}"))?;
    b.add_op(OpBlake2b)
        .map_err(|e| format!("slash OpBlake2b a: {e}"))?;
    b.add_data(h_a).map_err(|e| format!("slash h_a: {e}"))?;
    b.add_op(OpEqualVerify)
        .map_err(|e| format!("slash OpEqualVerify: {e}"))?;
    b.add_op(OpBlake2b)
        .map_err(|e| format!("slash OpBlake2b b: {e}"))?;
    b.add_data(h_b).map_err(|e| format!("slash h_b: {e}"))?;
    b.add_op(OpEqual)
        .map_err(|e| format!("slash OpEqual: {e}"))?;
    b.add_op(OpElse).map_err(|e| format!("slash OpElse: {e}"))?;
    b.add_lock_time(min_sequence)
        .map_err(|e| format!("slash add seq: {e}"))?;
    b.add_op(OpCheckSequenceVerify)
        .map_err(|e| format!("slash CSV: {e}"))?;
    b.add_data(poster)
        .map_err(|e| format!("slash poster: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("slash poster OpCheckSig: {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("slash OpEndIf: {e}"))?;
    Ok(b.drain())
}

/// Redeem script for a ROUTED HTLC HOP: the HTLC shape with OpSHA256 (so the SAME
/// preimage can gate hops on chains whose scripting hashes with SHA256) and a
/// RELATIVE-timelock refund whose delta the deployer DECREASES hop by hop toward the
/// receiver, which is what makes multi-hop routing safe: an upstream hop always has
/// longer to refund than its downstream neighbor has to claim.
///   `OP_IF OpSHA256 <h32> OpEqualVerify <receiver> OpCheckSig
///    OP_ELSE <min_sequence> OpCheckSequenceVerify <sender> OpCheckSig OP_ENDIF`.
#[allow(dead_code)]
pub fn redeem_routed_htlc(
    sha256_hash: &[u8; 32],
    receiver: &[u8; 32],
    min_sequence: u64,
    sender: &[u8; 32],
) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_op(OpIf).map_err(|e| format!("routed OpIf: {e}"))?;
    b.add_op(OpSHA256)
        .map_err(|e| format!("routed OpSHA256: {e}"))?;
    b.add_data(sha256_hash)
        .map_err(|e| format!("routed hash: {e}"))?;
    b.add_op(OpEqualVerify)
        .map_err(|e| format!("routed OpEqualVerify: {e}"))?;
    b.add_data(receiver)
        .map_err(|e| format!("routed receiver: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("routed claim OpCheckSig: {e}"))?;
    b.add_op(OpElse)
        .map_err(|e| format!("routed OpElse: {e}"))?;
    b.add_lock_time(min_sequence)
        .map_err(|e| format!("routed add seq: {e}"))?;
    b.add_op(OpCheckSequenceVerify)
        .map_err(|e| format!("routed CSV: {e}"))?;
    b.add_data(sender)
        .map_err(|e| format!("routed sender: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("routed refund OpCheckSig: {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("routed OpEndIf: {e}"))?;
    Ok(b.drain())
}

/// Redeem script for an OPEN PUZZLE BOUNTY: pays whoever reveals the preimage. HONEST
/// CAVEAT, stated wherever this kind is described: the claim branch carries no key, so
/// a mempool observer can copy a revealed preimage into their own spend - the bounty is
/// MEMPOOL-SNIPEABLE BY DESIGN, and introspection cannot prevent that (the sniper picks
/// their own outputs). The OP_ELSE branch is the poster's escape hatch after the UTXO
/// ages `min_sequence` units. Claim satisfier: `<preimage> OP_TRUE`; reclaim:
/// `<sig> OP_FALSE`.
#[allow(dead_code)]
pub fn redeem_open_puzzle_bounty(
    h32: &[u8; 32],
    min_sequence: u64,
    poster: &[u8; 32],
) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_op(OpIf).map_err(|e| format!("bounty OpIf: {e}"))?;
    b.add_op(OpBlake2b)
        .map_err(|e| format!("bounty OpBlake2b: {e}"))?;
    b.add_data(h32).map_err(|e| format!("bounty hash: {e}"))?;
    b.add_op(OpEqual)
        .map_err(|e| format!("bounty OpEqual: {e}"))?;
    b.add_op(OpElse)
        .map_err(|e| format!("bounty OpElse: {e}"))?;
    b.add_lock_time(min_sequence)
        .map_err(|e| format!("bounty add seq: {e}"))?;
    b.add_op(OpCheckSequenceVerify)
        .map_err(|e| format!("bounty CSV: {e}"))?;
    b.add_data(poster)
        .map_err(|e| format!("bounty poster: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("bounty poster OpCheckSig: {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("bounty OpEndIf: {e}"))?;
    Ok(b.drain())
}

/// Redeem script for TWO-OF-THREE ORACLE CONSENSUS: the claim needs any 2 of 3
/// independent outcome preimages plus the winner's signature. Each hash check is
/// OpBlake2b-OpEqual producing a bool; the bools are summed with OpAdd and the sum is
/// gated with `2 OpGreaterThanOrEqual OpVerify` - no byte concatenation opcode needed
/// anywhere. A missing preimage slot is filled with any wrong 32-byte value (its check
/// simply contributes 0). Claim satisfier pushes `<sig> <p3> <p2> <p1> OP_TRUE`; the
/// refund tail (a silent-committee escape hatch) is `<sig> OP_FALSE` once the UTXO has
/// aged `min_sequence` units.
#[allow(dead_code)]
pub fn redeem_oracle_consensus_2of3(
    h1: &[u8; 32],
    h2: &[u8; 32],
    h3: &[u8; 32],
    winner: &[u8; 32],
    min_sequence: u64,
    refund: &[u8; 32],
) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_op(OpIf).map_err(|e| format!("consensus OpIf: {e}"))?;
    b.add_op(OpBlake2b)
        .map_err(|e| format!("consensus OpBlake2b 1: {e}"))?;
    b.add_data(h1).map_err(|e| format!("consensus h1: {e}"))?;
    b.add_op(OpEqual)
        .map_err(|e| format!("consensus OpEqual 1: {e}"))?;
    b.add_op(OpSwap)
        .map_err(|e| format!("consensus OpSwap 1: {e}"))?;
    b.add_op(OpBlake2b)
        .map_err(|e| format!("consensus OpBlake2b 2: {e}"))?;
    b.add_data(h2).map_err(|e| format!("consensus h2: {e}"))?;
    b.add_op(OpEqual)
        .map_err(|e| format!("consensus OpEqual 2: {e}"))?;
    b.add_op(OpAdd)
        .map_err(|e| format!("consensus OpAdd 12: {e}"))?;
    b.add_op(OpSwap)
        .map_err(|e| format!("consensus OpSwap 2: {e}"))?;
    b.add_op(OpBlake2b)
        .map_err(|e| format!("consensus OpBlake2b 3: {e}"))?;
    b.add_data(h3).map_err(|e| format!("consensus h3: {e}"))?;
    b.add_op(OpEqual)
        .map_err(|e| format!("consensus OpEqual 3: {e}"))?;
    b.add_op(OpAdd)
        .map_err(|e| format!("consensus OpAdd 3: {e}"))?;
    b.add_op(Op2).map_err(|e| format!("consensus Op2: {e}"))?;
    b.add_op(OpGreaterThanOrEqual)
        .map_err(|e| format!("consensus OpGreaterThanOrEqual: {e}"))?;
    b.add_op(OpVerify)
        .map_err(|e| format!("consensus OpVerify: {e}"))?;
    b.add_data(winner)
        .map_err(|e| format!("consensus winner: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("consensus winner OpCheckSig: {e}"))?;
    b.add_op(OpElse)
        .map_err(|e| format!("consensus OpElse: {e}"))?;
    b.add_lock_time(min_sequence)
        .map_err(|e| format!("consensus add seq: {e}"))?;
    b.add_op(OpCheckSequenceVerify)
        .map_err(|e| format!("consensus CSV: {e}"))?;
    b.add_data(refund)
        .map_err(|e| format!("consensus refund: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("consensus refund OpCheckSig: {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("consensus OpEndIf: {e}"))?;
    Ok(b.drain())
}

/// Redeem script for an HTLC (atomic swap):
/// `OP_IF  OpBlake2b <hash> OpEqualVerify <receiver> OpCheckSig
///  OP_ELSE <lock_daa> OpCheckLockTimeVerify <sender> OpCheckSig  OP_ENDIF`.
/// The IF branch is the receiver's claim (reveal preimage + sign); the ELSE branch
/// is the sender's refund after the timelock elapses.
pub fn redeem_htlc(
    hash32: &[u8; 32],
    receiver_pubkey: &[u8; 32],
    lock_daa: u64,
    sender_pubkey: &[u8; 32],
) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_op(OpIf).map_err(|e| format!("htlc OpIf: {e}"))?;
    b.add_op(OpBlake2b)
        .map_err(|e| format!("htlc OpBlake2b: {e}"))?;
    b.add_data(hash32).map_err(|e| format!("htlc hash: {e}"))?;
    b.add_op(OpEqualVerify)
        .map_err(|e| format!("htlc OpEqualVerify: {e}"))?;
    b.add_data(receiver_pubkey)
        .map_err(|e| format!("htlc receiver: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("htlc claim OpCheckSig: {e}"))?;
    b.add_op(OpElse).map_err(|e| format!("htlc OpElse: {e}"))?;
    b.add_lock_time(lock_daa)
        .map_err(|e| format!("htlc add_lock_time: {e}"))?;
    b.add_op(OpCheckLockTimeVerify)
        .map_err(|e| format!("htlc CLTV: {e}"))?;
    b.add_data(sender_pubkey)
        .map_err(|e| format!("htlc sender: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("htlc refund OpCheckSig: {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("htlc OpEndIf: {e}"))?;
    Ok(b.drain())
}

/// Redeem script for an oracle-enforced 2-player escrow / game pot:
/// `<oracle> OpCheckSigVerify  OP_IF <player_a> OpCheckSig OP_ELSE <player_b> OpCheckSig OP_ENDIF`.
/// The chain requires BOTH the disclosed oracle's signature (always) AND the winning
/// player's signature on their own branch. The oracle co-signs only the actual winner's
/// claim, so neither a loser nor a third party can take the pot. This is the on-chain
/// enforcement for 2-party games / markets where the winner is unknown at deploy time.
pub fn redeem_oracle_escrow(
    oracle: &[u8; 32],
    player_a: &[u8; 32],
    player_b: &[u8; 32],
) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_data(oracle)
        .map_err(|e| format!("escrow oracle: {e}"))?;
    b.add_op(OpCheckSigVerify)
        .map_err(|e| format!("escrow OpCheckSigVerify: {e}"))?;
    b.add_op(OpIf).map_err(|e| format!("escrow OpIf: {e}"))?;
    b.add_data(player_a)
        .map_err(|e| format!("escrow player_a: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("escrow a OpCheckSig: {e}"))?;
    b.add_op(OpElse)
        .map_err(|e| format!("escrow OpElse: {e}"))?;
    b.add_data(player_b)
        .map_err(|e| format!("escrow player_b: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("escrow b OpCheckSig: {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("escrow OpEndIf: {e}"))?;
    Ok(b.drain())
}

/// Redeem script for a REFUNDABLE oracle-enforced 2-player escrow / game pot. This is the
/// frozen-funds-safe form of redeem_oracle_escrow: the existing oracle-cosigned 2-of-2 logic
/// is wrapped verbatim in an outer OP_IF, and an OP_ELSE relative-timelock (CSV) branch lets
/// the funder reclaim if the oracle ever goes silent (offline, lost key, refuses):
///   `OP_IF <oracle> OpCheckSigVerify OP_IF <player_a> OpCheckSig OP_ELSE <player_b> OpCheckSig OP_ENDIF
///    OP_ELSE <min_sequence> OpCheckSequenceVerify <refund> OpCheckSig OP_ENDIF`.
/// The outer IF (true) branch is byte-for-byte the existing oracle escrow: the chain requires
/// the disclosed oracle's signature AND the winning player's signature on their own sub-branch.
/// The outer ELSE branch returns the pot to the refund key once the UTXO has aged
/// `min_sequence` units (BIP68, node-enforced). Like CLTV/CSV elsewhere in this file,
/// OpCheckSequenceVerify pops its operand, so there is NO OpDrop. The refund branch is signed
/// entirely by the funder in their own wallet - no Covex/oracle key is in the refund path.
pub fn redeem_oracle_escrow_refundable(
    oracle: &[u8; 32],
    player_a: &[u8; 32],
    player_b: &[u8; 32],
    min_sequence: u64,
    refund: &[u8; 32],
) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    // Outer IF (true) = the existing oracle-cosigned 2-of-2, identical to redeem_oracle_escrow.
    b.add_op(OpIf)
        .map_err(|e| format!("escrow_refundable OpIf(outer): {e}"))?;
    b.add_data(oracle)
        .map_err(|e| format!("escrow_refundable oracle: {e}"))?;
    b.add_op(OpCheckSigVerify)
        .map_err(|e| format!("escrow_refundable OpCheckSigVerify: {e}"))?;
    b.add_op(OpIf)
        .map_err(|e| format!("escrow_refundable OpIf(inner): {e}"))?;
    b.add_data(player_a)
        .map_err(|e| format!("escrow_refundable player_a: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("escrow_refundable a OpCheckSig: {e}"))?;
    b.add_op(OpElse)
        .map_err(|e| format!("escrow_refundable OpElse(inner): {e}"))?;
    b.add_data(player_b)
        .map_err(|e| format!("escrow_refundable player_b: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("escrow_refundable b OpCheckSig: {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("escrow_refundable OpEndIf(inner): {e}"))?;
    // Outer ELSE = relative-timelock refund to the funder.
    b.add_op(OpElse)
        .map_err(|e| format!("escrow_refundable OpElse(outer): {e}"))?;
    b.add_lock_time(min_sequence)
        .map_err(|e| format!("escrow_refundable add seq: {e}"))?;
    b.add_op(OpCheckSequenceVerify)
        .map_err(|e| format!("escrow_refundable CSV: {e}"))?;
    b.add_data(refund)
        .map_err(|e| format!("escrow_refundable refund: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("escrow_refundable refund OpCheckSig: {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("escrow_refundable OpEndIf(outer): {e}"))?;
    Ok(b.drain())
}

/// Redeem script for a REFUNDABLE oracle-enforced payout - the frozen-funds-safe form of
/// the `oracle_enforced` 2-of-2 (oracle + winner). The existing oracle-cosigned 2-of-2 multisig
/// is wrapped verbatim in an outer OP_IF, and an OP_ELSE relative-timelock (CSV) branch lets the
/// funder reclaim if the oracle goes silent:
///   `OP_IF <2-of-2 multisig [oracle, winner]> OP_ELSE <min_sequence> OpCheckSequenceVerify
///    <refund> OpCheckSig OP_ENDIF`.
/// The outer IF (true) branch is byte-for-byte the existing oracle_enforced redeem (a real
/// kaspa-txscript 2-of-2, spliced in as bytes exactly like redeem_timedecay_multisig does), so
/// already-deployed oracle_enforced covenants are untouched. The outer ELSE returns the funds to
/// the refund key once the UTXO has aged `min_sequence` units (BIP68). OpCheckSequenceVerify pops
/// its operand, so NO OpDrop. The refund path is signed entirely by the funder in their own wallet.
pub fn redeem_oracle_enforced_refundable(
    oracle: &[u8; 32],
    winner: &[u8; 32],
    min_sequence: u64,
    refund: &[u8; 32],
) -> BResult<Vec<u8>> {
    // The IF branch is the EXACT bytes of the existing oracle_enforced 2-of-2 multisig.
    let ms = redeem_multisig(&[*oracle, *winner], 2)?;
    // Encode the CSV operand exactly as the other CSV builders do (a sub-builder), then splice
    // everything into the IF/ELSE around the multisig sub-script.
    let mut sb = ScriptBuilder::new();
    sb.add_lock_time(min_sequence)
        .map_err(|e| format!("enforced_refundable add seq: {e}"))?;
    let seq_bytes = sb.drain();
    let mut r: Vec<u8> = Vec::new();
    r.push(OpIf);
    r.extend_from_slice(&ms);
    r.push(OpElse);
    r.extend_from_slice(&seq_bytes);
    r.push(OpCheckSequenceVerify);
    // refund key push (0x20 <32 bytes>) + OpCheckSig.
    let mut rb = ScriptBuilder::new();
    rb.add_data(refund)
        .map_err(|e| format!("enforced_refundable refund: {e}"))?;
    r.extend_from_slice(&rb.drain());
    r.push(OpCheckSig);
    r.push(OpEndIf);
    Ok(r)
}

/// Build the input `idx` signature_script that spends an HTLC.
/// `claim`=true takes the receiver's preimage branch (satisfier: sig, preimage,
/// OP_TRUE); `claim`=false takes the sender's refund branch (satisfier: sig,
/// OP_FALSE) - the spend tx must then set lock_time >= lock_daa and a non-final
/// sequence. The `keypair` must be the receiver (claim) or sender (refund) key.
pub fn build_htlc_signature_script(
    signable: &SignableTransaction,
    idx: usize,
    keypair: &secp256k1::Keypair,
    redeem: &[u8],
    claim: bool,
    preimage: Option<&[u8]>,
) -> BResult<Vec<u8>> {
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), idx, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice())
        .map_err(|e| format!("sighash->msg: {e}"))?;
    let sig: [u8; 64] = *keypair.sign_schnorr(msg).as_ref();
    let mut satisfier: Vec<u8> = std::iter::once(65u8)
        .chain(sig)
        .chain([SIG_HASH_ALL.to_u8()])
        .collect();
    if claim {
        let p = preimage.ok_or_else(|| "HTLC claim requires a preimage".to_string())?;
        let mut b = ScriptBuilder::new();
        b.add_data(p)
            .map_err(|e| format!("htlc preimage push: {e}"))?;
        satisfier.extend_from_slice(&b.drain());
        satisfier.push(OpTrue); // select the IF (claim) branch
    } else {
        satisfier.push(OpFalse); // select the ELSE (refund) branch
    }
    p2sh_sigscript(redeem.to_vec(), satisfier).map_err(|e| format!("htlc signature script: {e}"))
}

/// Which branch of a `BinaryOracleSelect` covenant a spend takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BinarySelectBranch {
    /// Outcome A won: reveal the preimage of H_A and sign with winner_a's key.
    RevealA,
    /// Outcome B won: reveal the preimage of H_B and sign with winner_b's key.
    RevealB,
    /// Neither secret revealed: after the relative-timelock the refund key reclaims.
    Refund,
}

/// Build the input `idx` signature_script that spends a `BinaryOracleSelect` covenant.
/// The witness selectors mirror the nested IF/ELSE - the OUTER condition is consumed first
/// so it sits on TOP of the stack (pushed last). Stack order bottom->top:
///   RevealA: <sig_a> <preimage_a> OP_TRUE                  (outer IF taken; inner never runs)
///   RevealB: <sig_b> <preimage_b> OP_TRUE OP_FALSE         (inner TRUE, outer FALSE on top)
///   Refund:  <sig_refund> OP_FALSE OP_FALSE                (spend input.sequence must be >= min_sequence)
/// `keypair` is winner_a (RevealA), winner_b (RevealB), or the refund key (Refund); the
/// preimage is required for the two reveal branches and ignored for the refund.
pub fn build_binary_oracle_select_signature_script(
    signable: &SignableTransaction,
    idx: usize,
    keypair: &secp256k1::Keypair,
    redeem: &[u8],
    branch: BinarySelectBranch,
    preimage: Option<&[u8]>,
) -> BResult<Vec<u8>> {
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), idx, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice())
        .map_err(|e| format!("sighash->msg: {e}"))?;
    let sig: [u8; 64] = *keypair.sign_schnorr(msg).as_ref();
    let mut satisfier: Vec<u8> = std::iter::once(65u8)
        .chain(sig)
        .chain([SIG_HASH_ALL.to_u8()])
        .collect();
    let push_preimage = |s: &mut Vec<u8>, label: &str| -> BResult<()> {
        let p = preimage.ok_or_else(|| format!("{label} requires a preimage"))?;
        let mut b = ScriptBuilder::new();
        b.add_data(p)
            .map_err(|e| format!("bos preimage push: {e}"))?;
        s.extend_from_slice(&b.drain());
        Ok(())
    };
    match branch {
        BinarySelectBranch::RevealA => {
            push_preimage(&mut satisfier, "RevealA")?;
            satisfier.push(OpTrue); // outer IF -> branch A (top of stack)
        }
        BinarySelectBranch::RevealB => {
            push_preimage(&mut satisfier, "RevealB")?;
            satisfier.push(OpTrue); // inner IF -> branch B
            satisfier.push(OpFalse); // outer IF -> ELSE (top of stack)
        }
        BinarySelectBranch::Refund => {
            satisfier.push(OpFalse); // inner IF -> ELSE
            satisfier.push(OpFalse); // outer IF -> ELSE (top of stack)
        }
    }
    p2sh_sigscript(redeem.to_vec(), satisfier)
        .map_err(|e| format!("binary_oracle_select signature script: {e}"))
}

/// Redeem script for a dead-man's-switch / inheritance covenant:
/// `OP_IF <owner> OpCheckSig OP_ELSE <lock_daa> OpCheckLockTimeVerify <heir> OpCheckSig OP_ENDIF`.
/// IF = the owner can spend (or refresh by re-locking) at ANY time. ELSE = once the chain
/// DAA score reaches `lock_daa`, the heir can claim - so funds pass on if the owner goes
/// silent, while the owner can always reclaim/refresh before then. No oracle, no third party.
pub fn redeem_deadman(owner: &[u8; 32], heir: &[u8; 32], lock_daa: u64) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_op(OpIf).map_err(|e| format!("deadman OpIf: {e}"))?;
    b.add_data(owner)
        .map_err(|e| format!("deadman owner: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("deadman owner OpCheckSig: {e}"))?;
    b.add_op(OpElse)
        .map_err(|e| format!("deadman OpElse: {e}"))?;
    b.add_lock_time(lock_daa)
        .map_err(|e| format!("deadman add_lock_time: {e}"))?;
    b.add_op(OpCheckLockTimeVerify)
        .map_err(|e| format!("deadman CLTV: {e}"))?;
    b.add_data(heir).map_err(|e| format!("deadman heir: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("deadman heir OpCheckSig: {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("deadman OpEndIf: {e}"))?;
    Ok(b.drain())
}

/// Build the input `idx` signature_script that spends a dead-man's-switch.
/// `owner_branch`=true takes the IF branch.
/// `owner_branch`=false takes the ELSE branch (heir claims after the timelock: satisfier
/// sig, OP_FALSE) - the spend tx must then set lock_time >= lock_daa and a non-final
/// sequence. `keypair` is the owner (IF) or the heir (ELSE) key.
// Dead-man's-switch spend builder kept for the offline/cold-claim path and its parity tests; not
// reached by a live handler today, so it reads as dead code in the non-test build.
#[allow(dead_code)]
pub fn build_deadman_signature_script(
    signable: &SignableTransaction,
    idx: usize,
    keypair: &secp256k1::Keypair,
    redeem: &[u8],
    owner_branch: bool,
) -> BResult<Vec<u8>> {
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), idx, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice())
        .map_err(|e| format!("sighash->msg: {e}"))?;
    let sig: [u8; 64] = *keypair.sign_schnorr(msg).as_ref();
    let mut satisfier: Vec<u8> = std::iter::once(65u8)
        .chain(sig)
        .chain([SIG_HASH_ALL.to_u8()])
        .collect();
    satisfier.push(if owner_branch { OpTrue } else { OpFalse });
    p2sh_sigscript(redeem.to_vec(), satisfier).map_err(|e| format!("deadman signature script: {e}"))
}

/// Redeem script for a trustless 2-player game channel (no oracle key):
/// `OP_IF  <p1> OpCheckSigVerify <p2> OpCheckSig
///  OP_ELSE <lock_daa> OpCheckLockTimeVerify <p1> OpCheckSig  OP_ENDIF`.
/// IF = the cooperative close: BOTH players co-sign the agreed winner's payout, so the
/// chain pays the winner with no third party. ELSE = the timeout default: after `lock_daa`
/// the funder (p1) can refund, so a non-cooperating counterparty cannot freeze the pot
/// forever. This is the on-chain half of a state channel; Covex is never in the path.
pub fn redeem_channel(p1: &[u8; 32], p2: &[u8; 32], lock_daa: u64) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_op(OpIf).map_err(|e| format!("channel OpIf: {e}"))?;
    b.add_data(p1).map_err(|e| format!("channel p1: {e}"))?;
    b.add_op(OpCheckSigVerify)
        .map_err(|e| format!("channel p1 CheckSigVerify: {e}"))?;
    b.add_data(p2).map_err(|e| format!("channel p2: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("channel p2 CheckSig: {e}"))?;
    b.add_op(OpElse)
        .map_err(|e| format!("channel OpElse: {e}"))?;
    b.add_lock_time(lock_daa)
        .map_err(|e| format!("channel add_lock_time: {e}"))?;
    b.add_op(OpCheckLockTimeVerify)
        .map_err(|e| format!("channel CLTV: {e}"))?;
    b.add_data(p1)
        .map_err(|e| format!("channel refund p1: {e}"))?;
    b.add_op(OpCheckSig)
        .map_err(|e| format!("channel refund CheckSig: {e}"))?;
    b.add_op(OpEndIf)
        .map_err(|e| format!("channel OpEndIf: {e}"))?;
    Ok(b.drain())
}

/// Build the input `idx` signature_script for a channel spend.
/// `cooperative`=true (the close): satisfier bottom->top `<sig_p2> <sig_p1> OP_TRUE`;
/// both players sign the same sighash and the IF branch pays whatever the tx outputs say
/// (the agreed winner). `cooperative`=false (the refund): satisfier `<sig_p1> OP_FALSE`;
/// the spend tx must set `lock_time >= lock_daa` and a non-final sequence. `kp2` is required
/// only for the cooperative close.
pub fn build_channel_signature_script(
    signable: &SignableTransaction,
    idx: usize,
    kp1: &secp256k1::Keypair,
    kp2: Option<&secp256k1::Keypair>,
    cooperative: bool,
    redeem: &[u8],
) -> BResult<Vec<u8>> {
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), idx, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice())
        .map_err(|e| format!("sighash->msg: {e}"))?;
    let push65 = |sig: [u8; 64]| -> Vec<u8> {
        std::iter::once(65u8)
            .chain(sig)
            .chain([SIG_HASH_ALL.to_u8()])
            .collect()
    };
    let sig1: [u8; 64] = *kp1.sign_schnorr(msg).as_ref();
    let mut satisfier: Vec<u8> = Vec::new();
    if cooperative {
        let kp2 =
            kp2.ok_or_else(|| "cooperative channel close needs both player keys".to_string())?;
        let sig2: [u8; 64] = *kp2.sign_schnorr(msg).as_ref();
        // bottom->top: sig_p2 (consumed by p2 OpCheckSig), sig_p1 (consumed by p1
        // OpCheckSigVerify), then OP_TRUE to select the IF branch.
        satisfier.extend(push65(sig2));
        satisfier.extend(push65(sig1));
        satisfier.push(OpTrue);
    } else {
        // refund: p1's sig then OP_FALSE to select the ELSE (timeout) branch.
        satisfier.extend(push65(sig1));
        satisfier.push(OpFalse);
    }
    p2sh_sigscript(redeem.to_vec(), satisfier).map_err(|e| format!("channel signature script: {e}"))
}

/// Greedy coin selection for a funding tx. Sorts the deployer's UTXOs descending by
/// amount and accumulates them until the running sum reaches `target_sompi`, returning
/// the MINIMAL set that covers the target (largest-first, so the fewest inputs / least
/// mass). This removes the old single-largest-UTXO cap: a deploy/market is now bounded
/// only by the deployer's TOTAL balance, not their biggest coin.
///
/// `amount_of` reads the sompi amount from each entry (so the selector stays decoupled
/// from the concrete RPC UTXO struct and is trivially unit-testable). The returned
/// references are in selection (descending-amount) order; every selected UTXO belongs to
/// the same deployer address, so the same key signs every resulting input.
///
/// Errors ONLY when the SUM OF ALL UTXOs is still short of the target (genuinely
/// insufficient balance) - never because a single coin was too small.
pub fn select_utxos_for<T>(
    utxos: &[T],
    target_sompi: u64,
    amount_of: impl Fn(&T) -> u64,
) -> Result<Vec<&T>, String> {
    let mut sorted: Vec<&T> = utxos.iter().collect();
    // Largest-first: Reverse so the key sort descends (sort_by_key evaluates amount_of once
    // per element instead of twice per comparison).
    sorted.sort_by_key(|a| std::cmp::Reverse(amount_of(a)));
    let mut selected: Vec<&T> = Vec::new();
    let mut sum: u64 = 0;
    for u in sorted {
        if sum >= target_sompi {
            break;
        }
        sum = sum
            .checked_add(amount_of(u))
            .ok_or("The selected input total exceeds the supported sompi range.")?;
        selected.push(u);
    }
    if sum < target_sompi {
        return Err(format!(
            "insufficient total balance: have {sum} sompi, need {target_sompi}. Fund the address with more KAS."
        ));
    }
    Ok(selected)
}

/// Fee for a funding tx, priced by an UPPER BOUND on its compute mass. The count-scaled
/// version of this function priced the 2026-08-18 deploy at 20000 sompi against a node
/// demanding 211500, which is what its "comfortably above the consensus minimum" comment
/// was worth. Bounds used, all provably covering the funding shapes this builder emits:
/// every funding input is the deployer's own P2PK (66-byte schnorr sigscript, 1 sig-op);
/// every output script is at most 35 bytes (P2SH aa20..87, or 34-byte P2PK change); the
/// payload is the marker, the 32-byte lock hash and the actual redeem.
fn scaled_fee(num_inputs: usize, num_outputs: usize, payload_bytes: u64) -> u64 {
    let inputs: Vec<(u64, u64)> = (0..num_inputs.max(1))
        .map(|_| (P2PK_SIGSCRIPT_BYTES, 1))
        .collect();
    let outputs: Vec<u64> = (0..num_outputs.max(1)).map(|_| 35).collect();
    min_standard_fee(compute_mass_for_shape(&inputs, &outputs, payload_bytes))
}

/// Fee-aware coin selection for a funding tx. The fee depends on the input count, but the
/// input count depends on the fee (a larger fee may pull in one more UTXO), so this
/// converges the two: select against `locked + fee`, recompute the fee from the chosen
/// input count, and repeat until the selection stops growing (at most a few rounds, since
/// the fee only ever increases and each round can only add inputs).
///
/// `locked_sompi` is the total value being LOCKED (single stake, or the sum of all market
/// legs). `non_change_outputs` is the number of locked outputs (1 for a plain deploy, N
/// for a market bundle); the change output is added on top inside the fee scaling. Returns
/// the selected UTXOs (descending-amount order) and the final fee. Errors only when the
/// total balance cannot cover `locked + fee`.
pub fn select_utxos_with_fee<T>(
    utxos: &[T],
    locked_sompi: u64,
    non_change_outputs: usize,
    payload_bytes: u64,
    amount_of: impl Fn(&T) -> u64,
) -> Result<(Vec<&T>, u64), String> {
    // Start from the floor fee (1 input, locked outputs + change).
    let mut fee = scaled_fee(1, non_change_outputs + 1, payload_bytes);
    let target = |fee| {
        locked_sompi
            .checked_add(fee)
            .ok_or("The locked amount and fee exceed the supported sompi range.")
    };
    let mut selected = select_utxos_for(utxos, target(fee)?, &amount_of)?;
    loop {
        let next_fee = scaled_fee(selected.len(), non_change_outputs + 1, payload_bytes);
        if next_fee <= fee {
            break;
        }
        fee = next_fee;
        let next = select_utxos_for(utxos, target(fee)?, &amount_of)?;
        if next.len() == selected.len() {
            // Fee grew but no extra input was needed: selection is stable.
            selected = next;
            break;
        }
        selected = next;
    }
    Ok((selected, fee))
}

/// blake2b-256 of a preimage, matching the hash OpBlake2b computes on-chain. Used
/// to build a hashlock's `hash` from a chosen secret.
pub fn blake2b256(data: &[u8]) -> [u8; 32] {
    let digest = blake2b_simd::Params::new()
        .hash_length(32)
        .to_state()
        .update(data)
        .finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(digest.as_bytes());
    out
}

/// The P2SH locking ScriptPublicKey for a redeem script. This is what a deploy's
/// Output 0 funds (the stake is now genuinely locked to the script, not self-paid).
pub fn p2sh_script_pubkey(redeem: &[u8]) -> ScriptPublicKey {
    kaspa_txscript::pay_to_script_hash_script(redeem)
}

/// The kaspa P2SH address (`kaspa:` / `kaspatest:` ...) for a redeem script.
pub fn p2sh_address(redeem: &[u8], prefix: Prefix) -> BResult<Address> {
    kaspa_txscript::extract_script_pub_key_address(&p2sh_script_pubkey(redeem), prefix)
        .map_err(|e| format!("p2sh address: {e}"))
}

/// SINGLE SOURCE OF TRUTH for "is this a mainnet network string". Uses `starts_with("mainnet")`
/// (not an exact `== "mainnet"` / `== "mainnet-1"`) so EVERY mainnet freeze fails CLOSED: a crafted
/// "mainnet-foo" string is treated as mainnet by every gate, never slipping past an exact match into
/// a money path. Before this helper the raw-key keystone + routing used exact `==` while the
/// deploy-freeze / index gates used `starts_with`, so a "mainnet-foo" string could bypass the
/// exact-match keystone. Route ALL mainnet checks through here (security audit, 2026-06-28).
pub fn is_mainnet(network: &str) -> bool {
    network.starts_with("mainnet")
}

/// The MAINNET FREEZE for the oracle co-sign kinds (`oracle_enforced`, `oracle_escrow` and their
/// `_refundable` forms), shared by BOTH deploy handlers so neither path can be weaker than the
/// other. These kinds put the disclosed resolver's key in the payout path, so funds locked to
/// them are not trustless; they stay refused for value on mainnet until the trustless rebuild
/// lands. Testnets stay open.
///
/// Network classification goes through `is_mainnet` (prefix match), so every "mainnet-*"
/// spelling freezes; the kind check is a prefix match too, so a suffixed or parameterised kind
/// string (`oracle_escrow_refundable:720`) cannot slip past an exact comparison. Returns the
/// caller-surfaceable refusal.
pub fn oracle_kinds_frozen_on_mainnet(network: &str, kind: &str) -> BResult<()> {
    let kind = kind.trim();
    if is_mainnet(network) && kind.starts_with("oracle") {
        return Err(format!(
            "oracle-enforced covenants ('{kind}') are frozen on mainnet: the disclosed oracle key is still in the payout path, so funds are not yet trustless. Use a deterministic primitive (timelock/hashlock/multisig/htlc) on mainnet, or this covenant on a testnet."
        ));
    }
    Ok(())
}

/// Network string -> address prefix.
pub fn prefix_for_network(network: &str) -> Prefix {
    if is_mainnet(network) {
        Prefix::Mainnet
    } else {
        Prefix::Testnet
    }
}

/// Build the input `idx` signature_script that spends a P2SH output.
///
/// `signable` must already have `entries[idx].script_public_key` set to the P2SH
/// wrapper (the on-chain script of the UTXO being spent) and all signature_scripts
/// empty (the sighash excludes them). `extra_after_sig` are pushed (via add_data)
/// after the signature, in stack order (last item ends up on top) - e.g. the
/// preimage for a hashlock. Returns the bytes to assign to
/// `tx.inputs[idx].signature_script`.
pub fn build_p2sh_signature_script(
    signable: &SignableTransaction,
    idx: usize,
    keypair: &secp256k1::Keypair,
    redeem: &[u8],
    extra_after_sig: &[Vec<u8>],
) -> BResult<Vec<u8>> {
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), idx, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice())
        .map_err(|e| format!("sighash->msg: {e}"))?;
    let sig: [u8; 64] = *keypair.sign_schnorr(msg).as_ref();
    // OpData65 (== 65) pushes the 65-byte (64 sig + 1 sighashtype) signature value.
    let mut satisfier: Vec<u8> = std::iter::once(65u8)
        .chain(sig)
        .chain([SIG_HASH_ALL.to_u8()])
        .collect();
    for extra in extra_after_sig {
        let mut b = ScriptBuilder::new();
        b.add_data(extra)
            .map_err(|e| format!("satisfier extra push: {e}"))?;
        satisfier.extend_from_slice(&b.drain());
    }
    p2sh_sigscript(redeem.to_vec(), satisfier).map_err(|e| format!("p2sh signature script: {e}"))
}

/// Parse the 32-byte x-only pubkeys pushed in a redeem script. Pubkeys are pushed via
/// OpData32 (0x20) + 32 bytes. `checksig_only` keeps ONLY pushes immediately followed by
/// OpCheckSig (0xac) or OpCheckSigVerify (0xad) - this excludes a hashlock/HTLC hash push
/// (followed by OpEqualVerify), so HTLC yields [receiver, sender] and channel yields
/// [p1, p2, p1]. With `checksig_only=false` every 0x20<32> push is returned (used for an
/// N-of-M multisig, whose `<m> pk1..pkn <n> OpCheckMultiSig` has no hash and whose pubkeys
/// are NOT each directly followed by a checksig op).
fn parse_redeem_pubkeys(redeem: &[u8], checksig_only: bool) -> Vec<[u8; 32]> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while i + 33 <= redeem.len() {
        if redeem[i] == 0x20 {
            let is_pubkey = if checksig_only {
                let next = redeem.get(i + 33).copied();
                matches!(next, Some(0xac) | Some(0xad))
            } else {
                true
            };
            if is_pubkey {
                let mut pk = [0u8; 32];
                pk.copy_from_slice(&redeem[i + 1..i + 33]);
                out.push(pk);
                i += 33;
                continue;
            }
        }
        i += 1;
    }
    out
}

/// Push-aware sibling of `parse_redeem_pubkeys(_, true)`: walks SCRIPT ELEMENTS and captures a
/// 32-byte data push only when the NEXT ELEMENT is OpCheckSig/OpCheckSigVerify. The raw scanner
/// above looks inside pushed data, and a bound binding's 36-byte P2PK spk payload (000020<key>ac)
/// ends in 0xac, so its embedded key reads as `0x20<key> 0xac` and every bound party was counted
/// TWICE ([a, a, b, b, refund]) - which silently misaligned any index-based member lookup.
/// escrow_bound uses THIS parser for its [party_a, party_b, refund] layout for exactly that
/// reason. Falls back to element-by-element walking; a malformed push ends the scan (the keys
/// found so far are structural facts regardless).
fn parse_checksig_keys_pushaware(redeem: &[u8]) -> Vec<[u8; 32]> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < redeem.len() {
        let Some((payload, next)) = script_op_at(redeem, i) else {
            break;
        };
        if let Some(p) = payload {
            if p.len() == 32 && matches!(redeem.get(next), Some(0xac) | Some(0xad)) {
                let mut pk = [0u8; 32];
                pk.copy_from_slice(p);
                out.push(pk);
            }
        }
        i = next;
    }
    out
}

pub(crate) fn push65(sig: &[u8; 64]) -> Vec<u8> {
    std::iter::once(65u8)
        .chain(sig.iter().copied())
        .chain([SIG_HASH_ALL.to_u8()])
        .collect()
}

/// Assemble the input signature_script for a multi-party P2SH spend from EXTERNALLY
/// produced BIP340 signatures (the non-custodial path: each signature was made in a user's
/// wallet over the prepared sighash; no key ever touches the server). The byte layout is
/// IDENTICAL to the custodial build_* satisfiers - only the signatures' provenance differs.
///
/// - `members`: pubkeys parsed from the redeem in SCRIPT order (multisig: [pk1..pkn];
///   channel: [p1, p2, p1]; htlc: [receiver, sender]).
/// - `sigs`: signer x-only pubkey hex -> 64-byte signature, as each wallet produced it.
/// - `solo`: the single signature for one-signer kinds (singlesig/hashlock/timelock and the
///   single-signer HTLC/channel branches), when the caller passed `signature_hex`.
// Each spend input is its own positional arg; folding into a struct would obscure the satisfier's
// shape and churn the call site on the fund-spend path for no behavior change.
#[allow(clippy::too_many_arguments)]
fn assemble_noncustodial_satisfier(
    kind_base: &str,
    branch_refund: bool,
    redeem: &[u8],
    members: &[[u8; 32]],
    sigs: &std::collections::HashMap<String, [u8; 64]>,
    solo: Option<&[u8; 64]>,
    preimage: Option<&[u8]>,
    // Oracle kinds only (oracle_enforced / oracle_escrow): the SERVER-produced oracle
    // partial signature over the SAME sighash the winner signed. None for the 8 plain
    // primitives. The oracle key never leaves the server and the winner key never reaches
    // it - the satisfier is the only place the two halves meet.
    oracle_sig: Option<&[u8; 64]>,
    // For oracle_escrow / binary_oracle_select: true = the winner is player/outcome A (the
    // IF branch), false = player/outcome B (the ELSE branch). Ignored by oracle_enforced
    // (a flat 2-of-2 with no branch) and the 8 plain primitives.
    winner_is_a: bool,
) -> BResult<Vec<u8>> {
    let need_solo =
        || solo.ok_or_else(|| "this spend needs one signature (signature_hex)".to_string());
    let sig_for = |pk: &[u8; 32]| -> Option<[u8; 64]> { sigs.get(&hex::encode(pk)).copied() };
    let preimage_push = |p: &[u8]| -> BResult<Vec<u8>> {
        let mut b = ScriptBuilder::new();
        b.add_data(p).map_err(|e| format!("preimage push: {e}"))?;
        Ok(b.drain())
    };

    let mut satisfier: Vec<u8> = Vec::new();
    match kind_base {
        "singlesig" | "timelock" | "rcsv" | "keep" | "whitelist" => {
            satisfier.extend(push65(need_solo()?));
        }
        "hashlock" => {
            satisfier.extend(push65(need_solo()?));
            let p = preimage.ok_or_else(|| "hashlock spend requires preimage_hex".to_string())?;
            satisfier.extend(preimage_push(p)?);
        }
        "htlc" => {
            // claim = receiver sig + preimage + OP_TRUE; refund = sender sig + OP_FALSE.
            satisfier.extend(push65(need_solo()?));
            if branch_refund {
                satisfier.push(OpFalse);
            } else {
                let p = preimage.ok_or_else(|| "HTLC claim requires preimage_hex".to_string())?;
                satisfier.extend(preimage_push(p)?);
                satisfier.push(OpTrue);
            }
        }
        "multisig" => {
            // Push each present member's sig in pubkey (script) order; OpCheckMultiSig pops
            // them in that order. Missing members are skipped (an m-of-n subset).
            let mut count = 0;
            for pk in members {
                if let Some(sig) = sig_for(pk) {
                    satisfier.extend(push65(&sig));
                    count += 1;
                }
            }
            if count == 0 {
                return Err("multisig spend needs signatures[] from the signing members".into());
            }
        }
        "timedecay" => {
            // Members are the unique keys in script order. Present signatures are pushed in
            // that order, then the rung selector: OP_TRUE is the anytime rung, OP_FALSE is
            // the rung that also requires the transaction lock time. winner_is_a is that
            // anytime rung for this kind.
            let mut count = 0;
            for pk in members {
                if let Some(sig) = sig_for(pk) {
                    satisfier.extend(push65(&sig));
                    count += 1;
                }
            }
            if count == 0 {
                return Err("timedecay spend needs signatures from the member keys".into());
            }
            satisfier.push(if winner_is_a { OpTrue } else { OpFalse });
        }
        "channel" => {
            if branch_refund {
                // refund: p1 (members[0]) sig then OP_FALSE.
                let s = members
                    .first()
                    .and_then(&sig_for)
                    .or_else(|| solo.copied())
                    .ok_or_else(|| {
                        "channel refund needs the funder (player1) signature".to_string()
                    })?;
                satisfier.extend(push65(&s));
                satisfier.push(OpFalse);
            } else {
                // cooperative close: bottom->top sig_p2, sig_p1, OP_TRUE.
                let p1 = members
                    .first()
                    .ok_or_else(|| "channel redeem missing player1".to_string())?;
                let p2 = members
                    .get(1)
                    .ok_or_else(|| "channel redeem missing player2".to_string())?;
                let s2 = sig_for(p2)
                    .ok_or_else(|| "channel close needs player2's signature".to_string())?;
                let s1 = sig_for(p1)
                    .ok_or_else(|| "channel close needs player1's signature".to_string())?;
                satisfier.extend(push65(&s2));
                satisfier.extend(push65(&s1));
                satisfier.push(OpTrue);
            }
        }
        "deadman" => {
            // owner (IF, default) = owner sig + OP_TRUE; heir (ELSE, after lock_daa) = heir sig + OP_FALSE.
            satisfier.extend(push65(need_solo()?));
            satisfier.push(if branch_refund { OpFalse } else { OpTrue });
        }
        // ── Oracle co-sign keystone (non-custodial). The 2 sig halves meet HERE: the WINNER
        // sig came from the browser (solo / sigs), the ORACLE sig was produced server-side
        // over the SAME sighash (which commits the winner output, so the winner cannot
        // redirect the funds). Byte layout is IDENTICAL to the custodial build_* builders. ──
        "oracle" | "oracle_enforced" => {
            // redeem = multisig([oracle, winner], 2). OpCheckMultiSig pops sigs in pubkey
            // (script) order, so push oracle first then winner. members = [oracle, winner].
            let osig = oracle_sig
                .ok_or_else(|| "oracle payout needs the server oracle signature".to_string())?;
            satisfier.extend(push65(osig));
            // The winner's browser signature, keyed by the second member's x-only pubkey,
            // or supplied as the solo signature.
            let winner_pk = members
                .get(1)
                .ok_or_else(|| "oracle redeem missing the winner pubkey".to_string())?;
            let wsig = sig_for(winner_pk)
                .or_else(|| solo.copied())
                .ok_or_else(|| "oracle payout needs the winner's browser signature".to_string())?;
            satisfier.extend(push65(&wsig));
        }
        "oracle_escrow" => {
            // satisfier bottom->top = <winner_player_sig> <branch_selector> <oracle_sig>.
            // members (checksig_only) = [oracle, player_a, player_b]; the leading oracle push
            // is followed by OpCheckSigVerify so it IS included, hence the player keys are at
            // indices 1 and 2.
            let osig = oracle_sig.ok_or_else(|| {
                "oracle_escrow payout needs the server oracle signature".to_string()
            })?;
            let winner_pk = members
                .get(if winner_is_a { 1 } else { 2 })
                .ok_or_else(|| {
                    "oracle_escrow redeem missing the winning player's pubkey".to_string()
                })?;
            let wsig = sig_for(winner_pk)
                .or_else(|| solo.copied())
                .ok_or_else(|| {
                    "oracle_escrow payout needs the winning player's browser signature".to_string()
                })?;
            satisfier.extend(push65(&wsig));
            satisfier.push(if winner_is_a { OpTrue } else { OpFalse });
            satisfier.extend(push65(osig));
        }
        // ── Refundable oracle kinds. Outer OP_IF (true) = the existing oracle-cosigned claim
        // path (byte-identical layout to the non-refundable kinds, then OP_TRUE selects the outer
        // IF). Outer OP_ELSE (branch_refund=true) = a CSV refund signed ENTIRELY by the funder in
        // their own wallet (no oracle, no Covex key): refund sig then OP_FALSE selects the ELSE,
        // and the spend input's sequence must be >= the redeem's min_sequence (BIP68). ──
        "oracle_enforced_refundable" => {
            if branch_refund {
                // Outer ELSE: <refund_sig> OP_FALSE. members[2] is the refund key (after the
                // 2-of-2 multisig's [oracle, winner]); accept solo for the funder's wallet sig.
                let rsig = members
                    .get(2)
                    .and_then(&sig_for)
                    .or_else(|| solo.copied())
                    .ok_or_else(|| {
                        "oracle_enforced_refundable refund needs the funder/refund key signature"
                            .to_string()
                    })?;
                satisfier.extend(push65(&rsig));
                satisfier.push(OpFalse);
            } else {
                // Outer IF: the existing oracle_enforced 2-of-2 [oracle, winner], then OP_TRUE.
                // OpCheckMultiSig pops sigs in pubkey (script) order: oracle first, then winner.
                let osig = oracle_sig.ok_or_else(|| {
                    "oracle_enforced_refundable payout needs the server oracle signature"
                        .to_string()
                })?;
                satisfier.extend(push65(osig));
                let winner_pk = members.get(1).ok_or_else(|| {
                    "oracle_enforced_refundable redeem missing the winner pubkey".to_string()
                })?;
                let wsig = sig_for(winner_pk)
                    .or_else(|| solo.copied())
                    .ok_or_else(|| {
                        "oracle_enforced_refundable payout needs the winner's browser signature"
                            .to_string()
                    })?;
                satisfier.extend(push65(&wsig));
                satisfier.push(OpTrue);
            }
        }
        "oracle_escrow_refundable" => {
            if branch_refund {
                // Outer ELSE: <refund_sig> OP_FALSE. members (checksig_only) =
                // [oracle, player_a, player_b, refund]; members[3] is the refund key. Accept solo.
                let rsig = members
                    .get(3)
                    .and_then(&sig_for)
                    .or_else(|| solo.copied())
                    .ok_or_else(|| {
                        "oracle_escrow_refundable refund needs the funder/refund key signature"
                            .to_string()
                    })?;
                satisfier.extend(push65(&rsig));
                satisfier.push(OpFalse);
            } else {
                // Outer IF: the existing oracle_escrow layout, then OP_TRUE for the outer IF.
                // bottom->top = <winner_sig> <inner_branch_selector> <oracle_sig> <OP_TRUE>.
                let osig = oracle_sig.ok_or_else(|| {
                    "oracle_escrow_refundable payout needs the server oracle signature".to_string()
                })?;
                let winner_pk = members
                    .get(if winner_is_a { 1 } else { 2 })
                    .ok_or_else(|| {
                        "oracle_escrow_refundable redeem missing the winning player's pubkey"
                            .to_string()
                    })?;
                let wsig = sig_for(winner_pk).or_else(|| solo.copied()).ok_or_else(|| {
                    "oracle_escrow_refundable payout needs the winning player's browser signature".to_string()
                })?;
                satisfier.extend(push65(&wsig));
                satisfier.push(if winner_is_a { OpTrue } else { OpFalse });
                satisfier.extend(push65(osig));
                satisfier.push(OpTrue);
            }
        }
        // ── Binary outcome selector (the parimutuel-bundle leg), winner-only NON-CUSTODIAL.
        // No Covex key is ever in this path: the bettor signs the leg in their own browser and
        // only the 64-byte signature is sent. members (checksig_only) = [winner_a, winner_b,
        // refund]. The branch is carried in the existing bool params (mirroring oracle_escrow):
        //   RevealA  = branch_refund=false, winner_is_a=true   -> <sig_a> <preimage> OP_TRUE
        //   RevealB  = branch_refund=false, winner_is_a=false  -> <sig_b> <preimage> OP_TRUE OP_FALSE
        //   Refund   = branch_refund=true                      -> <sig_refund> OP_FALSE OP_FALSE
        // Byte layout is IDENTICAL to build_binary_oracle_select_signature_script (@731). The
        // on-chain OpCheckSig in each branch is the real enforcer (a public secret cannot let the
        // wrong key sweep), and we ALSO fail closed here: the signature must be supplied under the
        // branch's NAMED member pubkey (or as solo for that same key), so a wrong claimer cannot
        // assemble a script that reorders the branches. ──
        "parimutuel_bid" => {
            if branch_refund {
                let s = solo
                    .copied()
                    .ok_or_else(|| "parimutuel refund needs signature_hex".to_string())?;
                satisfier.extend(push65(&s));
                satisfier.push(OpFalse);
            } else {
                let p = preimage
                    .ok_or_else(|| "parimutuel settle requires preimage_hex".to_string())?;
                satisfier.extend(preimage_push(p)?);
                satisfier.push(0x51); // OP_TRUE, settle branch
            }
        }
        "binary_oracle_select" => {
            // Defense-in-depth: this redeem always exposes exactly [winner_a, winner_b, refund];
            // reject any other count so a redeem-parse miscount can never route to a wrong key.
            if members.len() != 3 {
                return Err(format!(
                    "binary_oracle_select redeem must expose exactly 3 keys, found {}",
                    members.len()
                ));
            }
            // The branch's named key index in members: RevealA -> 0 (winner_a), RevealB -> 1
            // (winner_b), Refund -> 2 (refund). winner_is_a selects A vs B for the reveal arms.
            let (named_idx, branch_label) = if branch_refund {
                (2usize, "refund")
            } else if winner_is_a {
                (0usize, "outcome A")
            } else {
                (1usize, "outcome B")
            };
            let named_pk = members.get(named_idx).ok_or_else(|| {
                format!("binary_oracle_select redeem missing the {branch_label} key")
            })?;
            // FAIL CLOSED: require the signature under the branch's NAMED pubkey. We accept a
            // solo signature only when no per-member map is present (single-signer wallet flow);
            // if a sigs map is present it MUST contain the named key (a wrong-key entry is
            // rejected here, not silently dropped, so a loser cannot mis-route the claim).
            let bsig = match sig_for(named_pk) {
                Some(s) => s,
                None => {
                    if sigs.is_empty() {
                        *solo.ok_or_else(|| {
                            format!("binary_oracle_select {branch_label} needs the {branch_label} key signature (signature_hex)")
                        })?
                    } else {
                        return Err(format!(
                            "binary_oracle_select {branch_label} requires the {branch_label} key's signature; the supplied signatures do not include it"
                        ));
                    }
                }
            };
            if branch_refund {
                // Refund: <sig_refund> OP_FALSE (inner ELSE) OP_FALSE (outer ELSE, top of stack).
                satisfier.extend(push65(&bsig));
                satisfier.push(OpFalse);
                satisfier.push(OpFalse);
            } else {
                // Reveal: <sig> <preimage> then the branch selector(s).
                let p = preimage.ok_or_else(|| {
                    format!("binary_oracle_select {branch_label} reveal requires preimage_hex (the revealed secret)")
                })?;
                satisfier.extend(push65(&bsig));
                satisfier.extend(preimage_push(p)?);
                // RevealA: OP_TRUE alone (outer IF taken). RevealB: OP_TRUE selects the inner IF,
                // then OP_FALSE on top selects the outer ELSE. Mirrors the custodial builder.
                satisfier.push(OpTrue);
                if !winner_is_a {
                    satisfier.push(OpFalse); // outer IF -> ELSE (top of stack)
                }
            }
        }
        // ── KIP-10 output-bound winner-takes-all (spec section 3). The output binding is enforced
        // by introspection opcodes in the REDEEM; the satisfier only supplies the optional winner
        // signature. A2 (signed): PUSH(winner_sig). A1 (pure binding): empty satisfier. No oracle. ──
        "zk_market_escrow" => {
            if !branch_refund {
                return Err(
                    "zk_market_escrow prove path is the Groth16 witness, not a local signature"
                        .into(),
                );
            }
            let s = solo
                .copied()
                .ok_or_else(|| "zk_market_escrow timeout needs signature_hex".to_string())?;
            satisfier.extend(push65(&s));
            satisfier.push(OpFalse);
        }

        "zk_chess_event" => {
            if !branch_refund {
                return Err("winner Groth16 claim is not live; only the CSV timeout refund can be assembled".into());
            }
            let s = solo
                .copied()
                .ok_or_else(|| "zk_chess_event timeout needs signature_hex".to_string())?;
            satisfier.extend(push65(&s));
            satisfier.push(if winner_is_a { OpTrue } else { OpFalse });
            satisfier.push(OpFalse);
        }
        "winner_bound" => {
            // A redeem that ends in a winner OpCheckSig (A2) needs a signature; the A1 form does not.
            // We detect A2 by a trailing OpCheckSig after a 32-byte push (the redeem tail), but the
            // caller-supplied solo signature is the authoritative signal: present => A2, absent => A1.
            if let Some(sig) = solo {
                satisfier.extend(push65(sig));
            }
            // A1: nothing to push; the redeem's trailing OpEqual is the whole spend condition.
        }
        // ── KIP-10 output-bound 2-party escrow (spec section 3). IF/IF/ELSE choreography identical
        // to binary_oracle_select; each payout branch is output-bound by introspection in the redeem.
        //   branch A (winner_is_a, !refund): <sig_a> OP_TRUE
        //   branch B (!winner_is_a, !refund): <sig_b> OP_TRUE OP_FALSE  (OP_FALSE on top = outer ELSE)
        //   refund (branch_refund):           <sig_refund> OP_FALSE OP_FALSE
        // No oracle_sig is ever consumed (the key difference vs the oracle_escrow arm). ──
        "escrow_bound" => {
            let s = solo
                .copied()
                .or_else(|| {
                    // Allow a per-member map keyed by the branch's named key (defense in depth).
                    let idx = if branch_refund {
                        // members for escrow_bound are [party_a, party_b, refund]; refund at 2.
                        2usize
                    } else if winner_is_a {
                        0usize
                    } else {
                        1usize
                    };
                    members.get(idx).and_then(sig_for)
                })
                .ok_or_else(|| {
                    "escrow_bound spend needs the claiming party's signature (signature_hex)"
                        .to_string()
                })?;
            satisfier.extend(push65(&s));
            if branch_refund {
                satisfier.push(OpFalse); // inner ELSE
                satisfier.push(OpFalse); // outer ELSE (top)
            } else if winner_is_a {
                satisfier.push(OpTrue); // outer IF (branch A)
            } else {
                satisfier.push(OpTrue); // inner IF (branch B)
                satisfier.push(OpFalse); // outer ELSE (top)
            }
        }
        other => return Err(format!("non-custodial assembly does not support '{other}'")),
    }
    p2sh_sigscript(redeem.to_vec(), satisfier)
        .map_err(|e| format!("assemble signature script: {e}"))
}

/// Derive the x-only public key (32 bytes) from a 32-byte secp256k1 secret key.
pub fn xonly_from_seckey(seckey: &[u8; 32]) -> BResult<[u8; 32]> {
    let kp = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, seckey)
        .map_err(|e| format!("bad seckey: {e}"))?;
    Ok(kp.x_only_public_key().0.serialize())
}

// ── HTTP handlers: deploy a P2SH covenant and spend (redeem) it ──────

/// The network a request means when it does not say. SINGLE SOURCE OF TRUTH.
///
/// Mainnet, because Covex is mainnet-only, with `KASPA_NETWORK` as the explicit development
/// override. The literal itself lives in `crate::DEFAULT_KASPA_NETWORK` and nowhere else.
///
/// This returned `"testnet-12"` until 2026-08-10, and it is reached by `#[serde(default)]` on the
/// `network` field of P2shDeployRequest, P2shSpendRequest, WalletPrepareRequest, the signer
/// request and BroadcastRequest. So a client that omitted `network` on a SPEND or a BROADCAST was
/// silently routed to a testnet, on a product that only runs on mainnet. Two sibling copies of
/// this function existed in broadcast.rs and signer.rs with the same hardcoded string; they now
/// delegate here, because three defaults are three things that drift.
pub(crate) fn default_network() -> String {
    std::env::var("KASPA_NETWORK")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| crate::DEFAULT_KASPA_NETWORK.to_string())
}

/// Parse a kaspa address into its ScriptPublicKey (P2PK schnorr=32 / P2PK ecdsa=33
/// not handled here / P2SH=via address). Mirrors signer.rs for the 32-byte case.
fn script_pub_key_from_address(addr_str: &str) -> BResult<ScriptPublicKey> {
    let addr =
        Address::try_from(addr_str).map_err(|e| format!("invalid address '{addr_str}': {e}"))?;
    let payload = addr.payload.as_slice();
    let script_vec: Vec<u8> = match payload.len() {
        32 => {
            let mut s = Vec::with_capacity(34);
            s.push(0x20);
            s.extend_from_slice(payload);
            s.push(0xac);
            s
        }
        20 => {
            // P2SH address payload is the 32-byte script hash, but kaspa P2SH
            // addresses carry a 32-byte payload; 20 is legacy p2pkh. Keep parity
            // with signer.rs which handles both.
            let mut s = Vec::with_capacity(25);
            s.extend_from_slice(&[0x76, 0xa9, 0x14]);
            s.extend_from_slice(payload);
            s.extend_from_slice(&[0x88, 0xac]);
            s
        }
        n => return Err(format!("unexpected address payload length {n}")),
    };
    Ok(ScriptPublicKey::new(0, ScriptVec::from_slice(&script_vec)))
}

// pub(crate): shared so every on-node deploy verification and escrow re-read goes through one
// client path and cannot drift on network routing rules.
pub(crate) async fn client_for_network(network: &str) -> BResult<Arc<KaspaRpcClient>> {
    // crate::wrpc::url_for_network: REFUSES every non-mainnet label (mainnet-only,
    // -08-10) and reads explicit env only, no port defaults and
    // no cross-network fallback. A refused or unconfigured network is a clear error
    // naming the rule or the variable, never a client aimed at a guessed localhost port.
    let wrpc = crate::wrpc::url_for_network(network)?;
    let c = KaspaRpcClient::new(
        kaspa_wrpc_client::WrpcEncoding::Borsh,
        Some(&wrpc),
        None,
        None,
        None,
    )
    .map_err(|e| format!("wRPC client create failed for {network}: {e}"))?;
    // BOUND the connect: the default ConnectOptions block-and-retry would hang FOREVER
    // if the node is down (this exact hang took out prepare-spend during a node outage).
    // Cap it so the handler returns a clear error instead of blocking the request.
    match tokio::time::timeout(std::time::Duration::from_secs(12), c.connect(None)).await {
        Ok(_) => {}
        Err(_) => {
            return Err(format!(
                "wRPC connect to the {network} node timed out (the node may be down or syncing) - try again shortly"
            ))
        }
    }
    Ok(Arc::new(c))
}

/// Resolve the (private_key_hex, address) that signs, honoring use_dev_mode for the
/// two testnet dev wallets (never on mainnet). Mirrors signer.rs.
fn resolve_signing_key(
    network: &str,
    addr: &str,
    private_key_hex: &str,
    use_dev_mode: bool,
) -> BResult<([u8; 32], String)> {
    if is_mainnet(network) && use_dev_mode {
        return Err("dev mode is disabled on mainnet; sign with a real wallet".into());
    }
    // NON-CUSTODIAL KEYSTONE (security): the server must NEVER accept a raw MAINNET private key.
    // Mainnet signing is non-custodial only: the key signs the sighash in the browser via the
    // prepare/submit flow. Accepting a raw mainnet key here would be the backend half of a custody
    // breach (the advertised "your key never leaves your device" guarantee). Refuse it; testnet
    // dev/demo flows are unaffected. `is_mainnet` uses starts_with so "mainnet-foo" cannot slip
    // past an exact match and route a raw mainnet key to the server.
    if is_mainnet(network) && !use_dev_mode && !private_key_hex.trim().is_empty() {
        return Err(
            "mainnet signing is non-custodial: do not send a private key to the server. Use the prepare/submit flow so your key signs in your browser.".into(),
        );
    }
    let (hexkey, address) = if use_dev_mode {
        // Dev-deployer keys come from the environment (never source); `?` surfaces a
        // clear error if the env var is missing.
        if addr == dev_wallets::DEV_WALLET_2_ADDRESS_TN12
            || addr == dev_wallets::DEV_WALLET_2_ADDRESS_TN10
        {
            let a = if network == "testnet-10" {
                dev_wallets::DEV_WALLET_2_ADDRESS_TN10
            } else {
                dev_wallets::DEV_WALLET_2_ADDRESS_TN12
            };
            (dev_wallets::dev_private_key(2, network)?, a.to_string())
        } else {
            let a = if network == "testnet-10" {
                dev_wallets::DEV_WALLET_1_ADDRESS_TN10
            } else {
                dev_wallets::DEV_WALLET_1_ADDRESS_TN12
            };
            (dev_wallets::dev_private_key(1, network)?, a.to_string())
        }
    } else {
        (private_key_hex.trim().to_string(), addr.to_string())
    };
    let clean = hexkey.trim().trim_start_matches("0x");
    let bytes: [u8; 32] = hex::decode(clean)
        .ok()
        .and_then(|b| b.try_into().ok())
        .ok_or_else(|| "invalid private key: must be 64 hex chars".to_string())?;
    Ok((bytes, address))
}

#[allow(dead_code)]
#[derive(Deserialize, Clone)]
pub struct ParimutuelLegJson {
    pub side: u8,
    pub xonly_hex: String,
    pub stake_sompi: u64,
}

#[derive(Deserialize)]
pub struct RedeemSpec {
    /// "singlesig" | "hashlock" | "timelock" | "multisig"
    pub kind: String,
    /// hashlock only: the secret preimage as hex. blake2b256(preimage) becomes the
    /// lock hash. The preimage is NEVER stored - the spender re-supplies it.
    /// Older clients still send this. A client that already hashed the secret
    /// sends hash_hex and leaves this empty.
    #[serde(default)]
    pub preimage_hex: Option<String>,
    /// hashlock and htlc: the 32-byte blake2b256 commitment. When this is set it
    /// is the hash the script stores. The secret is not required on this request.
    #[serde(default)]
    pub hash_hex: Option<String>,
    /// timelock only: the absolute DAA score before which the funds stay locked.
    #[serde(default)]
    pub lock_daa: Option<u64>,
    /// multisig only: the member x-only pubkeys (hex). If absent in dev mode, the two
    /// dev wallets are used (2-of-2).
    #[serde(default)]
    pub pubkeys_hex: Option<Vec<String>>,
    /// multisig only: how many signatures are required (defaults to all members).
    #[serde(default)]
    pub required: Option<usize>,
    /// timedecay only: the relaxed threshold that applies after lock_daa (< `required`).
    #[serde(default)]
    pub req_after: Option<usize>,
    /// htlc/timelock: absolute DAA lock (htlc refund branch / timelock).
    /// htlc only: the receiver (claim) and sender (refund) x-only pubkeys. If absent
    /// in dev mode, receiver=dev wallet 2, sender=dev wallet 1.
    #[serde(default)]
    pub receiver_pubkey_hex: Option<String>,
    #[serde(default)]
    pub sender_pubkey_hex: Option<String>,
    /// binary_oracle_select only: outcome B's secret preimage (H_B = blake2b256 of it).
    /// preimage_hex is reused for outcome A. NEVER stored - re-supplied at spend.
    #[serde(default)]
    pub preimage_b_hex: Option<String>,
    /// binary_oracle_select only: commit DIRECTLY to the two 32-byte branch hashes instead of
    /// supplying the preimages. This is the trust-minimized path: the deployer commits to an
    /// external resolver's published hashes WITHOUT learning the secrets, so only that resolver can
    /// reveal a preimage (and only for the outcome that happened). When both are set they win over
    /// preimage_hex/preimage_b_hex. blake2b256(revealed_secret) == the committed hash is enforced
    /// on-chain at spend.
    #[serde(default)]
    pub hash_a_hex: Option<String>,
    #[serde(default)]
    pub hash_b_hex: Option<String>,
    #[serde(default)]
    pub p1_pubkey_hex: Option<String>,
    #[serde(default)]
    pub p2_pubkey_hex: Option<String>,
    #[serde(default)]
    pub match_id_hex: Option<String>,
    #[serde(default)]
    pub stake_sompi: Option<u64>,
    /// binary_oracle_select only: the refund key that reclaims after the CSV delay if the
    /// oracle never reveals a secret. Defaults to the deployer.
    #[serde(default)]
    pub refund_pubkey_hex: Option<String>,
    /// oracle kinds (oracle_enforced / oracle_escrow): the x-only pubkey of the EXTERNAL oracle
    /// resolver the creator chose (ANY provider). REQUIRED - Covex holds no oracle key, so an
    /// absent/blank value is a build-time error rather than a fallback. The covenant is co-signed
    /// by THAT resolver, never by Covex; prefer a *_refundable kind so a no-show resolver cannot
    /// strand the funds.
    #[serde(default)]
    pub oracle_pubkey_hex: Option<String>,
    /// winner_bound (KIP-10) only: the bound recipient's x-only pubkey. Baked into the output
    /// binding, so the locked amount can only ever pay this key. Defaults to the deployer.
    #[serde(default)]
    pub winner_pubkey_hex: Option<String>,
    /// winner_bound / escrow_bound (KIP-10) only: the exact baked miner fee in sompi (the
    /// input/output delta). The output binding requires outputs[0].amount == input - fee, so a
    /// wrong fee makes the pot unspendable (safe-fail), never redirectable. Defaults to TX_FEE.
    #[serde(default)]
    pub fee_sompi: Option<u64>,
    /// winner_bound (KIP-10) only: true (default) = the A2 form requiring the winner's OpCheckSig
    /// after the output binding (recommended); false = the A1 pure-output-binding form (any relayer
    /// can pay the pot out, but only ever to the winner).
    #[serde(default)]
    pub require_sig: Option<bool>,
    /// conditional_pool only: 0 = YES ticket (claims with hash A), 1 = NO ticket.
    #[serde(default)]
    pub side: Option<u8>,
    #[serde(default)]
    pub fee_bps: Option<u16>,
    /// Frozen ticket list. Accepts either `{yes:[], no:[]}` (Markets freeze shape)
    /// or a flat `[{side, xonly_hex, stake_sompi}, ...]`.
    #[serde(default)]
    pub participants: Option<serde_json::Value>,
    #[serde(default)]
    pub vk_hex: Option<String>,
    #[serde(default)]
    pub public_inputs_hex: Option<Vec<String>>,
    #[serde(default)]
    pub fee_to_pubkey_hex: Option<String>,
    /// silverscript only: the redeem script hex from a successful POST /api/compile
    /// (language=silverscript). Funded as-is; the P2SH is blake2b256 of these bytes.
    #[serde(default)]
    pub redeem_script_hex: Option<String>,
}

/// Entries and hashes for a prepare answer. Null when the caller omits them.
/// This does not build a transaction and does not set exec_verified.
pub fn deploy_author_fields(
    redeem: &[u8],
    abi: Option<&serde_json::Value>,
    source: Option<&str>,
) -> serde_json::Value {
    const MAX_BYTES: usize = 64 * 1024;
    let mut refused: Option<String> = None;
    let note = |refused: &mut Option<String>, text: &str| {
        *refused = Some(match refused.take() {
            Some(prev) => format!("{prev}; {text}"),
            None => text.to_string(),
        });
    };
    let source_sha256 = match source {
        Some(raw) if !raw.trim().is_empty() => {
            if raw.len() > MAX_BYTES {
                note(&mut refused, "source is too large");
                serde_json::Value::Null
            } else {
                serde_json::Value::String(sha256_hex(raw.as_bytes()))
            }
        }
        _ => serde_json::Value::Null,
    };
    let abi = abi.filter(|value| !value.is_null());
    let (compiled_entries, abi_sha256) = match abi {
        None => (serde_json::Value::Null, serde_json::Value::Null),
        Some(value) => {
            let bytes = serde_json::to_vec(value).unwrap_or_default();
            if bytes.len() > MAX_BYTES {
                note(&mut refused, "abi is too large");
                (serde_json::Value::Null, serde_json::Value::Null)
            } else if !value.is_object() {
                note(&mut refused, "abi must be an object");
                (serde_json::Value::Null, serde_json::Value::Null)
            } else {
                let name = abi_contract_name(value);
                let hash = blake2b256(redeem);
                let mut lock = vec![0xaa, 0x20];
                lock.extend_from_slice(&hash);
                lock.push(0x87);
                let lock_hex = hex::encode(lock);
                let contract = crate::contract_abi::stable_contract(
                    crate::compiler::LANGUAGE_SILVERSCRIPT,
                    name,
                    redeem,
                    value,
                    Some(&lock_hex),
                );
                let abi_sha256 = serde_json::Value::String(sha256_hex(&bytes));
                if let Some(reason) = contract.get("refused").and_then(|item| item.as_str()) {
                    note(&mut refused, reason);
                    (serde_json::Value::Null, abi_sha256)
                } else {
                    let entries = contract
                        .get("entries")
                        .cloned()
                        .unwrap_or(serde_json::Value::Null);
                    (entries, abi_sha256)
                }
            }
        }
    };
    serde_json::json!({
        "compiled_entries": compiled_entries,
        "source_sha256": source_sha256,
        "abi_sha256": abi_sha256,
        "author_refused": refused,
    })
}

fn abi_contract_name(abi: &serde_json::Value) -> &str {
    abi.get("contracts")
        .and_then(|value| value.as_object())
        .filter(|map| map.len() == 1)
        .and_then(|map| map.keys().next())
        .map(String::as_str)
        .unwrap_or("Contract")
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}

/// The two testnet dev-wallet secret keys for a network (used as default multisig
/// members and signers in dev-mode demos). Never reachable on mainnet.
fn dev_keys(network: &str) -> BResult<Vec<[u8; 32]>> {
    // Read both dev-deployer keys from the environment (never source).
    let k1 = dev_wallets::dev_private_key(1, network)?;
    let k2 = dev_wallets::dev_private_key(2, network)?;
    let dec = |h: &str| -> BResult<[u8; 32]> {
        hex::decode(h.trim())
            .ok()
            .and_then(|b| b.try_into().ok())
            .ok_or_else(|| "bad dev key".to_string())
    };
    Ok(vec![dec(k1.as_str())?, dec(k2.as_str())?])
}

fn decode_xonly_hex(h: &str) -> BResult<[u8; 32]> {
    let bytes: [u8; 32] = hex::decode(h.trim().trim_start_matches("0x"))
        .ok()
        .and_then(|b| b.try_into().ok())
        .ok_or_else(|| format!("bad x-only pubkey hex '{h}' (need 64 hex chars)"))?;
    // Reject 32-byte values that are not a valid secp256k1 x-only point. A non-point key embedded in
    // a redeem branch produces an OpCheckSig that can NEVER be satisfied, silently bricking that
    // branch (e.g. a winner who can never claim). Fail at build time instead.
    secp256k1::XOnlyPublicKey::from_slice(&bytes)
        .map_err(|_| format!("x-only pubkey '{h}' is not a valid secp256k1 point"))?;
    Ok(bytes)
}

// The x-only key of the oracle RESOLVER embedded in an oracle covenant. It is ALWAYS the
// creator-chosen EXTERNAL resolver supplied as oracle_pubkey_hex: Covex holds no oracle key,
// so there is no default to fall back to. An omitted/blank pubkey is a hard build-time error
// rather than a silent lock to a server-held key - a covenant Covex could never release.
fn resolve_oracle_xonly(custom_hex: &Option<String>) -> BResult<[u8; 32]> {
    match custom_hex {
        Some(h) if !h.trim().is_empty() => decode_xonly_hex(h),
        _ => Err(
            "an explicit external resolver oracle_pubkey_hex is required; Covex holds no oracle key"
                .to_string(),
        ),
    }
}

/// Accept legacy JSON numbers (including exponent notation) and decimal
/// strings. Read the original token so an adjacent sompi is never rounded
/// away in an intermediate f64. Legacy response numbers are display-only.
fn deploy_stake_sompi(raw: &serde_json::value::RawValue) -> BResult<u64> {
    use kaspa_consensus_core::constants::MAX_SOMPI;
    const FORMAT: &str =
        "Enter stake_kas as a positive KAS amount with at most eight decimal places.";
    const RANGE: &str = "The stake must be between one sompi and the maximum KAS supply.";
    let token = raw.get();
    if token.len() > 128 {
        return Err(FORMAT.into());
    }
    let decoded;
    let text = if token.starts_with('"') {
        decoded = serde_json::from_str::<String>(token).map_err(|_| FORMAT)?;
        decoded.trim()
    } else {
        token
    };
    let (mantissa, exponent) = match text.split_once(['e', 'E']) {
        Some((base, power)) => (base, power.parse::<i16>().map_err(|_| FORMAT)? as i32),
        None => (text, 0),
    };
    let (whole, fraction) = match mantissa.split_once('.') {
        Some((_, "")) => return Err(FORMAT.into()),
        Some(fields) => fields,
        None => (mantissa, ""),
    };
    if whole.is_empty()
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return Err(FORMAT.into());
    }
    let digits = format!("{whole}{fraction}");
    let digits = digits.trim_start_matches('0');
    let significant = digits.trim_end_matches('0');
    if significant.is_empty() {
        return Err(RANGE.into());
    }
    let scale = 8 + exponent - fraction.len() as i32 + (digits.len() - significant.len()) as i32;
    if scale < 0 {
        return Err(FORMAT.into());
    }
    significant
        .parse::<u64>()
        .ok()
        .and_then(|n| n.checked_mul(10_u64.checked_pow(scale as u32)?))
        .filter(|&n| n <= MAX_SOMPI)
        .ok_or_else(|| RANGE.to_string())
}

#[cfg(test)]
#[test]
fn exact_deploy_stake_accepts_numbers_and_strings_without_sompi_rounding() {
    let parse = |text: &str| {
        let raw: Box<serde_json::value::RawValue> = serde_json::from_str(text).unwrap();
        deploy_stake_sompi(&raw)
    };
    for (text, expected) in [
        ("1", 100_000_000),
        ("1.0", 100_000_000),
        ("1e-8", 1),
        ("0.0000000100", 1),
        ("1.23E+1", 1_230_000_000),
        ("90071992.54740993", 9_007_199_254_740_993),
        ("29000000000", 2_900_000_000_000_000_000),
    ] {
        assert_eq!(parse(text), Ok(expected));
        assert_eq!(parse(&format!("\"{text}\"")), Ok(expected));
    }
    for text in [
        "0",
        "-1",
        "1e-9",
        "2.000000001",
        "0.000000005",
        "1e9999",
        "29000000000.00000001",
        "null",
        "true",
        "[]",
        "{}",
        r#""NaN""#,
        r#""2..1""#,
    ] {
        assert!(parse(text).is_err(), "{text}");
    }
}

#[derive(Deserialize)]
pub struct P2shDeployRequest {
    #[serde(default = "default_network")]
    pub network: String,
    pub deployer_addr: String,
    #[serde(default)]
    pub private_key_hex: String,
    #[serde(default)]
    pub use_dev_mode: bool,
    /// Amount of KAS to LOCK into the P2SH covenant (genuinely script-locked).
    pub stake_kas: Box<serde_json::value::RawValue>,
    pub redeem: RedeemSpec,
}

/// GAP 3 (single source of truth for the deployable redeem-kind set): the ONE parser both deploy
/// handlers call to turn a `RedeemSpec` into a `RedeemKind` enum
/// value. Before this, the custodial dev path (`p2sh_deploy_handler`) and the non-custodial wallet
/// path (`build_redeem_from_spec`) had DISJOINT, hand-maintained match statements, so a kind could
/// be deployable on one path and unknown on the other, and the catalog advertised oracle_*_refundable
/// kinds that deployed through NEITHER. Routing both handlers through this function makes the
/// deployable set IDENTICAL regardless of path (a UNION of everything either path supported, plus
/// the two refundable kinds the catalog already advertises and whose redeem-script/enum/spend
/// support already exist).
///
/// `owner_xonly` is the deployer's own x-only key (the default single-signer / refund / winner key).
/// `dev_xonly` is `Some(&[k1, k2, ...])` only for the custodial dev-mode path (the two dev wallets'
/// x-only pubkeys, pre-derived); it is `None` for the wallet path, so the dev fallbacks error exactly
/// as the old wallet builder did when explicit pubkeys were omitted. The parser is network-blind:
/// the mainnet / activation gates that need the request context (the shared oracle freeze,
/// binary_oracle_select external-hash, mainnet_covenants_enabled) stay in the HANDLERS and run
/// BEFORE it.
///
/// The kind STRINGS persisted with the covenant come from `RedeemKind::kind_str()` (the single
/// source of truth), which is byte-identical to the strings both old paths produced, so existing
/// rows keep round-tripping through the spend path's `SpendKind::parse`.
/// The 32-byte hash a hashlock or HTLC stores. hash_hex is that commitment.
/// preimage_hex is hashed when a client still sends the secret. Both may be
/// present only when they name the same hash.
fn lock_commitment(
    kind: &str,
    hash_hex: Option<&str>,
    preimage_hex: Option<&str>,
) -> BResult<[u8; 32]> {
    let posted = match hash_hex.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => {
            let bytes = hex::decode(value).map_err(|err| format!("bad hash_hex: {err}"))?;
            if bytes.len() != 32 {
                return Err("hash_hex must be 32 bytes".to_string());
            }
            let mut hash = [0u8; 32];
            hash.copy_from_slice(&bytes);
            Some(hash)
        }
        None => None,
    };
    let from_preimage = match preimage_hex
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(value) => {
            let preimage = hex::decode(value).map_err(|err| format!("bad preimage_hex: {err}"))?;
            Some(blake2b256(&preimage))
        }
        None => None,
    };
    match (posted, from_preimage) {
        (Some(hash), Some(hashed)) if hash != hashed => Err(format!(
            "{kind} hash_hex does not match blake2b256 of preimage_hex"
        )),
        (Some(hash), _) => Ok(hash),
        (None, Some(hashed)) => Ok(hashed),
        (None, None) => Err(format!("{kind} requires hash_hex or preimage_hex")),
    }
}

fn parse_redeem_spec(
    spec: &RedeemSpec,
    owner_xonly: &[u8; 32],
    dev_xonly: Option<&[[u8; 32]]>,
) -> BResult<RedeemKind> {
    let xonly = *owner_xonly;
    // Resolve [a, b] player/member keys for a 2-party kind: explicit pubkeys_hex win; else the two
    // dev wallets (custodial dev-mode only); else a clear error. Mirrors the per-arm logic verbatim.
    let two_party = |what: &str| -> BResult<([u8; 32], [u8; 32])> {
        if let Some(pks) = &spec.pubkeys_hex {
            if pks.len() >= 2 {
                Ok((decode_xonly_hex(&pks[0])?, decode_xonly_hex(&pks[1])?))
            } else {
                Err(format!("{what} needs pubkeys_hex=[a, b]"))
            }
        } else if let Some(dk) = dev_xonly {
            if dk.len() >= 2 {
                Ok((dk[0], dk[1]))
            } else {
                Err(format!("{what} dev mode needs two dev wallets"))
            }
        } else {
            Err(format!(
                "{what} requires pubkeys_hex=[a, b] (or use_dev_mode)"
            ))
        }
    };
    match spec.kind.as_str() {
        "singlesig" => Ok(RedeemKind::SingleSig { xonly_pubkey: xonly }),
        "hashlock" => {
            let hash = lock_commitment("hashlock", spec.hash_hex.as_deref(), spec.preimage_hex.as_deref())?;
            Ok(RedeemKind::HashLock {
                hash,
                xonly_pubkey: xonly,
            })
        }
        "timelock" => {
            let lock_daa = spec.lock_daa.ok_or("timelock requires lock_daa")?;
            Ok(RedeemKind::Timelock {
                lock_daa,
                xonly_pubkey: xonly,
            })
        }
        "multisig" => {
            let pubkeys: Vec<[u8; 32]> = if let Some(pks) = &spec.pubkeys_hex {
                let mut v = Vec::new();
                for p in pks {
                    v.push(decode_xonly_hex(p)?);
                }
                v
            } else if let Some(dk) = dev_xonly {
                dk.to_vec()
            } else {
                return Err(
                    "multisig requires pubkeys_hex (or use_dev_mode for the two dev wallets)".into(),
                );
            };
            let required = spec.required.unwrap_or(pubkeys.len());
            Ok(RedeemKind::Multisig { pubkeys, required })
        }
        "htlc" => {
            let hash = lock_commitment("htlc", spec.hash_hex.as_deref(), spec.preimage_hex.as_deref())?;
            let lock_daa = spec.lock_daa.ok_or("htlc requires lock_daa (refund deadline)")?;
            // receiver (claim) and sender (refund) pubkeys: explicit, or dev wallets (receiver=dev
            // wallet 2, sender=dev wallet 1, matching the old per-arm dev mapping).
            let (receiver, sender) = if let (Some(r), Some(s)) =
                (&spec.receiver_pubkey_hex, &spec.sender_pubkey_hex)
            {
                (decode_xonly_hex(r)?, decode_xonly_hex(s)?)
            } else if let Some(dk) = dev_xonly {
                if dk.len() >= 2 {
                    (dk[1], dk[0])
                } else {
                    return Err("htlc dev mode needs two dev wallets".into());
                }
            } else {
                return Err(
                    "htlc requires receiver_pubkey_hex + sender_pubkey_hex (or use_dev_mode)".into(),
                );
            };
            Ok(RedeemKind::Htlc {
                hash,
                receiver_pubkey: receiver,
                lock_daa,
                sender_pubkey: sender,
            })
        }
        "oracle_enforced" => {
            let oracle = resolve_oracle_xonly(&spec.oracle_pubkey_hex)?;
            Ok(RedeemKind::OracleEnforced {
                oracle,
                winner: xonly,
            })
        }
        "oracle_escrow" => {
            let oracle = resolve_oracle_xonly(&spec.oracle_pubkey_hex)?;
            let (pa, pb) = two_party("oracle_escrow")?;
            Ok(RedeemKind::OracleEscrow {
                oracle,
                player_a: pa,
                player_b: pb,
            })
        }
        // GAP 3: oracle_enforced_refundable / oracle_escrow_refundable are advertised by the catalog
        // and fully supported by RedeemKind + redeem_script + SpendKind::parse, but were deployable
        // through NEITHER handler. Wire them here so the catalog stops advertising undeployable kinds.
        // They wrap the existing oracle 2-of-2 / escrow with a CSV refund tail (refund defaults to the
        // deployer; min_sequence from lock_daa).
        "oracle_enforced_refundable" => {
            let oracle = resolve_oracle_xonly(&spec.oracle_pubkey_hex)?;
            let min_sequence = spec
                .lock_daa
                .ok_or("oracle_enforced_refundable requires lock_daa (the CSV refund min_sequence)")?;
            let refund = match &spec.refund_pubkey_hex {
                Some(h) if !h.trim().is_empty() => decode_xonly_hex(h)?,
                _ => xonly,
            };
            Ok(RedeemKind::OracleEnforcedRefundable {
                oracle,
                winner: xonly,
                min_sequence,
                refund,
            })
        }
        "oracle_escrow_refundable" => {
            let oracle = resolve_oracle_xonly(&spec.oracle_pubkey_hex)?;
            let (pa, pb) = two_party("oracle_escrow_refundable")?;
            let min_sequence = spec
                .lock_daa
                .ok_or("oracle_escrow_refundable requires lock_daa (the CSV refund min_sequence)")?;
            let refund = match &spec.refund_pubkey_hex {
                Some(h) if !h.trim().is_empty() => decode_xonly_hex(h)?,
                _ => xonly,
            };
            Ok(RedeemKind::OracleEscrowRefundable {
                oracle,
                player_a: pa,
                player_b: pb,
                min_sequence,
                refund,
            })
        }
        "channel" => {
            let (p1k, p2k) = two_party("channel")?;
            let lock_daa = spec
                .lock_daa
                .ok_or("channel requires lock_daa (the refund deadline)")?;
            Ok(RedeemKind::Channel {
                p1: p1k,
                p2: p2k,
                lock_daa,
            })
        }
        "deadman" => {
            let heir = if let Some(pks) = &spec.pubkeys_hex {
                match pks.first() {
                    Some(h) => decode_xonly_hex(h)?,
                    None => return Err("deadman requires pubkeys_hex=[heir]".into()),
                }
            } else if let Some(dk) = dev_xonly {
                if dk.len() >= 2 {
                    dk[1]
                } else {
                    return Err("deadman dev mode needs the 2nd dev wallet".into());
                }
            } else {
                return Err(
                    "deadman requires pubkeys_hex=[heir] (or use_dev_mode for the 2nd dev wallet)"
                        .into(),
                );
            };
            let lock_daa = spec
                .lock_daa
                .ok_or("deadman requires lock_daa (the inheritance deadline)")?;
            Ok(RedeemKind::Deadman {
                owner: xonly,
                heir,
                lock_daa,
            })
        }
        "relative_timelock" => {
            let min_sequence = spec
                .lock_daa
                .ok_or("relative_timelock requires lock_daa (used as min_sequence)")?;
            Ok(RedeemKind::RelativeTimelock {
                min_sequence,
                xonly_pubkey: xonly,
            })
        }
        "timedecay" => {
            let pubkeys: Vec<[u8; 32]> = if let Some(pks) = &spec.pubkeys_hex {
                let mut v = Vec::new();
                for p in pks {
                    v.push(decode_xonly_hex(p)?);
                }
                v
            } else if let Some(dk) = dev_xonly {
                dk.to_vec()
            } else {
                return Err(
                    "timedecay requires pubkeys_hex (or use_dev_mode for the two dev wallets)".into(),
                );
            };
            let req_now = spec.required.unwrap_or(pubkeys.len());
            let req_after = spec
                .req_after
                .ok_or("timedecay requires req_after (the relaxed threshold valid after lock_daa)")?;
            let lock_daa = spec
                .lock_daa
                .ok_or("timedecay requires lock_daa (when the relaxed threshold activates)")?;
            if req_after == 0 || req_now == 0 || req_after > pubkeys.len() || req_now > pubkeys.len()
            {
                return Err("timedecay thresholds must satisfy 0 < req_after,req_now <= n".into());
            }
            Ok(RedeemKind::TimeDecay {
                pubkeys,
                req_now,
                req_after,
                lock_daa,
            })
        }
        "parimutuel_bid" => {
            let decode32 = |s: &str, what: &str| -> BResult<[u8; 32]> {
                match hex::decode(s.trim()) {
                    Ok(b) if b.len() == 32 => {
                        let mut a = [0u8; 32];
                        a.copy_from_slice(&b);
                        Ok(a)
                    }
                    Ok(_) => Err(format!("{what} must be 32 bytes (64 hex chars)")),
                    Err(e) => Err(format!("bad {what}: {e}")),
                }
            };
            let ha = spec.hash_a_hex.as_deref().ok_or("parimutuel_bid needs hash_a_hex")?;
            let hb = spec.hash_b_hex.as_deref().ok_or("parimutuel_bid needs hash_b_hex")?;
            let parts = spec.participants.as_ref().ok_or("parimutuel_bid needs participants")?;
            let read_leg = |x: &serde_json::Value| -> BResult<crate::parimutuel_script::Leg> {
                let xh = x.get("xonly_hex").and_then(|v| v.as_str()).ok_or("participant xonly")?;
                let st = x.get("stake_sompi").and_then(|v| v.as_u64())
                    .or_else(|| x.get("stake_sompi").and_then(|v| v.as_i64()).map(|n| n as u64))
                    .ok_or("participant stake")?;
                Ok(crate::parimutuel_script::Leg { xonly: decode32(xh, "participant xonly")?, stake: st })
            };
            let mut yes = Vec::new();
            let mut no = Vec::new();
            if let Some(arr) = parts.as_array() {
                for l in arr {
                    let side = l.get("side").and_then(|v| v.as_u64()).unwrap_or(0);
                    let leg = read_leg(l)?;
                    if side == 0 { yes.push(leg); } else { no.push(leg); }
                }
            } else {
                for l in parts.get("yes").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
                    yes.push(read_leg(&l)?);
                }
                for l in parts.get("no").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
                    no.push(read_leg(&l)?);
                }
            }
            yes = crate::parimutuel_script::sort_legs(yes);
            no = crate::parimutuel_script::sort_legs(no);
            let owner = if let Some(r) = &spec.refund_pubkey_hex {
                decode_xonly_hex(r)?
            } else { xonly };
            let side = spec.side.unwrap_or(0);
            let stake = spec.stake_sompi.unwrap_or(0);
            let fee_pk = match &spec.fee_to_pubkey_hex {
                Some(h) if !h.trim().is_empty() => decode_xonly_hex(h)?,
                _ => xonly,
            };
            let min_sequence = spec.lock_daa.ok_or("parimutuel_bid requires lock_daa (CSV refund)")?;
            Ok(RedeemKind::ParimutuelBid {
                params: crate::parimutuel_script::ParimutuelParams {
                    owner,
                    side,
                    stake_sompi: stake,
                    h_a: decode32(ha, "hash_a_hex")?,
                    h_b: decode32(hb, "hash_b_hex")?,
                    yes,
                    no,
                    fee_bps: spec.fee_bps.unwrap_or(200),
                    tx_fee_sompi: spec.fee_sompi.unwrap_or(1_000_000),
                    fee_pk,
                    min_sequence,
                },
            })
        }
        "binary_oracle_select" => {
            let decode32 = |s: &str, what: &str| -> BResult<[u8; 32]> {
                match hex::decode(s.trim()) {
                    Ok(b) if b.len() == 32 => {
                        let mut a = [0u8; 32];
                        a.copy_from_slice(&b);
                        Ok(a)
                    }
                    Ok(_) => Err(format!("{what} must be 32 bytes (64 hex chars)")),
                    Err(e) => Err(format!("bad {what}: {e}")),
                }
            };
            let (h_a, h_b) = match (&spec.hash_a_hex, &spec.hash_b_hex) {
                (Some(ha), Some(hb)) => (decode32(ha, "hash_a_hex")?, decode32(hb, "hash_b_hex")?),
                _ => {
                    let pa_hex = spec.preimage_hex.as_ref().ok_or(
                        "binary_oracle_select requires hash_a_hex+hash_b_hex (commit to the resolver's published hashes) or preimage_hex+preimage_b_hex",
                    )?;
                    let pb_hex = spec.preimage_b_hex.as_ref().ok_or(
                        "binary_oracle_select requires hash_a_hex+hash_b_hex or preimage_hex+preimage_b_hex (outcome B secret)",
                    )?;
                    let pa = hex::decode(pa_hex.trim())
                        .map_err(|e| format!("bad preimage_hex: {e}"))?;
                    let pb = hex::decode(pb_hex.trim())
                        .map_err(|e| format!("bad preimage_b_hex: {e}"))?;
                    (blake2b256(&pa), blake2b256(&pb))
                }
            };
            let (winner_a, winner_b) = two_party("binary_oracle_select")?;
            let refund = if let Some(r) = &spec.refund_pubkey_hex {
                decode_xonly_hex(r)?
            } else {
                xonly
            };
            let min_sequence = spec
                .lock_daa
                .ok_or("binary_oracle_select requires lock_daa (used as the CSV refund min_sequence)")?;
            Ok(RedeemKind::BinaryOracleSelect {
                h_a,
                winner_a,
                h_b,
                winner_b,
                min_sequence,
                refund,
            })
        }
        "conditional_pool" => {
            let decode32 = |s: &str, what: &str| -> BResult<[u8; 32]> {
                match hex::decode(s.trim()) {
                    Ok(b) if b.len() == 32 => {
                        let mut a = [0u8; 32];
                        a.copy_from_slice(&b);
                        Ok(a)
                    }
                    Ok(_) => Err(format!("{what} must be 32 bytes (64 hex chars)")),
                    Err(e) => Err(format!("bad {what}: {e}")),
                }
            };
            let (h_a, h_b) = match (&spec.hash_a_hex, &spec.hash_b_hex) {
                (Some(ha), Some(hb)) => (decode32(ha, "hash_a_hex")?, decode32(hb, "hash_b_hex")?),
                _ => {
                    return Err(
                        "conditional_pool requires hash_a_hex+hash_b_hex (the resolver's published hashes)".into(),
                    );
                }
            };
            let side = spec.side.unwrap_or(0);
            if side > 1 {
                return Err("conditional_pool side must be 0 (YES) or 1 (NO)".into());
            }
            let fee_pk = if let Some(h) = &spec.winner_pubkey_hex {
                if !h.trim().is_empty() {
                    decode_xonly_hex(h)?
                } else {
                    xonly
                }
            } else {
                xonly
            };
            let fee = spec.fee_sompi.unwrap_or(600_000);
            let min_sequence = spec.lock_daa.ok_or(
                "conditional_pool requires lock_daa (CSV refund delay if the resolver stays silent)",
            )?;
            Ok(RedeemKind::ConditionalPool {
                owner: xonly,
                side,
                h_a,
                h_b,
                fee_pk,
                fee_sompi: fee,
                min_sequence,
            })
        }
        "zk_market_escrow" => {
            let vk_h = spec.vk_hex.as_deref().filter(|h| !h.trim().is_empty())
                .ok_or("zk_market_escrow needs vk_hex")?;
            let vk = hex::decode(vk_h.trim()).map_err(|e| format!("vk_hex: {e}"))?;
            if vk.is_empty() {
                return Err("zk_market_escrow vk_hex is empty".into());
            }
            let mut public_inputs: Vec<[u8; 32]> = Vec::new();
            if let Some(list) = &spec.public_inputs_hex {
                for (i, h) in list.iter().enumerate() {
                    public_inputs.push(decode_xonly_hex(h).map_err(|e| format!("public_inputs_hex[{i}]: {e}"))?);
                }
            }
            let fee_to = match &spec.fee_to_pubkey_hex {
                Some(h) if !h.trim().is_empty() => decode_xonly_hex(h)?,
                _ => xonly,
            };
            let refund = match &spec.refund_pubkey_hex {
                Some(h) if !h.trim().is_empty() => decode_xonly_hex(h)?,
                _ => xonly,
            };
            let min_sequence = spec.lock_daa.ok_or("zk_market_escrow requires lock_daa (CSV timeout)")?;
            let tx_fee = spec.fee_sompi.unwrap_or(50_000_000);
            if tx_fee < 30_000_000 {
                return Err(
                    "zk_market_escrow fee_sompi must cover Groth16 spend mass (at least 0.3 KAS / 30000000 sompi)".into(),
                );
            }
            Ok(RedeemKind::ZkMarketEscrow {
                vk,
                public_inputs,
                fee_to_pubkey: fee_to,
                tx_fee_sompi: tx_fee,
                min_sequence,
                refund,
            })
        }

        "zk_chess_event" => {
            let p1_s = spec.p1_pubkey_hex.as_deref().filter(|h| !h.trim().is_empty())
                .or_else(|| spec.pubkeys_hex.as_ref().and_then(|v| v.first()).map(|s| s.as_str()))
                .ok_or("zk_chess_event needs p1_pubkey_hex")?;
            let p2_s = spec.p2_pubkey_hex.as_deref().filter(|h| !h.trim().is_empty())
                .or_else(|| spec.pubkeys_hex.as_ref().and_then(|v| v.get(1)).map(|s| s.as_str()))
                .ok_or("zk_chess_event needs p2_pubkey_hex")?;
            let mid = spec.match_id_hex.as_deref().filter(|h| !h.trim().is_empty())
                .or(spec.hash_a_hex.as_deref())
                .ok_or("zk_chess_event needs match_id_hex")?;
            let min_sequence = spec.lock_daa.ok_or("zk_chess_event requires lock_daa (CSV timeout)")?;
            let stake = spec.stake_sompi.filter(|s| *s > 0).ok_or("zk_chess_event requires stake_sompi")?;
            Ok(RedeemKind::ZkChessEvent {
                match_id: decode_xonly_hex(mid)?,
                p1: decode_xonly_hex(p1_s)?,
                p2: decode_xonly_hex(p2_s)?,
                stake_sompi: stake,
                min_sequence,
                fee_sompi: spec.fee_sompi.unwrap_or(0),
            })
        }
        "winner_bound" => {
            kip10_introspection_available()?;
            let winner = match &spec.winner_pubkey_hex {
                Some(h) if !h.trim().is_empty() => decode_xonly_hex(h)?,
                _ => xonly,
            };
            let fee = spec.fee_sompi.unwrap_or(TX_FEE);
            if fee >= i64::MAX as u64 {
                return Err("fee_sompi exceeds the signed-amount range".into());
            }
            let require_sig = spec.require_sig.unwrap_or(true);
            Ok(RedeemKind::WinnerTakesAllBound {
                winner,
                fee_sompi: fee,
                require_sig,
            })
        }
        "escrow_bound" => {
            kip10_introspection_available()?;
            let (party_a, party_b) = two_party("escrow_bound")?;
            let fee = spec.fee_sompi.unwrap_or(TX_FEE);
            if fee >= i64::MAX as u64 {
                return Err("fee_sompi exceeds the signed-amount range".into());
            }
            let min_sequence = spec
                .lock_daa
                .ok_or("escrow_bound requires lock_daa (the CSV refund min_sequence)")?;
            let refund = match &spec.refund_pubkey_hex {
                Some(h) if !h.trim().is_empty() => decode_xonly_hex(h)?,
                _ => xonly,
            };
            Ok(RedeemKind::EscrowBound {
                party_a,
                party_b,
                fee_sompi: fee,
                min_sequence,
                refund,
            })
        }
        "keep" => {
            let fee = spec.fee_sompi.unwrap_or(crate::continuation::KEEP_FEE_SOMPI);
            Ok(RedeemKind::Keep {
                owner: xonly,
                fee_sompi: fee,
            })
        }
        "whitelist" => {
            let fee = spec.fee_sompi.unwrap_or(crate::continuation::KEEP_FEE_SOMPI);
            let listed = spec
                .pubkeys_hex
                .as_ref()
                .ok_or("whitelist requires pubkeys_hex")?;
            let mut recipients = Vec::with_capacity(listed.len());
            for key in listed {
                recipients.push(decode_xonly_hex(key)?);
            }
            Ok(RedeemKind::Whitelist {
                owner: xonly,
                recipients,
                fee_sompi: fee,
            })
        }
        other => Err(format!(
            "unknown redeem kind '{other}' (singlesig|hashlock|timelock|multisig|htlc|oracle_enforced|oracle_escrow|oracle_enforced_refundable|oracle_escrow_refundable|channel|deadman|relative_timelock|timedecay|binary_oracle_select|parimutuel_bid|winner_bound|escrow_bound|keep|whitelist)"
        )),
    }
}

/// POST /covenant/p2sh/deploy - lock `stake_kas` into a real P2SH covenant.
pub async fn p2sh_deploy_handler(
    Extension(db): Extension<db::Db>,
    Json(req): Json<P2shDeployRequest>,
) -> Json<serde_json::Value> {
    let err = |m: String| Json(serde_json::json!({ "success": false, "error": m }));

    let is_mainnet = is_mainnet(&req.network);
    // GATE parity (MP-6, defense-in-depth): the wallet deploy path gates every mainnet
    // deploy behind the Toccata activation flag (prepare_deploy_handler). The custodial path
    // is unreachable on mainnet today (key resolution rejects dev-mode and raw keys there),
    // but a future change must never let it fund a mainnet covenant while the flag is off.
    // Mirror the same fail-closed gate at the top so the two handlers stay in lockstep.
    if is_mainnet && !crate::crawler::mainnet_covenants_enabled() {
        return err("mainnet covenants activate at the Toccata hard fork (set COVEX_MAINNET_COVENANTS_ENABLED=true once it is live). Deploy on a testnet until then.".into());
    }
    // GATE 2 (trustless-by-removal): oracle-enforced / oracle-escrow covenants still put
    // the disclosed oracle key in the payout path, so they are NOT yet removable from the
    // money path. Refuse to fund them for value on mainnet until the trustless rebuild
    // (player 2-of-2 state channels / k-of-n oracle) lands. The deterministic primitives
    // (singlesig/hashlock/timelock/multisig/htlc), which the user's own wallet redeems
    // with no Covex key, are unaffected. Testnets stay open for development. The check is
    // the SHARED oracle_kinds_frozen_on_mainnet, so this path and prepare_deploy_handler
    // cannot drift apart (a structural test pins both call sites ahead of the parser).
    if let Err(e) = oracle_kinds_frozen_on_mainnet(&req.network, &req.redeem.kind) {
        return err(e);
    }
    // FAIL-CLOSED (fund-stranding): mirror of the wallet-path freeze in
    // prepare_deploy_handler. The wallet assembler can build both rungs, and the consensus
    // test accepts those scripts. Mainnet stays frozen until a coin spends each rung.
    if is_mainnet && req.redeem.kind == "timedecay" {
        return err("timedecay covenants are frozen on mainnet: no wallet spend path can redeem them yet, so locked funds would be stranded. Deploy on a testnet while the timedecay spend assembler is completed, or use timelock/multisig on mainnet.".into());
    }
    // binary_oracle_select has two ways to set the branch hashes: commit to an EXTERNAL resolver's
    // PUBLISHED hashes (hash_a_hex+hash_b_hex), or derive them from preimages the DEPLOYER supplies.
    // The preimage path lets the market creator learn both secrets and pick which legitimate winner
    // gets paid (acts as the oracle). That is fine for testnet development, but on mainnet real money
    // must bind to an external resolver so the creator cannot self-resolve. Force the external path.
    if is_mainnet
        && req.redeem.kind.starts_with("binary_oracle_select")
        && !(req.redeem.hash_a_hex.is_some() && req.redeem.hash_b_hex.is_some())
    {
        return err("binary_oracle_select on mainnet must commit to an external resolver's published hashes (hash_a_hex + hash_b_hex). The preimage_hex/preimage_b_hex path lets the market creator self-resolve and is disabled on mainnet.".into());
    }

    let (seckey, deployer_addr_str) = match resolve_signing_key(
        &req.network,
        &req.deployer_addr,
        &req.private_key_hex,
        req.use_dev_mode,
    ) {
        Ok(v) => v,
        Err(e) => return err(e),
    };

    // Redeem pubkey = the deployer's own key (so the deployer can redeem).
    let xonly = match xonly_from_seckey(&seckey) {
        Ok(x) => x,
        Err(e) => return err(e),
    };
    // GAP 3: route the custodial dev path through the SHARED parser (the single source of truth).
    // In dev mode, pre-derive the two dev wallets' x-only pubkeys so the shared parser's dev
    // fallbacks resolve exactly as the old per-arm `dev_keys`/`xonly_from_seckey` logic did; outside
    // dev mode pass None so explicit pubkeys are required (unchanged behavior).
    let dev_xonly: Option<Vec<[u8; 32]>> = if req.use_dev_mode {
        match dev_keys(&req.network) {
            Ok(ks) => {
                let mut v = Vec::with_capacity(ks.len());
                for k in &ks {
                    match xonly_from_seckey(k) {
                        Ok(x) => v.push(x),
                        Err(e) => return err(e),
                    }
                }
                Some(v)
            }
            Err(e) => return err(e),
        }
    } else {
        None
    };
    let kind: RedeemKind = match parse_redeem_spec(&req.redeem, &xonly, dev_xonly.as_deref()) {
        Ok(k) => k,
        Err(e) => return err(e),
    };

    let redeem = match kind.redeem_script() {
        Ok(r) => r,
        Err(e) => return err(e),
    };
    let redeem_kind = kind.kind_str();

    let p2sh_spk = p2sh_script_pubkey(&redeem);
    let p2sh_addr = match p2sh_address(&redeem, prefix_for_network(&req.network)) {
        Ok(a) => a.to_string(),
        Err(e) => return err(e),
    };

    let stake_sompi = match deploy_stake_sompi(&req.stake_kas) {
        Ok(amount) => amount,
        Err(message) => return err(message),
    };
    let baked = match &kind {
        RedeemKind::Keep { fee_sompi, .. } | RedeemKind::Whitelist { fee_sompi, .. } => {
            Some(*fee_sompi)
        }
        _ => None,
    };
    if let Some(fee_sompi) = baked {
        if let Err(e) = crate::continuation::keep_stake_covers_fee(stake_sompi, fee_sompi) {
            return err(e);
        }
    }

    let client = match client_for_network(&req.network).await {
        Ok(c) => c,
        Err(e) => return err(e),
    };
    let deployer_addr = match Address::try_from(deployer_addr_str.as_str()) {
        Ok(a) => a,
        Err(e) => return err(format!("invalid deployer address: {e}")),
    };
    let utxos = match client
        .get_utxos_by_addresses(vec![deployer_addr.clone()])
        .await
    {
        Ok(u) => u,
        Err(e) => return err(format!("UTXO fetch failed: {e}")),
    };
    if utxos.is_empty() {
        return err("no UTXOs for deployer address".into());
    }

    // Select as many of the deployer's UTXOs as the stake + (mass-scaled) fee needs,
    // largest-first. The lockable amount is now bounded only by the deployer's TOTAL
    // balance, not their single biggest coin. All selected UTXOs are the deployer's own
    // P2PK, so the one deployer key signs every input (sign_with_multiple_v2 below).
    let (selected, fee) =
        match select_utxos_with_fee(&utxos, stake_sompi, 1, 34 + redeem.len() as u64, |u| {
            u.utxo_entry.amount
        }) {
            Ok(v) => v,
            Err(e) => return err(e),
        };
    let Some(total_input) = selected
        .iter()
        .try_fold(0u64, |sum, u| sum.checked_add(u.utxo_entry.amount))
    else {
        return err("The input total exceeds the supported sompi range.".into());
    };
    let deployer_script = selected[0].utxo_entry.script_public_key.clone();
    let Some(mut change) = total_input
        .checked_sub(stake_sompi)
        .and_then(|v| v.checked_sub(fee))
    else {
        return err("The selected inputs cannot cover the amount and fee.".into());
    };
    // Fold a dust-sized change back into the fee rather than emitting an unspendable output.
    if change > 0 && change < DUST_THRESHOLD {
        change = 0;
    }

    // Output 0 = stake LOCKED to the P2SH script. Output 1 (optional) = change to deployer.
    let mut outputs = vec![TransactionOutput {
        value: stake_sompi,
        script_public_key: p2sh_spk,
    }];
    if change > 0 {
        outputs.push(TransactionOutput {
            value: change,
            script_public_key: deployer_script,
        });
    }

    // One input per selected UTXO; each is the deployer's P2PK so sig_op_count = 1.
    let inputs: Vec<TransactionInput> = selected
        .iter()
        .map(|u| TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: u.outpoint.transaction_id,
                index: u.outpoint.index,
            },
            signature_script: vec![],
            sequence: 0,
            sig_op_count: 1,
        })
        .collect();

    // A non-empty payload is REQUIRED: the TN12 node hashes the payload into each
    // input's sighash, so an empty payload yields a "false stack entry" signature
    // mismatch (see vendor/kaspa-consensus-core sighash::payload_hash). The envelope
    // is the aa20 P2SH marker followed by the locked redeem-script hash, which also
    // makes the covenant discoverable by the crawler's payload-prefix scan.
    let mut deploy_payload = vec![0xaa, 0x20];
    deploy_payload.extend_from_slice(&blake2b256(&redeem));
    // TRUSTLESS RECOVERY (full fix for the "redeem unrecoverable if the server vanishes"
    // gap): embed the FULL redeem script on-chain, immediately after the aa20<hash>
    // marker. The redeem is NOT a secret - it is required to spend and is safe to publish
    // - so embedding it means a holder can reconstruct and wallet-sign their spend from
    // the CHAIN ALONE, with no Covex server and no saved deploy response. Recovery format:
    //   payload[0..2]   = 0xaa 0x20 (the existing P2SH discovery marker)
    //   payload[2..34]  = blake2b256(redeem)
    //   payload[34..]   = the redeem script (validate blake2b256 of it equals [2..34])
    // The marker/prefix is unchanged so crawler discovery still works, and the P2SH
    // address is derived from the hash, so the locked funds are completely unaffected.
    deploy_payload.extend_from_slice(&redeem);
    let unsigned = Transaction::new_non_finalized(
        0,
        inputs,
        outputs,
        0,
        SubnetworkId::from_bytes([0u8; 20]),
        0,
        deploy_payload,
    );
    // One entry per input, in the SAME order as `inputs` (both derive from `selected`).
    let entries: Vec<UtxoEntry> = selected
        .iter()
        .map(|u| UtxoEntry {
            amount: u.utxo_entry.amount,
            script_public_key: u.utxo_entry.script_public_key.clone(),
            block_daa_score: u.utxo_entry.block_daa_score,
            is_coinbase: u.utxo_entry.is_coinbase,
        })
        .collect();
    let signable = SignableTransaction::with_entries(unsigned, entries);
    // The same deployer key signs EVERY input (all selected UTXOs are the deployer's own
    // P2PK); sign_with_multiple_v2 signs each input whose script matches the supplied key.
    let signed = match sign_with_multiple_v2(signable, &[seckey]).fully_signed() {
        Ok(tx) => tx,
        Err(e) => return err(format!("signing failed: {e:?}")),
    };
    let mut signed = signed;
    signed.tx.finalize();
    let rpc_tx = RpcTransaction::from(&signed.tx);

    if !crate::wrpc::paired_mainnet(&client).await {
        return Json(crate::node_status::freshness_refusal());
    }
    match client.submit_transaction(rpc_tx, false).await {
        Ok(tx_id) => {
            let tx_id_str = tx_id.to_string();
            let redeem_hex = hex::encode(&redeem);
            let _ = db::insert_p2sh_covenant(
                &db,
                &tx_id_str,
                &req.network,
                &p2sh_addr,
                &redeem_hex,
                &redeem_kind,
                stake_sompi,
                0,
                &deployer_addr_str,
            )
            .await;

            // Also index it as a covenant IMMEDIATELY (mirrors signer.rs) so real
            // script-enforced covenants show up in the explorer at once with their
            // honest on-chain label, instead of waiting for the crawler to walk to the
            // tip. The stored script_hex is the P2SH wrapper (aa20<hash>87), so
            // reality_for_script classifies it on-chain. id matches the crawler's
            // `<txid>:0` form so the later crawl upserts the same row.
            let p2sh_script_hex = hex::encode(p2sh_script_pubkey(&redeem).script());
            let cid = format!("{}:0", tx_id_str);
            let recv = serde_json::to_string(&vec![p2sh_addr.clone()]).unwrap_or_default();
            let ctype = format!("p2sh-{}", req.redeem.kind);
            // Honest description (roadmap B4/B6). Every kind except the parimutuel leg is a
            // pure script-enforced covenant, so the generic "Script-enforced" wording is true
            // for them. A binary_oracle_select leg's custody and payouts ARE on-chain, but
            // which branch wins is set by the secret the disclosed oracle reveals, so calling
            // it bare "Script-enforced" would hide that residue. State it plainly instead.
            let summary = if req.redeem.kind == "binary_oracle_select" {
                format!(
                    "Parimutuel market leg: two hashlock payout branches plus a CSV refund. \
                     Custody and payouts are on-chain; which branch wins is set by the secret \
                     the disclosed Covex oracle reveals. {} KAS locked",
                    crate::tier_intent::sompi_to_kas(stake_sompi)
                )
            } else {
                format!(
                    "Script-enforced {} covenant, {} KAS locked",
                    req.redeem.kind,
                    crate::tier_intent::sompi_to_kas(stake_sompi)
                )
            };
            let _ = db::insert_deployed_covenant(
                &db,
                &cid,
                &p2sh_addr,
                stake_sompi,
                &crate::compute_script_hash(&p2sh_script_hex),
                &p2sh_script_hex,
                &ctype,
                crate::covenant_catalog::category_for_deploy_kind(&req.redeem.kind),
                &deployer_addr_str,
                &summary,
                0,
                "EXPLORER",
                &summary,
                &recv,
                &req.network,
            )
            .await;
            // The type is what the deploy record says, not a byte-shape guess; say so.
            let _ = db::set_classification_source(&db, &cid, "deploy-record").await;
            info!(
                "P2SH covenant deployed: tx={} kind={} addr={} locked={} sompi",
                tx_id_str, redeem_kind, p2sh_addr, stake_sompi
            );
            Json(serde_json::json!({
                "success": true,
                "deploy_tx_id": tx_id_str,
                "p2sh_address": p2sh_addr,
                "redeem_script_hex": redeem_hex,
                "redeem_kind": redeem_kind,
                "outpoint": format!("{}:0", tx_id_str),
                "locked_sompi": stake_sompi,
                "locked_kas": stake_sompi as f64 / 100_000_000.0,
                "locked_kas_exact": crate::tier_intent::sompi_to_kas(stake_sompi),
                "enforcement_reality": "on-chain",
                "note": "Funds are locked to the script hash, not the deployer. Spend via POST /covenant/p2sh/spend."
            }))
        }
        Err(e) => err(format!("broadcast rejected: {e}")),
    }
}

#[derive(Deserialize)]
pub struct P2shSpendRequest {
    #[serde(default = "default_network")]
    pub network: String,
    /// The deploy tx id of the P2SH covenant to redeem.
    pub deploy_tx_id: String,
    #[serde(default)]
    pub private_key_hex: String,
    #[serde(default)]
    pub use_dev_mode: bool,
    /// Where the redeemed funds go.
    pub destination_addr: String,
    /// hashlock only: the preimage (hex) that satisfies the lock.
    #[serde(default)]
    pub preimage_hex: Option<String>,
    /// multisig only: the `required` member secret keys (hex), in pubkey order. If
    /// absent in dev mode, the two dev wallets are used.
    #[serde(default)]
    pub signer_keys_hex: Option<Vec<String>>,
    /// htlc only: "claim" (receiver reveals preimage) or "refund" (sender, after the
    /// timelock). Defaults to "claim". The signer key comes from private_key_hex or
    /// signer_keys_hex[0].
    #[serde(default)]
    pub htlc_mode: Option<String>,
    /// channel only: "cooperative" (both players co-sign the close, default) or "refund"
    /// (the funder reclaims via the timeout branch after lock_daa).
    #[serde(default)]
    pub channel_mode: Option<String>,
    /// timedecay only: "now" (the req_now-of-n IF branch, default) or "after" (the
    /// relaxed req_after-of-n ELSE branch, valid once lock_daa is reached).
    #[serde(default)]
    pub timedecay_mode: Option<String>,
    /// binary_oracle_select only: "reveal_a" (outcome A won, default) | "reveal_b"
    /// (outcome B won) | "refund" (no secret revealed, reclaim after the CSV delay).
    /// Reveal branches need preimage_hex (the revealed secret) and the winner's key.
    #[serde(default)]
    pub select_mode: Option<String>,
    /// UNIVERSAL INTERACTION (covenant NOT created on Covex): supply the redeem script
    /// (hex) that hashes to the on-chain P2SH, its kind (singlesig | hashlock |
    /// timelock:<daa> | multisig:<total> | htlc:<lock_daa>), and the funding outpoint
    /// index. The P2SH address is derived from the redeem, so a wrong script just fails
    /// the UTXO lookup. Used only when deploy_tx_id is not in our covenant DB.
    #[serde(default)]
    pub redeem_script_hex: Option<String>,
    #[serde(default)]
    pub redeem_kind: Option<String>,
    #[serde(default)]
    pub outpoint_index: Option<u32>,
}

fn reject_mainnet_server_signing(req: &P2shSpendRequest) -> BResult<()> {
    if !is_mainnet(&req.network) {
        return Ok(());
    }
    if req.use_dev_mode {
        return Err(
            "dev mode is disabled on mainnet; use the prepare/submit flow so signing stays in your wallet"
                .into(),
        );
    }
    let sends_raw_key = !req.private_key_hex.trim().is_empty()
        || req
            .signer_keys_hex
            .as_ref()
            .map(|keys| keys.iter().any(|key| !key.trim().is_empty()))
            .unwrap_or(false);
    if sends_raw_key {
        return Err("mainnet signing is non-custodial: do not send a private key to the server (private_key_hex or signer_keys_hex). Use the prepare/submit flow so your key signs in your browser.".into());
    }
    Ok(())
}

/// POST /covenant/p2sh/spend - redeem a P2SH covenant by satisfying its script.
pub async fn p2sh_spend_handler(
    Extension(db): Extension<db::Db>,
    Json(req): Json<P2shSpendRequest>,
) -> Json<serde_json::Value> {
    let err = |m: String| Json(serde_json::json!({ "success": false, "error": m }));

    // NON-CUSTODIAL KEYSTONE: never accept a raw MAINNET private key on the spend path either.
    // Mainnet redeem is non-custodial (the key signs the sighash in the browser); a raw mainnet
    // key here would be the backend half of a custody breach. This covers BOTH the single-key
    // arms (private_key_hex) and the multi-key arms (signer_keys_hex: multisig/timedecay/htlc/
    // channel/binary_oracle_select). Testnet dev/demo flows are unaffected.
    if let Err(message) = reject_mainnet_server_signing(&req) {
        return err(message);
    }

    // Resolve the covenant. If Covex deployed it, the DB has everything. If NOT (any
    // covenant created anywhere on-chain), the caller supplies the redeem script + kind
    // and we DERIVE the P2SH address from the redeem - so a wrong script simply fails the
    // on-chain UTXO lookup; the caller proves they hold the real redeem. This is the
    // trustless interaction path: Covex only assembles the tx, the caller's key signs it.
    let cov = match db::try_get_p2sh_covenant(&db, &req.deploy_tx_id).await {
        Err(_) => {
            return err(
                "The recovery record could not be read. Retry before preparing a spend.".into(),
            )
        }
        Ok(Some(c)) => {
            if let Some(spent) = &c.spent_tx_id {
                return err(format!("covenant already spent in tx {spent}"));
            }
            c
        }
        Ok(None) => {
            let rh = match req.redeem_script_hex.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                Some(h) => h.to_string(),
                None => return err(format!(
                    "no covenant stored for {}. To interact with a covenant NOT created on Covex, supply redeem_script_hex (the script that hashes to the on-chain P2SH) and redeem_kind (singlesig | hashlock | timelock:<daa> | multisig:<total> | htlc:<lock_daa>), plus outpoint_index if not 0.",
                    req.deploy_tx_id
                )),
            };
            let rbytes = match hex::decode(&rh) {
                Ok(b) => b,
                Err(e) => return err(format!("bad redeem_script_hex: {e}")),
            };
            let addr = match p2sh_address(&rbytes, prefix_for_network(&req.network)) {
                Ok(a) => a.to_string(),
                Err(e) => return err(e),
            };
            db::P2shCovenant {
                tx_id: req.deploy_tx_id.clone(),
                network: req.network.clone(),
                p2sh_address: addr,
                redeem_script_hex: rh,
                redeem_kind: req
                    .redeem_kind
                    .clone()
                    .unwrap_or_else(|| "singlesig".to_string()),
                amount_sompi: 0,
                outpoint_index: req.outpoint_index.unwrap_or(0),
                owner_addr: req.destination_addr.clone(),
                spent_tx_id: None,
            }
        }
    };
    let redeem = match hex::decode(&cov.redeem_script_hex) {
        Ok(b) => b,
        Err(e) => return err(format!("corrupt redeem script: {e}")),
    };
    // The KIP-10 bound kinds are NON-CUSTODIAL only: the payout is enforced by the redeem's
    // introspection binding and the claimer signs in their own wallet (the A1 winner_bound needs
    // no signature at all). Before 2026-08-10 this handler fell through to the generic single-sig
    // builder for them, which emits a satisfier consensus is GUARANTEED to reject (escrow_bound:
    // no branch selector; winner_bound A1: an unconsumed signature fails the clean-stack rule), so
    // the money appeared spendable and was not (critic F4). Refuse loudly instead.
    if cov.redeem_kind.starts_with("winner_bound") || cov.redeem_kind.starts_with("escrow_bound") {
        return err(format!(
            "'{}' is non-custodial: use /covenant/p2sh/prepare-spend then /covenant/p2sh/submit-signed. The custodial /spend path cannot assemble a bound-kind satisfier.",
            cov.redeem_kind
        ));
    }
    // Redeem-kind dispatch: multisig (N keys), timelock,
    // singlesig/hashlock.
    let is_multisig = cov.redeem_kind.starts_with("multisig");
    let lock_daa: Option<u64> = cov
        .redeem_kind
        .strip_prefix("timelock:")
        .and_then(|s| s.parse::<u64>().ok());
    let is_htlc = cov.redeem_kind.starts_with("htlc:");
    let htlc_lock_daa: Option<u64> = cov
        .redeem_kind
        .strip_prefix("htlc:")
        .and_then(|s| s.parse::<u64>().ok());
    let htlc_claim = req.htlc_mode.as_deref() != Some("refund");
    let is_channel = cov.redeem_kind.starts_with("channel");
    let channel_lock_daa: Option<u64> = cov
        .redeem_kind
        .strip_prefix("channel:")
        .and_then(|s| s.parse::<u64>().ok());
    // Channel close mode: "cooperative" (both players co-sign the IF branch, the default)
    // or "refund" (the funder p1 reclaims via the ELSE timeout branch after lock_daa).
    let channel_cooperative = req.channel_mode.as_deref() != Some("refund");
    // Time-decaying multisig: kind = "timedecay:{n}:{req_now}:{req_after}:{lock_daa}".
    // "now" spends the req_now-of-n IF branch; "after" spends the relaxed req_after-of-n
    // ELSE branch (valid once lock_daa is reached - it carries the tx lock_time).
    let is_timedecay = cov.redeem_kind.starts_with("timedecay:");
    let td_parts: Vec<u64> = cov
        .redeem_kind
        .strip_prefix("timedecay:")
        .map(|s| s.split(':').filter_map(|x| x.parse::<u64>().ok()).collect())
        .unwrap_or_default();
    let td_req_now = td_parts.get(1).copied().unwrap_or(1) as usize;
    let td_req_after = td_parts.get(2).copied().unwrap_or(1) as usize;
    let td_lock_daa = td_parts.get(3).copied().unwrap_or(0);
    let td_after = req.timedecay_mode.as_deref() == Some("after");
    // Binary outcome selector: kind = "binary_oracle_select:{min_sequence}". reveal_a/reveal_b
    // claim a hashlock branch (preimage + the named winner's sig); refund reclaims via the CSV
    // branch once the input has aged min_sequence units.
    let is_binary_select = cov.redeem_kind.starts_with("binary_oracle_select:");
    let bos_min_seq: u64 = cov
        .redeem_kind
        .strip_prefix("binary_oracle_select:")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let bos_branch = match req.select_mode.as_deref() {
        Some("reveal_b") => BinarySelectBranch::RevealB,
        Some("refund") => BinarySelectBranch::Refund,
        _ => BinarySelectBranch::RevealA,
    };

    // Extra satisfier pushes (after the sig): the preimage for a hashlock.
    let extra: Vec<Vec<u8>> = if cov.redeem_kind == "hashlock" {
        let p = match &req.preimage_hex {
            Some(p) => p,
            None => return err("hashlock spend requires preimage_hex".into()),
        };
        match hex::decode(p.trim()) {
            Ok(b) => vec![b],
            Err(e) => return err(format!("bad preimage_hex: {e}")),
        }
    } else {
        vec![]
    };

    // Resolve the signing key(s). Multisig needs `required` keys; the single-key kinds
    // are signed by the covenant OWNER (the deployer who can satisfy the redeem).
    let keypairs: Vec<secp256k1::Keypair> = if is_multisig {
        let seckeys: Vec<[u8; 32]> = if let Some(keys) = &req.signer_keys_hex {
            let mut v = Vec::new();
            for k in keys {
                match hex::decode(k.trim().trim_start_matches("0x"))
                    .ok()
                    .and_then(|b| b.try_into().ok())
                {
                    Some(b) => v.push(b),
                    None => return err("bad signer key hex (need 64 hex chars)".into()),
                }
            }
            v
        } else if req.use_dev_mode {
            match dev_keys(&req.network) {
                Ok(ks) => ks,
                Err(e) => return err(e),
            }
        } else {
            return err("multisig spend requires signer_keys_hex (or use_dev_mode)".into());
        };
        let mut kps = Vec::new();
        for sk in &seckeys {
            match secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, sk) {
                Ok(k) => kps.push(k),
                Err(e) => return err(format!("bad signer key: {e}")),
            }
        }
        kps
    } else if is_timedecay {
        // The present members sign (req_now of n for "now", req_after for "after").
        // Explicit via signer_keys_hex, else the dev wallets. The sig-script arm slices
        // this to the branch's required count.
        let seckeys: Vec<[u8; 32]> = if let Some(keys) = &req.signer_keys_hex {
            let mut v = Vec::new();
            for k in keys {
                match hex::decode(k.trim().trim_start_matches("0x"))
                    .ok()
                    .and_then(|b| b.try_into().ok())
                {
                    Some(b) => v.push(b),
                    None => return err("bad signer key hex (need 64 hex chars)".into()),
                }
            }
            v
        } else if req.use_dev_mode {
            match dev_keys(&req.network) {
                Ok(ks) => ks,
                Err(e) => return err(e),
            }
        } else {
            return err("timedecay spend requires signer_keys_hex (or use_dev_mode)".into());
        };
        let mut kps = Vec::new();
        for sk in &seckeys {
            match secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, sk) {
                Ok(k) => kps.push(k),
                Err(e) => return err(format!("bad signer key: {e}")),
            }
        }
        kps
    } else if is_htlc {
        // The claimer (receiver) or refunder (sender) signs - NOT the covenant owner.
        // Their key is supplied explicitly (private_key_hex or signer_keys_hex[0]).
        let sk_hex = req
            .signer_keys_hex
            .as_ref()
            .and_then(|v| v.first())
            .cloned()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                if req.private_key_hex.trim().is_empty() {
                    None
                } else {
                    Some(req.private_key_hex.clone())
                }
            });
        let sk_hex = match sk_hex {
            Some(s) => s,
            None => {
                return err("HTLC spend requires the claimer/refunder key (private_key_hex)".into())
            }
        };
        let bytes: [u8; 32] = match hex::decode(sk_hex.trim().trim_start_matches("0x"))
            .ok()
            .and_then(|b| b.try_into().ok())
        {
            Some(b) => b,
            None => return err("bad HTLC signer key (need 64 hex chars)".into()),
        };
        match secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &bytes) {
            Ok(k) => vec![k],
            Err(e) => return err(format!("bad key: {e}")),
        }
    } else if is_channel {
        // Cooperative close needs BOTH player keys [p1, p2]; refund needs only p1 (the
        // funder). Explicit via signer_keys_hex, else the two dev wallets in dev mode.
        let seckeys: Vec<[u8; 32]> = if let Some(keys) = &req.signer_keys_hex {
            let mut v = Vec::new();
            for k in keys {
                match hex::decode(k.trim().trim_start_matches("0x"))
                    .ok()
                    .and_then(|b| b.try_into().ok())
                {
                    Some(b) => v.push(b),
                    None => return err("bad channel signer key hex (need 64 hex chars)".into()),
                }
            }
            v
        } else if req.use_dev_mode {
            match dev_keys(&req.network) {
                Ok(ks) => ks,
                Err(e) => return err(e),
            }
        } else {
            return err("channel spend requires signer_keys_hex (or use_dev_mode)".into());
        };
        if seckeys.is_empty() {
            return err("channel spend needs the funder (player1) key".into());
        }
        if channel_cooperative && seckeys.len() < 2 {
            return err(
                "cooperative channel close needs BOTH player keys [player1, player2]".into(),
            );
        }
        let mut kps = Vec::new();
        for sk in &seckeys {
            match secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, sk) {
                Ok(k) => kps.push(k),
                Err(e) => return err(format!("bad channel key: {e}")),
            }
        }
        kps
    } else if is_binary_select {
        // The branch's named key signs: reveal_a => winner_a, reveal_b => winner_b,
        // refund => the refund key. Explicit via private_key_hex / signer_keys_hex[0];
        // dev mode maps reveal_a + refund to dev wallet 1 (deployer), reveal_b to dev wallet 2.
        let explicit = req
            .signer_keys_hex
            .as_ref()
            .and_then(|v| v.first())
            .cloned()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                if req.private_key_hex.trim().is_empty() {
                    None
                } else {
                    Some(req.private_key_hex.clone())
                }
            });
        let bytes: [u8; 32] = if let Some(s) = explicit {
            match hex::decode(s.trim().trim_start_matches("0x"))
                .ok()
                .and_then(|b| b.try_into().ok())
            {
                Some(b) => b,
                None => {
                    return err("bad binary_oracle_select signer key (need 64 hex chars)".into())
                }
            }
        } else if req.use_dev_mode {
            match dev_keys(&req.network) {
                Ok(ks) => {
                    // Pick the dev key whose x-only pubkey matches THIS branch's named winner,
                    // so a bundle leg won by either dev wallet settles in dev mode. The redeem
                    // layout is fixed: winner_a = redeem[37..69], winner_b = redeem[108..140].
                    let want: Option<[u8; 32]> = match bos_branch {
                        BinarySelectBranch::RevealA => {
                            redeem.get(37..69).and_then(|s| s.try_into().ok())
                        }
                        BinarySelectBranch::RevealB => {
                            redeem.get(108..140).and_then(|s| s.try_into().ok())
                        }
                        BinarySelectBranch::Refund => None,
                    };
                    want.and_then(|w| {
                        ks.iter()
                            .copied()
                            .find(|k| xonly_from_seckey(k).map(|x| x == w).unwrap_or(false))
                    })
                    .unwrap_or(ks[0])
                }
                Err(e) => return err(e),
            }
        } else {
            return err("binary_oracle_select spend requires the branch key (private_key_hex) or use_dev_mode".into());
        };
        match secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &bytes) {
            Ok(k) => vec![k],
            Err(e) => return err(format!("bad key: {e}")),
        }
    } else {
        let (seckey, _addr) = match resolve_signing_key(
            &req.network,
            &cov.owner_addr,
            &req.private_key_hex,
            req.use_dev_mode,
        ) {
            Ok(v) => v,
            Err(e) => return err(e),
        };
        match secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &seckey) {
            Ok(k) => vec![k],
            Err(e) => return err(format!("bad key: {e}")),
        }
    };

    let client = match client_for_network(&req.network).await {
        Ok(c) => c,
        Err(e) => return err(e),
    };
    // Find the P2SH UTXO at (deploy_tx_id, outpoint_index).
    let p2sh_addr = match Address::try_from(cov.p2sh_address.as_str()) {
        Ok(a) => a,
        Err(e) => return err(format!("stored p2sh address invalid: {e}")),
    };
    let utxos = match client.get_utxos_by_addresses(vec![p2sh_addr]).await {
        Ok(u) => u,
        Err(e) => return err(format!("UTXO fetch failed: {e}")),
    };
    let utxo = utxos.iter().find(|u| {
        u.outpoint.transaction_id.to_string() == cov.tx_id && u.outpoint.index == cov.outpoint_index
    });
    let utxo = match utxo {
        Some(u) => u,
        None => {
            return err(
                "P2SH UTXO not found on-chain (unconfirmed, already spent, or wrong network)"
                    .into(),
            )
        }
    };
    let amount = utxo.utxo_entry.amount;
    // Price the spend by ITS shape, not a flat constant: one P2SH input whose signature
    // script is the satisfier (bounded per sig-op) plus the pushed redeem, one destination
    // output, the 16-byte spend marker payload. The same 2026-08-18 node policy that
    // rejected the flat-fee deploy applies here, and a claim that cannot be broadcast is a
    // covenant that LOOKS stuck - the worst possible face for a recovery product.
    let spend_sig_ops = SpendKind::parse(&cov.redeem_kind).map_or(1, |k| k.sig_op_count());
    let spend_sigscript_bound: u64 = (spend_sig_ops as u64) * P2PK_SIGSCRIPT_BYTES // one 66-byte signature per sig-op
        + 96                                          // preimage/branch pushes, bounded generously
        + redeem.len() as u64 + 3; // the pushed redeem itself
    let spend_fee = min_standard_fee(compute_mass_for_shape(
        &[(spend_sigscript_bound, spend_sig_ops as u64)],
        &[35],
        16,
    ));
    if amount <= spend_fee || amount - spend_fee < DUST_THRESHOLD {
        return err(format!(
            "locked amount {amount} sompi is too small to spend: the output after the {spend_fee} fee would fall below the {DUST_THRESHOLD} dust floor"
        ));
    }
    let dest_script = match script_pub_key_from_address(&req.destination_addr) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    let p2sh_spk = p2sh_script_pubkey(&redeem);

    // For a relative timelock (rcsv:N), the spend input's sequence must satisfy
    // OpCheckSequenceVerify (input.sequence >= N). Every other kind uses 0 (non-final).
    let spend_sequence: u64 =
        if is_binary_select && matches!(bos_branch, BinarySelectBranch::Refund) {
            bos_min_seq // CSV refund branch: input.sequence must satisfy OpCheckSequenceVerify
        } else {
            cov.redeem_kind
                .strip_prefix("rcsv:")
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0)
        };
    let inputs = vec![TransactionInput {
        previous_outpoint: TransactionOutpoint {
            transaction_id: utxo.outpoint.transaction_id,
            index: utxo.outpoint.index,
        },
        signature_script: vec![],
        sequence: spend_sequence, // rcsv: satisfies OpCheckSequenceVerify; others 0 (non-final)
        // Kaspa counts a CheckMultiSig as one sig-op per listed pubkey; the declared
        // count must cover the redeem's actual sig ops or the node rejects with
        // "script units exceeded". The channel redeem has 3 sig ops across its branches
        // (CheckSigVerify + CheckSig in IF, CheckSig in ELSE). Single-key redeems use 1.
        sig_op_count: SpendKind::parse(&cov.redeem_kind).map_or(1, |k| k.sig_op_count()),
    }];
    let outputs = vec![TransactionOutput {
        value: amount - spend_fee,
        script_public_key: dest_script,
    }];
    // Non-empty payload required (same sighash reason as deploy). Not an aa-envelope,
    // so the crawler does not misread a redeem spend as a new covenant.
    let spend_payload = SPEND_MARKER_PAYLOAD.to_vec();
    // Timelock spends (and HTLC refunds) must set lock_time >= lock_daa (and the chain
    // must have reached it, else the node rejects the tx as non-final). HTLC CLAIMS do
    // not touch the timelock branch, so they keep lock_time 0.
    let spend_lock_time = lock_daa
        .or(if is_htlc && !htlc_claim {
            htlc_lock_daa
        } else {
            None
        })
        .or(if is_channel && !channel_cooperative {
            channel_lock_daa
        } else {
            None
        })
        .or(if is_timedecay && td_after {
            Some(td_lock_daa)
        } else {
            None
        })
        .unwrap_or(0);
    let unsigned = Transaction::new_non_finalized(
        0,
        inputs,
        outputs,
        spend_lock_time,
        SubnetworkId::from_bytes([0u8; 20]),
        0,
        spend_payload,
    );
    let entries = vec![UtxoEntry {
        amount,
        script_public_key: p2sh_spk,
        block_daa_score: utxo.utxo_entry.block_daa_score,
        is_coinbase: utxo.utxo_entry.is_coinbase,
    }];
    let mut signable = SignableTransaction::with_entries(unsigned, entries);
    let sig_script = if is_multisig {
        match build_p2sh_multisig_signature_script(&signable, 0, &keypairs, &redeem) {
            Ok(s) => s,
            Err(e) => return err(format!("build multisig spend script: {e}")),
        }
    } else if is_htlc {
        let preimage: Option<Vec<u8>> = if htlc_claim {
            match &req.preimage_hex {
                Some(p) => match hex::decode(p.trim()) {
                    Ok(b) => Some(b),
                    Err(e) => return err(format!("bad preimage_hex: {e}")),
                },
                None => return err("HTLC claim requires preimage_hex".into()),
            }
        } else {
            None
        };
        match build_htlc_signature_script(
            &signable,
            0,
            &keypairs[0],
            &redeem,
            htlc_claim,
            preimage.as_deref(),
        ) {
            Ok(s) => s,
            Err(e) => return err(format!("build htlc spend script: {e}")),
        }
    } else if is_channel {
        let kp1 = &keypairs[0];
        let kp2 = if channel_cooperative {
            keypairs.get(1)
        } else {
            None
        };
        match build_channel_signature_script(&signable, 0, kp1, kp2, channel_cooperative, &redeem) {
            Ok(s) => s,
            Err(e) => return err(format!("build channel spend script: {e}")),
        }
    } else if is_timedecay {
        let take = if td_after { td_req_after } else { td_req_now };
        if keypairs.len() < take {
            return err(format!(
                "timedecay {} branch needs {} signer key(s), got {}",
                if td_after { "after" } else { "now" },
                take,
                keypairs.len()
            ));
        }
        match build_timedecay_signature_script(&signable, 0, &keypairs[..take], &redeem, td_after) {
            Ok(s) => s,
            Err(e) => return err(format!("build timedecay spend script: {e}")),
        }
    } else if is_binary_select {
        let preimage: Option<Vec<u8>> =
            match bos_branch {
                BinarySelectBranch::Refund => None,
                _ => match &req.preimage_hex {
                    Some(p) => match hex::decode(p.trim()) {
                        Ok(b) => Some(b),
                        Err(e) => return err(format!("bad preimage_hex: {e}")),
                    },
                    None => return err(
                        "binary_oracle_select reveal requires preimage_hex (the revealed secret)"
                            .into(),
                    ),
                },
            };
        match build_binary_oracle_select_signature_script(
            &signable,
            0,
            &keypairs[0],
            &redeem,
            bos_branch,
            preimage.as_deref(),
        ) {
            Ok(s) => s,
            Err(e) => return err(format!("build binary_oracle_select spend script: {e}")),
        }
    } else {
        match build_p2sh_signature_script(&signable, 0, &keypairs[0], &redeem, &extra) {
            Ok(s) => s,
            Err(e) => return err(format!("build spend script: {e}")),
        }
    };
    signable.tx.inputs[0].signature_script = sig_script;
    signable.tx.finalize();
    // Oracle gate before any broadcast. Off does not start the oracle and
    // does not submit. On submits only after replay exit 0.
    let verdict = crate::toccata_oracle::preflight_signed_spend_async(&signable, 0).await;
    if let Some(reason) = crate::toccata_oracle::spend_broadcast_block(&verdict) {
        return err(reason);
    }
    let rpc_tx = RpcTransaction::from(&signable.tx);

    if !crate::wrpc::paired_mainnet(&client).await {
        return Json(crate::node_status::freshness_refusal());
    }
    match client.submit_transaction(rpc_tx, false).await {
        Ok(tx_id) => {
            let spent_id = tx_id.to_string();
            let _ = db::mark_p2sh_spent(&db, &cov.tx_id, &spent_id).await;
            info!("P2SH covenant {} redeemed in tx {}", cov.tx_id, spent_id);
            Json(serde_json::json!({
                "success": true,
                "spend_tx_id": spent_id,
                "redeemed_sompi": amount - spend_fee,
                "redeemed_kas": (amount - spend_fee) as f64 / 100_000_000.0,
                "destination": req.destination_addr,
            }))
        }
        Err(e) => {
            warn!("P2SH spend broadcast rejected for {}: {}", cov.tx_id, e);
            err(format!("broadcast rejected: {e}"))
        }
    }
}

// ── Mainnet wallet-side signing (trustless 2a): the server NEVER holds the key ──
// A user redeems a single-sig covenant by signing with their OWN wallet. prepare-spend
// builds the unsigned tx and returns the sighash for the wallet to sign (BIP340 Schnorr
// over the 32-byte hash); submit-signed assembles that signature into the satisfier and
// broadcasts. Covex only constructs and relays the tx - it is fully removable from the key
// path, which is what makes a mainnet spend trustless (no raw key sent to the server).
// Compare the entire selected set to one bounded node read. Removing each
// match also prevents a repeated outpoint from funding two inputs.
fn same_wallet_inputs(
    inputs: &[TransactionInput],
    entries: &[UtxoEntry],
    live: &[kaspa_rpc_core::RpcUtxosByAddressesEntry],
) -> bool {
    if inputs.is_empty() || inputs.len() != entries.len() {
        return false;
    }
    let mut by_point = std::collections::HashMap::with_capacity(live.len());
    for row in live {
        let point = (row.outpoint.transaction_id, row.outpoint.index);
        if by_point.insert(point, &row.utxo_entry).is_some() {
            return false;
        }
    }
    inputs.iter().zip(entries).all(|(input, expected)| {
        let point = &input.previous_outpoint;
        by_point
            .remove(&(point.transaction_id, point.index))
            .is_some_and(|actual| {
                actual.amount > 0
                    && actual.amount == expected.amount
                    && actual.script_public_key == expected.script_public_key
                    && actual.block_daa_score == expected.block_daa_score
                    && actual.is_coinbase == expected.is_coinbase
            })
    })
}

fn wallet_session_fresh(created_at: i64, now: i64) -> bool {
    created_at > 0 && (0..600).contains(&(now - created_at))
}

/// The caller must compare the returned coins with the exact approval.
pub(crate) async fn wallet_observation(
    client: &KaspaRpcClient,
    address: Address,
) -> Option<Vec<kaspa_rpc_core::RpcUtxosByAddressesEntry>> {
    if address.prefix != Prefix::Mainnet || !crate::wrpc::paired_mainnet(client).await {
        return None;
    }
    let live = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        client.get_utxos_by_addresses(vec![address]),
    )
    .await
    .ok()?
    .ok()?;
    (client.is_connected() && crate::node_status::submission_ready()).then_some(live)
}

struct PendingWalletSpend {
    network: String,
    unsigned_tx: Transaction,
    entry: UtxoEntry,
    redeem: Vec<u8>,
    /// The covenant's tx_id, so submit-signed can mark it spent in the DB.
    deploy_tx_id: String,
    /// The redeem kind (singlesig | hashlock | timelock:<daa> | multisig:<n> | htlc:<daa>
    /// | channel:<daa>) so submit-signed assembles the correct satisfier.
    kind: String,
    /// For HTLC/channel/binary_oracle_select: which branch the prepared sighash committed to.
    /// true = the timeout/refund branch (CLTV lock_time or CSV sequence set), false =
    /// claim/cooperative close / a reveal branch. Single-sig kinds ignore this.
    branch_refund: bool,
    /// For binary_oracle_select reveal branches (and oracle_escrow kinds): true = outcome/player
    /// A (the IF branch), false = outcome/player B. submit-signed must reproduce the EXACT
    /// branch selector the sighash committed to, so this is fixed at prepare time. Ignored by
    /// the other kinds (which carry no A/B branch). Defaults to true.
    winner_is_a: bool,
    /// Member x-only pubkeys parsed from the redeem in script order (multisig: [pk1..pkn];
    /// channel: [p1, p2, p1]; htlc: [receiver, sender]; binary_oracle_select:
    /// [winner_a, winner_b, refund]). Lets submit-signed order the supplied signatures
    /// correctly without re-parsing.
    member_pubkeys: Vec<[u8; 32]>,
    created_at: i64,
}

fn wallet_sessions() -> &'static Mutex<std::collections::HashMap<String, PendingWalletSpend>> {
    static S: std::sync::OnceLock<Mutex<std::collections::HashMap<String, PendingWalletSpend>>> =
        std::sync::OnceLock::new();
    S.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

#[derive(Deserialize)]
pub struct WalletPrepareRequest {
    #[serde(default = "default_network")]
    pub network: String,
    pub deploy_tx_id: String,
    pub destination_addr: String,
    /// External covenant (not in our DB): supply the redeem script.
    #[serde(default)]
    pub redeem_script_hex: Option<String>,
    /// External covenant: its redeem kind (singlesig | hashlock | timelock:<daa> |
    /// multisig:<n> | htlc:<daa> | channel:<daa>). Defaults to singlesig when omitted.
    #[serde(default)]
    pub redeem_kind: Option<String>,
    #[serde(default)]
    pub outpoint_index: Option<u32>,
    /// For HTLC/channel: which branch to spend. HTLC "claim" (default) | "refund";
    /// channel "close" (default) | "refund". Determines the committed lock_time, so it is
    /// fixed at prepare time and the wallet signs that exact sighash.
    #[serde(default)]
    pub branch: Option<String>,
    /// DRAW 50/50 SPLIT (channel cooperative close only): an OPTIONAL second destination. When set,
    /// the spend builds TWO outputs paying `destination_addr` and `split_destination_addr` each
    /// `(amount - fee)/2` (the odd sompi goes to `destination_addr`; both signers see it in the
    /// committed sighash). It is honored ONLY for a channel cooperative close (kind=channel, not the
    /// refund branch) - any other kind ignores it. Server-internal: the games draw route sets it; the
    /// amounts are server-derived and stored in the session, so submit-signed (which re-signs the
    /// stored tx, never a client-supplied output) cannot be tricked into a different split.
    #[serde(default)]
    pub split_destination_addr: Option<String>,
    /// Protocol fee in basis points (200 = 2%). Second output: fee stays in the covenant.
    #[serde(default)]
    pub covenant_fee_bps: Option<u16>,
    #[serde(default)]
    pub fee_destination_addr: Option<String>,
    /// Compiled lock only: entry name, dispatch tag, and non-signature arguments.
    /// The signature slot stays with the wallet. These fields are ignored for
    /// every other kind.
    #[serde(default)]
    pub entry: Option<String>,
    #[serde(default)]
    pub dispatch_tag: Option<String>,
    #[serde(default)]
    pub args: Option<Vec<crate::silverscript_spend::SilverscriptArg>>,
    #[serde(default)]
    pub input_amount: Option<u64>,
    #[serde(default)]
    pub output_script_hex: Option<String>,
    #[serde(default)]
    pub output_amount: Option<u64>,
    #[serde(default)]
    pub sequence: Option<u64>,
    #[serde(default)]
    pub lock_time: Option<u64>,
    #[serde(default)]
    pub block_daa_score: Option<u64>,
    #[serde(default)]
    pub entries: Option<Vec<serde_json::Value>>,
    #[serde(default)]
    pub outpoint_hex: Option<String>,
    #[serde(default)]
    pub pubkey_hex: Option<String>,
    #[serde(default)]
    pub signature_hex: Option<String>,
    #[serde(default)]
    pub inputs: Option<Vec<crate::silverscript_spend::InputSignature>>,
    /// Optional upper bound for a compiled preview. Never an engine measurement.
    #[serde(default)]
    pub compute_budget: Option<u16>,
    /// KX2: a signed Koracle round the compiled entry carries as arguments.
    #[serde(default)]
    pub koracle: Option<crate::silverscript_spend::KoracleRound>,
    // Legacy kinds accept client metadata. Compiled previews must never
    // silently drop an alternate amount, signature or output declaration.
    #[serde(flatten)]
    extra_fields: std::collections::BTreeMap<String, serde::de::IgnoredAny>,
}

/// POST /covenant/p2sh/prepare-spend - build the unsigned spend + return the sighash the
/// user's wallet must sign. No key touches the server.
/// Every redeem kind the non-custodial wallet route (prepare-spend then submit-signed) can
/// prepare, have signed externally, and assemble. Kept as DATA rather than an inline match so a
/// test can assert every deployable kind that has a satisfier arm stays reachable: a deployable
/// kind missing here is a deploy whose funds have no working spend path, which is exactly what
/// critic F4 found for winner_bound and escrow_bound.
pub const NONCUSTODIAL_WALLET_KINDS: &[&str] = &[
    "singlesig",
    "hashlock",
    "timelock",
    "multisig",
    "htlc",
    "channel",
    "deadman",
    "rcsv",
    "binary_oracle_select",
    "parimutuel_bid",
    "winner_bound",
    "escrow_bound",
    "zk_market_escrow",
    "zk_chess_event",
    "keep",
    "whitelist",
    "timedecay",
];

// A compiled preview is still tied to the coin the wallet named. Resolve
// omitted fields from the indexed record, but never replace a conflicting
// field with a different value and continue as if the wallet reviewed it.
fn bind_compiled_preview(
    req: &mut WalletPrepareRequest,
    stored: Option<&db::P2shCovenant>,
) -> Result<(), &'static str> {
    if !req.extra_fields.is_empty() {
        return Err("The compiled preview contains an unrecognized field.");
    }
    if req.network != "mainnet" || stored.is_some_and(|coin| coin.network != req.network) {
        return Err("The compiled preview requires the same mainnet network as the funded output.");
    }
    if req.deploy_tx_id.len() != 64
        || !req.deploy_tx_id.bytes().all(|b| b.is_ascii_hexdigit())
        || req
            .outpoint_hex
            .as_deref()
            .is_some_and(|id| !id.eq_ignore_ascii_case(&req.deploy_tx_id))
    {
        return Err("The outpoint transaction must match the deployment.");
    }
    if req.branch.is_some()
        || req.split_destination_addr.is_some()
        || req.fee_destination_addr.is_some()
        || req.covenant_fee_bps.unwrap_or(0) != 0
    {
        return Err("A compiled preview takes a named entry and a single destination.");
    }
    if let Some(coin) = stored {
        if coin.tx_id != req.deploy_tx_id
            || coin.spent_tx_id.is_some()
            || req
                .outpoint_index
                .is_some_and(|index| index != coin.outpoint_index)
            || req
                .input_amount
                .is_some_and(|amount| amount != coin.amount_sompi)
            || req
                .redeem_script_hex
                .as_deref()
                .is_some_and(|script| !script.eq_ignore_ascii_case(&coin.redeem_script_hex))
            || req.redeem_kind.as_deref().is_some_and(|kind| {
                kind != coin.redeem_kind
                    && !(matches!(kind, "compiled" | "silverscript")
                        && matches!(coin.redeem_kind.as_str(), "compiled" | "silverscript"))
            })
        {
            return Err("The compiled input does not match the saved recovery record.");
        }
        let redeem =
            hex::decode(&coin.redeem_script_hex).map_err(|_| "The saved script is invalid.")?;
        let derived = p2sh_address(&redeem, Prefix::Mainnet)
            .map_err(|_| "The saved script has no address.")?;
        if derived.to_string() != coin.p2sh_address {
            return Err("The saved script does not match the funded address.");
        }
        req.redeem_script_hex = Some(coin.redeem_script_hex.clone());
        req.outpoint_index = Some(coin.outpoint_index);
        req.input_amount = Some(coin.amount_sompi);
    } else if req.outpoint_index.is_none() {
        return Err("Name the output index for an external compiled coin.");
    }
    req.outpoint_hex = Some(req.deploy_tx_id.clone());
    let destination = Address::try_from(req.destination_addr.as_str())
        .map_err(|_| "The destination address is invalid.")?;
    if destination.prefix != Prefix::Mainnet {
        return Err("The destination must be a mainnet address.");
    }
    let script = hex::encode(kaspa_txscript::pay_to_address_script(&destination).script());
    if req
        .output_script_hex
        .as_deref()
        .is_some_and(|supplied| !supplied.eq_ignore_ascii_case(&script))
    {
        return Err("The output script does not match the destination address.");
    }
    req.output_script_hex = Some(script);
    Ok(())
}

pub async fn prepare_spend_handler(
    Extension(db): Extension<db::Db>,
    Json(mut req): Json<WalletPrepareRequest>,
) -> Json<serde_json::Value> {
    let err = |m: String| {
        Json(serde_json::json!({
            "success": false, "error": m, "reason": m, "submit": false,
            "submitted": false, "broadcast": false, "exec_verified": false
        }))
    };
    // Resolve alternate hex casing before lookup. A stored spend marker
    // must not be bypassed by presenting the same id as an external coin.
    if req.deploy_tx_id.len() == 64 && req.deploy_tx_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        req.deploy_tx_id.make_ascii_lowercase();
    }
    let (redeem_hex, redeem_kind, src_tx_id, outpoint_index, p2sh_address) =
        match db::try_get_p2sh_covenant(&db, &req.deploy_tx_id).await {
            Err(_) => {
                return err(
                    "The recovery record could not be read. Retry before preparing a spend.".into(),
                )
            }
            Ok(Some(c)) => {
                if let Some(s) = &c.spent_tx_id {
                    return err(format!("covenant already spent in tx {s}"));
                }
                if matches!(
                    c.redeem_kind.split(':').next(),
                    Some("compiled" | "silverscript")
                ) {
                    if let Err(reason) = bind_compiled_preview(&mut req, Some(&c)) {
                        return err(reason.into());
                    }
                    return Json(
                        crate::silverscript_spend::prepare_from_wallet_request(&req).await,
                    );
                }
                if matches!(
                    req.redeem_kind
                        .as_deref()
                        .and_then(|kind| kind.split(':').next()),
                    Some("compiled" | "silverscript")
                ) {
                    return err("This recovery record does not describe a compiled lock.".into());
                }
                (
                    c.redeem_script_hex,
                    c.redeem_kind,
                    c.tx_id,
                    c.outpoint_index,
                    c.p2sh_address,
                )
            }
            Ok(None) => {
                let rh = match req.redeem_script_hex.as_ref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                    Some(h) => h.to_string(),
                    None => return err("no covenant stored; supply redeem_script_hex (single-sig) for wallet-side signing".into()),
                };
                let rbytes = match hex::decode(&rh) {
                    Ok(b) => b,
                    Err(e) => return err(format!("bad redeem_script_hex: {e}")),
                };
                let addr = match p2sh_address(&rbytes, prefix_for_network(&req.network)) {
                    Ok(a) => a.to_string(),
                    Err(e) => return err(e),
                };
                let extkind = req
                    .redeem_kind
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "singlesig".to_string());
                (
                    rh,
                    extkind,
                    req.deploy_tx_id.clone(),
                    req.outpoint_index.unwrap_or(0),
                    addr,
                )
            }
        };
    // Non-custodial wallet signing now covers EVERY deterministic primitive: the
    // single-signer kinds (singlesig / hashlock / timelock) and the multi-party kinds
    // (multisig N-of-M, HTLC claim/refund, channel close/refund). Each party signs the
    // prepared sighash in their own wallet and only the SIGNATURES are sent - no key ever
    // touches the server. The oracle_* kinds stay refused here: they need the EXTERNAL
    // resolver's signature, which Covex neither holds nor can request - there is no server
    // signing key and no Covex route that produces one.
    let kind_base = redeem_kind
        .split(':')
        .next()
        .unwrap_or(&redeem_kind)
        .to_string();
    if kind_base.starts_with("oracle") {
        return err(format!(
            "'{redeem_kind}' releases only with the external resolver's signature; Covex holds no signing key and has no route that co-signs it. Complete the spend with that resolver (or use the refund branch of a *_refundable kind)"
        ));
    }
    if kind_base == "silverscript" || kind_base == "compiled" {
        if let Err(reason) = bind_compiled_preview(&mut req, None) {
            return err(reason.into());
        }
        return Json(crate::silverscript_spend::prepare_from_wallet_request(&req).await);
    }
    if !NONCUSTODIAL_WALLET_KINDS.contains(&kind_base.as_str()) {
        return err(format!(
            "non-custodial wallet signing does not support '{redeem_kind}'"
        ));
    }
    let timelock_daa: Option<u64> = redeem_kind
        .strip_prefix("timelock:")
        .and_then(|s| s.parse::<u64>().ok());
    let rcsv_min_seq: u64 = redeem_kind
        .strip_prefix("rcsv:")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let htlc_lock_daa: Option<u64> = redeem_kind
        .strip_prefix("htlc:")
        .and_then(|s| s.parse::<u64>().ok());
    let channel_lock_daa: Option<u64> = redeem_kind
        .strip_prefix("channel:")
        .and_then(|s| s.parse::<u64>().ok());
    let deadman_lock_daa: Option<u64> = redeem_kind
        .strip_prefix("deadman:")
        .and_then(|s| s.parse::<u64>().ok());
    // binary_oracle_select:{min_sequence} - the refund (ELSE) branch is a CSV relative timelock,
    // so the Refund spend's input sequence must be >= min_sequence (BIP68), NOT a CLTV lock_time.
    let bos_min_seq: u64 = redeem_kind
        .strip_prefix("binary_oracle_select:")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    // escrow_bound:{min_sequence} - the refund (ELSE/ELSE) branch is a CSV relative timelock,
    // like binary_oracle_select. The two bound claim branches carry no timelock.
    let escrow_min_seq: u64 = redeem_kind
        .strip_prefix("escrow_bound:")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let pari_min_seq: u64 = redeem_kind
        .strip_prefix("parimutuel_bid:")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    // Branch selection (committed in the sighash via lock_time / sequence): HTLC claim(default)/
    // refund, channel close(default)/refund, deadman owner(default)/heir, binary_oracle_select
    // reveal_a(default)/reveal_b/refund, escrow_bound claim_a(default)/claim_b/refund.
    let branch = req.branch.as_deref().unwrap_or("").to_lowercase();
    // escrow_bound accepts claim_a (default) / claim_b / refund; reject a typo'd branch rather
    // than silently routing it to claim_a. winner_bound has a single path and takes no branch.
    if kind_base == "escrow_bound"
        && !branch.is_empty()
        && !matches!(branch.as_str(), "claim_a" | "claim_b" | "refund")
    {
        return err(format!(
            "unknown escrow_bound branch '{branch}' (expected claim_a, claim_b, or refund)"
        ));
    }
    if kind_base == "winner_bound" && !branch.is_empty() && branch != "winner" {
        return err(format!(
            "unknown winner_bound branch '{branch}' (the payout has a single path; omit branch)"
        ));
    }
    // The "refund/ELSE" timeout branch: HTLC/channel refund, the dead-man's heir branch
    // (requested as "heir" or "refund"), the binary_oracle_select CSV refund, or the
    // escrow_bound CSV refund. (The HTLC/channel/deadman variants are CLTV and set lock_time
    // below; the bos + escrow_bound variants are CSV and set the input sequence instead.)
    let branch_refund = (matches!(kind_base.as_str(), "htlc" | "channel") && branch == "refund")
        || (kind_base == "deadman" && (branch == "heir" || branch == "refund"))
        || (kind_base == "binary_oracle_select" && branch == "refund")
        || (kind_base == "escrow_bound" && branch == "refund")
        || (kind_base == "zk_market_escrow" && branch == "refund")
        || (kind_base == "zk_chess_event" && branch == "refund")
        || (kind_base == "parimutuel_bid" && branch == "refund");
    // For binary_oracle_select reveal branches: outcome A (the IF branch, default) vs outcome B.
    // Carried into the session so submit-signed reproduces the exact branch selector. Refund
    // ignores it. The default (reveal_a / true) matches the custodial select_mode default.
    let bos_winner_is_a = !(kind_base == "binary_oracle_select" && branch == "reveal_b");
    // The A/B selector the sighash will commit to, generalized: escrow_bound claim_a vs claim_b,
    // otherwise the binary_oracle_select reveal selector. Stored in the session so submit-signed
    // reproduces the exact branch selector bytes the committed sighash requires.
    let sel_winner_is_a = if kind_base == "escrow_bound" {
        branch != "claim_b"
    } else {
        bos_winner_is_a
    };
    // Reject a typo'd binary_oracle_select branch rather than silently routing it to outcome A
    // (which would only fail later at signing with a confusing error). Empty = the reveal_a default.
    if kind_base == "parimutuel_bid"
        && !branch.is_empty()
        && !matches!(branch.as_str(), "settle" | "refund")
    {
        return err(format!(
            "unknown parimutuel_bid branch '{branch}' (expected settle or refund)"
        ));
    }
    if kind_base == "binary_oracle_select"
        && !branch.is_empty()
        && !matches!(branch.as_str(), "reveal_a" | "reveal_b" | "refund")
    {
        return err(format!(
            "unknown binary_oracle_select branch '{branch}' (expected reveal_a, reveal_b, or refund)"
        ));
    }
    let td_parts: Vec<u64> = redeem_kind
        .strip_prefix("timedecay:")
        .map(|s| s.split(':').filter_map(|x| x.parse::<u64>().ok()).collect())
        .unwrap_or_default();
    let td_after = kind_base == "timedecay" && branch == "after";
    if kind_base == "timedecay" && !branch.is_empty() && !matches!(branch.as_str(), "now" | "after")
    {
        return err(format!(
            "unknown timedecay branch '{branch}' (expected now or after)"
        ));
    }
    if kind_base == "timedecay" && td_parts.len() != 4 {
        return err(format!(
            "timedecay redeem kind '{redeem_kind}' must be timedecay:n:req_now:req_after:lock_daa"
        ));
    }
    let redeem = match hex::decode(&redeem_hex) {
        Ok(b) => b,
        Err(e) => return err(format!("corrupt redeem: {e}")),
    };
    // Parse the redeem's member pubkeys: multisig keeps every 0x20<32> push; htlc/channel
    // keep only those followed by a checksig op (so an HTLC hash push is excluded).
    // escrow_bound MUST use the push-aware parser: its binding blocks embed each party's key
    // inside a 36-byte spk push that ends in 0xac, which the raw scanner double-counts,
    // misaligning every index-based lookup ([a, a, b, b, refund] instead of [a, b, refund]).
    let member_pubkeys: Vec<[u8; 32]> = if kind_base == "multisig" {
        parse_redeem_pubkeys(&redeem, false)
    } else if kind_base == "escrow_bound" {
        parse_checksig_keys_pushaware(&redeem)
    } else if kind_base == "timedecay" {
        // The redeem contains the member list twice, once in each rung. Keep the first copy.
        let n = td_parts[0] as usize;
        let mut seen = Vec::new();
        for pk in parse_redeem_pubkeys(&redeem, true) {
            if !seen.contains(&pk) {
                seen.push(pk);
            }
            if seen.len() == n {
                break;
            }
        }
        if seen.len() != n {
            return err(format!(
                "timedecay redeem exposed {} member keys, kind says {n}",
                seen.len()
            ));
        }
        seen
    } else {
        parse_redeem_pubkeys(&redeem, true)
    };
    // binary_oracle_select: the wallet that may sign is the branch's NAMED key, parsed from
    // the redeem (members = [winner_a, winner_b, refund]). RevealA -> winner_a, RevealB ->
    // winner_b, Refund -> refund. We surface THIS as signer_xonly so the bettor signs the
    // correct leg; the trailing-pubkey heuristic below would always return the refund key
    // (the script ends with the refund CheckSig), which is only right for the Refund branch.
    let pari_named_xonly: Option<String> = if kind_base == "parimutuel_bid" && branch_refund {
        match member_pubkeys.first() {
            Some(pk) => Some(hex::encode(pk)),
            None => return err("parimutuel_bid redeem is missing the refund key".into()),
        }
    } else {
        None
    };
    let bos_named_xonly: Option<String> = if kind_base == "binary_oracle_select" {
        let idx = if branch_refund {
            2
        } else if bos_winner_is_a {
            0
        } else {
            1
        };
        match member_pubkeys.get(idx) {
            Some(pk) => Some(hex::encode(pk)),
            None => {
                return err("binary_oracle_select redeem is missing the branch's named key".into())
            }
        }
    } else {
        None
    };
    // escrow_bound: the branch's NAMED key, parsed from the redeem. members = [party_a, party_b,
    // refund] via the push-aware parser above. The trailing-pubkey heuristic below would always
    // return the refund key (the script ends with the refund CheckSig), which is only right for
    // the refund branch.
    let esc_named_xonly: Option<String> = if kind_base == "escrow_bound" {
        if member_pubkeys.len() != 3 {
            return err(format!(
                "escrow_bound redeem must expose exactly 3 keys (party_a, party_b, refund), found {}",
                member_pubkeys.len()
            ));
        }
        let idx = if branch_refund {
            2
        } else if sel_winner_is_a {
            0
        } else {
            1
        };
        member_pubkeys.get(idx).map(hex::encode)
    } else {
        None
    };
    // The single-signer kinds end with `<0x20><pubkey32> OpCheckSig`; surface that as the
    // signer the wallet must use (multi-party kinds report required_signers instead).
    let signer_xonly = if let Some(x) = bos_named_xonly.clone() {
        x
    } else if let Some(x) = pari_named_xonly.clone() {
        x
    } else if let Some(x) = esc_named_xonly.clone() {
        x
    } else if redeem.len() >= 34
        && redeem[redeem.len() - 1] == 0xac
        && redeem[redeem.len() - 34] == 0x20
    {
        hex::encode(&redeem[redeem.len() - 33..redeem.len() - 1])
    } else {
        String::new()
    };
    // The signatures the wallet(s) must produce, in the order/role the satisfier needs.
    let required_signers: Vec<serde_json::Value> = match kind_base.as_str() {
        "multisig" => member_pubkeys.iter().enumerate()
            .map(|(i, pk)| serde_json::json!({ "role": format!("member{}", i + 1), "xonly": hex::encode(pk) }))
            .collect(),
        "htlc" => {
            let idx = if branch_refund { 1 } else { 0 };
            let role = if branch_refund { "sender (refund)" } else { "receiver (claim)" };
            member_pubkeys.get(idx).map(|pk| vec![serde_json::json!({ "role": role, "xonly": hex::encode(pk) })]).unwrap_or_default()
        }
        "channel" => {
            if branch_refund {
                member_pubkeys.first().map(|pk| vec![serde_json::json!({ "role": "funder (refund)", "xonly": hex::encode(pk) })]).unwrap_or_default()
            } else {
                let mut v = Vec::new();
                if let Some(pk) = member_pubkeys.first() { v.push(serde_json::json!({ "role": "player1", "xonly": hex::encode(pk) })); }
                if let Some(pk) = member_pubkeys.get(1) { v.push(serde_json::json!({ "role": "player2", "xonly": hex::encode(pk) })); }
                v
            }
        }
        "deadman" => {
            // owner spends the IF branch; heir spends the ELSE branch after the timelock.
            let idx = if branch_refund { 1 } else { 0 };
            let role = if branch_refund { "heir (after timelock)" } else { "owner" };
            member_pubkeys.get(idx).map(|pk| vec![serde_json::json!({ "role": role, "xonly": hex::encode(pk) })]).unwrap_or_default()
        }
        "timedecay" => member_pubkeys
            .iter()
            .enumerate()
            .map(|(i, pk)| serde_json::json!({ "role": format!("member{}", i + 1), "xonly": hex::encode(pk) }))
            .collect(),
        "binary_oracle_select" => {
            // Exactly one named key spends the chosen leg (no co-signer): winner_a (RevealA),
            // winner_b (RevealB), or the refund key (Refund). signer_xonly already carries it.
            let role = if branch_refund { "refund (after timelock)" } else if bos_winner_is_a { "winner (outcome A)" } else { "winner (outcome B)" };
            if signer_xonly.is_empty() { vec![] } else { vec![serde_json::json!({ "role": role, "xonly": signer_xonly.clone() })] }
        }
        "parimutuel_bid" => {
            if branch_refund && !signer_xonly.is_empty() {
                vec![serde_json::json!({ "role": "ticket owner (CSV refund)", "xonly": signer_xonly.clone() })]
            } else {
                vec![]
            }
        }
        "zk_chess_event" => {
            let role = if branch_refund { "timeout refund (either seat)" } else { "winner (Groth16, not live)" };
            if signer_xonly.is_empty() { vec![] } else { vec![serde_json::json!({ "role": role, "xonly": signer_xonly.clone() })] }
        }
        "winner_bound" => {
            // A2 ends in the winner's OpCheckSig (the trailing heuristic finds it). A1 is pure
            // output binding: NO signature exists - anyone can relay, funds can only reach the
            // bound winner - so an empty list here is correct, not a gap.
            if signer_xonly.is_empty() { vec![] } else { vec![serde_json::json!({ "role": "winner (bound payout)", "xonly": signer_xonly.clone() })] }
        }
        "escrow_bound" => {
            // One named key per branch: party A / party B (each bound claim), or the refund key.
            let role = if branch_refund { "refund (after timelock)" } else if sel_winner_is_a { "party A (bound claim)" } else { "party B (bound claim)" };
            if signer_xonly.is_empty() { vec![] } else { vec![serde_json::json!({ "role": role, "xonly": signer_xonly.clone() })] }
        }
        _ => if signer_xonly.is_empty() { vec![] } else { vec![serde_json::json!({ "role": "signer", "xonly": signer_xonly.clone() })] },
    };

    let client = match client_for_network(&req.network).await {
        Ok(c) => c,
        Err(e) => return err(e),
    };
    let p2sh = match Address::try_from(p2sh_address.as_str()) {
        Ok(a) => a,
        Err(e) => return err(format!("bad p2sh address: {e}")),
    };
    let Some(utxos) = wallet_observation(&client, p2sh).await else {
        return Json(crate::node_status::freshness_refusal());
    };
    let utxo = match utxos.iter().find(|u| {
        u.outpoint.transaction_id.to_string() == src_tx_id && u.outpoint.index == outpoint_index
    }) {
        Some(u) => u,
        None => {
            return err(
                "P2SH UTXO not found on-chain (unconfirmed, spent, or wrong network)".into(),
            )
        }
    };
    let amount = utxo.utxo_entry.amount;
    // KIP-10 bound branches: the redeem COMMITS the payout (exactly one input, exactly one output
    // of (amount - baked fee) to the baked recipient). The spend tx must be built from those baked
    // values: a different fee or destination produces a sighash over a tx consensus is guaranteed
    // to reject, which reads as "unspendable" to the user (critic F4). The escrow refund branch
    // carries no binding (plain CSV + sig) and uses the normal fee.
    let bound_binding: Option<(u64, [u8; 32])> =
        if kind_base == "winner_bound" || (kind_base == "escrow_bound" && !branch_refund) {
            let blocks = match parse_bound_bindings(&redeem) {
                Ok(b) => b,
                Err(e) => return err(format!("cannot parse the redeem's binding block: {e}")),
            };
            let idx = if kind_base == "winner_bound" || sel_winner_is_a {
                0
            } else {
                1
            };
            match blocks.get(idx) {
                Some(x) => Some(*x),
                None => {
                    return err(format!(
                        "the redeem carries no KIP-10 binding block for this branch (found {})",
                        blocks.len()
                    ))
                }
            }
        } else {
            None
        };
    // The DEFAULT branch is priced by the spend's shape (same 2026-08-18 node-policy fix as
    // the other spend path): one P2SH input carrying satisfier + pushed redeem, up to two
    // outputs, the 16-byte marker payload. The bound branches are NOT repriced: their fee is
    // COMMITTED INSIDE THE REDEEM (KIP-10) and changing it here would break the binding the
    // script itself enforces - those fees are the covenant author's problem at authoring time.
    let shape_fee: u64 = {
        let ops = SpendKind::parse(&redeem_kind).map_or(1, |k| k.sig_op_count()) as u64;
        let sigscript_bound = ops * P2PK_SIGSCRIPT_BYTES + 96 + redeem.len() as u64 + 3;
        min_standard_fee(compute_mass_for_shape(
            &[(sigscript_bound, ops)],
            &[35, 35],
            16,
        ))
    };
    let zk_market_params = if kind_base == "zk_market_escrow" && !branch_refund {
        Some(
            match crate::zk_market_escrow::parse_zk_market_escrow(&redeem) {
                Ok(p) => p,
                Err(e) => return err(format!("cannot parse zk_market_escrow redeem: {e}")),
            },
        )
    } else {
        None
    };
    let baked_fee: Option<u64> = if kind_base == "keep" || kind_base == "whitelist" {
        redeem_kind
            .split_once(':')
            .and_then(|(_, fee)| fee.parse::<u64>().ok())
    } else {
        None
    };
    if kind_base == "keep" && req.destination_addr.trim() != p2sh_address {
        return err(format!(
            "a refreshing lock can only pay its own address ({p2sh_address})"
        ));
    }
    if kind_base == "whitelist" {
        let dest = match Address::try_from(req.destination_addr.trim()) {
            Ok(addr) => addr,
            Err(e) => return err(format!("bad destination_addr: {e}")),
        };
        let payload = dest.payload.as_slice();
        if dest.version != kaspa_addresses::Version::PubKey || payload.len() != 32 {
            return err("a pay list can only pay a 32-byte schnorr address".into());
        }
        let mut key = [0u8; 32];
        key.copy_from_slice(payload);
        if !crate::continuation::whitelist_keys(&redeem).contains(&key) {
            return err("destination_addr is not on this pay list".into());
        }
    }
    let fee_used: u64 = if let Some(fee) = baked_fee {
        fee
    } else if let Some(p) = &zk_market_params {
        p.tx_fee_sompi
    } else {
        bound_binding.map(|(f, _)| f).unwrap_or(shape_fee)
    };
    if amount <= fee_used {
        return err(format!(
            "locked amount ({amount} sompi) does not cover the fee ({fee_used} sompi)"
        ));
    }
    let dest_script = match script_pub_key_from_address(&req.destination_addr) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    if let Some((_, recipient)) = bound_binding {
        // The output spk is baked into the redeem; any other destination cannot confirm. Refuse
        // with the one address that can, so the caller can fix the request instead of guessing.
        let mut expected = Vec::with_capacity(34);
        expected.push(0x20);
        expected.extend_from_slice(&recipient);
        expected.push(0xac);
        let expected_spk = ScriptPublicKey::new(0, ScriptVec::from_slice(&expected));
        if dest_script != expected_spk {
            let bound_addr = Address::new(
                prefix_for_network(&req.network),
                kaspa_addresses::Version::PubKey,
                &recipient,
            );
            return err(format!(
                "destination_addr is not the bound recipient: this covenant can only pay {bound_addr}"
            ));
        }
    }
    // sig_op_count is committed in the sighash and must cover the redeem's sig ops or the
    // node rejects "script units exceeded": multisig counts one per listed pubkey, the
    // channel redeem has 3 (CheckSigVerify + CheckSig in IF, CheckSig in ELSE), others 1.
    // Mirrors the custodial /spend handler exactly so the same sighash is produced.
    let sig_op_count: u8 = SpendKind::parse(&redeem_kind).map_or(1, |k| k.sig_op_count());
    // Relative-timelock (CSV) spends commit the aging requirement in the INPUT SEQUENCE (BIP68),
    // not lock_time: an rcsv covenant always, a binary_oracle_select REFUND, and an escrow_bound
    // REFUND. Every other spend uses 0 (non-final). Mirrors the custodial /spend handler so the
    // sighash matches.
    let spend_sequence: u64 = if kind_base == "binary_oracle_select" && branch_refund {
        bos_min_seq
    } else if kind_base == "escrow_bound" && branch_refund {
        escrow_min_seq
    } else if kind_base == "parimutuel_bid" && branch_refund {
        pari_min_seq
    } else {
        rcsv_min_seq
    };
    let inputs = vec![TransactionInput {
        previous_outpoint: TransactionOutpoint {
            transaction_id: utxo.outpoint.transaction_id,
            index: utxo.outpoint.index,
        },
        signature_script: vec![],
        sequence: spend_sequence, // rcsv / bos-refund: satisfies OpCheckSequenceVerify; all others 0 (non-final)
        sig_op_count,
    }];
    // Outputs: normally a single payout. For a DRAW 50/50 split (channel cooperative close with a
    // second destination), build TWO outputs each ~half of (amount - fee). The odd sompi goes to the
    // first destination; both signers see the exact split in the committed SIG_HASH_ALL sighash, so
    // neither can alter it. The split is rejected if either half would fall below the dust floor.
    let split_close = req
        .split_destination_addr
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    let outputs = if let Some(split_addr) = split_close {
        if kind_base != "channel" || branch_refund {
            return err(
                "split_destination_addr is only valid for a channel cooperative close (the draw 50/50 split)".into(),
            );
        }
        let split_script = match script_pub_key_from_address(split_addr) {
            Ok(s) => s,
            Err(e) => return err(format!("bad split_destination_addr: {e}")),
        };
        // The SAME fee the plan reports (fee_sompi below), or the split halves the site
        // verifies (amount_a + amount_b == in - plan.fee_sompi) would not add up.
        let payable = amount - fee_used;
        let half_b = payable / 2;
        let half_a = payable - half_b; // the odd sompi goes to destination_addr.
        if half_b < DUST_THRESHOLD {
            return err(format!(
                "draw split refused: each half ({half_a}/{half_b} sompi) would fall below the {DUST_THRESHOLD} dust floor; the pot is too small to split"
            ));
        }
        vec![
            TransactionOutput {
                value: half_a,
                script_public_key: dest_script,
            },
            TransactionOutput {
                value: half_b,
                script_public_key: split_script,
            },
        ]
    } else if req.covenant_fee_bps.unwrap_or(0) > 0 {
        let bps = u64::from(req.covenant_fee_bps.unwrap_or(0).min(1000));
        let payable = amount.saturating_sub(fee_used);
        let fee_amt = payable.saturating_mul(bps) / 10_000;
        let win_amt = payable.saturating_sub(fee_amt);
        if fee_amt < DUST_THRESHOLD || win_amt < DUST_THRESHOLD {
            return err(format!(
                "covenant fee refused: winner {win_amt} / fee {fee_amt} sompi would fall below the {DUST_THRESHOLD} dust floor"
            ));
        }
        let fee_script = if let Some(fa) = req
            .fee_destination_addr
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            match script_pub_key_from_address(fa) {
                Ok(s) => s,
                Err(e) => return err(format!("bad fee_destination_addr: {e}")),
            }
        } else {
            dest_script.clone()
        };
        vec![
            TransactionOutput {
                value: win_amt,
                script_public_key: dest_script,
            },
            TransactionOutput {
                value: fee_amt,
                script_public_key: fee_script,
            },
        ]
    } else if let Some(params) = &zk_market_params {
        let total_fee =
            crate::zk_market_escrow::MARKET_FEE_SOMPI.saturating_add(params.tx_fee_sompi);
        if amount <= total_fee {
            return err(format!(
                "locked amount ({amount} sompi) does not cover the 5 KAS market fee plus baked tx fee ({total_fee} sompi)"
            ));
        }
        let bounty = amount - total_fee;
        let mut fee_spk = Vec::with_capacity(34);
        fee_spk.push(0x20);
        fee_spk.extend_from_slice(&params.fee_to_pubkey);
        fee_spk.push(0xac);
        let fee_script = ScriptPublicKey::new(0, ScriptVec::from_slice(&fee_spk));
        vec![
            TransactionOutput {
                value: bounty,
                script_public_key: dest_script,
            },
            TransactionOutput {
                value: crate::zk_market_escrow::MARKET_FEE_SOMPI,
                script_public_key: fee_script,
            },
        ]
    } else {
        vec![TransactionOutput {
            value: amount - fee_used,
            script_public_key: dest_script,
        }]
    };
    // Capture the split amounts (a, b) before `outputs` is moved into the unsigned tx, so the
    // response can echo the exact two-output plan for client-side verification.
    let split_amounts: Option<(u64, u64)> = if split_close.is_some() && outputs.len() == 2 {
        Some((outputs[0].value, outputs[1].value))
    } else {
        None
    };
    // A spend that takes a CLTV branch MUST carry lock_time = lock_daa (with a non-final
    // input sequence, set above) so OpCheckLockTimeVerify passes, and the chain must have
    // reached that DAA. This applies to a timelock covenant, an HTLC refund, and a channel
    // refund. Claims / cooperative closes / other single-signer kinds use 0. NOTE:
    // binary_oracle_select uses CSV (relative timelock via the input sequence above), NOT
    // CLTV, so its refund leaves lock_time at 0 - it is intentionally absent from this chain.
    let spend_lock_time = timelock_daa
        .or(if kind_base == "htlc" && branch_refund {
            htlc_lock_daa
        } else {
            None
        })
        .or(if kind_base == "channel" && branch_refund {
            channel_lock_daa
        } else {
            None
        })
        .or(if kind_base == "deadman" && branch_refund {
            deadman_lock_daa
        } else {
            None
        })
        .or(if td_after {
            td_parts.get(3).copied()
        } else {
            None
        })
        .unwrap_or(0);
    let unsigned = Transaction::new_non_finalized(
        0,
        inputs,
        outputs,
        spend_lock_time,
        SubnetworkId::from_bytes([0u8; 20]),
        0,
        SPEND_MARKER_PAYLOAD.to_vec(),
    );
    // The exact (non-empty) payload committed in this tx's sighash. Captured before `unsigned` is
    // moved into the session so the spend_plan can echo it: the browser folds payload_hash into its
    // local sighash recomputation, and for a NON-empty native payload payload_hash = hash(var_bytes),
    // NOT ZERO_HASH. Without this the wallet recomputes the empty-payload sighash and refuses an
    // honest payout (docs/SIGHASH_PARITY.md). Mirrors deploy_plan.payload_hex.
    let spend_payload_hex = hex::encode(unsigned.payload.as_slice());
    let entry = UtxoEntry {
        amount,
        script_public_key: p2sh_script_pubkey(&redeem),
        block_daa_score: utxo.utxo_entry.block_daa_score,
        is_coinbase: utxo.utxo_entry.is_coinbase,
    };
    if !same_wallet_inputs(&unsigned.inputs, std::slice::from_ref(&entry), &utxos) {
        return err("The current lock differs from the selected output. Refresh it before preparing a spend.".into());
    }
    let signable = SignableTransaction::with_entries(unsigned.clone(), vec![entry.clone()]);
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), 0, SIG_HASH_ALL, &mut reused);
    let sighash_hex = hex::encode(sig_hash.as_bytes());

    let session_id = uuid::Uuid::new_v4().to_string();
    let now_ts = chrono::Utc::now().timestamp();
    {
        let mut s = wallet_sessions().lock().unwrap();
        s.retain(|_, v| v.created_at > now_ts - 600); // drop sessions older than 10 min
        s.insert(
            session_id.clone(),
            PendingWalletSpend {
                network: req.network.clone(),
                unsigned_tx: unsigned,
                entry,
                redeem,
                deploy_tx_id: src_tx_id.clone(),
                kind: redeem_kind.clone(),
                branch_refund,
                winner_is_a: if kind_base == "timedecay" {
                    !td_after
                } else {
                    sel_winner_is_a
                },
                member_pubkeys: member_pubkeys.clone(), // also read below for spend_plan.total (multisig N)
                created_at: now_ts,
            },
        );
    }
    // A hashlock spend, an HTLC CLAIM, and a binary_oracle_select REVEAL must also reveal the
    // preimage (the winning outcome's secret) in submit-signed. The bos refund needs no preimage.
    let needs_preimage = kind_base == "hashlock"
        || (kind_base == "htlc" && !branch_refund)
        || (kind_base == "binary_oracle_select" && !branch_refund);
    let is_multi = matches!(kind_base.as_str(), "multisig" | "channel")
        && !(kind_base == "channel" && branch_refund);
    // The plan has no signature. Flag off does not start the oracle. Flag on
    // runs the redeem alone and that result is not a signed spend.
    let oracle = crate::toccata_oracle::unsigned_prepare_oracle(&redeem_hex).await;
    let plan_note = if is_multi {
        "Each required signer signs this exact sighash (BIP340 Schnorr) in their own wallet, then POST {session_id, signatures:[{signer_xonly, signature_hex}], ...} to /covenant/p2sh/submit-signed. No key is sent to the server."
    } else {
        "Sign the sighash (BIP340 Schnorr) with the covenant key in your wallet, then POST {session_id, signature_hex} (plus preimage_hex for a hashlock or HTLC claim) to /covenant/p2sh/submit-signed. No key is sent to the server."
    };
    let note = format!("{plan_note} This response is an unsigned plan. It was not signed here and it was not broadcast.");
    Json(serde_json::json!({
        "success": true,
        "signed": oracle.signed,
        "broadcast": oracle.broadcast,
        "exec_verified": oracle.exec_verified,
        "verification": "unchecked",
        "preflight": oracle.preflight,
        "oracle_simulate": oracle.oracle_simulate,
        "session_id": session_id,
        "sighash": sighash_hex,
        "sign_scheme": "bip340-schnorr-secp256k1",
        "signer_xonly": signer_xonly,
        "required_signers": required_signers,
        "branch": if kind_base == "timedecay" { Some(if td_after { "after" } else { "now" }) } else if matches!(kind_base.as_str(), "htlc" | "channel") { Some(if branch_refund { "refund" } else if kind_base == "htlc" { "claim" } else { "close" }) } else if kind_base == "deadman" { Some(if branch_refund { "heir" } else { "owner" }) } else if kind_base == "binary_oracle_select" { Some(if branch_refund { "refund" } else if bos_winner_is_a { "reveal_a" } else { "reveal_b" }) } else if kind_base == "escrow_bound" { Some(if branch_refund { "refund" } else if sel_winner_is_a { "claim_a" } else { "claim_b" }) } else { None },
        "p2sh_address": p2sh_address,
        "amount_sompi": amount,
        "destination": req.destination_addr,
        // DRAW split (when present): the two server-derived outputs so the client can verify the tx
        // pays exactly destination_addr + split_destination_addr each ~half, and nothing else.
        "split": match (split_close, split_amounts) {
            (Some(split_addr), Some((a, b))) => serde_json::json!({
                "destination_a": req.destination_addr.clone(),
                "amount_a_sompi": a,
                "destination_b": split_addr,
                "amount_b_sompi": b,
            }),
            _ => serde_json::Value::Null,
        },
        "redeem_kind": redeem_kind,
        "needs_preimage": needs_preimage,
        // CLIENT-SIDE VERIFY (trust-audit item #1): the exact buildUnsignedSpend params so the
        // wallet can rebuild THIS tx, assert it pays destination_addr the derived amount and
        // nothing else, recompute the sighash locally, and REFUSE to sign on any mismatch -
        // closing the "browser blind-signs a server-computed digest" vector. Purely additive;
        // older clients ignore it and fall back to signing the `sighash` field.
        "spend_plan": {
            "input": {
                "transaction_id": utxo.outpoint.transaction_id.to_string(),
                "index": utxo.outpoint.index,
                "amount_sompi": amount,
            },
            "redeem_hex": redeem_hex.clone(),
            "destination_addr": req.destination_addr.clone(),
            // For the bound kinds this is the redeem's BAKED fee, not the flat TX_FEE: the
            // binding block commits outputs[0].amount == amount - baked_fee, so the plan must too.
            "output_amount_sompi": amount - fee_used,
            "fee_sompi": fee_used,
            "version": 0,
            // The non-empty spend marker committed in the sighash (b"covex-p2sh-spend"). The wallet
            // MUST fold this into its local sighash recomputation (payload_hash = hash(var_bytes)),
            // or the recomputed digest lands on the empty-payload rule and the honest payout is
            // refused. Additive: older clients ignore it. See docs/SIGHASH_PARITY.md.
            "payload_hex": spend_payload_hex,
            "lock_time": spend_lock_time,
            "sequence": spend_sequence,
            "sig_op_count": sig_op_count,
            "kind_base": kind_base.clone(),
            // The m-of-N N for multisig sigOpCount (the ONLY kind here that uses it; oracle kinds
            // are rejected above). All other kinds have a fixed sig-op count, so null is correct.
            "total": if kind_base == "multisig" { serde_json::json!(member_pubkeys.len()) } else { serde_json::Value::Null },
            "branch": branch.clone(),
        },
        "note": note,
    }))
}

/// One member's signature in a multi-party non-custodial submit.
#[derive(Deserialize)]
pub struct WalletSigEntry {
    /// The signer's x-only pubkey (hex), matching a member of the redeem script. Optional: the wallet
    /// signer answers {index, signature_hex}, and a single signer spend also sends signature_hex at the top.
    #[serde(default)]
    pub signer_xonly: String,
    /// Wallet answers also carry the input index. Ignored here, accepted so the body is not refused.
    #[serde(default)]
    #[allow(dead_code)]
    pub index: Option<u32>,
    /// That signer's 64-byte BIP340 Schnorr signature (hex) over the prepared sighash.
    pub signature_hex: String,
}

#[derive(Deserialize)]
pub struct WalletSubmitRequest {
    pub session_id: String,
    /// Single-signer kinds (singlesig/hashlock/timelock, HTLC, channel-refund): the one
    /// 64-byte BIP340 Schnorr signature (hex) over the prepared sighash.
    #[serde(default)]
    pub signature_hex: Option<String>,
    /// Multi-party kinds (multisig, channel cooperative close): one entry per signing
    /// member. Each signature is over the SAME prepared sighash; the server orders them by
    /// the redeem's pubkey order. No key is ever sent - only signatures.
    #[serde(default)]
    pub signatures: Option<Vec<WalletSigEntry>>,
    /// For a hashlock covenant or an HTLC claim: the preimage P. Pushed into the satisfier.
    /// Not a server secret (it is revealed on-chain by the spend anyway).
    #[serde(default)]
    pub preimage_hex: Option<String>,
    /// ZK Market prove path: Groth16 proof bytes. Authorization is the proof, not a Schnorr.
    #[serde(default)]
    pub proof_hex: Option<String>,
}

/// POST /covenant/p2sh/submit-signed - assemble the wallet signature(s) into the satisfier
/// and broadcast. The server never had any key; it only relays the signed tx.
pub async fn submit_signed_handler(
    Extension(db): Extension<db::Db>,
    Json(req): Json<WalletSubmitRequest>,
) -> Json<serde_json::Value> {
    let err = |m: String| Json(serde_json::json!({ "success": false, "error": m }));
    let pending = {
        let mut s = wallet_sessions().lock().unwrap();
        match s.remove(&req.session_id) {
            Some(p) => p,
            None => return err("unknown or expired session_id (call prepare-spend first; sessions last 10 minutes)".into()),
        }
    };
    if !wallet_session_fresh(pending.created_at, chrono::Utc::now().timestamp()) {
        return Json(crate::node_status::freshness_refusal());
    }
    let parse_sig = |h: &str| -> Option<[u8; 64]> {
        hex::decode(h.trim().trim_start_matches("0x"))
            .ok()
            .and_then(|b| b.try_into().ok())
    };
    // The single signature (single-signer kinds) and/or the per-member map (multi-party).
    let solo: Option<[u8; 64]> = match req
        .signature_hex
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        Some(h) => match parse_sig(h) {
            Some(s) => Some(s),
            None => return err("signature_hex must be a 64-byte BIP340 Schnorr signature".into()),
        },
        None => None,
    };
    let mut sigs: std::collections::HashMap<String, [u8; 64]> = std::collections::HashMap::new();
    if let Some(list) = &req.signatures {
        for e in list {
            match parse_sig(&e.signature_hex) {
                Some(s) => {
                    sigs.insert(
                        e.signer_xonly
                            .trim()
                            .trim_start_matches("0x")
                            .to_lowercase(),
                        s,
                    );
                }
                None => return err(format!("bad signature_hex for signer {}", e.signer_xonly)),
            }
        }
    }
    let kind_base = pending
        .kind
        .split(':')
        .next()
        .unwrap_or(&pending.kind)
        .to_string();
    let preimage: Option<Vec<u8>> = req
        .preimage_hex
        .as_ref()
        .and_then(|p| hex::decode(p.trim()).ok());
    if kind_base == "timedecay" {
        let parts: Vec<u64> = pending
            .kind
            .strip_prefix("timedecay:")
            .map(|s| s.split(':').filter_map(|x| x.parse::<u64>().ok()).collect())
            .unwrap_or_default();
        let need = if pending.winner_is_a {
            parts.get(1).copied().unwrap_or(0)
        } else {
            parts.get(2).copied().unwrap_or(0)
        } as usize;
        let have = pending
            .member_pubkeys
            .iter()
            .filter(|pk| sigs.contains_key(&hex::encode(pk)))
            .count();
        if have != need {
            return err(format!(
                "timedecay {} branch needs {need} member signature(s), got {have}",
                if pending.winner_is_a { "now" } else { "after" }
            ));
        }
    }
    // Assemble the satisfier from the externally-produced signature(s). Byte-identical to the
    // custodial build_* satisfiers; only the signatures' provenance differs (wallet, not server).
    let sig_script = if kind_base == "zk_market_escrow" && !pending.branch_refund {
        let proof = match req.proof_hex.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(h) => match hex::decode(h.trim()) {
                Ok(b) if !b.is_empty() => b,
                _ => return err("zk_market_escrow prove spend needs proof_hex".into()),
            },
            None => return err("zk_market_escrow prove spend needs proof_hex".into()),
        };
        match crate::zk_market_escrow::build_zk_market_prove_satisfier(&proof, &pending.redeem) {
            Ok(s) => s,
            Err(e) => return err(e),
        }
    } else {
        match assemble_noncustodial_satisfier(
            &kind_base,
            pending.branch_refund,
            &pending.redeem,
            &pending.member_pubkeys,
            &sigs,
            solo.as_ref(),
            preimage.as_deref(),
            None,
            pending.winner_is_a,
        ) {
            Ok(s) => s,
            Err(e) => return err(e),
        }
    };
    let mut signable =
        SignableTransaction::with_entries(pending.unsigned_tx.clone(), vec![pending.entry.clone()]);
    signable.tx.inputs[0].signature_script = sig_script;
    signable.tx.finalize();
    // Off returns before the node recheck and before submit. On replays the
    // signed transaction and still returns here unless that replay exits 0.
    let verdict = crate::toccata_oracle::preflight_signed_spend_async(&signable, 0).await;
    if let Some(reason) = crate::toccata_oracle::spend_broadcast_block(&verdict) {
        return err(reason);
    }
    let client = match client_for_network(&pending.network).await {
        Ok(c) => c,
        Err(e) => return err(e),
    };
    // The original outpoint and its complete signed context must still match.
    let Ok(address) = kaspa_txscript::extract_script_pub_key_address(
        &pending.entry.script_public_key,
        prefix_for_network(&pending.network),
    ) else {
        return err("Could not verify the lock address.".into());
    };
    let Some(live) = wallet_observation(&client, address).await else {
        return Json(crate::node_status::freshness_refusal());
    };
    if !same_wallet_inputs(
        &pending.unsigned_tx.inputs,
        std::slice::from_ref(&pending.entry),
        &live,
    ) {
        return Json(crate::node_status::freshness_refusal());
    }
    let rpc_tx = RpcTransaction::from(&signable.tx);
    if !crate::wrpc::paired_mainnet(&client).await
        || !wallet_session_fresh(pending.created_at, chrono::Utc::now().timestamp())
    {
        return Json(crate::node_status::freshness_refusal());
    }
    match client.submit_transaction(rpc_tx, false).await {
        Ok(tx_id) => {
            let tx_id_str = tx_id.to_string();
            // The chain fact is committed before the spent marker. If the marker
            // fails, the response still carries the transaction id and says the
            // local record did not save. Singlesig is the path this ledger covers.
            let mut local_record = crate::ledger::LOCAL_SAVED;
            if kind_base == "singlesig" {
                let out_amount = signable
                    .tx
                    .outputs
                    .first()
                    .map(|output| output.value)
                    .unwrap_or(0);
                let book = crate::ledger::record_effect_after_accept(
                    &db,
                    &tx_id_str,
                    0,
                    out_amount as i64,
                    None,
                    crate::ledger::EFFECT_COVENANT_SPENT,
                    &format!("spent:{}", pending.deploy_tx_id),
                    Some(&format!("{}:0", pending.deploy_tx_id)),
                )
                .await;
                let marked = crate::db::mark_p2sh_spent(&db, &pending.deploy_tx_id, &tx_id_str).await;
                local_record = if book.local_record == crate::ledger::LOCAL_UNSAVED || marked.is_err()
                {
                    crate::ledger::LOCAL_UNSAVED
                } else {
                    crate::ledger::LOCAL_SAVED
                };
            } else {
                let _ = crate::db::mark_p2sh_spent(&db, &pending.deploy_tx_id, &tx_id_str).await;
            }
            let note = if local_record == crate::ledger::LOCAL_UNSAVED {
                "The node accepted this transaction. The local record did not save."
            } else {
                "Wallet-signed spend broadcast; no key touched the server."
            };
            Json(serde_json::json!({
                "success": true,
                "spend_tx_id": tx_id_str,
                "local_record": local_record,
                "note": note
            }))
        }
        Err(e) => err(format!(
            "broadcast rejected: {e} (a wrong signature, or the wallet signing a different sighash, fails the script)"
        )),
    }
}

// ── Non-custodial wallet-FUNDED deploy (3.1): the deploy-side analog of
// prepare-spend/submit-spend. The server builds the unsigned funding tx (locking the
// stake to the P2SH and carrying the aa20+redeem payload) and returns its sighash; the
// deployer's WALLET signs it; submit-deploy assembles the P2PK signature_script and
// broadcasts. The deployer's private key never touches the server, so a mainnet covenant
// can be deployed trustlessly (no dev key, no key upload). The redeem locks to the
// deployer's own x-only pubkey, derived from their address. ──

/// Build (redeem, redeem_kind) for a non-custodial wallet deploy from the spec + the deployer's
/// x-only pubkey (extracted from their address - no secret key needed).
///
/// GAP 3: this now delegates to the SHARED `parse_redeem_spec` (the single source of truth both
/// deploy paths use), so the deployable set is IDENTICAL to the custodial path. `dev_xonly` is None
/// (the wallet flow never uses dev wallets - the deployer signs in their own browser), so any kind
/// whose only key source was the dev wallets still errors exactly as the old builder did. The kind
/// string comes from `RedeemKind::kind_str()`, byte-identical to the strings this builder used to
/// return, so already-deployed wallet covenants keep round-tripping through `SpendKind::parse`.
fn build_redeem_from_spec(spec: &RedeemSpec, owner_xonly: &[u8; 32]) -> BResult<(Vec<u8>, String)> {
    if spec.kind == "silverscript" {
        let hex = spec
            .redeem_script_hex
            .as_ref()
            .map(|s| s.trim().trim_start_matches("0x"))
            .filter(|s| !s.is_empty())
            .ok_or(
                "silverscript deploy requires redeem_script_hex from a successful /api/compile",
            )?;
        if hex.len() < 2 || hex.len() % 2 != 0 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("redeem_script_hex must be even-length hex".into());
        }
        let redeem = hex::decode(hex).map_err(|e| format!("bad redeem_script_hex: {e}"))?;
        // 20_000 priced payload bytes, minus aa20 and the 32-byte script hash.
        const PRICED_REDEEM_BYTES: usize = 19_966;
        if redeem.is_empty() || redeem.len() > PRICED_REDEEM_BYTES {
            return Err("compiled redeem script is empty or too large to deploy".into());
        }
        crate::disassembler::validate_deployable_redeem(&redeem)?;
        return Ok((redeem, "silverscript".into()));
    }
    let kind = parse_redeem_spec(spec, owner_xonly, None)?;
    Ok((kind.redeem_script()?, kind.kind_str()))
}

#[derive(Deserialize)]
pub struct PrepareDeployRequest {
    #[serde(default = "default_network")]
    pub network: String,
    /// The deployer's address (a 32-byte schnorr P2PK address). Funds the lock and, for the
    /// single-signer kinds, becomes the redeem key. The key itself is NEVER sent.
    pub deployer_addr: String,
    pub stake_kas: Box<serde_json::value::RawValue>,
    pub redeem: RedeemSpec,
    /// Compile abi. When this is an object, the prepare answer includes
    /// compiled_entries. It does not change the funding transaction.
    #[serde(default)]
    pub abi: Option<serde_json::Value>,
    /// Source text. source_sha256 is the SHA-256 of these exact bytes.
    #[serde(default)]
    pub source: Option<String>,
}

struct PendingDeploy {
    network: String,
    unsigned_tx: Transaction,
    /// One entry per input, in input order. Multi-UTXO funding stores all of them so the
    /// browser can sign each input's sighash and submit assembles every signature_script.
    entries: Vec<UtxoEntry>,
    redeem: Vec<u8>,
    redeem_kind: String,
    p2sh_address: String,
    deployer_addr: String,
    stake_sompi: u64,
    created_at: i64,
}

fn deploy_sessions() -> &'static Mutex<std::collections::HashMap<String, PendingDeploy>> {
    static S: std::sync::OnceLock<Mutex<std::collections::HashMap<String, PendingDeploy>>> =
        std::sync::OnceLock::new();
    S.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

/// POST /covenant/p2sh/prepare-deploy - build the unsigned funding tx + return the sighash
/// the deployer's wallet must sign. No key touches the server.
pub async fn prepare_deploy_handler(
    Extension(_db): Extension<db::Db>,
    Json(req): Json<PrepareDeployRequest>,
) -> Json<serde_json::Value> {
    let err = |m: String| Json(serde_json::json!({ "success": false, "error": m }));
    let is_mainnet = is_mainnet(&req.network);
    // Pre-Toccata, Kaspa mainnet does not enforce covenant scripts, so gate mainnet deploys
    // behind the same flag the operator flips at activation. Testnets are always open.
    if is_mainnet && !crate::crawler::mainnet_covenants_enabled() {
        return err("mainnet covenants activate at the Toccata hard fork (set COVEX_MAINNET_COVENANTS_ENABLED=true once it is live). Deploy on a testnet until then.".into());
    }
    // GAP 3 / GATE 2 parity: now that this wallet path shares the SAME redeem-kind parser as the
    // custodial dev path, it can deploy oracle_enforced / oracle_escrow (and their _refundable
    // forms) and binary_oracle_select. Mirror the dev path's mainnet gates EXACTLY so the wallet
    // path is no weaker. Oracle-enforced kinds still put the disclosed oracle key in the payout
    // path, so they stay FROZEN for value on mainnet until the trustless rebuild lands; the
    // deterministic primitives (singlesig/hashlock/timelock/multisig/htlc/channel/deadman/csv) are
    // unaffected. Testnets stay open. The check is the SHARED oracle_kinds_frozen_on_mainnet (the
    // same function p2sh_deploy_handler calls), so the two paths cannot drift apart.
    if let Err(e) = oracle_kinds_frozen_on_mainnet(&req.network, &req.redeem.kind) {
        return err(e);
    }
    // FAIL-CLOSED (fund-stranding): the wallet assembler can build both rungs and the
    // consensus test accepts those scripts, but no mainnet coin has spent either rung.
    // Keep mainnet deploys frozen until that coin exists. Testnets stay open.
    if is_mainnet && req.redeem.kind == "timedecay" {
        return err("timedecay covenants are frozen on mainnet: no wallet spend path can redeem them yet, so locked funds would be stranded. Deploy on a testnet while the timedecay spend assembler is completed, or use timelock/multisig on mainnet.".into());
    }
    // binary_oracle_select on mainnet must commit to an EXTERNAL resolver's published hashes
    // (hash_a_hex + hash_b_hex) so the market creator cannot self-resolve via the preimage path.
    if is_mainnet
        && req.redeem.kind.starts_with("binary_oracle_select")
        && !(req.redeem.hash_a_hex.is_some() && req.redeem.hash_b_hex.is_some())
    {
        return err("binary_oracle_select on mainnet must commit to an external resolver's published hashes (hash_a_hex + hash_b_hex). The preimage_hex/preimage_b_hex path lets the market creator self-resolve and is disabled on mainnet.".into());
    }
    // The deployer's x-only pubkey IS the payload of a 32-byte schnorr P2PK address.
    let owner_addr = match Address::try_from(req.deployer_addr.as_str()) {
        Ok(a) => a,
        Err(e) => return err(format!("invalid deployer address: {e}")),
    };
    let owner_xonly: [u8; 32] = match owner_addr.payload.as_slice().try_into() {
        Ok(x) => x,
        Err(_) => {
            return err(
                "deployer must be a 32-byte schnorr P2PK address (kaspa:q.../kaspatest:q...)"
                    .into(),
            )
        }
    };
    let (redeem, redeem_kind) = match build_redeem_from_spec(&req.redeem, &owner_xonly) {
        Ok(v) => v,
        Err(e) => return err(e),
    };
    let p2sh_spk = p2sh_script_pubkey(&redeem);
    let p2sh_addr = match p2sh_address(&redeem, prefix_for_network(&req.network)) {
        Ok(a) => a.to_string(),
        Err(e) => return err(e),
    };
    let stake_sompi = match deploy_stake_sompi(&req.stake_kas) {
        Ok(amount) => amount,
        Err(message) => return err(message),
    };
    if let Some(fee) = redeem_kind
        .strip_prefix("keep:")
        .or_else(|| redeem_kind.strip_prefix("whitelist:"))
        .and_then(|s| s.parse::<u64>().ok())
    {
        if let Err(e) = crate::continuation::keep_stake_covers_fee(stake_sompi, fee) {
            return err(e);
        }
    }
    let client = match client_for_network(&req.network).await {
        Ok(c) => c,
        Err(e) => return err(e),
    };
    let Some(utxos) = wallet_observation(&client, owner_addr.clone()).await else {
        return Json(crate::node_status::freshness_refusal());
    };
    if utxos.is_empty() {
        return err("no UTXOs for the deployer address (fund it first)".into());
    }
    // Select as many of the deployer's UTXOs as the stake + mass-scaled fee needs, largest
    // first. The lockable amount is bounded only by the deployer's TOTAL balance. Every
    // selected UTXO is the deployer's own P2PK, so the browser signs each input with the
    // same key (one signature per input).
    let (selected, fee) =
        match select_utxos_with_fee(&utxos, stake_sompi, 1, 34 + redeem.len() as u64, |u| {
            u.utxo_entry.amount
        }) {
            Ok(v) => v,
            Err(e) => return err(e),
        };
    let Some(total_input) = selected
        .iter()
        .try_fold(0u64, |sum, u| sum.checked_add(u.utxo_entry.amount))
    else {
        return err("The input total exceeds the supported sompi range.".into());
    };
    let deployer_script = selected[0].utxo_entry.script_public_key.clone();
    let Some(mut change) = total_input
        .checked_sub(stake_sompi)
        .and_then(|v| v.checked_sub(fee))
    else {
        return err("The selected inputs cannot cover the amount and fee.".into());
    };
    if change > 0 && change < DUST_THRESHOLD {
        change = 0;
    }
    let mut outputs = vec![TransactionOutput {
        value: stake_sompi,
        script_public_key: p2sh_spk,
    }];
    if change > 0 {
        outputs.push(TransactionOutput {
            value: change,
            script_public_key: deployer_script,
        });
    }
    let inputs: Vec<TransactionInput> = selected
        .iter()
        .map(|u| TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: u.outpoint.transaction_id,
                index: u.outpoint.index,
            },
            signature_script: vec![],
            sequence: 0,
            sig_op_count: 1,
        })
        .collect();
    // Same aa20 + blake2b(redeem) + full-redeem payload as the custodial deploy (required
    // for the sighash, crawler-discoverable, and trustless on-chain recovery).
    let mut deploy_payload = vec![0xaa, 0x20];
    deploy_payload.extend_from_slice(&blake2b256(&redeem));
    deploy_payload.extend_from_slice(&redeem);
    let unsigned = Transaction::new_non_finalized(
        0,
        inputs,
        outputs,
        0,
        SubnetworkId::from_bytes([0u8; 20]),
        0,
        deploy_payload,
    );
    // One entry per input, in input order.
    let entries: Vec<UtxoEntry> = selected
        .iter()
        .map(|u| UtxoEntry {
            amount: u.utxo_entry.amount,
            script_public_key: u.utxo_entry.script_public_key.clone(),
            block_daa_score: u.utxo_entry.block_daa_score,
            is_coinbase: u.utxo_entry.is_coinbase,
        })
        .collect();
    let owner_script = kaspa_txscript::pay_to_address_script(&owner_addr);
    if entries.iter().any(|e| e.script_public_key != owner_script)
        || !same_wallet_inputs(&unsigned.inputs, &entries, &utxos)
    {
        return err(
            "The selected funding outputs are inconsistent. Refresh them before preparing a lock."
                .into(),
        );
    }
    let signable = SignableTransaction::with_entries(unsigned.clone(), entries.clone());
    // Compute the sighash for EVERY input. Each input commits the SAME outputs (SIG_HASH_ALL)
    // but its own outpoint, so the per-input sighashes differ; the browser signs each.
    let mut reused = SigHashReusedValues::new();
    let mut inputs_json = Vec::with_capacity(selected.len());
    for (i, u) in selected.iter().enumerate() {
        let sh =
            calc_schnorr_signature_hash(&signable.as_verifiable(), i, SIG_HASH_ALL, &mut reused);
        inputs_json.push(serde_json::json!({
            "index": i,
            "outpoint_tx": u.outpoint.transaction_id.to_string(),
            "outpoint_index": u.outpoint.index,
            "sighash": hex::encode(sh.as_bytes()),
            "amount_sompi": u.utxo_entry.amount,
        }));
    }
    // Back-compat: a single-input deploy still exposes a top-level `sighash` (== inputs[0]).
    let sighash_hex = inputs_json
        .first()
        .and_then(|v| v.get("sighash"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    // ── WALLET-SIGNABLE FUNDING TX (deploy_plan) ────────────────────────────────────────────────
    // Until now prepare-deploy returned only per-input sighashes, NOT the unsigned funding tx, so an
    // extension wallet (KasWare signPskt / Kastle signTx) could not rebuild the EXACT tx to sign and
    // the frontend signDeployWithWallet failed closed. deploy_plan exposes every byte the browser
    // needs to reconstruct THIS unsigned funding tx (the same one the server signed the sighashes
    // over) so the wallet can produce signatures that match. It is the deploy twin of the redeem
    // path's spend_plan. ADDITIVE: what gets committed on-chain is unchanged (the server still
    // builds the canonical tx and submit-deploy re-verifies each signature against the SAME stored
    // unsigned tx); deploy_plan only mirrors it for the wallet. The per-input prev scriptPublicKey
    // and the per-output scriptPublicKey are taken verbatim from the constructed tx so a rebuild is
    // byte-identical (any divergence makes the extracted signatures fail submit-deploy's strict
    // verify, never a silent mismatch).
    let spk_hex = |spk: &ScriptPublicKey| -> String {
        // version_u16 (big-endian, the on-chain ScriptPublicKey serialization) || script bytes.
        // Matches ScriptPublicKey::from_bytes (consensus-core), which reads u16::from_be_bytes
        // then the script; `script()` is the read-only accessor (the field is pub(super)).
        let mut v = spk.version().to_be_bytes().to_vec();
        v.extend_from_slice(spk.script());
        hex::encode(v)
    };
    let plan_inputs: Vec<serde_json::Value> = selected
        .iter()
        .map(|u| {
            serde_json::json!({
                "transaction_id": u.outpoint.transaction_id.to_string(),
                "index": u.outpoint.index,
                "amount_sompi": u.utxo_entry.amount,
                "prev_script_public_key_hex": spk_hex(&u.utxo_entry.script_public_key),
                "sig_op_count": 1,
            })
        })
        .collect();
    let plan_outputs: Vec<serde_json::Value> = unsigned
        .outputs
        .iter()
        .map(|o| {
            serde_json::json!({
                "value_sompi": o.value,
                "script_public_key_hex": spk_hex(&o.script_public_key),
                "script_public_key_version": o.script_public_key.version(),
            })
        })
        .collect();
    let deploy_plan = serde_json::json!({
        "version": 0,
        "lock_time": 0,
        "gas": 0,
        "subnetwork_id": hex::encode([0u8; 20]),
        // The aa20 + blake2b(redeem) + full-redeem deploy payload (committed in the sighash and
        // crawler-discoverable). The wallet MUST include it verbatim or the rebuilt tx diverges.
        "payload_hex": hex::encode(unsigned.payload.as_slice()),
        "inputs": plan_inputs,
        "outputs": plan_outputs,
        "redeem_hex": hex::encode(&redeem),
        "p2sh_address": p2sh_addr.clone(),
        "stake_sompi": stake_sompi,
        "fee_sompi": fee,
    });

    let session_id = uuid::Uuid::new_v4().to_string();
    let now_ts = chrono::Utc::now().timestamp();
    {
        let mut s = deploy_sessions().lock().unwrap();
        s.retain(|_, v| v.created_at > now_ts - 600);
        s.insert(
            session_id.clone(),
            PendingDeploy {
                network: req.network.clone(),
                unsigned_tx: unsigned,
                entries,
                redeem: redeem.clone(),
                redeem_kind: redeem_kind.clone(),
                p2sh_address: p2sh_addr.clone(),
                deployer_addr: req.deployer_addr.clone(),
                stake_sompi,
                created_at: now_ts,
            },
        );
    }
    let author = deploy_author_fields(&redeem, req.abi.as_ref(), req.source.as_deref());
    Json(serde_json::json!({
        "success": true,
        "session_id": session_id,
        "sighash": sighash_hex,
        "inputs": inputs_json,
        "sign_scheme": "bip340-schnorr-secp256k1",
        "signer_xonly": hex::encode(owner_xonly),
        "p2sh_address": p2sh_addr,
        "redeem_script_hex": hex::encode(&redeem),
        "redeem_kind": redeem_kind,
        "stake_sompi": stake_sompi,
        "locked_kas": stake_sompi as f64 / 100_000_000.0,
        "locked_kas_exact": crate::tier_intent::sompi_to_kas(stake_sompi),
        // Present when the caller sent abi or source. Null fields stay null.
        // The funding transaction above is unchanged. Nothing here is broadcast.
        "compiled_entries": author["compiled_entries"],
        "source_sha256": author["source_sha256"],
        "abi_sha256": author["abi_sha256"],
        "author_refused": author["author_refused"],
        // The wallet-signable unsigned funding tx (deploy twin of spend_plan). A wallet rebuilds
        // THIS exact tx, signs each input, and submit-deploy re-verifies. Additive + back-compat:
        // a raw-key client ignores it and signs the `inputs[].sighash` values as before.
        "deploy_plan": deploy_plan,
        "note": "Sign EACH input's sighash in `inputs` (BIP340 Schnorr) with your wallet key, then POST {session_id, signatures:[{index, signature_hex}]} to /covenant/p2sh/submit-deploy. A single-input deploy may still POST {session_id, signature_hex}. Wallet extensions rebuild the funding tx from `deploy_plan` and sign it. Your key never leaves your device."
    }))
}

#[derive(Deserialize)]
pub struct SubmitDeploySignature {
    /// Input index this signature is for (matches the `inputs[].index` from prepare-deploy).
    pub index: usize,
    /// 64-byte BIP340 Schnorr signature (hex) over that input's sighash.
    pub signature_hex: String,
}

#[derive(Deserialize)]
pub struct SubmitDeployRequest {
    pub session_id: String,
    /// Multi-input: one signature per funding input. The browser signs each input's sighash.
    #[serde(default)]
    pub signatures: Option<Vec<SubmitDeploySignature>>,
    /// Back-compat single-input path: a lone 64-byte BIP340 Schnorr signature (hex) over the
    /// single input's sighash. Used only when `signatures` is absent.
    #[serde(default)]
    pub signature_hex: Option<String>,
}

/// POST /covenant/p2sh/submit-deploy - assemble the deployer's signature into the funding
/// tx and broadcast, then index the new covenant. The server never had the key.
pub async fn submit_deploy_handler(
    Extension(db): Extension<db::Db>,
    Json(req): Json<SubmitDeployRequest>,
) -> Json<serde_json::Value> {
    let err = |m: String| Json(serde_json::json!({ "success": false, "error": m }));
    let pending = {
        let mut s = deploy_sessions().lock().unwrap();
        match s.remove(&req.session_id) {
            Some(p) => p,
            None => return err("unknown or expired session_id (call prepare-deploy first; sessions last 10 minutes)".into()),
        }
    };
    if !wallet_session_fresh(pending.created_at, chrono::Utc::now().timestamp()) {
        return Json(crate::node_status::freshness_refusal());
    }
    let num_inputs = pending.unsigned_tx.inputs.len();
    // Normalize both submit forms into index -> 64-byte signature. The multi-input form is
    // {signatures:[{index, signature_hex}]}; the back-compat single-input form is a lone
    // {signature_hex} (only valid when the funding tx has exactly one input).
    let parse_sig = |hexs: &str| -> Result<[u8; 64], String> {
        hex::decode(hexs.trim().trim_start_matches("0x"))
            .ok()
            .and_then(|b| b.try_into().ok())
            .ok_or_else(|| "each signature must be a 64-byte BIP340 Schnorr signature".to_string())
    };
    let mut sigs: Vec<Option<[u8; 64]>> = vec![None; num_inputs];
    if let Some(list) = &req.signatures {
        for s in list {
            if s.index >= num_inputs {
                return err(format!(
                    "signature index {} out of range (tx has {num_inputs} inputs)",
                    s.index
                ));
            }
            match parse_sig(&s.signature_hex) {
                Ok(b) => sigs[s.index] = Some(b),
                Err(e) => return err(e),
            }
        }
    } else if let Some(one) = &req.signature_hex {
        if num_inputs != 1 {
            return err(format!("this deploy has {num_inputs} inputs; send signatures:[{{index, signature_hex}}] for each (the lone signature_hex form is single-input only)"));
        }
        match parse_sig(one) {
            Ok(b) => sigs[0] = Some(b),
            Err(e) => return err(e),
        }
    } else {
        return err("provide signatures:[{index, signature_hex}] (or signature_hex for a single-input deploy)".into());
    }
    if let Some(missing) = sigs.iter().position(|s| s.is_none()) {
        return err(format!(
            "missing signature for input index {missing} (every funding input must be signed)"
        ));
    }
    // Each funding input spends a 32-byte schnorr P2PK output; its signature_script is just
    // the 65-byte (sig||sighashtype) push. Assemble each input's script from its signature.
    let mut signable =
        SignableTransaction::with_entries(pending.unsigned_tx.clone(), pending.entries.clone());
    for (i, sig) in sigs.iter().enumerate() {
        signable.tx.inputs[i].signature_script = push65(&sig.unwrap());
    }
    signable.tx.finalize();
    let client = match client_for_network(&pending.network).await {
        Ok(c) => c,
        Err(e) => return err(e),
    };
    let Ok(address) = Address::try_from(pending.deployer_addr.as_str()) else {
        return err("Could not verify the funding address.".into());
    };
    let Some(live) = wallet_observation(&client, address).await else {
        return Json(crate::node_status::freshness_refusal());
    };
    if !same_wallet_inputs(&pending.unsigned_tx.inputs, &pending.entries, &live) {
        return Json(crate::node_status::freshness_refusal());
    }
    let rpc_tx = RpcTransaction::from(&signable.tx);
    if !crate::wrpc::paired_mainnet(&client).await
        || !wallet_session_fresh(pending.created_at, chrono::Utc::now().timestamp())
    {
        return Json(crate::node_status::freshness_refusal());
    }
    match client.submit_transaction(rpc_tx, false).await {
        Ok(tx_id) => {
            let tx_id_str = tx_id.to_string();
            let redeem_hex = hex::encode(&pending.redeem);
            // Same bookkeeping as the custodial deploy: persist the p2sh record + index the
            // covenant immediately at "<txid>:0" so it shows on-chain at once.
            let _ = db::insert_p2sh_covenant(
                &db, &tx_id_str, &pending.network, &pending.p2sh_address, &redeem_hex,
                &pending.redeem_kind, pending.stake_sompi, 0, &pending.deployer_addr,
            )
            .await;
            let p2sh_script_hex = hex::encode(p2sh_script_pubkey(&pending.redeem).script());
            // THE DAA SCORE THIS COVENANT WAS BORN AT. It used to be indexed as 0, which was
            // never true and became load-bearing the moment the covenant list grew a Toccata
            // floor: a mainnet row scoring 0 is indistinguishable from the pre-fork archival
            // import, so the covenant a person had just deployed and paid for was filtered out of
            // the explorer and stayed out. The crawler cannot repair it either - its own insert is
            // skipped by the (network, script_hex) dedup guard, because THIS row already exists.
            //
            // The node we just broadcast through knows the answer, so ask it. A failed read falls
            // back to 0 rather than failing the deploy: the money is already locked on-chain at
            // this point, and refusing to record it would be strictly worse than recording it with
            // a score a later re-index can correct.
            let daa_now = match client.get_block_dag_info().await {
                Ok(dag) => dag.virtual_daa_score,
                Err(e) => {
                    warn!("deploy indexed without a DAA score (tip read failed: {e})");
                    0
                }
            };
            let cid = format!("{}:0", tx_id_str);
            let recv = serde_json::to_string(&vec![pending.p2sh_address.clone()]).unwrap_or_default();
            let kind_base = pending.redeem_kind.split(':').next().unwrap_or(&pending.redeem_kind);
            let ctype = format!("p2sh-{kind_base}");
            let summary = format!("Script-enforced {} covenant, {} KAS locked", kind_base, crate::tier_intent::sompi_to_kas(pending.stake_sompi));
            let _ = db::insert_deployed_covenant(
                &db, &cid, &pending.p2sh_address, pending.stake_sompi, &crate::compute_script_hash(&p2sh_script_hex),
                &p2sh_script_hex, &ctype, crate::covenant_catalog::category_for_deploy_kind(&pending.redeem_kind),
                &pending.deployer_addr, &summary, daa_now,
                "EXPLORER", &summary, &recv, &pending.network,
            )
            .await;
            // The type is what the deploy record says, not a byte-shape guess; say so.
            let _ = db::set_classification_source(&db, &cid, "deploy-record").await;
            info!("Non-custodial P2SH deploy: tx={} kind={} addr={} locked={} sompi", tx_id_str, pending.redeem_kind, pending.p2sh_address, pending.stake_sompi);
            let mut local_record = crate::ledger::LOCAL_SAVED;
            if kind_base == "singlesig" {
                let book = crate::ledger::record_effect_after_accept(
                    &db,
                    &tx_id_str,
                    0,
                    pending.stake_sompi as i64,
                    Some(&pending.p2sh_address),
                    crate::ledger::EFFECT_COVENANT_INDEXED,
                    &format!("deploy:{tx_id_str}"),
                    Some(&cid),
                )
                .await;
                // The inserts above discard their errors. Re-read the row. A missing
                // row is an unsaved record even though the node already accepted.
                let indexed = db::get_covenant_by_txid(&db, &cid).await.ok().flatten().is_some();
                local_record = if book.local_record == crate::ledger::LOCAL_UNSAVED || !indexed {
                    crate::ledger::LOCAL_UNSAVED
                } else {
                    crate::ledger::LOCAL_SAVED
                };
            }
            let note = if local_record == crate::ledger::LOCAL_UNSAVED {
                "The node accepted this transaction. The local record did not save."
            } else {
                "Wallet-signed deploy broadcast; no key touched the server. Funds are locked to the script hash."
            };
            Json(serde_json::json!({
                "success": true,
                "deploy_tx_id": tx_id_str,
                "p2sh_address": pending.p2sh_address,
                "redeem_script_hex": redeem_hex,
                "redeem_kind": pending.redeem_kind,
                "outpoint": format!("{}:0", tx_id_str),
                "locked_sompi": pending.stake_sompi,
                "locked_kas": pending.stake_sompi as f64 / 100_000_000.0,
                "locked_kas_exact": crate::tier_intent::sompi_to_kas(pending.stake_sompi),
                "enforcement_reality": "on-chain",
                "local_record": local_record,
                "note": note
            }))
        }
        Err(e) => err(format!("broadcast rejected: {e} (a wrong signature, or signing a different sighash, fails the funding input)")),
    }
}

#[derive(serde::Deserialize)]
pub struct ClaimCovenantInput {
    pub covenant_id: String,
    pub redeem_script_hex: String,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub owner_addr: Option<String>,
    // Ownership proof. Required only for a RE-claim, i.e. when a p2sh_covenants row already
    // exists for this covenant. Same scheme and same single-use nonce as the metadata and
    // terminal-config write paths: a signature over `covex-config:{covenant_id}:{nonce}`, where
    // the nonce comes from GET /terminal-config-challenge/:covenant_id.
    #[serde(default)]
    pub signer_address: Option<String>,
    #[serde(default)]
    pub signature: Option<String>,
    #[serde(default)]
    pub nonce: Option<String>,
}

/// A fresh address read is exact per outpoint. An address total cannot establish
/// a deploy amount. A bare transaction ID can refer to a nonzero output, so never
/// guess zero or choose between two deposits, even when their amounts agree.
fn observed_claim_funding(
    txid: &str,
    index: Option<u32>,
    indexed_amount: Option<u64>,
    address: &Address,
    lock: &ScriptPublicKey,
    live: &[kaspa_rpc_core::RpcUtxosByAddressesEntry],
) -> Option<(u32, u64)> {
    let mut matching = live.iter().filter(|row| {
        row.outpoint.transaction_id.to_string() == txid
            && index.is_none_or(|i| i == row.outpoint.index)
    });
    let row = matching.next()?;
    let amount = row.utxo_entry.amount;
    if matching.next().is_some()
        || row.address.as_ref().is_some_and(|a| a != address)
        || &row.utxo_entry.script_public_key != lock
        || indexed_amount.is_some_and(|expected| expected != amount)
        || amount == 0
        || i64::try_from(amount).is_err()
    {
        return None;
    }
    Some((row.outpoint.index, amount))
}

/// POST /covenant/p2sh/claim - "Claim & activate" an elsewhere-created covenant.
///
/// The caller supplies the covenant's REDEEM SCRIPT (and optional metadata). We recompute the P2SH
/// lock from it and require it to MATCH the covenant's on-chain commitment. On success the
/// covenant becomes fully interactable on Covex: redeemable (a p2sh_covenants row) + richly
/// displayed (metadata).
///
/// WHAT THE HASH MATCH PROVES, exactly: that the caller knows a preimage of the covenant's
/// on-chain script commitment. It proves NOTHING about who deployed the covenant, who owns the
/// locked funds, or who may spend them. It is not secret knowledge either: this handler used to
/// rest on "the redeem script is secret until a spend reveals it", and that was never true here -
/// the deploy path embeds the full redeem script in the public transaction payload, and the
/// public covenant detail response serves it as `redeem_script_hex`. Anyone who can read the
/// chain, or the API, can produce a matching script.
///
/// So the hash match alone can only be trusted where it costs nothing to be wrong: the FIRST
/// claim, when no record exists at all. Once a row exists, overwriting it changes who the spend
/// builder resolves a signing key for (`owner_addr`) and rewrites the covenant's public
/// description, so a re-claim needs BOTH halves and there is no third branch:
///   * the record carries a non-empty `owner_addr` (an empty one is refused outright, see the
///     case (a) comment: there is nothing to bind a signature to, so no signature can prove
///     ownership of such a row); AND
///   * a signature over a server-issued single-use challenge verifies for THAT address.
///
/// A claim never clears a spend marker under any proof, and it never writes `is_active`.
pub async fn claim_covenant_handler(
    Extension(db): Extension<db::Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
    Json(input): Json<ClaimCovenantInput>,
) -> Json<serde_json::Value> {
    let err = |m: String| Json(serde_json::json!({ "ok": false, "error": m }));
    let redeem = match hex::decode(input.redeem_script_hex.trim().trim_start_matches("0x")) {
        Ok(b) if !b.is_empty() => b,
        _ => return err("redeem_script_hex must be non-empty hex".into()),
    };
    let cov = match db::get_covenant_by_txid(&db, &input.covenant_id).await {
        Ok(Some(c)) => c,
        Ok(None) => return err("covenant not found".into()),
        Err(_) => return err("The covenant could not be read. Retry the claim.".into()),
    };
    if is_mainnet(&cov.network) && !matches!(cov.network.as_str(), "mainnet" | "mainnet-1") {
        return err("The funding network could not be verified.".into());
    }
    // The covenant's on-chain lock is aa20<blake2b256(redeem)>87. Recompute it from the supplied
    // redeem script; it MUST equal the indexed script for the claim to be valid.
    let lock = p2sh_script_pubkey(&redeem);
    let expected_lock = hex::encode(lock.script());
    if !expected_lock.eq_ignore_ascii_case(cov.script_hex.trim()) {
        return err(format!(
            "this redeem script does not produce the covenant's on-chain commitment (lock mismatch: indexed {}, from your script {})",
            cov.script_hex, expected_lock
        ));
    }
    let address = match p2sh_address(&redeem, prefix_for_network(&cov.network)) {
        Ok(address) if address.to_string() == cov.address => address,
        _ => return err("The indexed address does not match this lock and network.".into()),
    };
    // Resolve the canonical transaction before reading or writing its recovery row.
    // A genesis alias must not create a second row under the alias. A requested :0
    // remains a constraint even when the lookup matched a bare transaction ID.
    let txid = db::p2sh_key_for(&cov.tx_id).to_string();
    let indexed_outpoint = match cov.tx_id.split_once(':') {
        Some((_, suffix)) => match suffix.parse::<u32>() {
            Ok(index) if index.to_string() == suffix => Some(index),
            _ => return err("The indexed output number is invalid.".into()),
        },
        None => None,
    };
    let requested_outpoint = indexed_outpoint.or_else(|| {
        input
            .covenant_id
            .trim()
            .strip_suffix(":0")
            .filter(|id| id.eq_ignore_ascii_case(&txid))
            .map(|_| 0)
    });
    // THE KIND COMES FROM THE SCRIPT, NOT FROM THE REQUEST.
    //
    // This used to be `input.kind`, taken verbatim from the request body and never compared to
    // the redeem script the handler had JUST hash-verified against the on-chain commitment a few
    // lines above. `kind` becomes `covenant_type` in the database, and `covenant_type` is what
    // enforcement_reality_label string-matches to decide which of the four honesty badges a
    // covenant wears.
    //
    // So an oracle_escrow covenant, one whose script opens with `<resolver> OpCheckSigVerify` and
    // therefore CANNOT release funds without an external resolver's signature, could be claimed
    // with `"kind": "htlc"`. The oracle substring match then misses, the classifier falls through
    // to the generic P2SH lock every covenant shares, and the covenant is published wearing
    // `on-chain`: the badge reserved for "consensus enforces this, no oracle, no trust".
    //
    // Worse, for a covenant with no custody row yet the claim path below requires NO signature at
    // all, only the redeem script, which is public in the deploy payload and served by this very
    // API as `redeem_script_hex`. Any reader of the chain could relabel any unclaimed covenant.
    //
    // The authoritative answer was already available: the bytes are hash-verified, and
    // `decompiler::decompile` recovers the canonical kind from exactly those bytes and sets
    // `verified` only when re-emitting from the decoded params reproduces the input byte for byte.
    // A request that disagrees with the script is refused rather than quietly believed.
    let decoded = crate::decompiler::decompile(&redeem);
    let claimed_kind = input
        .kind
        .clone()
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty());
    let kind = if decoded.matched && decoded.kind != "non-standard" {
        let script_base = decoded
            .kind
            .split(':')
            .next()
            .unwrap_or(&decoded.kind)
            .to_string();
        if let Some(req_kind) = claimed_kind.as_deref() {
            let req_base = req_kind.split(':').next().unwrap_or(req_kind);
            if !req_base.eq_ignore_ascii_case(&script_base) {
                return err(format!(
                    "this redeem script is a {script_base} covenant, but the claim declares it as {req_base}.                      The enforcement badge is derived from the script, so a claim cannot relabel it."
                ));
            }
        }
        decoded.kind.clone()
    } else {
        // The decompiler did not recognise the shape. It is honest about that ("non-standard"),
        // and a request field cannot upgrade an unrecognised script into a known kind, because
        // that is the relabelling this block exists to stop. Anything unrecognised is recorded as
        // unrecognised, whatever the caller asked for.
        "non-standard".to_string()
    };

    // ── Authorization (fail-closed, decided by whether a custody record already exists) ──
    let signer = input.signer_address.as_deref().unwrap_or("").trim();
    let sig = input.signature.as_deref().unwrap_or("").trim();
    let nonce = input.nonce.as_deref().unwrap_or("").trim();
    let existing = match db::try_get_p2sh_covenant(&db, &txid).await {
        Ok(row) => row,
        Err(_) => return err("The recovery record could not be read. Retry the claim.".into()),
    };
    let redeem_lc = hex::encode(&redeem);

    let owner = match existing.as_ref() {
        // Case (a): a custody record already exists for this covenant. The hash match is
        // worthless as authorization here (see the doc comment), so require the signed
        // challenge.
        Some(row) => {
            // A claim must NEVER un-spend a covenant. A spent row is terminal for this route
            // whatever proof is presented: the only thing allowed to clear a spend marker is the
            // deploy path's reorg reset (db::insert_p2sh_covenant), which is a chain observation.
            if let Some(spent) = row.spent_tx_id.as_deref() {
                return err(format!(
                    "this covenant is already spent (tx {spent}); a claim cannot mark it spendable again"
                ));
            }
            if signer.is_empty() || sig.is_empty() || nonce.is_empty() {
                return err(
                    "this covenant is already recorded on Covex, so a claim must be signed. Request a challenge from /terminal-config-challenge/{covenant_id}, sign it with the owner wallet, and resubmit with signer_address, signature and nonce."
                        .into(),
                );
            }
            // Bind the proof to the RECORDED owner. Without this, any wallet could sign its own
            // fresh challenge and take the record over, which is the hole being closed.
            //
            // AN EMPTY RECORDED OWNER IS A REFUSAL, NOT A SKIPPED CHECK. This used to read
            // `!recorded_owner.is_empty() && signer != recorded_owner`, so a row with no owner
            // fell through to "verify the caller's signature over the caller's own address",
            // which every wallet passes, and the `signer.to_string()` that closes this arm then
            // wrote the caller in as the new owner.
            // That is not a corner case: a first claim that omits `owner_addr` falls back to
            // `covenants.creator_addr`, and the indexer now honestly records an EMPTY creator
            // for everything it discovers, so "no recorded owner" is the routine state for
            // exactly the population this route serves. Anyone could then take the record over,
            // repeatedly, one wallet after another.
            //
            // There is nothing here to bind to instead: `creator_addr` is empty for these rows
            // by construction, and the redeem-script preimage is public, so it authorizes
            // nothing. So the answer is fail-closed, matching the rest of this handler and the
            // terminal-config path, and it costs little: the row already works, the spend path
            // reads the redeem script rather than this route, and `owner_addr` only ever selects
            // a signing key in testnet dev mode (see `resolve_signing_key`). An owner that is not
            // a signing address at all (an older claim could store a script address) is refused
            // by the compare below for the same reason: kaspa_msg fails closed on it.
            let recorded_owner = row.owner_addr.trim();
            if recorded_owner.is_empty() {
                return err(
                    "this covenant's record carries no owner address, so no signature can prove ownership of it and it cannot be re-claimed. Its custody row already works: the spend path reads the redeem script, not this route."
                        .into(),
                );
            }
            if signer != recorded_owner {
                return err(
                    "only the wallet recorded as this covenant's owner can re-claim it".into(),
                );
            }
            let same_network = row.network == cov.network
                || (matches!(row.network.as_str(), "mainnet" | "mainnet-1")
                    && matches!(cov.network.as_str(), "mainnet" | "mainnet-1"));
            if !same_network
                || row.p2sh_address != cov.address
                || !row.redeem_script_hex.eq_ignore_ascii_case(&redeem_lc)
                || requested_outpoint.is_some_and(|index| index != row.outpoint_index)
                || row.amount_sompi == 0
                || cov
                    .amount_sompi
                    .is_some_and(|amount| amount != row.amount_sompi)
            {
                return err("The recorded funding output conflicts with this claim. Verify the transaction and output before retrying.".into());
            }
            match crate::verify_deployer_address_control_signature(
                signer,
                sig,
                nonce,
                &input.covenant_id,
            ) {
                Ok(true) => {}
                Ok(false) => {
                    return err(
                        "signature verification failed - the provided signature does not match the signer address"
                            .into(),
                    )
                }
                Err(e) => return err(format!("signature error: {e}")),
            }
            // Replay protection: the nonce must be one this server issued for THIS covenant and
            // not yet spent. Consumed atomically, exactly as the metadata write path does.
            if !crate::consume_ownership_nonce(nonce, &input.covenant_id) {
                return err(
                    "challenge nonce is invalid, expired, or already used. Request a fresh challenge and sign again."
                        .into(),
                );
            }
            // Ownership can only ever move to an address the caller just proved control of, so
            // a claim cannot plant a third party's address in owner_addr.
            signer.to_string()
        }
        // Case (b): FIRST claim, no row exists. The hash-only path stands here. It proves the
        // caller knows a preimage of the on-chain commitment and nothing else - not deployment,
        // not ownership, not the right to spend - but there is no record to overwrite, no spend
        // marker to clear, and no owner to displace, and without it an elsewhere-created covenant
        // could never be made interactable at all. The description rewrite below rides on the
        // same weak proof, so it is a first-writer-wins claim on the public copy, and for that
        // reason this path writes NEITHER `is_active` NOR `category` (see `set_claimed_metadata`).
        //
        // PASS `owner_addr` IF YOU WANT ONE. The fallback is the covenant's indexed creator, and
        // that is the empty string for everything the indexer discovers, so a first claim that
        // omits `owner_addr` on such a covenant records NO owner - and case (a) above then
        // refuses every later re-claim of that row, deliberately. The row stays fully spendable;
        // what is gone is the ability to move `owner_addr` afterwards.
        None => input
            .owner_addr
            .clone()
            .filter(|o| !o.trim().is_empty())
            .unwrap_or_else(|| cov.creator_addr.clone()),
    };

    // A legacy floating-point display amount, a caller-supplied amount and the
    // current address balance are never evidence of this output's value. Existing
    // signed claims keep their recorded amount. New claims need an exact amount
    // and index from the same observation or a fresh, unique node match.
    let (outpoint, amount) = match (&existing, indexed_outpoint, cov.amount_sompi) {
        (Some(row), _, _) => (row.outpoint_index, row.amount_sompi),
        (None, Some(index), Some(amount)) if amount > 0 => (index, amount),
        _ => {
            let Some(live) = wallet_observation(&client, address.clone()).await else {
                return err("The exact funding output could not be verified. Retry when the node is available or after the transaction is re-indexed.".into());
            };
            let Some(funding) = observed_claim_funding(
                &txid,
                requested_outpoint,
                cov.amount_sompi,
                &address,
                &lock,
                &live,
            ) else {
                return err("No unique matching unspent output with the exact amount was found. Verify the transaction and output before retrying.".into());
            };
            funding
        }
    };
    // The CLAIM writer, not the deploy writer: it preserves spent_tx_id and refuses a spent row
    // outright, so a claim can never un-spend a covenant even if one raced past the check above.
    match db::claim_p2sh_covenant(
        &db,
        &txid,
        existing.as_ref().map_or(cov.network.as_str(), |row| row.network.as_str()),
        &cov.address,
        &redeem_lc,
        &kind,
        amount,
        outpoint,
        &owner,
        existing.as_ref(),
    )
    .await
    {
        Ok(0) => {
            return err(
                "The recovery record changed or was spent during this claim. Refresh the covenant before retrying."
                    .into(),
            )
        }
        Ok(_) => {}
        Err(_) => return err("The claim could not be recorded. Refresh the covenant before retrying.".into()),
    }
    let kind_base = kind.split(':').next().unwrap_or(&kind).to_string();
    let ctype = format!("p2sh-{kind_base}");
    let nm = input.name.clone().filter(|n| !n.trim().is_empty());
    let base_desc = input.description.clone().filter(|d| !d.trim().is_empty())
        .unwrap_or_else(|| format!("Claimed {kind_base} covenant - redeem script verified on-chain, now fully interactable on Covex."));
    let desc = match nm {
        Some(n) => format!("{n} - {base_desc}"),
        None => base_desc,
    };
    // `existing.is_some()` is exactly "this claim was signed by the recorded owner": case (a) is
    // the only branch that reaches here with a row, and it returns early on every failure. Only
    // that branch may relabel the covenant's category; neither branch may touch `is_active`.
    let _ = db::set_claimed_metadata(&db, &cov.tx_id, &desc, &ctype, existing.is_some()).await;
    // Not "claimed + activated" any more: this route does not set is_active, so saying it did
    // would put a false statement in the operator's log as well as in the comments.
    info!(
        "Covenant claimed: {} kind={} (lock verified, signed={})",
        input.covenant_id,
        kind,
        existing.is_some()
    );
    Json(serde_json::json!({
        "ok": true,
        "covenant_id": input.covenant_id,
        "redeem_kind": kind,
        "p2sh_address": cov.address,
        "outpoint_index": outpoint,
        "amount_sompi": amount.to_string(),
        "message": "The redeem script matches the indexed lock. Verify the unspent output before signing.",
    }))
}

pub fn p2sh_routes() -> Router {
    Router::new()
        .route("/covenant/p2sh/deploy", post(p2sh_deploy_handler))
        .route("/covenant/p2sh/spend", post(p2sh_spend_handler))
        .route("/covenant/p2sh/prepare-spend", post(prepare_spend_handler))
        .route(
            "/covenant/p2sh/prepare-silverscript-spend",
            post(crate::silverscript_spend::prepare_silverscript_spend_handler),
        )
        .route("/covenant/p2sh/submit-signed", post(submit_signed_handler))
        .route(
            "/covenant/p2sh/prepare-deploy",
            post(prepare_deploy_handler),
        )
        .route("/covenant/p2sh/submit-deploy", post(submit_deploy_handler))
        .route("/covenant/p2sh/claim", post(claim_covenant_handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[sqlx::test(migrations = false)]
    async fn compiled_wallet_preview_binds_the_recovery_coin_and_destination(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool_opts
            .max_connections(1)
            .connect_with(conn_opts.options([("search_path", "app,public")]))
            .await
            .unwrap();
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&pool)
            .await
            .unwrap();
        db::apply_test_migrations(&pool).await;
        let id = "1a".repeat(32);
        let redeem = "7604aabbccdd87637551676a68";
        let address = p2sh_address(&hex::decode(redeem).unwrap(), Prefix::Mainnet)
            .unwrap()
            .to_string();
        let destination = Address::new(Prefix::Mainnet, kaspa_addresses::Version::PubKey, &[7; 32]);
        let spk = kaspa_txscript::pay_to_address_script(&destination);
        let body = serde_json::json!({
            "network":"mainnet", "deploy_tx_id":id, "outpoint_hex":id, "outpoint_index":7,
            "destination_addr":destination.to_string(), "output_script_hex":hex::encode(spk.script()),
            "input_amount":2345678901_u64, "output_amount":2345578901_u64, "redeem_kind":"compiled",
            "redeem_script_hex":redeem, "entry":"pay", "dispatch_tag":"aabbccdd",
        });
        let prepare = |body: serde_json::Value| {
            let db = pool.clone();
            async move {
                prepare_spend_handler(Extension(db), Json(serde_json::from_value(body).unwrap()))
                    .await
                    .0
            }
        };
        let external = prepare(body.clone()).await;
        assert_eq!(external["success"], true, "{external}");
        db::insert_p2sh_covenant(
            &pool,
            &id,
            "mainnet",
            &address,
            redeem,
            "compiled",
            2_345_678_901,
            7,
            "synthetic",
        )
        .await
        .unwrap();
        let stored = prepare(body.clone()).await;
        assert_eq!(stored["success"], true, "{stored}");
        assert_eq!(stored["sighash"], external["sighash"]);
        assert_eq!(stored["submit"], false);
        let mut missing_index = body.clone();
        missing_index["deploy_tx_id"] = serde_json::json!("3b".repeat(32));
        missing_index["outpoint_hex"] = missing_index["deploy_tx_id"].clone();
        missing_index
            .as_object_mut()
            .unwrap()
            .remove("outpoint_index");
        assert_eq!(prepare(missing_index).await["success"], false);
        let mut missed = vec![];
        for (field, value) in [
            (
                "redeem_script_hex",
                serde_json::json!("7604aabbccdd87637552676a68"),
            ),
            ("outpoint_hex", serde_json::json!("3b".repeat(32))),
            ("outpoint_index", serde_json::json!(6)),
            ("computeBudget", serde_json::json!(0)),
            ("signature", serde_json::json!("malformed")),
            ("outputs", serde_json::json!([])),
            ("fee_destination_addr", serde_json::json!(address)),
            ("branch", serde_json::json!("refund")),
            ("input_amount", serde_json::json!(2_345_678_902_u64)),
            ("network", serde_json::json!("mainnet-future")),
            ("output_script_hex", serde_json::json!("51")),
            ("destination_addr", serde_json::json!(address)),
            ("redeem_kind", serde_json::json!("hashlock")),
            ("covenant_fee_bps", serde_json::json!(1)),
            ("split_destination_addr", serde_json::json!(address)),
        ] {
            let mut other = body.clone();
            other[field] = value;
            let response = prepare(other).await;
            if response["success"] != false
                || !response["sighash"].is_null()
                || response["submit"] != false
                || response["submitted"] != false
                || response["broadcast"] != false
                || response["exec_verified"] != false
            {
                missed.push(field);
            }
        }
        let mut alternate = body.clone();
        alternate["deploy_tx_id"] = serde_json::json!(id.to_uppercase());
        alternate["input_amount"] = serde_json::json!(2_345_678_902_u64);
        if prepare(alternate).await["success"] != false {
            missed.push("alternate case");
        }
        let mut unpriced = body.clone();
        unpriced["deploy_tx_id"] = serde_json::json!("3c".repeat(32));
        unpriced["outpoint_hex"] = unpriced["deploy_tx_id"].clone();
        unpriced["redeem_script_hex"] = serde_json::json!("7604aabbccdd87637500676a68");
        unpriced["compute_budget"] = serde_json::json!(65535);
        if prepare(unpriced).await["success"] != false {
            missed.push("compute_budget");
        }
        assert!(
            missed.is_empty(),
            "accepted conflicting spend fields: {missed:?}"
        );
        let mut inherited = body.clone();
        for field in [
            "outpoint_index",
            "outpoint_hex",
            "input_amount",
            "redeem_script_hex",
            "redeem_kind",
        ] {
            inherited.as_object_mut().unwrap().remove(field);
        }
        assert_eq!(prepare(inherited).await["sighash"], stored["sighash"]);
        db::mark_p2sh_spent(&pool, &id, "synthetic").await.unwrap();
        let other_id = "cc".repeat(32);
        db::insert_p2sh_covenant(
            &pool,
            &other_id,
            "mainnet",
            &address,
            redeem,
            "hashlock",
            2_345_678_901,
            7,
            "synthetic",
        )
        .await
        .unwrap();
        let mut wrong_kind = body.clone();
        wrong_kind["deploy_tx_id"] = serde_json::json!(other_id);
        wrong_kind["outpoint_hex"] = serde_json::json!(other_id);
        let refused = prepare(wrong_kind).await;
        assert_eq!(refused["success"], false);
        assert!(refused["reason"]
            .as_str()
            .unwrap()
            .contains("compiled lock"));
        let mut case_variant = body;
        case_variant["deploy_tx_id"] = serde_json::json!(id.to_uppercase());
        assert_eq!(prepare(case_variant).await["success"], false);
    }

    #[test]
    fn claim_precision_legacy_observation_binds_exactly_one_matching_output() {
        use kaspa_rpc_core::{RpcTransactionOutpoint, RpcUtxoEntry, RpcUtxosByAddressesEntry};
        let redeem = [0x51];
        let address = p2sh_address(&redeem, Prefix::Mainnet).unwrap();
        let lock = p2sh_script_pubkey(&redeem);
        let amount = 9_007_199_254_740_993;
        let txid = "0".repeat(64);
        let row = RpcUtxosByAddressesEntry {
            address: Some(address.clone()),
            outpoint: RpcTransactionOutpoint {
                transaction_id: Default::default(),
                index: 3,
            },
            utxo_entry: RpcUtxoEntry::new(amount, lock.clone(), 42, false),
        };
        let observed = |index, expected, rows: &[RpcUtxosByAddressesEntry]| {
            observed_claim_funding(&txid, index, expected, &address, &lock, rows)
        };
        let single = std::slice::from_ref(&row);
        assert_eq!(observed(None, None, single), Some((3, amount)));
        assert_eq!(observed(Some(3), Some(amount), single), Some((3, amount)));
        assert_eq!(observed(Some(0), None, single), None);
        assert_eq!(observed(None, Some(amount - 1), single), None);
        assert_eq!(observed(None, None, &[]), None);
        assert_eq!(observed(Some(3), None, &[row.clone(), row.clone()]), None);
        let mut other = row.clone();
        other.outpoint.index = 7;
        let two = [other, row.clone()];
        assert_eq!(observed(None, None, &two), None);
        assert_eq!(observed(Some(7), None, &two), Some((7, amount)));
        let mut bad = row.clone();
        bad.address = Some(p2sh_address(&redeem, Prefix::Testnet).unwrap());
        assert_eq!(observed(None, None, &[bad]), None);
        let mut bad = row.clone();
        bad.utxo_entry.script_public_key = p2sh_script_pubkey(&[0x52]);
        assert_eq!(observed(None, None, &[bad]), None);
        let mut bad = row.clone();
        bad.utxo_entry.amount = 0;
        assert_eq!(observed(None, None, &[bad]), None);
        let mut bad = row.clone();
        bad.utxo_entry.amount = u64::MAX;
        assert_eq!(observed(None, None, &[bad]), None);
        assert_eq!(
            observed_claim_funding(&"7".repeat(64), None, None, &address, &lock, single),
            None
        );
    }

    #[test]
    fn b4_recheck_rejects_repeated_moved_reorged_or_altered_inputs() {
        use kaspa_rpc_core::{RpcTransactionOutpoint, RpcUtxoEntry, RpcUtxosByAddressesEntry};
        let script = ScriptPublicKey::from_vec(0, vec![0x51]);
        let input = TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: Default::default(),
                index: 3,
            },
            signature_script: vec![],
            sequence: 0,
            sig_op_count: 1,
        };
        let row = RpcUtxosByAddressesEntry {
            address: None,
            outpoint: RpcTransactionOutpoint {
                transaction_id: Default::default(),
                index: 3,
            },
            utxo_entry: RpcUtxoEntry::new(700, script.clone(), 42, false),
        };
        let entry = UtxoEntry::new(700, script.clone(), 42, false);
        let matches = |rows: &[RpcUtxosByAddressesEntry]| {
            same_wallet_inputs(
                std::slice::from_ref(&input),
                std::slice::from_ref(&entry),
                rows,
            )
        };
        assert!(matches(std::slice::from_ref(&row)));
        assert!(!matches(&[]));
        assert!(!matches(&[row.clone(), row.clone()]));
        assert!(!same_wallet_inputs(
            &[input.clone(), input.clone()],
            &[entry.clone(), entry.clone()],
            std::slice::from_ref(&row)
        ));
        let mut moved = row.clone();
        moved.outpoint.index = 4;
        assert!(!matches(&[moved]));
        for altered in [
            RpcUtxoEntry::new(701, script.clone(), 42, false),
            RpcUtxoEntry::new(700, script.clone(), 43, false),
            RpcUtxoEntry::new(700, script.clone(), 42, true),
            RpcUtxoEntry::new(700, ScriptPublicKey::from_vec(0, vec![0x52]), 42, false),
        ] {
            let mut changed = row.clone();
            changed.utxo_entry = altered;
            assert!(!matches(&[changed]));
        }
        assert!(wallet_session_fresh(100, 699));
        assert!(!wallet_session_fresh(100, 700));
        assert!(!wallet_session_fresh(100, 99));
    }

    #[test]
    fn t274_submit_signed_accepts_the_wallet_signature_shape() {
        // The wallet signer answers {index, signature_hex}; the lock coin spend used to be refused with
        // 422 "missing field signer_xonly" before the handler ran.
        let sig = "11".repeat(64);
        let body = serde_json::json!({
            "session_id": "s",
            "signature_hex": sig,
            "signatures": [{ "index": 0, "signature_hex": sig }],
        });
        let req: WalletSubmitRequest =
            serde_json::from_value(body).expect("wallet shape is accepted");
        let list = req.signatures.expect("signatures kept");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].signer_xonly, "");
        let named: WalletSubmitRequest = serde_json::from_value(serde_json::json!({
            "session_id": "s", "signatures": [{ "signer_xonly": "ab", "signature_hex": sig }]
        }))
        .unwrap();
        assert_eq!(named.signatures.unwrap()[0].signer_xonly, "ab");
    }
    use kaspa_consensus_core::subnets::SubnetworkId;
    use kaspa_consensus_core::tx::{
        Transaction, TransactionInput, TransactionOutpoint, TransactionOutput, UtxoEntry,
        VerifiableTransaction,
    };
    use kaspa_txscript::{caches::Cache, TxScriptEngine};
    use secp256k1::Keypair;

    fn test_keypair(seed: u8) -> Keypair {
        let sk = [seed.max(1); 32];
        Keypair::from_seckey_slice(secp256k1::SECP256K1, &sk).unwrap()
    }

    /// The silverscript deploy path refuses an empty redeem and a redeem past
    /// the payload size the funding fee already prices. 10_001 bytes fits.
    /// 19_967 bytes does not. This does not enable a broadcast.
    #[test]
    fn phase54_silverscript_redeem_over_the_priced_payload_is_refused() {
        let owner = [0x11u8; 32];
        let spec = |hex_script: &str| -> RedeemSpec {
            serde_json::from_value(serde_json::json!({
                "kind": "silverscript",
                "redeem_script_hex": hex_script,
            }))
            .expect("redeem spec")
        };
        let small = build_redeem_from_spec(&spec("51"), &owner).expect("one byte redeem");
        assert_eq!(small.0, vec![0x51]);
        assert_eq!(small.1, "silverscript");

        let past_old = "ab".repeat(10_001);
        let raised = build_redeem_from_spec(&spec(&past_old), &owner).expect("10001 bytes");
        assert_eq!(raised.0.len(), 10_001);

        let at_cap = "ab".repeat(19_966);
        let capped = build_redeem_from_spec(&spec(&at_cap), &owner).expect("19966 bytes");
        assert_eq!(capped.0.len(), 19_966);

        let over = "ab".repeat(19_967);
        let err = build_redeem_from_spec(&spec(&over), &owner).expect_err("19967 bytes");
        assert!(
            err.contains("compiled redeem script is empty or too large to deploy"),
            "{err}"
        );
    }

    /// Prepare can name the compiled entries and hash the source without building
    /// a funding transaction. An omitted abi stays null. Two contracts are refused.
    #[test]
    fn prepare_author_fields_name_entries_and_hash_the_source() {
        let redeem = vec![
            118, 4, 240, 199, 98, 111, 135, 99, 117, 118, 130, 89, 159, 105, 117, 118, 1, 100, 159,
            105, 117, 81, 103, 106, 104,
        ];
        let absent = deploy_author_fields(&redeem, None, None);
        assert!(absent.get("exec_verified").is_none());
        assert!(absent["compiled_entries"].is_null());
        assert!(absent["source_sha256"].is_null());
        assert!(absent["abi_sha256"].is_null());
        assert!(absent["author_refused"].is_null());

        let source = "contract Limit {}\n";
        let hashed = deploy_author_fields(&redeem, None, Some(source));
        assert_eq!(hashed["source_sha256"], sha256_hex(source.as_bytes()));
        assert_ne!(hashed["source_sha256"], sha256_hex(b"other"));
        assert!(hashed["compiled_entries"].is_null());

        let too_big = "a".repeat(64 * 1024 + 1);
        let oversized = deploy_author_fields(&redeem, None, Some(&too_big));
        assert!(oversized["source_sha256"].is_null());
        assert_eq!(oversized["author_refused"], "source is too large");

        let abi = serde_json::json!({
            "contracts": {
                "Limit": {
                    "entries": {
                        "spend": {
                            "dispatch_tag": "f0c7626f",
                            "params": [{"name": "amount", "type": {"kind": "int"}}]
                        }
                    }
                }
            }
        });
        let named = deploy_author_fields(&redeem, Some(&abi), Some(source));
        assert!(named.get("exec_verified").is_none());
        assert!(named["author_refused"].is_null());
        assert_eq!(named["compiled_entries"][0]["name"], "spend");
        assert_eq!(named["compiled_entries"][0]["args"][0]["name"], "amount");
        assert_eq!(named["compiled_entries"][0]["args"][0]["type"], "int");
        assert_eq!(
            named["abi_sha256"],
            sha256_hex(&serde_json::to_vec(&abi).unwrap())
        );
        assert_eq!(named["source_sha256"], sha256_hex(source.as_bytes()));

        let two = serde_json::json!({"contracts": {"A": {}, "B": {}}});
        let refused = deploy_author_fields(&redeem, Some(&two), None);
        assert!(refused["compiled_entries"].is_null());
        assert_eq!(refused["author_refused"], "more than one contract");

        let flat = serde_json::json!({
            "abi": [
                {
                    "name": "spend",
                    "inputs": [{"name": "amount", "type_name": "int"}]
                }
            ]
        });
        let flat_named = deploy_author_fields(&redeem, Some(&flat), None);
        assert!(flat_named.get("exec_verified").is_none());
        assert!(flat_named["author_refused"].is_null());
        assert_eq!(flat_named["compiled_entries"][0]["name"], "spend");
        assert_eq!(
            flat_named["compiled_entries"][0]["args"][0]["name"],
            "amount"
        );
        assert_eq!(flat_named["compiled_entries"][0]["args"][0]["type"], "int");

        let bare: PrepareDeployRequest = serde_json::from_value(serde_json::json!({
            "network": "testnet-10",
            "deployer_addr": "kaspatest:q",
            "stake_kas": 1.0,
            "redeem": {"kind": "silverscript", "redeem_script_hex": "51"}
        }))
        .expect("old prepare body");
        assert!(bare.abi.is_none());
        assert!(bare.source.is_none());
        let with_author: PrepareDeployRequest = serde_json::from_value(serde_json::json!({
            "network": "testnet-10",
            "deployer_addr": "kaspatest:q",
            "stake_kas": 1.0,
            "redeem": {"kind": "silverscript", "redeem_script_hex": "51"},
            "abi": {"contracts": {"Limit": {}}},
            "source": source
        }))
        .expect("prepare body with abi");
        assert!(with_author.abi.is_some());
        assert_eq!(with_author.source.as_deref(), Some(source));
    }

    /// GAP 3 (single source of truth for the deployable set): EVERY covenant_catalog entry whose
    /// builder is "covenant_builder" must round-trip through the SHARED parse_redeem_spec - i.e. its
    /// redeem kind is RECOGNIZED (never "unknown redeem kind") and, with a fully-populated spec +
    /// the bound gate enabled, builds the expected RedeemKind variant. This proves the union is
    /// complete: a kind can no longer be deployable on one path and unknown on the other, and the
    /// two oracle_*_refundable kinds the catalog advertises are now actually deployable (previously
    /// they deployed through NEITHER handler). Pairs with the catalog test
    /// `catalog_has_an_entry_for_every_builder_kind` (enum -> catalog row) to close the loop both ways.
    #[test]
    fn hashlock_uses_hash_hex_and_refuses_a_different_preimage() {
        let owner = test_keypair(7).x_only_public_key().0.serialize();
        let preimage = [0x42u8; 8];
        let hash = blake2b256(&preimage);
        let hash_hex = hex::encode(hash);
        let from_hash: RedeemSpec = serde_json::from_value(serde_json::json!({
            "kind": "hashlock",
            "hash_hex": hash_hex,
        }))
        .expect("hash spec");
        match parse_redeem_spec(&from_hash, &owner, None).expect("hashlock from hash_hex") {
            RedeemKind::HashLock { hash: got, .. } => assert_eq!(got, hash),
            other => panic!("hashlock built {other:?}"),
        }
        let htlc: RedeemSpec = serde_json::from_value(serde_json::json!({
            "kind": "htlc",
            "hash_hex": hash_hex,
            "lock_daa": 1000,
            "receiver_pubkey_hex": hex::encode(owner),
            "sender_pubkey_hex": hex::encode(owner),
        }))
        .expect("htlc spec");
        match parse_redeem_spec(&htlc, &owner, None).expect("htlc from hash_hex") {
            RedeemKind::Htlc { hash: got, .. } => assert_eq!(got, hash),
            other => panic!("htlc built {other:?}"),
        }
        let mismatch: RedeemSpec = serde_json::from_value(serde_json::json!({
            "kind": "hashlock",
            "hash_hex": hash_hex,
            "preimage_hex": "43",
        }))
        .expect("mismatch spec");
        let err = parse_redeem_spec(&mismatch, &owner, None).expect_err("mismatch");
        assert!(err.contains("does not match"), "{err}");
        let neither: RedeemSpec = serde_json::from_value(serde_json::json!({
            "kind": "hashlock",
        }))
        .expect("empty spec");
        let missing = parse_redeem_spec(&neither, &owner, None).expect_err("missing");
        assert!(missing.contains("hash_hex or preimage_hex"), "{missing}");
        let legacy: RedeemSpec = serde_json::from_value(serde_json::json!({
            "kind": "hashlock",
            "preimage_hex": hex::encode(preimage),
        }))
        .expect("legacy spec");
        match parse_redeem_spec(&legacy, &owner, None).expect("legacy preimage") {
            RedeemKind::HashLock { hash: got, .. } => assert_eq!(got, hash),
            other => panic!("legacy hashlock built {other:?}"),
        }
    }

    #[test]
    fn every_catalog_builder_kind_round_trips_through_shared_builder() {
        // Own the deploy-gate environment for the WHOLE body. This loop reads the gate once per
        // catalog kind, so it must exclude the sibling tests that clear the same process-global
        // name; without the guard a sibling's remove_var landing mid-loop turned this into an
        // intermittent "KIP-10 output-bound covenants are not enabled yet" failure that passed on
        // rerun and passed in isolation. The guard also restores both vars on drop, even on panic.
        let _env = deploy_gate_env_guard();
        // Enable the default-off gate so the gated kinds fully build. The KIP-10 bound
        // default-off gating is otherwise preserved everywhere else.
        std::env::set_var("COVEX_KIP10_BOUND_ENABLED", "1");

        let owner = test_keypair(7).x_only_public_key().0.serialize();
        let a = test_keypair(8).x_only_public_key().0.serialize();
        let b = test_keypair(9).x_only_public_key().0.serialize();
        let a_hex = hex::encode(a);
        let b_hex = hex::encode(b);

        // Map a catalog id -> the bare redeem-spec kind string parse_redeem_spec accepts.
        let id_to_kind = |id: &str| -> Option<&'static str> {
            Some(match id {
                "p2sh_singlesig" => "singlesig",
                "p2sh_hashlock" => "hashlock",
                "p2sh_timelock" => "timelock",
                "p2sh_multisig" => "multisig",
                "p2sh_htlc" => "htlc",
                "p2sh_deadman" => "deadman",
                "p2sh_rcsv" => "relative_timelock",
                "p2sh_timedecay" => "timedecay",
                "p2sh_binary_oracle_select" => "binary_oracle_select",
                "p2sh_conditional_pool" => "conditional_pool",
                "oracle_enforced" => "oracle_enforced",
                "oracle_escrow" => "oracle_escrow",
                "oracle_enforced_refundable" => "oracle_enforced_refundable",
                "oracle_escrow_refundable" => "oracle_escrow_refundable",
                "p2sh_winner_bound" => "winner_bound",
                "p2sh_escrow_bound" => "escrow_bound",
                "p2sh_parimutuel_bid" => "parimutuel_bid",
                "p2sh_zk_chess_event" => "zk_chess_event",
                "p2sh_zk_market_escrow" => "zk_market_escrow",
                "p2sh_keep" => "keep",
                "p2sh_whitelist" => "whitelist",
                _ => return None,
            })
        };

        // A fully-populated spec covers every field any kind reads; each kind ignores the rest.
        let full_spec = |kind: &str| RedeemSpec {
            kind: kind.to_string(),
            preimage_hex: Some(hex::encode([0x42u8; 8])),
            hash_hex: None,
            preimage_b_hex: Some(hex::encode([0x43u8; 8])),
            lock_daa: Some(1000),
            pubkeys_hex: Some(vec![a_hex.clone(), b_hex.clone()]),
            required: Some(2),
            req_after: Some(1),
            receiver_pubkey_hex: Some(a_hex.clone()),
            sender_pubkey_hex: Some(b_hex.clone()),
            hash_a_hex: Some("11".repeat(32)),
            hash_b_hex: Some("22".repeat(32)),
            refund_pubkey_hex: Some(a_hex.clone()),
            oracle_pubkey_hex: Some(a_hex.clone()),
            winner_pubkey_hex: Some(a_hex.clone()),
            fee_sompi: Some(if kind == "zk_market_escrow" {
                30_000_000
            } else {
                10_000
            }),
            require_sig: Some(true),
            side: Some(0),
            p1_pubkey_hex: Some(a_hex.clone()),
            p2_pubkey_hex: Some(b_hex.clone()),
            match_id_hex: Some("ab".repeat(32)),
            stake_sompi: Some(100_000_000),
            vk_hex: Some("aa".repeat(64)),
            public_inputs_hex: Some(vec![]),
            fee_to_pubkey_hex: Some(a_hex.clone()),
            fee_bps: Some(200),
            participants: Some(serde_json::json!({
                "yes": [{"xonly_hex": a_hex.clone(), "stake_sompi": 100_000_000}],
                "no": [{"xonly_hex": b_hex.clone(), "stake_sompi": 100_000_000}]
            })),
            redeem_script_hex: None,
        };

        let mut covered = 0usize;
        for entry in crate::covenant_catalog::CATALOG {
            if entry.builder != "covenant_builder" {
                continue;
            }
            let kind = id_to_kind(entry.id).unwrap_or_else(|| {
                panic!(
                    "catalog id '{}' has builder=covenant_builder but no spec-kind mapping in this \
                     test - add it (and wire it into parse_redeem_spec) so the deployable set stays \
                     a complete union",
                    entry.id
                )
            });
            let spec = full_spec(kind);
            // The wallet path uses dev_xonly=None; the explicit pubkeys above satisfy every kind, so
            // None is the strictest case (no dev fallback). This is the path that previously rejected
            // oracle/binary/timedecay kinds with "non-custodial deploy does not support kind".
            let parsed = parse_redeem_spec(&spec, &owner, None);
            let built = match parsed {
                Ok(k) => k,
                Err(e) => {
                    // The ONE thing the union must never produce for a catalog kind: an unknown kind.
                    assert!(
                        !e.contains("unknown redeem kind") && !e.contains("does not support kind"),
                        "catalog kind '{}' ({}) is not recognized by the shared builder: {e}",
                        entry.id,
                        kind
                    );
                    panic!(
                        "catalog kind '{}' ({}) failed to build through the shared builder with a \
                         fully-populated spec: {e}",
                        entry.id, kind
                    );
                }
            };
            // The built variant's catalog_id must match the entry we started from (closes the loop).
            assert_eq!(
                built.catalog_id(),
                entry.id,
                "kind '{}' built a RedeemKind whose catalog_id is '{}', not '{}'",
                kind,
                built.catalog_id(),
                entry.id
            );
            // And its redeem script must build (the bytes are valid).
            assert!(
                built.redeem_script().is_ok(),
                "kind '{}' built a RedeemKind whose redeem_script() failed",
                kind
            );
            covered += 1;
        }
        let expected = crate::covenant_catalog::CATALOG
            .iter()
            .filter(|entry| entry.builder == "covenant_builder")
            .count();
        assert_eq!(
            covered, expected,
            "every covenant_builder catalog entry must build through the shared parser"
        );
        // No manual restore: `_env` puts both variables back on drop, on the success path and on
        // an assertion failure alike.
    }

    /// Multi-UTXO coin selection: bounded only by TOTAL balance (no single-UTXO cap).
    #[test]
    fn select_utxos_for_accumulates_minimally_and_errors_only_on_total() {
        let amt = |u: &u64| *u;

        // Accumulates ACROSS multiple UTXOs when no single one covers the target. The old
        // single-largest logic would have rejected this; now it succeeds.
        let utxos = vec![100u64, 50, 50, 30];
        let sel = select_utxos_for(&utxos, 160, amt).unwrap();
        let sum: u64 = sel.iter().map(|u| **u).sum();
        assert!(sum >= 160, "selected sum {sum} must cover target");
        // Largest-first greedy: 100 + 50 = 150 (<160) then +50 = 200. Minimal = 3 inputs.
        assert_eq!(sel.len(), 3, "picks the fewest inputs (largest-first)");
        assert_eq!(
            sel.iter().map(|u| **u).collect::<Vec<_>>(),
            vec![100, 50, 50]
        );

        // Never picks more inputs than needed: a single UTXO that already covers target.
        let one = select_utxos_for(&utxos, 90, amt).unwrap();
        assert_eq!(one.len(), 1);
        assert_eq!(*one[0], 100);

        // Exact-fit on the boundary: target == running sum stops immediately.
        let exact = select_utxos_for(&utxos, 150, amt).unwrap();
        assert_eq!(exact.iter().map(|u| **u).collect::<Vec<_>>(), vec![100, 50]);

        // Needs the WHOLE balance: 100+50+50+30 = 230.
        let all = select_utxos_for(&utxos, 230, amt).unwrap();
        assert_eq!(all.len(), 4);

        // Errors ONLY when the SUM of all UTXOs is short of the target.
        let e = select_utxos_for(&utxos, 231, amt).unwrap_err();
        assert!(e.contains("insufficient total balance"), "got: {e}");
        assert!(e.contains("have 230 sompi"), "reports total, got: {e}");
        assert!(e.contains("need 231"), "reports target, got: {e}");

        // Empty set is insufficient for any positive target.
        let empty: Vec<u64> = vec![];
        assert!(select_utxos_for(&empty, 1, amt).is_err());
        // Zero target trivially succeeds with no inputs.
        assert!(select_utxos_for(&empty, 0, amt).unwrap().is_empty());
    }

    /// Fee scales with input + output count so a multi-input tx pays enough mass.
    #[test]
    fn scaled_fee_covers_what_the_node_actually_demands() {
        // THE INCIDENT THIS PINS: on 2026-08-18 the node rejected a 1-input, 2-output deploy
        // carrying a 20000-sompi fee, demanding 211500 for compute mass 2115. The fee for
        // that exact shape must cover the node's number, with margin, forever.
        assert!(
            scaled_fee(1, 2, 128) >= 211_500,
            "scaled_fee(1,2) = {} < the node's 211500",
            scaled_fee(1, 2, 128)
        );
        // Monotone in both dimensions, and never below the historic floor.
        assert!(scaled_fee(3, 2, 128) > scaled_fee(1, 2, 128));
        assert!(scaled_fee(1, 3, 128) > scaled_fee(1, 2, 128));
        assert!(scaled_fee(0, 0, 128) >= TX_FEE);
        assert!(scaled_fee(1, 2, 20_000) > scaled_fee(1, 2, 128));
        // And not absurd: a plain deploy stays well under the client's 1-KAS refusal cap.
        assert!(
            scaled_fee(1, 2, 128) < 1_000_000,
            "a simple deploy fee should stay below 0.01 KAS"
        );
    }

    #[test]
    fn fee_reproduces_the_rejected_deploy_exactly() {
        // The rejected transaction, shape for shape: one P2PK input (66-byte schnorr
        // sigscript, 1 sig-op), the P2SH lock output (35-byte script) and P2PK change
        // (34-byte script), and the 68-byte deploy payload. The node said mass 2115;
        // this arithmetic must say exactly the same, or it is not the node's arithmetic.
        let mass = compute_mass_for_shape(&[(P2PK_SIGSCRIPT_BYTES, 1)], &[35, 34], 68);
        assert_eq!(
            mass, 2_115,
            "vendored-formula mass diverged from the node's own number"
        );
        // And the minimum fee for it covers the node's 211500 demand.
        assert!(min_standard_fee(mass) >= 211_500);
    }

    #[test]
    fn fee_mass_matches_vendored_calculator() {
        // The shape arithmetic must equal the vendored consensus calculator on a REAL
        // transaction, so the two can never drift apart silently. Constructed, not mocked:
        // same input/output/payload shape as the test above, run through both.
        use kaspa_consensus_core::mass::MassCalculator;
        use kaspa_consensus_core::subnets::SubnetworkId;
        use kaspa_consensus_core::tx::{
            ScriptPublicKey, Transaction, TransactionInput, TransactionOutpoint, TransactionOutput,
        };
        let tx = Transaction::new(
            0,
            vec![TransactionInput {
                previous_outpoint: TransactionOutpoint {
                    transaction_id: Default::default(),
                    index: 0,
                },
                signature_script: vec![0u8; P2PK_SIGSCRIPT_BYTES as usize],
                sequence: 0,
                sig_op_count: 1,
            }],
            vec![
                TransactionOutput {
                    value: 100_000_000,
                    script_public_key: ScriptPublicKey::new(0, vec![0u8; 35].into()),
                },
                TransactionOutput {
                    value: 399_980_000,
                    script_public_key: ScriptPublicKey::new(0, vec![0u8; 34].into()),
                },
            ],
            0,
            SubnetworkId::default(),
            0,
            vec![0u8; 68],
        );
        let vendored = MassCalculator::new(
            MASS_PER_TX_BYTE,
            MASS_PER_SCRIPT_PUB_KEY_BYTE,
            MASS_PER_SIG_OP,
            10_000_000_000,
        )
        .calc_tx_compute_mass(&tx);
        let ours = compute_mass_for_shape(&[(P2PK_SIGSCRIPT_BYTES, 1)], &[35, 34], 68);
        assert_eq!(
            ours, vendored,
            "shape arithmetic drifted from the vendored consensus calculator"
        );
    }

    /// Fee-aware selection converges fee<->input-count and errors only on total shortfall.
    #[test]
    fn b5_funding_selection_refuses_saturated_amounts() {
        let over = [u64::MAX - 1, 2];
        assert!(select_utxos_for(&over, u64::MAX, |v| *v).is_err());
        assert!(select_utxos_with_fee(&[u64::MAX], u64::MAX, 1, 128, |v| *v).is_err());
        let exact = [u64::MAX - 1, 1];
        assert_eq!(select_utxos_for(&exact, u64::MAX, |v| *v).unwrap().len(), 2);
    }

    #[test]
    fn select_utxos_with_fee_converges_and_covers_locked_plus_fee() {
        // Fixture amounts sized for the MASS-BASED fee era: a real funding fee is a few
        // hundred thousand sompi, so the old 100k-sompi fixtures could never cover any lock
        // at all. Whole-KAS UTXOs match what real wallets hold.
        let amt = |u: &u64| *u;
        let utxos = vec![100_000_000u64, 100_000_000, 100_000_000, 100_000_000];

        // Lock 2.5 KAS: greedy pulls 3 UTXOs, and the fee reported is the fee for the
        // SELECTED input count - the convergence this test exists to prove.
        let (sel, fee) = select_utxos_with_fee(&utxos, 250_000_000, 1, 128, amt).unwrap();
        let sum: u64 = sel.iter().map(|u| **u).sum();
        assert!(
            sum >= 250_000_000 + fee,
            "sum {sum} must cover locked+fee {}",
            250_000_000 + fee
        );
        assert_eq!(fee, scaled_fee(sel.len(), 2, 128));

        // Total shortfall errors with the total-balance message.
        let e = select_utxos_with_fee(&utxos, 400_000_000, 1, 128, amt).unwrap_err();
        assert!(e.contains("insufficient total balance"), "got: {e}");
    }

    /// Phase 1: `RedeemKind` is the single source of truth. Its `redeem_script()` must be
    /// byte-identical to calling the underlying builder directly (so routing the deploy
    /// handler through the enum can never change a covenant's locking script), and its
    /// `kind_str()` must reproduce the exact strings the deploy handler persists (so the
    /// spend path keeps round-tripping existing rows, including `oracle:2`).
    #[test]
    fn redeemkind_is_byte_identical_and_round_trips_kind_str() {
        let a = [11u8; 32];
        let b = [22u8; 32];
        let c = [33u8; 32];
        let h = [44u8; 32];

        // redeem_script() routes to the exact same builder bytes as the free functions.
        assert_eq!(
            RedeemKind::SingleSig { xonly_pubkey: a }
                .redeem_script()
                .unwrap(),
            redeem_singlesig(&a).unwrap()
        );
        assert_eq!(
            RedeemKind::HashLock {
                hash: h,
                xonly_pubkey: a
            }
            .redeem_script()
            .unwrap(),
            redeem_hashlock(&h, &a).unwrap()
        );
        assert_eq!(
            RedeemKind::Timelock {
                lock_daa: 5000,
                xonly_pubkey: a
            }
            .redeem_script()
            .unwrap(),
            redeem_timelock(5000, &a).unwrap()
        );
        assert_eq!(
            RedeemKind::Multisig {
                pubkeys: vec![a, b],
                required: 2
            }
            .redeem_script()
            .unwrap(),
            redeem_multisig(&[a, b], 2).unwrap()
        );
        assert_eq!(
            RedeemKind::Htlc {
                hash: h,
                receiver_pubkey: a,
                lock_daa: 7000,
                sender_pubkey: b
            }
            .redeem_script()
            .unwrap(),
            redeem_htlc(&h, &a, 7000, &b).unwrap()
        );
        assert_eq!(
            RedeemKind::Channel {
                p1: a,
                p2: b,
                lock_daa: 8000
            }
            .redeem_script()
            .unwrap(),
            redeem_channel(&a, &b, 8000).unwrap()
        );
        assert_eq!(
            RedeemKind::OracleEnforced {
                oracle: a,
                winner: b
            }
            .redeem_script()
            .unwrap(),
            redeem_multisig(&[a, b], 2).unwrap()
        );
        assert_eq!(
            RedeemKind::OracleEscrow {
                oracle: a,
                player_a: b,
                player_b: c
            }
            .redeem_script()
            .unwrap(),
            redeem_oracle_escrow(&a, &b, &c).unwrap()
        );

        // kind_str() reproduces the exact strings the deploy handler persisted pre-refactor.
        assert_eq!(
            RedeemKind::SingleSig { xonly_pubkey: a }.kind_str(),
            "singlesig"
        );
        assert_eq!(
            RedeemKind::HashLock {
                hash: h,
                xonly_pubkey: a
            }
            .kind_str(),
            "hashlock"
        );
        assert_eq!(
            RedeemKind::Timelock {
                lock_daa: 5000,
                xonly_pubkey: a
            }
            .kind_str(),
            "timelock:5000"
        );
        assert_eq!(
            RedeemKind::Multisig {
                pubkeys: vec![a, b, c],
                required: 2
            }
            .kind_str(),
            "multisig:3"
        );
        assert_eq!(
            RedeemKind::Htlc {
                hash: h,
                receiver_pubkey: a,
                lock_daa: 7000,
                sender_pubkey: b
            }
            .kind_str(),
            "htlc:7000"
        );
        assert_eq!(
            RedeemKind::Channel {
                p1: a,
                p2: b,
                lock_daa: 8000
            }
            .kind_str(),
            "channel:8000"
        );
        assert_eq!(
            RedeemKind::OracleEnforced {
                oracle: a,
                winner: b
            }
            .kind_str(),
            "oracle:2"
        );
        assert_eq!(
            RedeemKind::OracleEscrow {
                oracle: a,
                player_a: b,
                player_b: c
            }
            .kind_str(),
            "oracle_escrow"
        );
    }

    /// Phase 1: SpendKind is the single source of truth for the consensus-critical spend
    /// sig_op_count. parse() must accept every string kind_str() emits, and sig_op_count()
    /// must reproduce the values the three spend handlers previously computed inline.
    #[test]
    fn spendkind_parse_and_sig_op_count() {
        assert_eq!(SpendKind::parse("singlesig"), Some(SpendKind::SingleSig));
        assert_eq!(SpendKind::parse("hashlock"), Some(SpendKind::HashLock));
        assert_eq!(
            SpendKind::parse("timelock:123"),
            Some(SpendKind::Timelock { lock_daa: 123 })
        );
        assert_eq!(
            SpendKind::parse("multisig:3"),
            Some(SpendKind::Multisig { total: 3 })
        );
        assert_eq!(
            SpendKind::parse("htlc:9"),
            Some(SpendKind::Htlc { lock_daa: 9 })
        );
        assert_eq!(
            SpendKind::parse("channel:8000"),
            Some(SpendKind::Channel { lock_daa: 8000 })
        );
        assert_eq!(
            SpendKind::parse("oracle:2"),
            Some(SpendKind::OracleEnforced { total: 2 })
        );
        assert_eq!(
            SpendKind::parse("oracle_escrow"),
            Some(SpendKind::OracleEscrow)
        );
        assert_eq!(SpendKind::parse("nonsense"), None);
        assert_eq!(SpendKind::parse("timelock"), None); // missing the required lock_daa param

        // sig_op_count reproduces the previously-inline values at the three spend sites.
        assert_eq!(SpendKind::parse("singlesig").unwrap().sig_op_count(), 1);
        assert_eq!(SpendKind::parse("hashlock").unwrap().sig_op_count(), 1);
        assert_eq!(SpendKind::parse("timelock:1").unwrap().sig_op_count(), 1);
        // HTLC redeem has TWO CheckSig (claim + refund branch) = 2 static sig ops; declaring
        // 1 made every HTLC spend fail WrongSigOpCount(1, 2) and locked the funds permanently.
        assert_eq!(SpendKind::parse("htlc:1").unwrap().sig_op_count(), 2);
        assert_eq!(SpendKind::parse("multisig:5").unwrap().sig_op_count(), 5);
        assert_eq!(SpendKind::parse("channel:1").unwrap().sig_op_count(), 3);
        assert_eq!(SpendKind::parse("oracle:2").unwrap().sig_op_count(), 2);
        assert_eq!(SpendKind::parse("oracle_escrow").unwrap().sig_op_count(), 3);

        // Every kind RedeemKind can persist must parse back into a SpendKind.
        let a = [7u8; 32];
        let kinds = [
            RedeemKind::SingleSig { xonly_pubkey: a },
            RedeemKind::HashLock {
                hash: a,
                xonly_pubkey: a,
            },
            RedeemKind::Timelock {
                lock_daa: 10,
                xonly_pubkey: a,
            },
            RedeemKind::Multisig {
                pubkeys: vec![a, a, a],
                required: 2,
            },
            RedeemKind::Htlc {
                hash: a,
                receiver_pubkey: a,
                lock_daa: 10,
                sender_pubkey: a,
            },
            RedeemKind::Channel {
                p1: a,
                p2: a,
                lock_daa: 10,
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
        ];
        for rk in &kinds {
            assert!(
                SpendKind::parse(&rk.kind_str()).is_some(),
                "kind_str '{}' must parse",
                rk.kind_str()
            );
        }
        // A 3-member multisig's kind_str round-trips to sig_op_count 3.
        let ms = RedeemKind::Multisig {
            pubkeys: vec![a, a, a],
            required: 2,
        };
        assert_eq!(SpendKind::parse(&ms.kind_str()).unwrap().sig_op_count(), 3);
    }

    /// Build a 1-input P2SH spend and install the signature from `make_sig`.
    /// The signature is the vendored 0.15.0 sighash over an empty payload.
    /// That is not a kaspad 2.0.1 spend: native empty payload hashes as
    /// `ZERO_HASH` only on the v2 engine.
    fn populated_spend(
        redeem: &[u8],
        lock_time: u64,
        sequence: u64,
        make_sig: impl Fn(&SignableTransaction) -> Vec<u8>,
    ) -> SignableTransaction {
        let prev = TransactionOutpoint {
            transaction_id: kaspa_hashes::Hash::from_bytes([7u8; 32]),
            index: 0,
        };
        let tx = Transaction::new(
            0,
            vec![TransactionInput {
                previous_outpoint: prev,
                signature_script: vec![],
                sequence,
                sig_op_count: 1,
            }],
            vec![TransactionOutput {
                value: 90_000_000,
                script_public_key: p2sh_script_pubkey(redeem),
            }],
            lock_time,
            SubnetworkId::from_bytes([0u8; 20]),
            0,
            vec![],
        );
        let entries = vec![UtxoEntry {
            amount: 100_000_000,
            script_public_key: p2sh_script_pubkey(redeem),
            block_daa_score: 1,
            is_coinbase: false,
        }];
        let mut signable = SignableTransaction::with_entries(tx, entries);
        let sig_script = make_sig(&signable);
        signable.tx.inputs[0].signature_script = sig_script;
        signable
    }

    /// Whether the vendored 0.15.0 engine accepts this spend. A true result is
    /// not a v2 spend. See `native_empty_payload_spends_on_both_engines`.
    fn run_spend_generic(
        redeem: &[u8],
        lock_time: u64,
        sequence: u64,
        make_sig: impl Fn(&SignableTransaction) -> Vec<u8>,
    ) -> bool {
        let signable = populated_spend(redeem, lock_time, sequence, make_sig);
        let verifiable = signable.as_verifiable();
        let (input, entry) = verifiable.populated_inputs().next().unwrap();
        let mut reused = SigHashReusedValues::new();
        let cache = Cache::new(10_000);
        let mut engine = TxScriptEngine::from_transaction_input(
            &verifiable,
            input,
            0,
            entry,
            &mut reused,
            &cache,
        )
        .unwrap();
        engine.execute().is_ok()
    }

    /// Single-key spend (singlesig / hashlock) at lock_time 0, non-final sequence.
    fn run_spend(redeem: &[u8], sign_kp: &Keypair, extra_after_sig: &[Vec<u8>]) -> bool {
        run_spend_generic(redeem, 0, 0, |s| {
            build_p2sh_signature_script(s, 0, sign_kp, redeem, extra_after_sig).unwrap()
        })
    }

    #[test]
    fn singlesig_p2sh_spend_valid_and_invalid() {
        let kp = test_keypair(11);
        let xonly = kp.x_only_public_key().0.serialize();
        let redeem = redeem_singlesig(&xonly).unwrap();

        // Correct key spends.
        assert!(
            run_spend(&redeem, &kp, &[]),
            "correct single-sig spend must satisfy the P2SH lock"
        );

        // Wrong key is rejected by the engine.
        let wrong = test_keypair(99);
        assert!(
            !run_spend(&redeem, &wrong, &[]),
            "wrong-key single-sig spend must be rejected"
        );
    }

    #[test]
    fn native_empty_payload_spends_on_both_engines() {
        let kp = test_keypair(11);
        let redeem = redeem_singlesig(&kp.x_only_public_key().0.serialize()).unwrap();
        let signable = populated_spend(&redeem, 0, 0, |s| {
            build_p2sh_signature_script(s, 0, &kp, &redeem, &[]).unwrap()
        });
        assert!(run_spend(&redeem, &kp, &[]));
        crate::toccata_oracle::assert_v2(&signable, 0, true, "native empty payload");
    }

    /// Production spend shape: version 0, payload `SPEND_MARKER_PAYLOAD`, native
    /// subnetwork. The signature comes from the vendored 0.15.0 sighash. toccata-exec
    /// is the acceptance. Sigop count 0 cannot pay for a checksig. A version-1
    /// copy of a version-0 signature is a different digest.
    #[test]
    fn builder_production_sighash_spends_on_v2_oracle() {
        const INPUT: u64 = 100_000_000;
        const FEE: u64 = 100_000;
        let kp = test_keypair(11);
        let xonly = kp.x_only_public_key().0.serialize();
        let redeem = redeem_singlesig(&xonly).unwrap();
        let p2pk = |key: &[u8; 32]| {
            let mut raw = Vec::with_capacity(34);
            raw.push(0x20);
            raw.extend_from_slice(key);
            raw.push(0xac);
            ScriptPublicKey::new(0, ScriptVec::from_slice(&raw))
        };
        let shaped = |version: u16, sigop: u8, outputs: Vec<TransactionOutput>, sig: Vec<u8>| {
            let tx = Transaction::new_non_finalized(
                version,
                vec![TransactionInput {
                    previous_outpoint: TransactionOutpoint {
                        transaction_id: kaspa_hashes::Hash::from_bytes([1u8; 32]),
                        index: 0,
                    },
                    signature_script: sig,
                    sequence: 0,
                    sig_op_count: sigop,
                }],
                outputs,
                0,
                SubnetworkId::from_bytes([0u8; 20]),
                0,
                SPEND_MARKER_PAYLOAD.to_vec(),
            );
            let entries = vec![UtxoEntry {
                amount: INPUT,
                script_public_key: p2sh_script_pubkey(&redeem),
                block_daa_score: 1,
                is_coinbase: false,
            }];
            SignableTransaction::with_entries(tx, entries)
        };
        let sign = |version: u16, sigop: u8, outputs: Vec<TransactionOutput>| {
            let blank = shaped(version, sigop, outputs.clone(), vec![]);
            let sig = build_p2sh_signature_script(&blank, 0, &kp, &redeem, &[]).unwrap();
            shaped(version, sigop, outputs, sig)
        };
        let out = |value: u64, spk: ScriptPublicKey| TransactionOutput {
            value,
            script_public_key: spk,
        };
        let plain = vec![out(INPUT - 10_000_000, p2sh_script_pubkey(&redeem))];

        let mut reused = SigHashReusedValues::new();
        let v0 = calc_schnorr_signature_hash(
            &shaped(0, 1, plain.clone(), vec![]).as_verifiable(),
            0,
            SIG_HASH_ALL,
            &mut reused,
        );
        let mut reused = SigHashReusedValues::new();
        let v1 = calc_schnorr_signature_hash(
            &shaped(1, 1, plain.clone(), vec![]).as_verifiable(),
            0,
            SIG_HASH_ALL,
            &mut reused,
        );
        assert_ne!(
            v0.as_bytes(),
            v1.as_bytes(),
            "version 0 and version 1 must not share a sighash"
        );

        let honest = sign(0, 1, plain.clone());
        crate::toccata_oracle::assert_v2(&honest, 0, true, "production marker singlesig");
        let crossed = shaped(
            1,
            1,
            plain.clone(),
            honest.tx.inputs[0].signature_script.clone(),
        );
        crate::toccata_oracle::assert_v2(
            &crossed,
            0,
            false,
            "version 1 copy of a version 0 signature",
        );
        crate::toccata_oracle::assert_v2(
            &sign(0, 0, plain.clone()),
            0,
            false,
            "checksig declared with sigop count 0",
        );
        let wrong = test_keypair(99);
        let wrong_blank = shaped(0, 1, plain.clone(), vec![]);
        let wrong_sig = build_p2sh_signature_script(&wrong_blank, 0, &wrong, &redeem, &[]).unwrap();
        crate::toccata_oracle::assert_v2(
            &shaped(0, 1, plain, wrong_sig),
            0,
            false,
            "production marker wrong key",
        );

        let bound = redeem_winner_takes_all_bound(&xonly, FEE, true).unwrap();
        let pay = vec![out(INPUT - FEE, p2pk(&xonly))];
        let bound_blank = Transaction::new_non_finalized(
            0,
            vec![TransactionInput {
                previous_outpoint: TransactionOutpoint {
                    transaction_id: kaspa_hashes::Hash::from_bytes([1u8; 32]),
                    index: 0,
                },
                signature_script: vec![],
                sequence: 0,
                sig_op_count: 1,
            }],
            pay.clone(),
            0,
            SubnetworkId::from_bytes([0u8; 20]),
            0,
            SPEND_MARKER_PAYLOAD.to_vec(),
        );
        let bound_entries = vec![UtxoEntry {
            amount: INPUT,
            script_public_key: p2sh_script_pubkey(&bound),
            block_daa_score: 1,
            is_coinbase: false,
        }];
        let bound_unsigned = SignableTransaction::with_entries(bound_blank, bound_entries.clone());
        let bound_sig = build_p2sh_signature_script(&bound_unsigned, 0, &kp, &bound, &[]).unwrap();
        let mut bound_tx = bound_unsigned;
        bound_tx.tx.inputs[0].signature_script = bound_sig;
        crate::toccata_oracle::assert_v2(
            &bound_tx,
            0,
            true,
            "winner binding signed by the builder",
        );

        let stranger = test_keypair(44).x_only_public_key().0.serialize();
        let redirect = vec![out(INPUT - FEE, p2pk(&stranger))];
        let redirect_blank = Transaction::new_non_finalized(
            0,
            vec![TransactionInput {
                previous_outpoint: TransactionOutpoint {
                    transaction_id: kaspa_hashes::Hash::from_bytes([1u8; 32]),
                    index: 0,
                },
                signature_script: vec![],
                sequence: 0,
                sig_op_count: 1,
            }],
            redirect,
            0,
            SubnetworkId::from_bytes([0u8; 20]),
            0,
            SPEND_MARKER_PAYLOAD.to_vec(),
        );
        let redirect_unsigned = SignableTransaction::with_entries(redirect_blank, bound_entries);
        let redirect_sig =
            build_p2sh_signature_script(&redirect_unsigned, 0, &kp, &bound, &[]).unwrap();
        let mut redirect_tx = redirect_unsigned;
        redirect_tx.tx.inputs[0].signature_script = redirect_sig;
        crate::toccata_oracle::assert_v2(
            &redirect_tx,
            0,
            false,
            "winner binding rejects a redirect",
        );
    }

    /// `redeem_multisig` is kaspa-txscript `ScriptBuilder`: OP_m, one 32-byte push
    /// per key, OP_n, OpCheckMultiSig. The browser rebuilder copies this layout.
    #[test]
    fn multisig_redeem_layout_two_of_three() {
        let keys = [[0x11u8; 32], [0x22u8; 32], [0x33u8; 32]];
        let redeem = redeem_multisig(&keys, 2).unwrap();
        let mut expect = vec![0x52];
        for key in &keys {
            expect.push(0x20);
            expect.extend_from_slice(key);
        }
        expect.push(0x53);
        expect.push(0xae);
        assert_eq!(redeem, expect);
    }

    /// 2-of-3 on the production payload. The declared sigop count is the pubkey
    /// count, matching `SpendKind::Multisig`. One signature is rejected. A
    /// non-member signature is rejected.
    #[test]
    fn builder_multisig_spends_on_v2_oracle() {
        let kp1 = test_keypair(61);
        let kp2 = test_keypair(62);
        let kp3 = test_keypair(63);
        let pks = [
            kp1.x_only_public_key().0.serialize(),
            kp2.x_only_public_key().0.serialize(),
            kp3.x_only_public_key().0.serialize(),
        ];
        let redeem = redeem_multisig(&pks, 2).unwrap();
        let spend = |keys: &[secp256k1::Keypair]| {
            let tx = Transaction::new_non_finalized(
                0,
                vec![TransactionInput {
                    previous_outpoint: TransactionOutpoint {
                        transaction_id: kaspa_hashes::Hash::from_bytes([0u8; 32]),
                        index: 0,
                    },
                    signature_script: vec![],
                    sequence: 0,
                    sig_op_count: 3,
                }],
                vec![TransactionOutput {
                    value: 90_000_000,
                    script_public_key: p2sh_script_pubkey(&redeem),
                }],
                0,
                SubnetworkId::from_bytes([0u8; 20]),
                0,
                SPEND_MARKER_PAYLOAD.to_vec(),
            );
            let entries = vec![UtxoEntry {
                amount: 100_000_000,
                script_public_key: p2sh_script_pubkey(&redeem),
                block_daa_score: 1,
                is_coinbase: false,
            }];
            let mut signable = SignableTransaction::with_entries(tx, entries);
            let sig = build_p2sh_multisig_signature_script(&signable, 0, keys, &redeem).unwrap();
            signable.tx.inputs[0].signature_script = sig;
            signable
        };
        crate::toccata_oracle::assert_v2(&spend(&[kp1, kp2]), 0, true, "2-of-3 member signatures");
        crate::toccata_oracle::assert_v2(&spend(&[kp1, kp3]), 0, true, "2-of-3 other member pair");
        crate::toccata_oracle::assert_v2(&spend(&[kp1]), 0, false, "2-of-3 single signature");
        let outsider = test_keypair(99);
        crate::toccata_oracle::assert_v2(
            &spend(&[kp1, outsider]),
            0,
            false,
            "2-of-3 non-member signature",
        );
    }

    /// 2-of-3 before the lock, 1-of-3 at the lock, on the production payload.
    /// Sigop count is 2*n because both multisigs count. The after arm one DAA
    /// early is rejected. One signature on the now arm is rejected. This does
    /// not open a mainnet deploy: the wallet spend list still omits the kind.
    #[test]
    fn builder_timedecay_spends_on_v2_oracle() {
        let kp1 = test_keypair(71);
        let kp2 = test_keypair(72);
        let kp3 = test_keypair(73);
        let pks = [
            kp1.x_only_public_key().0.serialize(),
            kp2.x_only_public_key().0.serialize(),
            kp3.x_only_public_key().0.serialize(),
        ];
        let lock_daa: u64 = 4_000_000;
        let redeem = redeem_timedecay_multisig(&pks, 2, 1, lock_daa).unwrap();
        let spend = |keys: &[secp256k1::Keypair], lock_time: u64, after: bool| {
            let tx = Transaction::new_non_finalized(
                0,
                vec![TransactionInput {
                    previous_outpoint: TransactionOutpoint {
                        transaction_id: kaspa_hashes::Hash::from_bytes([9u8; 32]),
                        index: 0,
                    },
                    signature_script: vec![],
                    sequence: 0,
                    sig_op_count: 6,
                }],
                vec![TransactionOutput {
                    value: 90_000_000,
                    script_public_key: p2sh_script_pubkey(&redeem),
                }],
                lock_time,
                SubnetworkId::from_bytes([0u8; 20]),
                0,
                SPEND_MARKER_PAYLOAD.to_vec(),
            );
            let entries = vec![UtxoEntry {
                amount: 100_000_000,
                script_public_key: p2sh_script_pubkey(&redeem),
                block_daa_score: 1,
                is_coinbase: false,
            }];
            let mut signable = SignableTransaction::with_entries(tx, entries);
            let sig = build_timedecay_signature_script(&signable, 0, keys, &redeem, after).unwrap();
            signable.tx.inputs[0].signature_script = sig;
            signable
        };
        crate::toccata_oracle::assert_v2(
            &spend(&[kp1, kp2], 0, false),
            0,
            true,
            "timedecay now 2-of-3",
        );
        crate::toccata_oracle::assert_v2(
            &spend(&[kp1], 0, false),
            0,
            false,
            "timedecay now single signature",
        );
        crate::toccata_oracle::assert_v2(
            &spend(&[kp3], lock_daa, true),
            0,
            true,
            "timedecay after 1-of-3",
        );
        crate::toccata_oracle::assert_v2(
            &spend(&[kp3], lock_daa - 1, true),
            0,
            false,
            "timedecay after one DAA early",
        );
        let outsider = test_keypair(98);
        crate::toccata_oracle::assert_v2(
            &spend(&[kp1, outsider], 0, false),
            0,
            false,
            "timedecay now non-member",
        );
    }

    /// Wallet signatures, not server keys, must build the same time-decay script the
    /// engine already accepts. The anytime rung is two of the three member keys.
    #[test]
    fn wallet_timedecay_signatures_match_the_engine_script() {
        use std::collections::HashMap;
        let kp1 = test_keypair(81);
        let kp2 = test_keypair(82);
        let kp3 = test_keypair(83);
        let pks = [
            kp1.x_only_public_key().0.serialize(),
            kp2.x_only_public_key().0.serialize(),
            kp3.x_only_public_key().0.serialize(),
        ];
        let lock_daa: u64 = 4_000_000;
        let redeem = redeem_timedecay_multisig(&pks, 2, 1, lock_daa).unwrap();
        let signable_for = |lock_time: u64| {
            let tx = Transaction::new_non_finalized(
                0,
                vec![TransactionInput {
                    previous_outpoint: TransactionOutpoint {
                        transaction_id: kaspa_hashes::Hash::from_bytes([9u8; 32]),
                        index: 0,
                    },
                    signature_script: vec![],
                    sequence: 0,
                    sig_op_count: 6,
                }],
                vec![TransactionOutput {
                    value: 90_000_000,
                    script_public_key: p2sh_script_pubkey(&redeem),
                }],
                lock_time,
                SubnetworkId::from_bytes([0u8; 20]),
                0,
                SPEND_MARKER_PAYLOAD.to_vec(),
            );
            let entries = vec![UtxoEntry {
                amount: 100_000_000,
                script_public_key: p2sh_script_pubkey(&redeem),
                block_daa_score: 1,
                is_coinbase: false,
            }];
            SignableTransaction::with_entries(tx, entries)
        };
        let mut now_tx = signable_for(0);
        let mut reused = SigHashReusedValues::new();
        let sighash =
            calc_schnorr_signature_hash(&now_tx.as_verifiable(), 0, SIG_HASH_ALL, &mut reused);
        let msg = secp256k1::Message::from_digest_slice(sighash.as_bytes().as_slice()).unwrap();
        let mut sigs = HashMap::new();
        for kp in [&kp1, &kp2] {
            let sig: [u8; 64] = *kp.sign_schnorr(msg).as_ref();
            sigs.insert(hex::encode(kp.x_only_public_key().0.serialize()), sig);
        }
        let wallet_script = assemble_noncustodial_satisfier(
            "timedecay",
            false,
            &redeem,
            &pks,
            &sigs,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        now_tx.tx.inputs[0].signature_script = wallet_script;
        crate::toccata_oracle::assert_v2(&now_tx, 0, true, "wallet timedecay now");
        let mut after_tx = signable_for(lock_daa);
        let mut reused = SigHashReusedValues::new();
        let sighash =
            calc_schnorr_signature_hash(&after_tx.as_verifiable(), 0, SIG_HASH_ALL, &mut reused);
        let msg = secp256k1::Message::from_digest_slice(sighash.as_bytes().as_slice()).unwrap();
        let sig: [u8; 64] = *kp3.sign_schnorr(msg).as_ref();
        let mut late = HashMap::new();
        late.insert(hex::encode(pks[2]), sig);
        let late_script = assemble_noncustodial_satisfier(
            "timedecay",
            false,
            &redeem,
            &pks,
            &late,
            None,
            None,
            None,
            false,
        )
        .unwrap();
        after_tx.tx.inputs[0].signature_script = late_script;
        crate::toccata_oracle::assert_v2(&after_tx, 0, true, "wallet timedecay after");
        let mut short = HashMap::new();
        short.insert(
            hex::encode(pks[0]),
            *sigs.get(&hex::encode(pks[0])).unwrap(),
        );
        let mut short_tx = signable_for(0);
        short_tx.tx.inputs[0].signature_script = assemble_noncustodial_satisfier(
            "timedecay",
            false,
            &redeem,
            &pks,
            &short,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        crate::toccata_oracle::assert_v2(&short_tx, 0, false, "wallet timedecay now one signature");
    }

    /// Oracle escrow on the production payload. Side A and side B each need that
    /// side's signature plus the oracle signature. The wrong side key is rejected.
    /// A signature from outside the oracle key is rejected. Sigop count is 3.
    /// The kind stays off the product list: the wallet spend list omits it, and
    /// mainnet deploy of an oracle co-sign kind stays frozen.
    #[test]
    fn builder_oracle_escrow_spends_on_v2_oracle() {
        let oracle = test_keypair(81);
        let side_a = test_keypair(82);
        let side_b = test_keypair(83);
        let o = oracle.x_only_public_key().0.serialize();
        let a = side_a.x_only_public_key().0.serialize();
        let b = side_b.x_only_public_key().0.serialize();
        let redeem = redeem_oracle_escrow(&o, &a, &b).unwrap();
        let spend = |winner: &secp256k1::Keypair,
                     oracle_kp: &secp256k1::Keypair,
                     side_a_branch: bool| {
            let tx = Transaction::new_non_finalized(
                0,
                vec![TransactionInput {
                    previous_outpoint: TransactionOutpoint {
                        transaction_id: kaspa_hashes::Hash::from_bytes([10u8; 32]),
                        index: 0,
                    },
                    signature_script: vec![],
                    sequence: 0,
                    sig_op_count: 3,
                }],
                vec![TransactionOutput {
                    value: 90_000_000,
                    script_public_key: p2sh_script_pubkey(&redeem),
                }],
                0,
                SubnetworkId::from_bytes([0u8; 20]),
                0,
                SPEND_MARKER_PAYLOAD.to_vec(),
            );
            let entries = vec![UtxoEntry {
                amount: 100_000_000,
                script_public_key: p2sh_script_pubkey(&redeem),
                block_daa_score: 1,
                is_coinbase: false,
            }];
            let mut signable = SignableTransaction::with_entries(tx, entries);
            let mut reused = SigHashReusedValues::new();
            let sig_hash = calc_schnorr_signature_hash(
                &signable.as_verifiable(),
                0,
                SIG_HASH_ALL,
                &mut reused,
            );
            let msg =
                secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice()).unwrap();
            let wsig: [u8; 64] = *winner.sign_schnorr(msg).as_ref();
            let osig: [u8; 64] = *oracle_kp.sign_schnorr(msg).as_ref();
            let mut body = push65(&wsig);
            body.push(if side_a_branch { OpTrue } else { OpFalse });
            body.extend(push65(&osig));
            signable.tx.inputs[0].signature_script = p2sh_sigscript(redeem.clone(), body).unwrap();
            signable
        };
        crate::toccata_oracle::assert_v2(
            &spend(&side_a, &oracle, true),
            0,
            true,
            "oracle escrow side A",
        );
        crate::toccata_oracle::assert_v2(
            &spend(&side_b, &oracle, false),
            0,
            true,
            "oracle escrow side B",
        );
        crate::toccata_oracle::assert_v2(
            &spend(&side_b, &oracle, true),
            0,
            false,
            "oracle escrow side A with the other key",
        );
        let outsider = test_keypair(84);
        crate::toccata_oracle::assert_v2(
            &spend(&side_a, &outsider, true),
            0,
            false,
            "oracle escrow side A with a non-oracle signature",
        );
    }

    /// Refundable oracle escrow. The claim arms match the non-refundable escrow
    /// and then select the outer IF. The refund arm is the funder after the
    /// relative lock, with no oracle signature. One sequence below the lock is
    /// rejected. The kind stays off the product list.
    #[test]
    fn builder_oracle_escrow_refundable_spends_on_v2_oracle() {
        let oracle = test_keypair(91);
        let side_a = test_keypair(92);
        let side_b = test_keypair(93);
        let funder = test_keypair(94);
        let o = oracle.x_only_public_key().0.serialize();
        let a = side_a.x_only_public_key().0.serialize();
        let b = side_b.x_only_public_key().0.serialize();
        let f = funder.x_only_public_key().0.serialize();
        let min_sequence: u64 = 100;
        let redeem = redeem_oracle_escrow_refundable(&o, &a, &b, min_sequence, &f).unwrap();
        let spend = |body: Vec<u8>, sequence: u64| {
            let tx = Transaction::new_non_finalized(
                0,
                vec![TransactionInput {
                    previous_outpoint: TransactionOutpoint {
                        transaction_id: kaspa_hashes::Hash::from_bytes([11u8; 32]),
                        index: 0,
                    },
                    signature_script: vec![],
                    sequence,
                    sig_op_count: 4,
                }],
                vec![TransactionOutput {
                    value: 90_000_000,
                    script_public_key: p2sh_script_pubkey(&redeem),
                }],
                0,
                SubnetworkId::from_bytes([0u8; 20]),
                0,
                SPEND_MARKER_PAYLOAD.to_vec(),
            );
            let entries = vec![UtxoEntry {
                amount: 100_000_000,
                script_public_key: p2sh_script_pubkey(&redeem),
                block_daa_score: 1,
                is_coinbase: false,
            }];
            let mut signable = SignableTransaction::with_entries(tx, entries);
            signable.tx.inputs[0].signature_script = p2sh_sigscript(redeem.clone(), body).unwrap();
            signable
        };
        let sigs =
            |signable: &SignableTransaction, keys: &[&secp256k1::Keypair]| -> Vec<[u8; 64]> {
                let mut reused = SigHashReusedValues::new();
                let sig_hash = calc_schnorr_signature_hash(
                    &signable.as_verifiable(),
                    0,
                    SIG_HASH_ALL,
                    &mut reused,
                );
                let msg =
                    secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice()).unwrap();
                keys.iter()
                    .map(|kp| *kp.sign_schnorr(msg).as_ref())
                    .collect()
            };
        let claim = |winner: &secp256k1::Keypair, side_a_branch: bool| {
            let blank = spend(vec![], 0);
            let pair = sigs(&blank, &[winner, &oracle]);
            let mut body = push65(&pair[0]);
            body.push(if side_a_branch { OpTrue } else { OpFalse });
            body.extend(push65(&pair[1]));
            body.push(OpTrue);
            spend(body, 0)
        };
        let refund_at = |kp: &secp256k1::Keypair, sequence: u64| {
            let blank = spend(vec![], sequence);
            let pair = sigs(&blank, &[kp]);
            let mut body = push65(&pair[0]);
            body.push(OpFalse);
            spend(body, sequence)
        };
        crate::toccata_oracle::assert_v2(
            &claim(&side_a, true),
            0,
            true,
            "refundable escrow side A",
        );
        crate::toccata_oracle::assert_v2(
            &claim(&side_b, false),
            0,
            true,
            "refundable escrow side B",
        );
        crate::toccata_oracle::assert_v2(
            &claim(&side_b, true),
            0,
            false,
            "refundable escrow side A with the other key",
        );
        crate::toccata_oracle::assert_v2(
            &refund_at(&funder, min_sequence),
            0,
            true,
            "refundable escrow funder at the relative lock",
        );
        crate::toccata_oracle::assert_v2(
            &refund_at(&funder, min_sequence - 1),
            0,
            false,
            "refundable escrow funder one sequence early",
        );
        crate::toccata_oracle::assert_v2(
            &refund_at(&side_a, min_sequence),
            0,
            false,
            "refundable escrow refund with a side key",
        );
    }

    /// Refundable oracle-enforced 2-of-2. The payout pushes the oracle signature
    /// then the winner signature, then selects the outer IF. The refund arm is
    /// the funder after the relative lock. The kind stays off the product list.
    #[test]
    fn builder_oracle_enforced_refundable_spends_on_v2_oracle() {
        let oracle = test_keypair(95);
        let winner = test_keypair(96);
        let funder = test_keypair(97);
        let o = oracle.x_only_public_key().0.serialize();
        let w = winner.x_only_public_key().0.serialize();
        let f = funder.x_only_public_key().0.serialize();
        let min_sequence: u64 = 100;
        let redeem = redeem_oracle_enforced_refundable(&o, &w, min_sequence, &f).unwrap();
        let spend = |body: Vec<u8>, sequence: u64| {
            let tx = Transaction::new_non_finalized(
                0,
                vec![TransactionInput {
                    previous_outpoint: TransactionOutpoint {
                        transaction_id: kaspa_hashes::Hash::from_bytes([12u8; 32]),
                        index: 0,
                    },
                    signature_script: vec![],
                    sequence,
                    sig_op_count: 3,
                }],
                vec![TransactionOutput {
                    value: 90_000_000,
                    script_public_key: p2sh_script_pubkey(&redeem),
                }],
                0,
                SubnetworkId::from_bytes([0u8; 20]),
                0,
                SPEND_MARKER_PAYLOAD.to_vec(),
            );
            let entries = vec![UtxoEntry {
                amount: 100_000_000,
                script_public_key: p2sh_script_pubkey(&redeem),
                block_daa_score: 1,
                is_coinbase: false,
            }];
            let mut signable = SignableTransaction::with_entries(tx, entries);
            signable.tx.inputs[0].signature_script = p2sh_sigscript(redeem.clone(), body).unwrap();
            signable
        };
        let sigs =
            |signable: &SignableTransaction, keys: &[&secp256k1::Keypair]| -> Vec<[u8; 64]> {
                let mut reused = SigHashReusedValues::new();
                let sig_hash = calc_schnorr_signature_hash(
                    &signable.as_verifiable(),
                    0,
                    SIG_HASH_ALL,
                    &mut reused,
                );
                let msg =
                    secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice()).unwrap();
                keys.iter()
                    .map(|kp| *kp.sign_schnorr(msg).as_ref())
                    .collect()
            };
        let payout = |oracle_kp: &secp256k1::Keypair, winner_kp: &secp256k1::Keypair| {
            let blank = spend(vec![], 0);
            let pair = sigs(&blank, &[oracle_kp, winner_kp]);
            let mut body = push65(&pair[0]);
            body.extend(push65(&pair[1]));
            body.push(OpTrue);
            spend(body, 0)
        };
        let refund_at = |kp: &secp256k1::Keypair, sequence: u64| {
            let blank = spend(vec![], sequence);
            let pair = sigs(&blank, &[kp]);
            let mut body = push65(&pair[0]);
            body.push(OpFalse);
            spend(body, sequence)
        };
        crate::toccata_oracle::assert_v2(
            &payout(&oracle, &winner),
            0,
            true,
            "enforced refundable payout",
        );
        let outsider = test_keypair(98);
        crate::toccata_oracle::assert_v2(
            &payout(&outsider, &winner),
            0,
            false,
            "enforced refundable payout with a non-oracle signature",
        );
        crate::toccata_oracle::assert_v2(
            &payout(&oracle, &outsider),
            0,
            false,
            "enforced refundable payout with a non-winner signature",
        );
        crate::toccata_oracle::assert_v2(
            &refund_at(&funder, min_sequence),
            0,
            true,
            "enforced refundable funder at the relative lock",
        );
        crate::toccata_oracle::assert_v2(
            &refund_at(&funder, min_sequence - 1),
            0,
            false,
            "enforced refundable funder one sequence early",
        );
        crate::toccata_oracle::assert_v2(
            &refund_at(&winner, min_sequence),
            0,
            false,
            "enforced refundable refund with the winner key",
        );
    }

    /// Two-ticket pool on the production payload. Input 0 is the side-0 ticket
    /// and takes the claim arm. Input 1 is the side-1 ticket and takes the
    /// concede arm. The output is both amounts minus the baked fee, paid to
    /// the claim ticket's owner. The concede arm checks that amount and does
    /// not check the recipient. The refund arm is one ticket after the
    /// relative lock and does not check its output. Sigop count is 4.
    /// This does not open a deploy: the wallet spend list omits the kind, and
    /// the product list stays unchanged.
    #[test]
    fn builder_conditional_pool_spends_on_v2_oracle() {
        const IN0: u64 = 40_000_000;
        const IN1: u64 = 60_000_000;
        const FEE: u64 = 100_000;
        const HONEST: u64 = IN0 + IN1 - FEE;
        let owner = test_keypair(111);
        let fee_kp = test_keypair(112);
        let other = test_keypair(113);
        let outsider = test_keypair(114);
        let owner_pk = owner.x_only_public_key().0.serialize();
        let fee_pk = fee_kp.x_only_public_key().0.serialize();
        let other_pk = other.x_only_public_key().0.serialize();
        let outsider_pk = outsider.x_only_public_key().0.serialize();
        let win = b"pool-yes-preimage";
        let lose = b"pool-no-preimage";
        let h_a = blake2b256(win);
        let h_b = blake2b256(lose);
        let min_sequence: u64 = 100;
        let yes =
            redeem_conditional_pool(&owner_pk, 0, &h_a, &h_b, &fee_pk, FEE, min_sequence).unwrap();
        let no =
            redeem_conditional_pool(&other_pk, 1, &h_a, &h_b, &fee_pk, FEE, min_sequence).unwrap();
        let p2pk = |key: &[u8; 32]| {
            let mut raw = Vec::with_capacity(34);
            raw.push(0x20);
            raw.extend_from_slice(key);
            raw.push(0xac);
            ScriptPublicKey::new(0, ScriptVec::from_slice(&raw))
        };
        let preimage_push = |data: &[u8]| {
            let mut b = ScriptBuilder::new();
            b.add_data(data).unwrap();
            b.drain()
        };
        let claim_body = |fee_sig: &[u8; 64], owner_sig: &[u8; 64], preimage: &[u8]| {
            let mut body = push65(fee_sig);
            body.extend(push65(owner_sig));
            body.extend(preimage_push(preimage));
            body.push(OpTrue);
            body
        };
        let concede_body = |fee_sig: &[u8; 64], preimage: &[u8]| {
            let mut body = push65(fee_sig);
            body.extend(preimage_push(preimage));
            body.push(OpTrue);
            body.push(OpFalse);
            body
        };
        let build = |legs: Vec<(Vec<u8>, u64, u64)>,
                     outputs: Vec<TransactionOutput>,
                     bodies: Vec<Vec<u8>>|
         -> SignableTransaction {
            let mut inputs = Vec::new();
            let mut entries = Vec::new();
            for (i, ((redeem, amount, sequence), body)) in
                legs.iter().zip(bodies.iter()).enumerate()
            {
                inputs.push(TransactionInput {
                    previous_outpoint: TransactionOutpoint {
                        transaction_id: kaspa_hashes::Hash::from_bytes([13u8; 32]),
                        index: i as u32,
                    },
                    signature_script: p2sh_sigscript(redeem.clone(), body.clone()).unwrap(),
                    sequence: *sequence,
                    sig_op_count: 4,
                });
                entries.push(UtxoEntry {
                    amount: *amount,
                    script_public_key: p2sh_script_pubkey(redeem),
                    block_daa_score: 1,
                    is_coinbase: false,
                });
            }
            let tx = Transaction::new_non_finalized(
                0,
                inputs,
                outputs,
                0,
                SubnetworkId::from_bytes([0u8; 20]),
                0,
                SPEND_MARKER_PAYLOAD.to_vec(),
            );
            SignableTransaction::with_entries(tx, entries)
        };
        let sign_idx = |legs: &[(Vec<u8>, u64, u64)],
                        outputs: &[TransactionOutput],
                        idx: usize,
                        kp: &secp256k1::Keypair|
         -> [u8; 64] {
            let blanks = legs.iter().map(|_| Vec::new()).collect();
            let blank = build(legs.to_vec(), outputs.to_vec(), blanks);
            let mut reused = SigHashReusedValues::new();
            let sig_hash =
                calc_schnorr_signature_hash(&blank.as_verifiable(), idx, SIG_HASH_ALL, &mut reused);
            let msg =
                secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice()).unwrap();
            *kp.sign_schnorr(msg).as_ref()
        };
        let settle = |outputs: Vec<TransactionOutput>,
                      claim_pre: &[u8],
                      claim_owner: &secp256k1::Keypair,
                      claim_fee: &secp256k1::Keypair,
                      concede_pre: &[u8],
                      concede_fee: &secp256k1::Keypair|
         -> SignableTransaction {
            let legs = vec![(yes.clone(), IN0, 0u64), (no.clone(), IN1, 0u64)];
            let fee0 = sign_idx(&legs, &outputs, 0, claim_fee);
            let own0 = sign_idx(&legs, &outputs, 0, claim_owner);
            let fee1 = sign_idx(&legs, &outputs, 1, concede_fee);
            let bodies = vec![
                claim_body(&fee0, &own0, claim_pre),
                concede_body(&fee1, concede_pre),
            ];
            build(legs, outputs, bodies)
        };
        let pay = |value: u64, key: &[u8; 32]| TransactionOutput {
            value,
            script_public_key: p2pk(key),
        };
        let honest_out = vec![pay(HONEST, &owner_pk)];
        let honest = settle(honest_out, win, &owner, &fee_kp, win, &fee_kp);
        crate::toccata_oracle::assert_v2(&honest, 0, true, "conditional pool claim");
        crate::toccata_oracle::assert_v2(&honest, 1, true, "conditional pool concede");
        let bad_claim = settle(
            vec![pay(HONEST, &owner_pk)],
            lose,
            &owner,
            &fee_kp,
            win,
            &fee_kp,
        );
        crate::toccata_oracle::assert_v2(
            &bad_claim,
            0,
            false,
            "conditional pool claim with the other preimage",
        );
        let bad_owner = settle(
            vec![pay(HONEST, &owner_pk)],
            win,
            &outsider,
            &fee_kp,
            win,
            &fee_kp,
        );
        crate::toccata_oracle::assert_v2(
            &bad_owner,
            0,
            false,
            "conditional pool claim with a non-owner signature",
        );
        let bad_fee = settle(
            vec![pay(HONEST, &owner_pk)],
            win,
            &owner,
            &outsider,
            win,
            &fee_kp,
        );
        crate::toccata_oracle::assert_v2(
            &bad_fee,
            0,
            false,
            "conditional pool claim with a non-fee signature",
        );
        let redirected = settle(
            vec![pay(HONEST, &other_pk)],
            win,
            &owner,
            &fee_kp,
            win,
            &fee_kp,
        );
        crate::toccata_oracle::assert_v2(
            &redirected,
            0,
            false,
            "conditional pool claim redirected",
        );
        crate::toccata_oracle::assert_v2(
            &redirected,
            1,
            true,
            "conditional pool concede does not bind the recipient",
        );
        let short = settle(
            vec![pay(HONEST - 1, &owner_pk)],
            win,
            &owner,
            &fee_kp,
            win,
            &fee_kp,
        );
        crate::toccata_oracle::assert_v2(
            &short,
            0,
            false,
            "conditional pool claim one sompi short",
        );
        crate::toccata_oracle::assert_v2(
            &short,
            1,
            false,
            "conditional pool concede one sompi short",
        );
        let one = {
            let legs = vec![(yes.clone(), IN0, 0u64)];
            let outputs = vec![pay(HONEST, &owner_pk)];
            let fee0 = sign_idx(&legs, &outputs, 0, &fee_kp);
            let own0 = sign_idx(&legs, &outputs, 0, &owner);
            build(legs, outputs, vec![claim_body(&fee0, &own0, win)])
        };
        crate::toccata_oracle::assert_v2(&one, 0, false, "conditional pool claim with one input");
        let two_out = settle(
            vec![pay(HONEST, &owner_pk), pay(1, &owner_pk)],
            win,
            &owner,
            &fee_kp,
            win,
            &fee_kp,
        );
        crate::toccata_oracle::assert_v2(
            &two_out,
            0,
            false,
            "conditional pool claim with a second output",
        );
        crate::toccata_oracle::assert_v2(
            &two_out,
            1,
            false,
            "conditional pool concede with a second output",
        );
        let bad_concede = settle(
            vec![pay(HONEST, &owner_pk)],
            win,
            &owner,
            &fee_kp,
            lose,
            &fee_kp,
        );
        crate::toccata_oracle::assert_v2(
            &bad_concede,
            1,
            false,
            "conditional pool concede with the other preimage",
        );
        let bad_concede_fee = settle(
            vec![pay(HONEST, &owner_pk)],
            win,
            &owner,
            &fee_kp,
            win,
            &outsider,
        );
        crate::toccata_oracle::assert_v2(
            &bad_concede_fee,
            1,
            false,
            "conditional pool concede with a non-fee signature",
        );
        let refund_tx = |sequence: u64, kp: &secp256k1::Keypair, dest: &[u8; 32]| {
            let legs = vec![(yes.clone(), IN0, sequence)];
            let outputs = vec![pay(IN0, dest)];
            let sig = sign_idx(&legs, &outputs, 0, kp);
            let mut body = push65(&sig);
            body.push(OpFalse);
            body.push(OpFalse);
            build(legs, outputs, vec![body])
        };
        crate::toccata_oracle::assert_v2(
            &refund_tx(min_sequence, &owner, &owner_pk),
            0,
            true,
            "conditional pool refund at the relative lock",
        );
        crate::toccata_oracle::assert_v2(
            &refund_tx(min_sequence - 1, &owner, &owner_pk),
            0,
            false,
            "conditional pool refund one sequence early",
        );
        crate::toccata_oracle::assert_v2(
            &refund_tx(min_sequence, &fee_kp, &owner_pk),
            0,
            false,
            "conditional pool refund with the fee key",
        );
        crate::toccata_oracle::assert_v2(
            &refund_tx(min_sequence, &owner, &outsider_pk),
            0,
            true,
            "conditional pool refund does not bind the recipient",
        );
    }

    #[test]
    fn hashlock_p2sh_spend_requires_preimage_and_sig() {
        let kp = test_keypair(22);
        let xonly = kp.x_only_public_key().0.serialize();
        let preimage = b"covex-secret-preimage-v1".to_vec();
        let hash = blake2b256(&preimage);
        let redeem = redeem_hashlock(&hash, &xonly).unwrap();

        // Correct preimage + correct key spends.
        assert!(
            run_spend(&redeem, &kp, &[preimage.clone()]),
            "correct hashlock spend must satisfy the lock"
        );

        // Wrong preimage is rejected (OpEqualVerify fails).
        assert!(
            !run_spend(&redeem, &kp, &[b"wrong-preimage".to_vec()]),
            "wrong preimage must be rejected"
        );

        // Correct preimage but wrong key is rejected (OpCheckSig fails).
        let wrong = test_keypair(98);
        assert!(
            !run_spend(&redeem, &wrong, &[preimage]),
            "wrong key must be rejected even with correct preimage"
        );
    }

    #[test]
    fn p2sh_script_pubkey_is_aa20_pattern() {
        // The crawler/classifier recognizes P2SH as aa20 <32 bytes> 87.
        let kp = test_keypair(33);
        let redeem = redeem_singlesig(&kp.x_only_public_key().0.serialize()).unwrap();
        let spk = p2sh_script_pubkey(&redeem);
        let script = spk.script();
        assert_eq!(script.len(), 35, "P2SH script is 1 + 32 + 1 bytes");
        assert_eq!(script[0], 0xaa, "leading OpBlake2b opcode");
        assert_eq!(script[1], 0x20, "32-byte push");
        assert_eq!(script[34], 0x87, "trailing OpEqual");
    }

    #[test]
    fn p2sh_address_round_trips() {
        let kp = test_keypair(44);
        let redeem = redeem_singlesig(&kp.x_only_public_key().0.serialize()).unwrap();
        let addr = p2sh_address(&redeem, Prefix::Testnet).unwrap();
        assert!(
            addr.to_string().starts_with("kaspatest:"),
            "testnet P2SH address prefix"
        );
    }

    #[test]
    fn timelock_p2sh_spend_respects_locktime() {
        let kp = test_keypair(55);
        let xonly = kp.x_only_public_key().0.serialize();
        let lock_daa: u64 = 1_000_000;
        let redeem = redeem_timelock(lock_daa, &xonly).unwrap();
        let sign =
            |s: &SignableTransaction| build_p2sh_signature_script(s, 0, &kp, &redeem, &[]).unwrap();

        // tx.lock_time == lock_daa, input not final -> CLTV satisfied.
        assert!(
            run_spend_generic(&redeem, lock_daa, 0, sign),
            "spend at lock_time==lock_daa must pass"
        );
        // tx.lock_time above lock_daa also passes (lock elapsed further).
        assert!(
            run_spend_generic(&redeem, lock_daa + 50, 0, sign),
            "spend after the lock must pass"
        );
        // tx.lock_time below lock_daa -> CLTV fails (still locked).
        assert!(
            !run_spend_generic(&redeem, lock_daa - 1, 0, sign),
            "spend before the lock must be rejected"
        );
        // A finalized input (max sequence) disables locktime enforcement -> rejected.
        assert!(
            !run_spend_generic(&redeem, lock_daa, u64::MAX, sign),
            "finalized input must be rejected by CLTV"
        );
    }

    #[test]
    fn multisig_2_of_3_requires_two_distinct_sigs() {
        let kp1 = test_keypair(61);
        let kp2 = test_keypair(62);
        let kp3 = test_keypair(63);
        let pks = vec![
            kp1.x_only_public_key().0.serialize(),
            kp2.x_only_public_key().0.serialize(),
            kp3.x_only_public_key().0.serialize(),
        ];
        let redeem = redeem_multisig(&pks, 2).unwrap();

        // 2 of 3 (in pubkey order) -> passes.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| build_p2sh_multisig_signature_script(
                s,
                0,
                &[kp1, kp2],
                &redeem
            )
            .unwrap()),
            "2-of-3 with two valid sigs must pass"
        );
        // Only 1 signature -> fails.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_p2sh_multisig_signature_script(
                s,
                0,
                &[kp1],
                &redeem
            )
            .unwrap()),
            "2-of-3 with a single sig must be rejected"
        );
        // 2 sigs but one from a non-member key -> fails.
        let outsider = test_keypair(99);
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_p2sh_multisig_signature_script(
                s,
                0,
                &[kp1, outsider],
                &redeem
            )
            .unwrap()),
            "a signature from a non-member key must be rejected"
        );
    }

    #[test]
    fn htlc_claim_and_refund_branches() {
        let receiver = test_keypair(71);
        let sender = test_keypair(72);
        let rpk = receiver.x_only_public_key().0.serialize();
        let spk = sender.x_only_public_key().0.serialize();
        let preimage = b"atomic-swap-secret".to_vec();
        let hash = blake2b256(&preimage);
        let lock_daa: u64 = 2_000_000;
        let redeem = redeem_htlc(&hash, &rpk, lock_daa, &spk).unwrap();

        // CLAIM: receiver reveals the correct preimage and signs (lock_time irrelevant).
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| build_htlc_signature_script(
                s,
                0,
                &receiver,
                &redeem,
                true,
                Some(&preimage)
            )
            .unwrap()),
            "receiver claim with correct preimage must pass"
        );
        // CLAIM with a wrong preimage fails (OpEqualVerify).
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_htlc_signature_script(
                s,
                0,
                &receiver,
                &redeem,
                true,
                Some(b"wrong")
            )
            .unwrap()),
            "claim with wrong preimage must fail"
        );
        // CLAIM with the correct preimage but the SENDER key fails (OpCheckSig in IF branch).
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_htlc_signature_script(
                s,
                0,
                &sender,
                &redeem,
                true,
                Some(&preimage)
            )
            .unwrap()),
            "claim branch requires the receiver key"
        );
        // REFUND: sender signs after the timelock (lock_time >= lock_daa, non-final input).
        assert!(
            run_spend_generic(&redeem, lock_daa, 0, |s| build_htlc_signature_script(
                s, 0, &sender, &redeem, false, None
            )
            .unwrap()),
            "sender refund after the timelock must pass"
        );
        // REFUND before the timelock fails (CLTV).
        assert!(
            !run_spend_generic(&redeem, lock_daa - 1, 0, |s| build_htlc_signature_script(
                s, 0, &sender, &redeem, false, None
            )
            .unwrap()),
            "refund before the timelock must fail"
        );
        // REFUND branch with the RECEIVER key fails (OpCheckSig in ELSE branch).
        assert!(
            !run_spend_generic(&redeem, lock_daa, 0, |s| build_htlc_signature_script(
                s, 0, &receiver, &redeem, false, None
            )
            .unwrap()),
            "refund branch requires the sender key"
        );
    }

    /// GAP-1 (P0): an HTLC spend must declare the input `sig_op_count` that EQUALS the value
    /// Kaspa STATICALLY computes over the redeem script, or the node rejects the tx as
    /// WrongSigOpCount and the funds lock forever. The HTLC redeem is
    /// `IF OpBlake2b <hash> OpEqualVerify <receiver> OpCheckSig
    ///  ELSE <lock_daa> OpCheckLockTimeVerify <sender> OpCheckSig ENDIF`, which has exactly TWO
    /// CheckSig ops (Kaspa sums sig-ops across ALL IF/ELSE arms, not just the executed branch),
    /// and no CheckMultiSig. So the correct declared count is 2. This test re-derives the count
    /// the same way Kaspa's get_sig_op_count does - one per OpCheckSig (0xac) / OpCheckSigVerify
    /// (0xad), and the multisig pubkey count per OpCheckMultiSig[Verify] (0xae/0xaf), which is
    /// zero here - and asserts it matches BOTH SpendKind::Htlc.sig_op_count() AND the value the
    /// spend handler declares via SpendKind::parse("htlc:<daa>"). A regression to 1 (the original
    /// defect) makes this fail, so the WrongSigOpCount lock-up cannot silently return.
    #[test]
    fn htlc_sig_op_count_matches_static_script_count() {
        // Re-derive sig ops over a redeem script using Kaspa's static rule. For HTLC there is no
        // CheckMultiSig, so this reduces to counting CheckSig / CheckSigVerify opcodes. We still
        // handle the multisig opcodes for completeness (small-int operand preceding the op, else
        // the default of 20), matching get_sig_op_count.
        fn static_sig_ops(redeem: &[u8]) -> u64 {
            // Tokenize the script like Kaspa's get_sig_op_count: walk OPCODES only, and when an
            // opcode is a data push, SKIP its payload so payload bytes (a pubkey/hash byte can be
            // 0xac) are never miscounted as a CheckSig opcode. Canonical Kaspa pushes:
            //   0x01..=0x4b  push that many bytes
            //   0x4c (OpPushData1)  next 1 byte = len, then len bytes
            //   0x4d (OpPushData2)  next 2 bytes LE = len, then len bytes
            //   0x4e (OpPushData4)  next 4 bytes LE = len, then len bytes
            let mut count = 0u64;
            let mut prev_op: Option<u8> = None; // last real OPCODE seen (for the multisig operand)
            let mut i = 0usize;
            while i < redeem.len() {
                let op = redeem[i];
                let payload = match op {
                    0x01..=0x4b => op as usize,
                    0x4c => {
                        let n = *redeem.get(i + 1).unwrap_or(&0) as usize;
                        i += 1;
                        n
                    }
                    0x4d => {
                        let n = redeem.get(i + 1).copied().unwrap_or(0) as usize
                            | ((redeem.get(i + 2).copied().unwrap_or(0) as usize) << 8);
                        i += 2;
                        n
                    }
                    0x4e => {
                        let n = redeem.get(i + 1).copied().unwrap_or(0) as usize
                            | ((redeem.get(i + 2).copied().unwrap_or(0) as usize) << 8)
                            | ((redeem.get(i + 3).copied().unwrap_or(0) as usize) << 16)
                            | ((redeem.get(i + 4).copied().unwrap_or(0) as usize) << 24);
                        i += 4;
                        n
                    }
                    _ => 0,
                };
                if payload > 0 {
                    // It was a data push: skip the opcode + payload, do not count it as a sig op
                    // and do not let its payload update prev_op.
                    i += 1 + payload;
                    continue;
                }
                match op {
                    0xac | 0xad => count += 1, // OpCheckSig / OpCheckSigVerify
                    0xae | 0xaf => {
                        // OpCheckMultiSig[Verify]: Kaspa counts the small-int operand pushed
                        // immediately before it (OpData1..16 => 0x51..0x60 == 1..16), else 20.
                        count += match prev_op {
                            Some(b) if (0x51..=0x60).contains(&b) => (b - 0x50) as u64,
                            _ => 20,
                        };
                    }
                    _ => {}
                }
                prev_op = Some(op);
                i += 1;
            }
            count
        }

        let receiver = test_keypair(81);
        let sender = test_keypair(82);
        let rpk = receiver.x_only_public_key().0.serialize();
        let spk = sender.x_only_public_key().0.serialize();
        let hash = blake2b256(b"gap1-sig-op-secret");
        let lock_daa: u64 = 1_234_567;
        let redeem = redeem_htlc(&hash, &rpk, lock_daa, &spk).unwrap();

        // The HTLC redeem statically counts exactly 2 sig ops (one CheckSig per IF/ELSE arm).
        assert_eq!(
            static_sig_ops(&redeem),
            2,
            "the HTLC redeem script must contain exactly two static CheckSig ops"
        );
        // SpendKind::Htlc declares the same 2 (NOT 1 - declaring 1 was the WrongSigOpCount defect).
        assert_eq!(
            SpendKind::Htlc { lock_daa }.sig_op_count(),
            2,
            "SpendKind::Htlc.sig_op_count() must declare 2 to match the script (regression guard)"
        );
        // The spend handler computes the declared count via SpendKind::parse(redeem_kind); the
        // stored kind for an HTLC is `htlc:<lock_daa>`. That path must also yield 2 (this is the
        // exact value committed into the spend input at covenant_builder.rs ~3805).
        let parsed = SpendKind::parse(&format!("htlc:{lock_daa}"))
            .expect("htlc:<daa> must parse to SpendKind::Htlc");
        assert_eq!(
            parsed.sig_op_count(),
            static_sig_ops(&redeem) as u8,
            "the spend handler's declared sig_op_count must equal the static script count (== 2)"
        );

        // Sanity contrast: a single-sig redeem statically counts 1, and SpendKind::SingleSig
        // declares 1 - so the HTLC value of 2 is not a blanket constant, it tracks the script.
        let single = redeem_singlesig(&rpk).unwrap();
        assert_eq!(static_sig_ops(&single), 1);
        assert_eq!(SpendKind::SingleSig.sig_op_count(), 1);
    }

    #[test]
    fn deadman_owner_anytime_heir_after_timelock() {
        let owner = test_keypair(91);
        let heir = test_keypair(92);
        let ox = owner.x_only_public_key().0.serialize();
        let hx = heir.x_only_public_key().0.serialize();
        let lock_daa: u64 = 3_000_000;
        let redeem = redeem_deadman(&ox, &hx, lock_daa).unwrap();

        // OWNER spends via the IF branch at any time (no timelock on that branch).
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| build_deadman_signature_script(
                s, 0, &owner, &redeem, true
            )
            .unwrap()),
            "owner must be able to spend anytime via the IF branch"
        );
        // The HEIR key on the IF branch fails.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_deadman_signature_script(
                s, 0, &heir, &redeem, true
            )
            .unwrap()),
            "the IF branch requires the owner key"
        );
        // HEIR spends via the ELSE branch after the timelock (lock_time >= lock_daa, non-final input).
        assert!(
            run_spend_generic(&redeem, lock_daa, 0, |s| build_deadman_signature_script(
                s, 0, &heir, &redeem, false
            )
            .unwrap()),
            "heir must be able to claim after the timelock"
        );
        // HEIR before the timelock fails (CLTV).
        assert!(
            !run_spend_generic(&redeem, lock_daa - 1, 0, |s| {
                build_deadman_signature_script(s, 0, &heir, &redeem, false).unwrap()
            }),
            "heir claim before the timelock must fail"
        );
        // The OWNER key on the ELSE branch fails (OpCheckSig wants the heir key).
        assert!(
            !run_spend_generic(&redeem, lock_daa, 0, |s| build_deadman_signature_script(
                s, 0, &owner, &redeem, false
            )
            .unwrap()),
            "the ELSE branch requires the heir key"
        );
    }

    #[test]
    fn deadman_kind_wiring() {
        let a = [11u8; 32];
        let b = [22u8; 32];
        // redeem_script routes to the proven builder; kind_str / catalog_id are stable.
        assert_eq!(
            RedeemKind::Deadman {
                owner: a,
                heir: b,
                lock_daa: 8000
            }
            .redeem_script()
            .unwrap(),
            redeem_deadman(&a, &b, 8000).unwrap()
        );
        assert_eq!(
            RedeemKind::Deadman {
                owner: a,
                heir: b,
                lock_daa: 8000
            }
            .kind_str(),
            "deadman:8000"
        );
        assert_eq!(
            RedeemKind::Deadman {
                owner: a,
                heir: b,
                lock_daa: 8000
            }
            .catalog_id(),
            "p2sh_deadman"
        );
        // SpendKind parses the persisted string and reports 2 sig ops (IF + ELSE CheckSig).
        assert_eq!(
            SpendKind::parse("deadman:8000"),
            Some(SpendKind::Deadman { lock_daa: 8000 })
        );
        assert_eq!(SpendKind::parse("deadman:8000").unwrap().sig_op_count(), 2);
        assert_eq!(
            SpendKind::parse(
                &RedeemKind::Deadman {
                    owner: a,
                    heir: b,
                    lock_daa: 8000
                }
                .kind_str()
            ),
            Some(SpendKind::Deadman { lock_daa: 8000 })
        );
    }

    #[test]
    fn relative_timelock_csv_opcode_compares_sequence() {
        let kp = test_keypair(95);
        let xonly = kp.x_only_public_key().0.serialize();
        let min_seq: u64 = 100;
        let redeem = redeem_relative_timelock(min_seq, &xonly).unwrap();
        // The CSV opcode passes iff the spend input's sequence >= the script's min_sequence.
        assert!(
            run_spend_generic(&redeem, 0, min_seq, |s| build_p2sh_signature_script(
                s,
                0,
                &kp,
                &redeem,
                &[]
            )
            .unwrap()),
            "CSV passes when input.sequence == required"
        );
        assert!(
            run_spend_generic(&redeem, 0, min_seq + 50, |s| build_p2sh_signature_script(
                s,
                0,
                &kp,
                &redeem,
                &[]
            )
            .unwrap()),
            "CSV passes when input.sequence > required"
        );
        assert!(
            !run_spend_generic(&redeem, 0, min_seq - 1, |s| build_p2sh_signature_script(
                s,
                0,
                &kp,
                &redeem,
                &[]
            )
            .unwrap()),
            "CSV fails when input.sequence < required"
        );
        let wrong = test_keypair(96);
        assert!(
            !run_spend_generic(&redeem, 0, min_seq, |s| build_p2sh_signature_script(
                s,
                0,
                &wrong,
                &redeem,
                &[]
            )
            .unwrap()),
            "wrong key must fail regardless of sequence"
        );
    }

    #[test]
    fn binary_oracle_select_routes_by_revealed_secret() {
        use BinarySelectBranch::*;
        let winner_a = test_keypair(81);
        let winner_b = test_keypair(82);
        let refund = test_keypair(83);
        let wa = winner_a.x_only_public_key().0.serialize();
        let wb = winner_b.x_only_public_key().0.serialize();
        let rf = refund.x_only_public_key().0.serialize();
        let s_a = b"outcome-A-secret-v1".to_vec();
        let s_b = b"outcome-B-secret-v1".to_vec();
        let h_a = blake2b256(&s_a);
        let h_b = blake2b256(&s_b);
        let min_seq: u64 = 144;
        let redeem = redeem_binary_oracle_select(&h_a, &wa, &h_b, &wb, min_seq, &rf).unwrap();

        // A wins: reveal s_A, winner_a signs -> branch A passes.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                build_binary_oracle_select_signature_script(
                    s,
                    0,
                    &winner_a,
                    &redeem,
                    RevealA,
                    Some(&s_a[..]),
                )
                .unwrap()
            }),
            "reveal s_A + winner_a sig must pass branch A"
        );
        // s_A is public, but the LOSER's key cannot take branch A (each branch also needs the named key's sig).
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                build_binary_oracle_select_signature_script(
                    s,
                    0,
                    &winner_b,
                    &redeem,
                    RevealA,
                    Some(&s_a[..]),
                )
                .unwrap()
            }),
            "a public s_A must NOT let the wrong key sweep branch A"
        );
        // Wrong preimage on branch A fails (OpEqualVerify).
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                build_binary_oracle_select_signature_script(
                    s,
                    0,
                    &winner_a,
                    &redeem,
                    RevealA,
                    Some(&b"nope"[..]),
                )
                .unwrap()
            }),
            "wrong preimage must fail branch A"
        );
        // B wins: reveal s_B, winner_b signs -> the nested ELSE/IF branch passes.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                build_binary_oracle_select_signature_script(
                    s,
                    0,
                    &winner_b,
                    &redeem,
                    RevealB,
                    Some(&s_b[..]),
                )
                .unwrap()
            }),
            "reveal s_B + winner_b sig must pass branch B"
        );
        // Refund: no secret, refund key signs, input aged >= min_seq -> passes (BIP68/CSV).
        assert!(
            run_spend_generic(&redeem, 0, min_seq, |s| {
                build_binary_oracle_select_signature_script(s, 0, &refund, &redeem, Refund, None)
                    .unwrap()
            }),
            "refund after the relative timelock must pass"
        );
        // Refund before the relative timelock fails (input.sequence < min_seq).
        assert!(
            !run_spend_generic(&redeem, 0, min_seq - 1, |s| {
                build_binary_oracle_select_signature_script(s, 0, &refund, &redeem, Refund, None)
                    .unwrap()
            }),
            "refund before the relative timelock must be rejected"
        );
        // Refund branch with a non-refund key fails (final OpCheckSig).
        assert!(
            !run_spend_generic(&redeem, 0, min_seq, |s| {
                build_binary_oracle_select_signature_script(s, 0, &winner_a, &redeem, Refund, None)
                    .unwrap()
            }),
            "refund branch requires the refund key"
        );
    }

    /// The WINNER-ONLY NON-CUSTODIAL binary_oracle_select spend, proven against the REAL
    /// kaspa-txscript interpreter. The bettor signs their own leg in their browser (here: an
    /// external secp256k1 sig over the prepared sighash) and only the 64-byte signature is fed
    /// in - NO Covex/oracle key is in this path (oracle_sig is always None). Proves:
    ///  (a) the non-custodial satisfier has the SAME script layout as the custodial build_*
    ///      satisfier (identical aside from the randomized-nonce signature value), so the
    ///      on-chain behavior is unchanged and only the signature's provenance differs;
    ///  (b) RevealA / RevealB / Refund each pass with the branch's named key + correct selectors;
    ///  (c) the Refund branch needs the input aged >= min_sequence (CSV/BIP68) and fails below it;
    ///  (d) FAIL CLOSED: a signer whose x-only pubkey does not match the branch's named key is
    ///      rejected at assembly (a loser cannot reorder branches), AND the engine rejects a
    ///      loser's sig supplied under the named key (anti-redirect via the on-chain OpCheckSig).
    #[test]
    fn noncustodial_binary_oracle_select_winner_only_claim() {
        use BinarySelectBranch::*;
        let winner_a = test_keypair(81);
        let winner_b = test_keypair(82);
        let refund = test_keypair(83);
        let wa = winner_a.x_only_public_key().0.serialize();
        let wb = winner_b.x_only_public_key().0.serialize();
        let rf = refund.x_only_public_key().0.serialize();
        let s_a = b"outcome-A-secret-v1".to_vec();
        let s_b = b"outcome-B-secret-v1".to_vec();
        let h_a = blake2b256(&s_a);
        let h_b = blake2b256(&s_b);
        let min_seq: u64 = 144;
        let redeem = redeem_binary_oracle_select(&h_a, &wa, &h_b, &wb, min_seq, &rf).unwrap();
        // checksig_only parse keeps the three pubkeys each directly followed by OpCheckSig
        // (the h_a/h_b pushes are followed by OpEqualVerify and are excluded).
        let members = parse_redeem_pubkeys(&redeem, true);
        assert_eq!(
            members,
            vec![wa, wb, rf],
            "parse must yield [winner_a, winner_b, refund]"
        );

        // (a) STRUCTURAL parity with the custodial builder: aside from the (randomized-nonce)
        // signature value, the non-custodial satisfier and build_binary_oracle_select_signature_
        // script emit the SAME bytes. Each sig is pushed as OpData65 (0x41) + 65 payload bytes; the
        // preimage push, branch selectors, and trailing redeem-script push are identical in both.
        // BIP340 aux randomness makes the raw sig bytes differ between two signings, so we zero the
        // 65 payload bytes of every OpData65 push in BOTH scripts and require the rest to be equal.
        let strip_sig = |script: &[u8]| -> Vec<u8> {
            // Zero out every 0x41 (OpData65) push's 65 payload bytes so only the selectors,
            // preimage push, and redeem-script push remain for comparison.
            let mut out = script.to_vec();
            let mut i = 0usize;
            while i < out.len() {
                if out[i] == 0x41 && i + 1 + 65 <= out.len() {
                    for b in out.iter_mut().skip(i + 1).take(65) {
                        *b = 0;
                    }
                    i += 1 + 65;
                } else {
                    i += 1;
                }
            }
            out
        };
        let parity = |branch: BinarySelectBranch,
                      kp: &Keypair,
                      winner_is_a: bool,
                      preimage: Option<&[u8]>| {
            let seq = if matches!(branch, Refund) { min_seq } else { 0 };
            let equal = std::cell::Cell::new(false);
            // Build both over the SAME signable; their layouts (sig push zeroed) must match.
            run_spend_generic(&redeem, 0, seq, |s| {
                let custodial = build_binary_oracle_select_signature_script(
                    s, 0, kp, &redeem, branch, preimage,
                )
                .unwrap();
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(
                    hex::encode(kp.x_only_public_key().0.serialize()),
                    ext_solo(s, kp),
                );
                let noncustodial = assemble_noncustodial_satisfier(
                    "binary_oracle_select",
                    matches!(branch, Refund),
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    preimage,
                    None,
                    winner_is_a,
                )
                .unwrap();
                equal.set(strip_sig(&custodial) == strip_sig(&noncustodial));
                custodial // run the custodial script through the engine to keep this a valid spend
            });
            assert!(equal.get(), "non-custodial satisfier layout must match the custodial one byte-for-byte (sig aside)");
        };
        parity(RevealA, &winner_a, true, Some(&s_a[..]));
        parity(RevealB, &winner_b, false, Some(&s_b[..]));
        parity(Refund, &refund, true, None);

        // (b) RevealA: external winner_a sig (keyed by its xonly) + s_a + winner_is_a=true passes.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(wa), ext_solo(s, &winner_a));
                assemble_noncustodial_satisfier(
                    "binary_oracle_select",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    Some(&s_a[..]),
                    None,
                    true,
                )
                .unwrap()
            }),
            "(b) winner_a's browser sig + revealed s_A must claim outcome A"
        );
        // RevealB: external winner_b sig + s_b + winner_is_a=false passes.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(wb), ext_solo(s, &winner_b));
                assemble_noncustodial_satisfier(
                    "binary_oracle_select",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    Some(&s_b[..]),
                    None,
                    false,
                )
                .unwrap()
            }),
            "(b) winner_b's browser sig + revealed s_B must claim outcome B"
        );
        // RevealA via the SOLO signature path (single-signer wallet flow, no sigs map) also passes.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let solo = ext_solo(s, &winner_a);
                assemble_noncustodial_satisfier(
                    "binary_oracle_select",
                    false,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&solo),
                    Some(&s_a[..]),
                    None,
                    true,
                )
                .unwrap()
            }),
            "(b) the solo-signature wallet flow must also claim outcome A"
        );

        // (c) Refund: refund key (solo) + input aged >= min_seq passes via the CSV ELSE branch.
        assert!(
            run_spend_generic(&redeem, 0, min_seq, |s| {
                let solo = ext_solo(s, &refund);
                assemble_noncustodial_satisfier(
                    "binary_oracle_select",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&solo),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "(c) the refund key must reclaim once the UTXO has aged min_sequence (BIP68)"
        );
        // Refund BELOW min_seq fails - no early pull (the custodial path proves the same).
        assert!(
            !run_spend_generic(&redeem, 0, min_seq - 1, |s| {
                let solo = ext_solo(s, &refund);
                assemble_noncustodial_satisfier(
                    "binary_oracle_select",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&solo),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "(c) the refund must be rejected before the relative timelock matures"
        );

        // (d) FAIL CLOSED at assembly: a sigs map that does NOT contain the branch's named key is
        // rejected (no silent fallthrough), so a loser cannot assemble a script reordering branches.
        let wrong = {
            let mut sigs = std::collections::HashMap::new();
            // winner_b's sig offered for outcome A (named key = winner_a, which is absent).
            sigs.insert(hex::encode(wb), [0u8; 64]);
            assemble_noncustodial_satisfier(
                "binary_oracle_select",
                false,
                &redeem,
                &members,
                &sigs,
                None,
                Some(&s_a[..]),
                None,
                true,
            )
        };
        assert!(
            wrong.is_err(),
            "(d) a sigs map missing the branch's named key must be rejected at assembly"
        );
        // Anti-redirect via the on-chain OpCheckSig: even if the LOSER's signature is supplied
        // UNDER the winner's named key (so it assembles), the engine rejects it - a public secret
        // cannot let the wrong party sweep the winner's branch.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(wa), ext_solo(s, &winner_b)); // winner_b signing, keyed as winner_a
                assemble_noncustodial_satisfier(
                    "binary_oracle_select",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    Some(&s_a[..]),
                    None,
                    true,
                )
                .unwrap()
            }),
            "(d) the loser's sig cannot take the winner's branch even when keyed as the winner"
        );
        // The refund key cannot take a reveal branch (named key mismatch + on-chain OpCheckSig).
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(wa), ext_solo(s, &refund)); // refund signing, keyed as winner_a
                assemble_noncustodial_satisfier(
                    "binary_oracle_select",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    Some(&s_a[..]),
                    None,
                    true,
                )
                .unwrap()
            }),
            "(d) the refund key cannot claim a reveal branch"
        );
    }

    #[test]
    fn conditional_pool_kind_wiring() {
        let a = [11u8; 32];
        let b = [22u8; 32];
        let c = [33u8; 32];
        let h = [44u8; 32];
        let pool = RedeemKind::ConditionalPool {
            owner: a,
            side: 0,
            h_a: h,
            h_b: b,
            fee_pk: c,
            fee_sompi: 600_000,
            min_sequence: 144,
        };
        assert_eq!(
            pool.redeem_script().unwrap(),
            redeem_conditional_pool(&a, 0, &h, &b, &c, 600_000, 144).unwrap()
        );
        assert_eq!(pool.kind_str(), "conditional_pool:0:144");
        assert_eq!(
            SpendKind::parse(&pool.kind_str()),
            Some(SpendKind::ConditionalPool { min_sequence: 144 })
        );
        assert_eq!(
            SpendKind::ConditionalPool { min_sequence: 144 }.sig_op_count(),
            4
        );
    }

    #[test]
    fn binary_oracle_select_kind_wiring() {
        let a = [11u8; 32];
        let b = [22u8; 32];
        let c = [33u8; 32];
        let d = [44u8; 32];
        let k = RedeemKind::BinaryOracleSelect {
            h_a: a,
            winner_a: b,
            h_b: c,
            winner_b: d,
            min_sequence: 144,
            refund: a,
        };
        assert_eq!(
            k.redeem_script().unwrap(),
            redeem_binary_oracle_select(&a, &b, &c, &d, 144, &a).unwrap()
        );
        assert_eq!(k.kind_str(), "binary_oracle_select:144");
        assert_eq!(k.catalog_id(), "p2sh_binary_oracle_select");
        assert_eq!(
            SpendKind::parse("binary_oracle_select:144"),
            Some(SpendKind::BinaryOracleSelect { min_sequence: 144 })
        );
        assert_eq!(
            SpendKind::parse("binary_oracle_select:144")
                .unwrap()
                .sig_op_count(),
            3
        );
    }

    #[test]
    fn timedecay_multisig_now_and_after_timeout() {
        let k1 = test_keypair(101);
        let k2 = test_keypair(102);
        let k3 = test_keypair(103);
        let pks = [
            k1.x_only_public_key().0.serialize(),
            k2.x_only_public_key().0.serialize(),
            k3.x_only_public_key().0.serialize(),
        ];
        let lock_daa: u64 = 4_000_000;
        // 2-of-3 now, 1-of-3 after the timeout.
        let redeem = redeem_timedecay_multisig(&pks, 2, 1, lock_daa).unwrap();

        // NOW: any 2 of the 3 satisfy the IF branch (lock_time irrelevant).
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| build_timedecay_signature_script(
                s,
                0,
                &[k1, k2],
                &redeem,
                false
            )
            .unwrap()),
            "2-of-3 on the IF branch must pass"
        );
        // NOW with only 1 signature fails (needs 2).
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_timedecay_signature_script(
                s,
                0,
                &[k1],
                &redeem,
                false
            )
            .unwrap()),
            "1 signature on the 2-of-3 IF branch must fail"
        );
        // AFTER the timeout: just 1 of the 3 satisfies the ELSE branch (lock_time >= lock_daa).
        assert!(
            run_spend_generic(&redeem, lock_daa, 0, |s| build_timedecay_signature_script(
                s,
                0,
                &[k3],
                &redeem,
                true
            )
            .unwrap()),
            "1-of-3 after the timeout must pass"
        );
        // The ELSE branch BEFORE the timeout fails (CLTV).
        assert!(
            !run_spend_generic(&redeem, lock_daa - 1, 0, |s| {
                build_timedecay_signature_script(s, 0, &[k3], &redeem, true).unwrap()
            }),
            "the ELSE branch before the timeout must fail"
        );
    }

    #[test]
    fn timedecay_ladder_three_rungs() {
        let k1 = test_keypair(111);
        let k2 = test_keypair(112);
        let k3 = test_keypair(113);
        let pks = [
            k1.x_only_public_key().0.serialize(),
            k2.x_only_public_key().0.serialize(),
            k3.x_only_public_key().0.serialize(),
        ];
        let h1: u64 = 3_000_000;
        let h2: u64 = 6_000_000;
        // 3-of-3 anytime, 2-of-3 at h1, 1-of-3 at h2.
        let redeem = redeem_timedecay_ladder(&pks, 3, 2, h1, 1, h2).unwrap();

        // Rung 0: all three sign, no lock needed.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[k1, k2, k3],
                &redeem,
                0
            )
            .unwrap()),
            "3-of-3 on rung 0 must pass"
        );
        // Rung 0 with only two signatures fails.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[k1, k2],
                &redeem,
                0
            )
            .unwrap()),
            "2 signatures on the 3-of-3 rung must fail"
        );
        // Rung 1: two keys once lock_time reaches h1.
        assert!(
            run_spend_generic(&redeem, h1, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[k2, k3],
                &redeem,
                1
            )
            .unwrap()),
            "2-of-3 at h1 must pass"
        );
        // Rung 1 before h1 fails on CLTV.
        assert!(
            !run_spend_generic(&redeem, h1 - 1, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[k2, k3],
                &redeem,
                1
            )
            .unwrap()),
            "rung 1 before h1 must fail"
        );
        // Rung 1 with a single signature fails (still 2-of-3).
        assert!(
            !run_spend_generic(&redeem, h1, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[k3],
                &redeem,
                1
            )
            .unwrap()),
            "1 signature on the 2-of-3 rung must fail"
        );
        // Rung 2: one key once lock_time reaches h2 - the escape hatch.
        assert!(
            run_spend_generic(&redeem, h2, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[k3],
                &redeem,
                2
            )
            .unwrap()),
            "1-of-3 at h2 must pass"
        );
        // Rung 2 before h2 fails on CLTV (even between h1 and h2).
        assert!(
            !run_spend_generic(&redeem, h2 - 1, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[k3],
                &redeem,
                2
            )
            .unwrap()),
            "rung 2 before h2 must fail"
        );
        // A stranger's signature fails on every rung.
        let stranger = test_keypair(199);
        assert!(
            !run_spend_generic(&redeem, h2, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[stranger],
                &redeem,
                2
            )
            .unwrap()),
            "a stranger on the deepest rung must fail"
        );
    }

    #[test]
    fn inheritance_ladder_owner_heirs_executor() {
        let owner = test_keypair(121);
        let h1 = test_keypair(122);
        let h2 = test_keypair(123);
        let h3 = test_keypair(124);
        let exec = test_keypair(125);
        let heirs = [
            h1.x_only_public_key().0.serialize(),
            h2.x_only_public_key().0.serialize(),
            h3.x_only_public_key().0.serialize(),
        ];
        let t1: u64 = 2_000_000;
        let t2: u64 = 5_000_000;
        let redeem = redeem_inheritance_ladder(
            &owner.x_only_public_key().0.serialize(),
            &heirs,
            2,
            t1,
            &exec.x_only_public_key().0.serialize(),
            t2,
        )
        .unwrap();

        // Owner spends anytime.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[owner],
                &redeem,
                0
            )
            .unwrap()),
            "the owner must spend anytime"
        );
        // A stranger on the owner rung fails.
        let stranger = test_keypair(198);
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[stranger],
                &redeem,
                0
            )
            .unwrap()),
            "a stranger on the owner rung must fail"
        );
        // Two heirs at t1 pass.
        assert!(
            run_spend_generic(&redeem, t1, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[h1, h3],
                &redeem,
                1
            )
            .unwrap()),
            "2-of-3 heirs at t1 must pass"
        );
        // Two heirs BEFORE t1 fail on CLTV.
        assert!(
            !run_spend_generic(&redeem, t1 - 1, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[h1, h3],
                &redeem,
                1
            )
            .unwrap()),
            "heirs before t1 must fail"
        );
        // One heir at t1 fails the 2-of-3.
        assert!(
            !run_spend_generic(&redeem, t1, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[h1],
                &redeem,
                1
            )
            .unwrap()),
            "a single heir must fail the 2-of-3 rung"
        );
        // The executor at t2 passes; before t2 fails.
        assert!(
            run_spend_generic(&redeem, t2, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[exec],
                &redeem,
                2
            )
            .unwrap()),
            "the executor at t2 must pass"
        );
        assert!(
            !run_spend_generic(&redeem, t2 - 1, 0, |s| build_ladder_signature_script(
                s,
                0,
                &[exec],
                &redeem,
                2
            )
            .unwrap()),
            "the executor before t2 must fail"
        );
    }

    #[test]
    fn cosigner_escape_cooperative_and_solo() {
        let user = test_keypair(131);
        let co = test_keypair(132);
        let min_seq: u64 = 700;
        let redeem = redeem_cosigner_escape(
            &user.x_only_public_key().0.serialize(),
            &co.x_only_public_key().0.serialize(),
            min_seq,
        )
        .unwrap();

        // Cooperative 2-of-2 on a fresh UTXO passes.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                build_cosigner_escape_signature_script(s, 0, &user, Some(&co), &redeem, true)
                    .unwrap()
            }),
            "user + cosigner must pass anytime"
        );
        // Cooperative with a wrong cosigner fails.
        let stranger = test_keypair(197);
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                build_cosigner_escape_signature_script(s, 0, &user, Some(&stranger), &redeem, true)
                    .unwrap()
            }),
            "a wrong cosigner must fail the 2-of-2"
        );
        // Solo escape once the input encodes the aged sequence passes.
        assert!(
            run_spend_generic(&redeem, 0, min_seq, |s| {
                build_cosigner_escape_signature_script(s, 0, &user, None, &redeem, false).unwrap()
            }),
            "the user alone must pass once aged"
        );
        // Solo escape on a fresh input fails on the aging gate.
        assert!(
            !run_spend_generic(&redeem, 0, min_seq - 1, |s| {
                build_cosigner_escape_signature_script(s, 0, &user, None, &redeem, false).unwrap()
            }),
            "the solo escape before aging must fail"
        );
        // The cosigner cannot use the solo branch (it is the USER's escape hatch).
        assert!(
            !run_spend_generic(&redeem, 0, min_seq, |s| {
                build_cosigner_escape_signature_script(s, 0, &co, None, &redeem, false).unwrap()
            }),
            "the cosigner alone must fail the solo branch"
        );
    }

    #[test]
    fn vesting_tranche_clawback_and_unlock() {
        let clawback = test_keypair(141);
        let beneficiary = test_keypair(142);
        let unlock: u64 = 3_500_000;
        let redeem = redeem_vesting_tranche(
            &clawback.x_only_public_key().0.serialize(),
            &beneficiary.x_only_public_key().0.serialize(),
            unlock,
        )
        .unwrap();

        // Clawback spends before the unlock.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| build_deadman_signature_script(
                s, 0, &clawback, &redeem, true
            )
            .unwrap()),
            "the clawback key must spend before unlock"
        );
        // The beneficiary after the unlock height passes.
        assert!(
            run_spend_generic(&redeem, unlock, 0, |s| build_deadman_signature_script(
                s,
                0,
                &beneficiary,
                &redeem,
                false
            )
            .unwrap()),
            "the beneficiary at unlock must pass"
        );
        // The beneficiary BEFORE the unlock fails on CLTV.
        assert!(
            !run_spend_generic(&redeem, unlock - 1, 0, |s| build_deadman_signature_script(
                s,
                0,
                &beneficiary,
                &redeem,
                false
            )
            .unwrap()),
            "the beneficiary before unlock must fail"
        );
        // A stranger fails both branches.
        let stranger = test_keypair(196);
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_deadman_signature_script(
                s, 0, &stranger, &redeem, true
            )
            .unwrap()),
            "a stranger on the clawback branch must fail"
        );
    }

    #[test]
    fn cancelable_payment_revoke_and_claim() {
        let sender = test_keypair(151);
        let receiver = test_keypair(152);
        let claim_daa: u64 = 4_200_000;
        let redeem = redeem_cancelable_payment(
            &sender.x_only_public_key().0.serialize(),
            &receiver.x_only_public_key().0.serialize(),
            claim_daa,
        )
        .unwrap();

        // The sender revokes anytime.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| build_deadman_signature_script(
                s, 0, &sender, &redeem, true
            )
            .unwrap()),
            "the sender must be able to revoke"
        );
        // The receiver after claim_daa passes.
        assert!(
            run_spend_generic(&redeem, claim_daa, 0, |s| build_deadman_signature_script(
                s, 0, &receiver, &redeem, false
            )
            .unwrap()),
            "the receiver at claim_daa must pass"
        );
        // The receiver BEFORE claim_daa fails on CLTV.
        assert!(
            !run_spend_generic(&redeem, claim_daa - 1, 0, |s| {
                build_deadman_signature_script(s, 0, &receiver, &redeem, false).unwrap()
            }),
            "the receiver before claim_daa must fail"
        );
        // The receiver cannot take the sender's revoke branch.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_deadman_signature_script(
                s, 0, &receiver, &redeem, true
            )
            .unwrap()),
            "the receiver on the revoke branch must fail"
        );
    }

    // ---- FAMILY B ENGINE TESTS ----
    // Local satisfier plumbing for the hash-branch kinds: these compose witness bytes
    // inline (sig push + data pushes + selectors) and frame them as a p2sh spend, the
    // same shapes the mainnet tests and the recovery sweep use.

    fn fb_sig(signable: &SignableTransaction, kp: &secp256k1::Keypair) -> Vec<u8> {
        let mut reused = SigHashReusedValues::new();
        let sig_hash =
            calc_schnorr_signature_hash(&signable.as_verifiable(), 0, SIG_HASH_ALL, &mut reused);
        let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice()).unwrap();
        let sig: [u8; 64] = *kp.sign_schnorr(msg).as_ref();
        push65(&sig)
    }

    fn fb_push(data: &[u8]) -> Vec<u8> {
        let mut b = ScriptBuilder::new();
        b.add_data(data).unwrap();
        b.drain()
    }

    fn fb_framed(redeem: &[u8], satisfier: Vec<u8>) -> Vec<u8> {
        p2sh_sigscript(redeem.to_vec(), satisfier).unwrap()
    }

    #[test]
    fn oracle_selector_routes_k_branches() {
        let w1 = test_keypair(161);
        let w2 = test_keypair(162);
        let w3 = test_keypair(163);
        let rf = test_keypair(164);
        let s1: [u8; 32] = [1u8; 32];
        let s2: [u8; 32] = [2u8; 32];
        let s3: [u8; 32] = [3u8; 32];
        let hs = [blake2b256(&s1), blake2b256(&s2), blake2b256(&s3)];
        let ws = [
            w1.x_only_public_key().0.serialize(),
            w2.x_only_public_key().0.serialize(),
            w3.x_only_public_key().0.serialize(),
        ];
        let min_seq: u64 = 500;
        let redeem =
            redeem_nary_oracle_selector(&hs, &ws, min_seq, &rf.x_only_public_key().0.serialize())
                .unwrap();

        // Branch selectors: branch 1 = [OpTrue]; branch i>1 = OpTrue then i-1 OpFalses.
        let branch = |i: usize, secret: &[u8; 32], kp: &secp256k1::Keypair| {
            let secret = *secret;
            let kp = *kp;
            move |s: &SignableTransaction| {
                let mut w = fb_sig(s, &kp);
                w.extend(fb_push(&secret));
                w.push(OpTrue);
                for _ in 0..(i - 1) {
                    w.push(OpFalse);
                }
                fb_framed(
                    &redeem_nary_oracle_selector(
                        &hs,
                        &ws,
                        min_seq,
                        &rf.x_only_public_key().0.serialize(),
                    )
                    .unwrap(),
                    w,
                )
            }
        };

        // Every branch accepts with its own secret + its own winner key.
        assert!(
            run_spend_generic(&redeem, 0, 0, branch(1, &s1, &w1)),
            "branch 1 with secret 1 and winner 1 must pass"
        );
        assert!(
            run_spend_generic(&redeem, 0, 0, branch(2, &s2, &w2)),
            "branch 2 with secret 2 and winner 2 must pass"
        );
        assert!(
            run_spend_generic(&redeem, 0, 0, branch(3, &s3, &w3)),
            "branch 3 with secret 3 and winner 3 must pass"
        );
        // A revealed secret does NOT let a different key take the branch.
        assert!(
            !run_spend_generic(&redeem, 0, 0, branch(2, &s2, &w1)),
            "branch 2's secret with winner 1's key must fail"
        );
        // A secret on the wrong branch fails its hashlock.
        assert!(
            !run_spend_generic(&redeem, 0, 0, branch(1, &s2, &w1)),
            "secret 2 on branch 1 must fail"
        );
        // Refund tail: k falses, aged input accepts, fresh input fails.
        let refund_witness = |s: &SignableTransaction| {
            let mut w = fb_sig(s, &rf);
            w.push(OpFalse);
            w.push(OpFalse);
            w.push(OpFalse);
            fb_framed(&redeem, w)
        };
        assert!(
            run_spend_generic(&redeem, 0, min_seq, refund_witness),
            "aged refund through the tail must pass"
        );
        assert!(
            !run_spend_generic(&redeem, 0, min_seq - 1, refund_witness),
            "fresh refund must fail the aging gate"
        );
    }

    #[test]
    fn equivocation_slash_both_preimages_and_reclaim() {
        let poster = test_keypair(171);
        let s_a: [u8; 32] = [11u8; 32];
        let s_b: [u8; 32] = [22u8; 32];
        let h_a = blake2b256(&s_a);
        let h_b = blake2b256(&s_b);
        let min_seq: u64 = 600;
        let redeem = redeem_equivocation_slash(
            &h_a,
            &h_b,
            min_seq,
            &poster.x_only_public_key().0.serialize(),
        )
        .unwrap();

        // Both preimages presented: the slash branch pays with NO signature at all.
        assert!(
            run_spend_generic(&redeem, 0, 0, |_s| {
                let mut w = fb_push(&s_b);
                w.extend(fb_push(&s_a));
                w.push(OpTrue);
                fb_framed(&redeem, w)
            }),
            "both preimages must slash the bond"
        );
        // One preimage is NOT equivocation: wrong second preimage fails.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |_s| {
                let mut w = fb_push(&[9u8; 32]);
                w.extend(fb_push(&s_a));
                w.push(OpTrue);
                fb_framed(&redeem, w)
            }),
            "a single real preimage must not slash"
        );
        // Poster reclaims through the aged escape hatch; fresh reclaim fails.
        let reclaim = |s: &SignableTransaction| {
            let mut w = fb_sig(s, &poster);
            w.push(OpFalse);
            fb_framed(&redeem, w)
        };
        assert!(
            run_spend_generic(&redeem, 0, min_seq, reclaim),
            "aged poster reclaim must pass"
        );
        assert!(
            !run_spend_generic(&redeem, 0, min_seq - 1, reclaim),
            "fresh poster reclaim must fail"
        );
        // A stranger cannot use the reclaim branch.
        let stranger = test_keypair(179);
        assert!(
            !run_spend_generic(&redeem, 0, min_seq, |s| {
                let mut w = fb_sig(s, &stranger);
                w.push(OpFalse);
                fb_framed(&redeem, w)
            }),
            "a stranger on the reclaim branch must fail"
        );
    }

    #[test]
    fn routed_htlc_sha256_claim_and_csv_refund() {
        use sha2::{Digest, Sha256};
        let receiver = test_keypair(181);
        let sender = test_keypair(182);
        let secret: [u8; 32] = [33u8; 32];
        let h: [u8; 32] = Sha256::digest(secret).into();
        let min_seq: u64 = 700;
        let redeem = redeem_routed_htlc(
            &h,
            &receiver.x_only_public_key().0.serialize(),
            min_seq,
            &sender.x_only_public_key().0.serialize(),
        )
        .unwrap();

        // Receiver claims with the SHA256 preimage.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let mut w = fb_sig(s, &receiver);
                w.extend(fb_push(&secret));
                w.push(OpTrue);
                fb_framed(&redeem, w)
            }),
            "the receiver with the real preimage must pass"
        );
        // A forged preimage dies on the hashlock.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let mut w = fb_sig(s, &receiver);
                w.extend(fb_push(&[8u8; 32]));
                w.push(OpTrue);
                fb_framed(&redeem, w)
            }),
            "a forged preimage must fail"
        );
        // The real preimage with the WRONG key dies on the claim OpCheckSig.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let mut w = fb_sig(s, &sender);
                w.extend(fb_push(&secret));
                w.push(OpTrue);
                fb_framed(&redeem, w)
            }),
            "the sender cannot take the claim branch"
        );
        // Sender refunds once aged; fresh refund fails.
        let refund = |s: &SignableTransaction| {
            let mut w = fb_sig(s, &sender);
            w.push(OpFalse);
            fb_framed(&redeem, w)
        };
        assert!(
            run_spend_generic(&redeem, 0, min_seq, refund),
            "the aged sender refund must pass"
        );
        assert!(
            !run_spend_generic(&redeem, 0, min_seq - 1, refund),
            "the fresh sender refund must fail"
        );
    }

    #[test]
    fn open_puzzle_bounty_claim_and_reclaim() {
        let poster = test_keypair(191);
        let secret: [u8; 32] = [44u8; 32];
        let h = blake2b256(&secret);
        let min_seq: u64 = 800;
        let redeem =
            redeem_open_puzzle_bounty(&h, min_seq, &poster.x_only_public_key().0.serialize())
                .unwrap();

        // The preimage alone claims (no key anywhere - the documented snipe caveat).
        assert!(
            run_spend_generic(&redeem, 0, 0, |_s| {
                let mut w = fb_push(&secret);
                w.push(OpTrue);
                fb_framed(&redeem, w)
            }),
            "the revealed preimage must claim the bounty"
        );
        // A wrong preimage fails.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |_s| {
                let mut w = fb_push(&[7u8; 32]);
                w.push(OpTrue);
                fb_framed(&redeem, w)
            }),
            "a wrong preimage must fail"
        );
        // Poster reclaims once aged; fresh reclaim fails.
        let reclaim = |s: &SignableTransaction| {
            let mut w = fb_sig(s, &poster);
            w.push(OpFalse);
            fb_framed(&redeem, w)
        };
        assert!(
            run_spend_generic(&redeem, 0, min_seq, reclaim),
            "the aged poster reclaim must pass"
        );
        assert!(
            !run_spend_generic(&redeem, 0, min_seq - 1, reclaim),
            "the fresh poster reclaim must fail"
        );
    }

    #[test]
    fn oracle_consensus_2of3_sum_gate() {
        let winner = test_keypair(201);
        let rf = test_keypair(202);
        let s1: [u8; 32] = [51u8; 32];
        let s2: [u8; 32] = [52u8; 32];
        let s3: [u8; 32] = [53u8; 32];
        let h1 = blake2b256(&s1);
        let h2 = blake2b256(&s2);
        let h3 = blake2b256(&s3);
        let dummy: [u8; 32] = [0u8; 32];
        let min_seq: u64 = 900;
        let redeem = redeem_oracle_consensus_2of3(
            &h1,
            &h2,
            &h3,
            &winner.x_only_public_key().0.serialize(),
            min_seq,
            &rf.x_only_public_key().0.serialize(),
        )
        .unwrap();

        // Satisfier pushes sig, p3, p2, p1, OP_TRUE (p1 consumed first by the script).
        let claim = |p1: [u8; 32], p2: [u8; 32], p3: [u8; 32], kp: secp256k1::Keypair| {
            move |s: &SignableTransaction| {
                let mut w = fb_sig(s, &kp);
                w.extend(fb_push(&p3));
                w.extend(fb_push(&p2));
                w.extend(fb_push(&p1));
                w.push(OpTrue);
                fb_framed(
                    &redeem_oracle_consensus_2of3(
                        &h1,
                        &h2,
                        &h3,
                        &winner.x_only_public_key().0.serialize(),
                        min_seq,
                        &rf.x_only_public_key().0.serialize(),
                    )
                    .unwrap(),
                    w,
                )
            }
        };

        // All three preimages pass, and every 2-of-3 combination passes.
        assert!(
            run_spend_generic(&redeem, 0, 0, claim(s1, s2, s3, winner)),
            "3 of 3 preimages must pass"
        );
        assert!(
            run_spend_generic(&redeem, 0, 0, claim(s1, s2, dummy, winner)),
            "preimages 1+2 must pass"
        );
        assert!(
            run_spend_generic(&redeem, 0, 0, claim(s1, dummy, s3, winner)),
            "preimages 1+3 must pass"
        );
        assert!(
            run_spend_generic(&redeem, 0, 0, claim(dummy, s2, s3, winner)),
            "preimages 2+3 must pass"
        );
        // Any SINGLE preimage script-fails the sum gate.
        assert!(
            !run_spend_generic(&redeem, 0, 0, claim(s1, dummy, dummy, winner)),
            "1 of 3 preimages must fail the 2-of-3 gate"
        );
        // 2 of 3 with the WRONG claimer key fails the final OpCheckSig.
        let stranger = test_keypair(209);
        assert!(
            !run_spend_generic(&redeem, 0, 0, claim(s1, s2, dummy, stranger)),
            "a stranger with 2 preimages must fail"
        );
        // Refund tail: aged accepts, fresh fails.
        let refund = |s: &SignableTransaction| {
            let mut w = fb_sig(s, &rf);
            w.push(OpFalse);
            fb_framed(&redeem, w)
        };
        assert!(
            run_spend_generic(&redeem, 0, min_seq, refund),
            "the aged committee refund must pass"
        );
        assert!(
            !run_spend_generic(&redeem, 0, min_seq - 1, refund),
            "the fresh committee refund must fail"
        );
    }

    #[test]
    fn channel_cooperative_close_and_timeout_refund() {
        let p1 = test_keypair(71);
        let p2 = test_keypair(72);
        let p1x = p1.x_only_public_key().0.serialize();
        let p2x = p2.x_only_public_key().0.serialize();
        let lock_daa = 5_000u64; // absolute DAA (well below LOCK_TIME_THRESHOLD)
        let redeem = redeem_channel(&p1x, &p2x, lock_daa).unwrap();

        // Cooperative close: BOTH players co-sign the IF branch (no oracle) -> spends.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| build_channel_signature_script(
                s,
                0,
                &p1,
                Some(&p2),
                true,
                &redeem
            )
            .unwrap()),
            "cooperative 2-of-2 close must satisfy the IF branch"
        );
        // Cooperative close with a wrong second key -> the p2 OpCheckSig fails.
        let wrong = test_keypair(99);
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_channel_signature_script(
                s,
                0,
                &p1,
                Some(&wrong),
                true,
                &redeem
            )
            .unwrap()),
            "cooperative close needs BOTH real player signatures"
        );
        // Refund BEFORE the timeout (tx lock_time 0 < lock_daa) -> CLTV rejects.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| build_channel_signature_script(
                s, 0, &p1, None, false, &redeem
            )
            .unwrap()),
            "refund before the timeout must be rejected by CLTV"
        );
        // Refund AFTER the timeout (lock_time >= lock_daa, non-final sequence) -> p1 reclaims.
        assert!(
            run_spend_generic(&redeem, lock_daa, 0, |s| build_channel_signature_script(
                s, 0, &p1, None, false, &redeem
            )
            .unwrap()),
            "funder refund after the timeout must pass"
        );
        // Refund after the timeout by the wrong key -> the ELSE branch's OpCheckSig fails.
        assert!(
            !run_spend_generic(&redeem, lock_daa, 0, |s| build_channel_signature_script(
                s, 0, &wrong, None, false, &redeem
            )
            .unwrap()),
            "only the funder can refund the channel"
        );
    }

    // ── Non-custodial multi-party assembly (1.4): prove the satisfier built from
    // EXTERNALLY-produced signatures (each "wallet" signs the sighash, the server only
    // assembles + relays) satisfies the SAME consensus script engine. ──
    fn sighash_msg(signable: &SignableTransaction) -> secp256k1::Message {
        let mut reused = SigHashReusedValues::new();
        let h =
            calc_schnorr_signature_hash(&signable.as_verifiable(), 0, SIG_HASH_ALL, &mut reused);
        secp256k1::Message::from_digest_slice(h.as_bytes().as_slice()).unwrap()
    }
    fn ext_sigs(
        signable: &SignableTransaction,
        kps: &[&Keypair],
    ) -> std::collections::HashMap<String, [u8; 64]> {
        let msg = sighash_msg(signable);
        let mut m = std::collections::HashMap::new();
        for kp in kps {
            let sig: [u8; 64] = *kp.sign_schnorr(msg).as_ref();
            m.insert(hex::encode(kp.x_only_public_key().0.serialize()), sig);
        }
        m
    }
    fn ext_solo(signable: &SignableTransaction, kp: &Keypair) -> [u8; 64] {
        *kp.sign_schnorr(sighash_msg(signable)).as_ref()
    }
    fn empty_sigs() -> std::collections::HashMap<String, [u8; 64]> {
        std::collections::HashMap::new()
    }

    #[test]
    fn noncustodial_multisig_2of2() {
        let kp1 = test_keypair(31);
        let kp2 = test_keypair(32);
        let x1 = kp1.x_only_public_key().0.serialize();
        let x2 = kp2.x_only_public_key().0.serialize();
        let redeem = redeem_multisig(&[x1, x2], 2).unwrap();
        let members = parse_redeem_pubkeys(&redeem, false);
        assert_eq!(
            members,
            vec![x1, x2],
            "multisig pubkey parse must keep both members in order"
        );
        // Both members sign in their own wallet -> valid 2-of-2 spend.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let sigs = ext_sigs(s, &[&kp1, &kp2]);
                assemble_noncustodial_satisfier(
                    "multisig", false, &redeem, &members, &sigs, None, None, None, true,
                )
                .unwrap()
            }),
            "2-of-2 non-custodial multisig must satisfy the lock"
        );
        // Only one signature -> the engine rejects (needs both).
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let sigs = ext_sigs(s, &[&kp1]);
                assemble_noncustodial_satisfier(
                    "multisig", false, &redeem, &members, &sigs, None, None, None, true,
                )
                .unwrap()
            }),
            "a single signature must not satisfy a 2-of-2"
        );
    }

    #[test]
    fn noncustodial_htlc_claim_and_refund() {
        let receiver = test_keypair(41);
        let sender = test_keypair(42);
        let xr = receiver.x_only_public_key().0.serialize();
        let xs = sender.x_only_public_key().0.serialize();
        let preimage = b"non-custodial-htlc-secret";
        let hash = blake2b256(preimage);
        let lock_daa = 555u64;
        let redeem = redeem_htlc(&hash, &xr, lock_daa, &xs).unwrap();
        let members = parse_redeem_pubkeys(&redeem, true);
        assert_eq!(
            members,
            vec![xr, xs],
            "htlc parse must yield [receiver, sender]"
        );
        // Claim: receiver signs + reveals the preimage, lock_time 0.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let solo = ext_solo(s, &receiver);
                assemble_noncustodial_satisfier(
                    "htlc",
                    false,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&solo),
                    Some(preimage),
                    None,
                    true,
                )
                .unwrap()
            }),
            "non-custodial HTLC claim must satisfy"
        );
        // Claim with the WRONG preimage -> OpEqualVerify fails.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let solo = ext_solo(s, &receiver);
                assemble_noncustodial_satisfier(
                    "htlc",
                    false,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&solo),
                    Some(b"wrong"),
                    None,
                    true,
                )
                .unwrap()
            }),
            "HTLC claim with a wrong preimage must fail"
        );
        // Refund: sender signs, lock_time = lock_daa.
        assert!(
            run_spend_generic(&redeem, lock_daa, 0, |s| {
                let solo = ext_solo(s, &sender);
                assemble_noncustodial_satisfier(
                    "htlc",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&solo),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "non-custodial HTLC refund at lock_daa must satisfy"
        );
        // Refund before the timelock elapses -> not finalized.
        assert!(
            !run_spend_generic(&redeem, lock_daa - 1, 0, |s| {
                let solo = ext_solo(s, &sender);
                assemble_noncustodial_satisfier(
                    "htlc",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&solo),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "HTLC refund before lock_daa must fail"
        );
    }

    #[test]
    fn noncustodial_channel_close_and_refund() {
        let p1 = test_keypair(51);
        let p2 = test_keypair(52);
        let wrong = test_keypair(99);
        let xp1 = p1.x_only_public_key().0.serialize();
        let xp2 = p2.x_only_public_key().0.serialize();
        let lock_daa = 777u64;
        let redeem = redeem_channel(&xp1, &xp2, lock_daa).unwrap();
        let members = parse_redeem_pubkeys(&redeem, true);
        assert_eq!(
            members,
            vec![xp1, xp2, xp1],
            "channel parse must yield [p1, p2, p1]"
        );
        // Cooperative close: both players sign the agreed payout, lock_time 0.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let sigs = ext_sigs(s, &[&p1, &p2]);
                assemble_noncustodial_satisfier(
                    "channel", false, &redeem, &members, &sigs, None, None, None, true,
                )
                .unwrap()
            }),
            "non-custodial channel cooperative close must satisfy"
        );
        // Close with a wrong player2 signature -> rejected.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let mut sigs = ext_sigs(s, &[&p1]);
                sigs.insert(hex::encode(xp2), ext_solo(s, &wrong));
                assemble_noncustodial_satisfier(
                    "channel", false, &redeem, &members, &sigs, None, None, None, true,
                )
                .unwrap()
            }),
            "channel close with a forged player2 signature must fail"
        );
        // De-custodialization gate (deliverable b): a cooperative close needs BOTH DISTINCT
        // player signatures. A close attempted with ONLY player1's signature must be refused
        // at assembly (player2's sig is absent), so a lone player cannot self-pay the pot.
        assert!(
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                run_spend_generic(&redeem, 0, 0, |s| {
                    let sigs = ext_sigs(s, &[&p1]); // only player1 present
                                                    // assemble must Err ("channel close needs player2's signature"); unwrap panics.
                    assemble_noncustodial_satisfier(
                        "channel", false, &redeem, &members, &sigs, None, None, None, true,
                    )
                    .unwrap()
                })
            }))
            .is_err(),
            "a single-signer (player1-only) cooperative close must be rejected at assembly"
        );
        // And player1 signing BOTH halves (the same key twice, no genuine second party) must
        // not satisfy the on-chain script: the p2 OpCheckSig is bound to player2's key.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let mut sigs = ext_sigs(s, &[&p1]);
                sigs.insert(hex::encode(xp2), ext_solo(s, &p1)); // player1 forging player2's slot
                assemble_noncustodial_satisfier(
                    "channel", false, &redeem, &members, &sigs, None, None, None, true,
                )
                .unwrap()
            }),
            "player1 cannot fill player2's signature slot - a real second-party sig is required"
        );
        // Refund: funder (p1) signs, lock_time = lock_daa.
        assert!(
            run_spend_generic(&redeem, lock_daa, 0, |s| {
                let solo = ext_solo(s, &p1);
                assemble_noncustodial_satisfier(
                    "channel",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&solo),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "non-custodial channel refund by the funder must satisfy"
        );
        // Refund signed by a non-funder -> rejected.
        assert!(
            !run_spend_generic(&redeem, lock_daa, 0, |s| {
                let solo = ext_solo(s, &wrong);
                assemble_noncustodial_satisfier(
                    "channel",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&solo),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "only the funder can refund the channel (non-custodial)"
        );
    }

    #[test]
    fn noncustodial_oracle_enforced_cosign() {
        // oracle_enforced = redeem_multisig([oracle, winner], 2). The non-custodial co-sign
        // combines the SERVER oracle signature with the WINNER's browser signature over the
        // SAME sighash; the satisfier must satisfy the 2-of-2, and a missing or forged half
        // must fail. members(checksig_only=false) = [oracle, winner].
        let oracle = test_keypair(61);
        let winner = test_keypair(62);
        let wrong = test_keypair(99);
        let xo = oracle.x_only_public_key().0.serialize();
        let xw = winner.x_only_public_key().0.serialize();
        let redeem = redeem_multisig(&[xo, xw], 2).unwrap();
        let members = parse_redeem_pubkeys(&redeem, false);
        assert_eq!(
            members,
            vec![xo, xw],
            "oracle_enforced parse must yield [oracle, winner]"
        );
        // oracle sig (server) + winner sig (browser) -> valid.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xw), ext_solo(s, &winner));
                assemble_noncustodial_satisfier(
                    "oracle_enforced",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    true,
                )
                .unwrap()
            }),
            "oracle 2-of-2 with the oracle + winner signatures must satisfy"
        );
        // Winner signature forged by a non-winner -> rejected (the chain binds the winner key).
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xw), ext_solo(s, &wrong));
                assemble_noncustodial_satisfier(
                    "oracle_enforced",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    true,
                )
                .unwrap()
            }),
            "a forged winner signature must not satisfy the oracle 2-of-2"
        );
    }

    #[test]
    fn noncustodial_oracle_escrow_cosign() {
        // oracle_escrow = <oracle> CheckSigVerify IF <a> CheckSig ELSE <b> CheckSig ENDIF.
        // The winning player's browser sig + the server oracle sig + the right branch
        // selector must satisfy; the loser's sig (or the wrong branch) must fail.
        let oracle = test_keypair(71);
        let player_a = test_keypair(72);
        let player_b = test_keypair(73);
        let xo = oracle.x_only_public_key().0.serialize();
        let xa = player_a.x_only_public_key().0.serialize();
        let xb = player_b.x_only_public_key().0.serialize();
        let redeem = redeem_oracle_escrow(&xo, &xa, &xb).unwrap();
        let members = parse_redeem_pubkeys(&redeem, true);
        assert_eq!(
            members,
            vec![xo, xa, xb],
            "oracle_escrow parse must yield [oracle, player_a, player_b]"
        );
        // Player A wins (winner_is_a = true): oracle sig + player A sig + IF branch -> valid.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xa), ext_solo(s, &player_a));
                assemble_noncustodial_satisfier(
                    "oracle_escrow",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    true,
                )
                .unwrap()
            }),
            "oracle_escrow payout to the winning player A must satisfy"
        );
        // Player B wins (winner_is_a = false): oracle sig + player B sig + ELSE branch -> valid.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xb), ext_solo(s, &player_b));
                assemble_noncustodial_satisfier(
                    "oracle_escrow",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    false,
                )
                .unwrap()
            }),
            "oracle_escrow payout to the winning player B must satisfy"
        );
        // The LOSER (player B) tries to take player A's branch with the oracle sig present:
        // player B's signature does not satisfy player A's OpCheckSig -> rejected. This is the
        // anti-redirect guarantee: even with the oracle co-signature, only the real winner's
        // own signature releases their branch.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xa), ext_solo(s, &player_b)); // wrong signer for the A branch
                assemble_noncustodial_satisfier(
                    "oracle_escrow",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    true,
                )
                .unwrap()
            }),
            "the loser cannot take the winner's branch even with the oracle co-signature"
        );
    }

    /// Wiring + sig_op_count for the two refundable oracle kinds: redeem_script() must be
    /// byte-identical to the free builders, kind_str()/SpendKind::parse() must round-trip, and
    /// the static sig_op_count must match what the node counts (every CheckSig/CheckSigVerify,
    /// + the multisig's per-pubkey count).
    #[test]
    fn refundable_oracle_kinds_wiring() {
        let o = [11u8; 32];
        let w = [22u8; 32];
        let a = [33u8; 32];
        let b = [44u8; 32];
        let rf = [55u8; 32];

        // oracle_enforced_refundable: byte-identical, round-trips, 3 sig ops (2 multisig + 1 refund).
        let ker = RedeemKind::OracleEnforcedRefundable {
            oracle: o,
            winner: w,
            min_sequence: 144,
            refund: rf,
        };
        assert_eq!(
            ker.redeem_script().unwrap(),
            redeem_oracle_enforced_refundable(&o, &w, 144, &rf).unwrap()
        );
        assert_eq!(ker.kind_str(), "oracle_enforced_refundable:144");
        assert_eq!(ker.catalog_id(), "oracle_enforced_refundable");
        assert_eq!(
            SpendKind::parse("oracle_enforced_refundable:144"),
            Some(SpendKind::OracleEnforcedRefundable { min_sequence: 144 })
        );
        assert_eq!(
            SpendKind::parse("oracle_enforced_refundable:144")
                .unwrap()
                .sig_op_count(),
            3
        );

        // oracle_escrow_refundable: byte-identical, round-trips, 4 sig ops (CSV(oracle) + a + b + refund).
        let kes = RedeemKind::OracleEscrowRefundable {
            oracle: o,
            player_a: a,
            player_b: b,
            min_sequence: 200,
            refund: rf,
        };
        assert_eq!(
            kes.redeem_script().unwrap(),
            redeem_oracle_escrow_refundable(&o, &a, &b, 200, &rf).unwrap()
        );
        assert_eq!(kes.kind_str(), "oracle_escrow_refundable:200");
        assert_eq!(kes.catalog_id(), "oracle_escrow_refundable");
        assert_eq!(
            SpendKind::parse("oracle_escrow_refundable:200"),
            Some(SpendKind::OracleEscrowRefundable { min_sequence: 200 })
        );
        assert_eq!(
            SpendKind::parse("oracle_escrow_refundable:200")
                .unwrap()
                .sig_op_count(),
            4
        );

        // The refundable IF-branch is the existing redeem spliced in verbatim: the
        // oracle_enforced_refundable IF body equals the oracle_enforced 2-of-2 multisig bytes, so
        // already-deployed covenants are provably untouched.
        let ms = redeem_multisig(&[o, w], 2).unwrap();
        let er = redeem_oracle_enforced_refundable(&o, &w, 144, &rf).unwrap();
        assert_eq!(
            &er[1..1 + ms.len()],
            &ms[..],
            "enforced_refundable IF branch must be the exact oracle_enforced 2-of-2 bytes"
        );
    }

    /// The frozen-funds fix, proven against the REAL kaspa-txscript interpreter. The refundable
    /// oracle-escrow wraps the existing `<oracle> CheckSigVerify IF <a> CheckSig ELSE <b> CheckSig
    /// ENDIF` in an outer OP_IF and adds an OP_ELSE CSV refund. Proves (a) oracle+A claims the IF
    /// branch, (b) oracle+B claims, (c) the refund key with sequence >= min_sequence reclaims via
    /// the ELSE, (d) the refund FAILS below min_sequence (no early pull), and (e) no non-member key
    /// can take any branch and the oracle alone cannot claim.
    #[test]
    fn noncustodial_oracle_escrow_refundable_claim_and_csv_refund() {
        let oracle = test_keypair(91);
        let player_a = test_keypair(92);
        let player_b = test_keypair(93);
        let refund = test_keypair(94);
        let outsider = test_keypair(95);
        let xo = oracle.x_only_public_key().0.serialize();
        let xa = player_a.x_only_public_key().0.serialize();
        let xb = player_b.x_only_public_key().0.serialize();
        let xr = refund.x_only_public_key().0.serialize();
        let min_seq: u64 = 144;
        let redeem = redeem_oracle_escrow_refundable(&xo, &xa, &xb, min_seq, &xr).unwrap();
        // checksig_only parse keeps the four pubkeys each directly followed by a checksig(verify).
        let members = parse_redeem_pubkeys(&redeem, true);
        assert_eq!(
            members,
            vec![xo, xa, xb, xr],
            "parse must yield [oracle, player_a, player_b, refund]"
        );

        // (a) oracle + player A satisfy the IF branch (winner A claims), lock_time/sequence irrelevant.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xa), ext_solo(s, &player_a));
                assemble_noncustodial_satisfier(
                    "oracle_escrow_refundable",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    true,
                )
                .unwrap()
            }),
            "(a) oracle + A must claim the IF branch"
        );
        // (b) oracle + player B satisfy the inner ELSE (winner B claims).
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xb), ext_solo(s, &player_b));
                assemble_noncustodial_satisfier(
                    "oracle_escrow_refundable",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    false,
                )
                .unwrap()
            }),
            "(b) oracle + B must claim"
        );
        // (c) refund key with input.sequence >= min_seq satisfies the outer ELSE (CSV refund).
        assert!(
            run_spend_generic(&redeem, 0, min_seq, |s| {
                let rsig = ext_solo(s, &refund);
                assemble_noncustodial_satisfier(
                    "oracle_escrow_refundable",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&rsig),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "(c) the funder must reclaim once the UTXO has aged min_sequence"
        );
        // (d) refund BELOW min_seq fails - funds cannot be pulled before the CSV matures (BIP68).
        assert!(
            !run_spend_generic(&redeem, 0, min_seq - 1, |s| {
                let rsig = ext_solo(s, &refund);
                assemble_noncustodial_satisfier(
                    "oracle_escrow_refundable",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&rsig),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "(d) the refund must be rejected before the relative timelock matures"
        );
        // (e1) a non-member key cannot take the refund branch even at maturity (final OpCheckSig).
        assert!(
            !run_spend_generic(&redeem, 0, min_seq, |s| {
                let osig = ext_solo(s, &outsider);
                assemble_noncustodial_satisfier(
                    "oracle_escrow_refundable",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&osig),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "(e) a non-refund key cannot take the refund branch (no theft)"
        );
        // (e2) the oracle alone (no winning player sig, taking A's branch) cannot claim: the inner
        // OpCheckSig for player A fails because the oracle co-sign is supplied as the winner sig.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xa), ext_solo(s, &oracle)); // oracle masquerading as winner A
                assemble_noncustodial_satisfier(
                    "oracle_escrow_refundable",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    true,
                )
                .unwrap()
            }),
            "(e) the oracle alone cannot claim a player's branch"
        );
        // (e3) the loser cannot take the winner's branch even with the oracle co-sign (anti-redirect).
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xa), ext_solo(s, &player_b)); // B signing A's branch
                assemble_noncustodial_satisfier(
                    "oracle_escrow_refundable",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    true,
                )
                .unwrap()
            }),
            "(e) the loser cannot take the winner's branch even with the oracle co-sign"
        );
        // (e4) the claim branch with a forged (non-oracle) co-sign fails at the leading CheckSigVerify.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &outsider); // not the oracle
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xa), ext_solo(s, &player_a));
                assemble_noncustodial_satisfier(
                    "oracle_escrow_refundable",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    true,
                )
                .unwrap()
            }),
            "(e) without the real oracle co-sign the IF branch is unspendable"
        );
    }

    /// The frozen-funds fix for the oracle-enforced 2-of-2 (oracle + winner), proven against the
    /// REAL interpreter. The IF branch is the existing 2-of-2 multisig; the ELSE is a CSV refund.
    /// Proves (a)/(b) the oracle + winner co-sign claims the IF branch (and the LOSER/forged
    /// winner cannot), (c) the refund key matured reclaims the ELSE, (d) it FAILS before maturity,
    /// and (e) a non-member cannot take any branch and the oracle alone cannot claim.
    #[test]
    fn noncustodial_oracle_enforced_refundable_claim_and_csv_refund() {
        let oracle = test_keypair(81);
        let winner = test_keypair(82);
        let refund = test_keypair(84);
        let outsider = test_keypair(85);
        let xo = oracle.x_only_public_key().0.serialize();
        let xw = winner.x_only_public_key().0.serialize();
        let xr = refund.x_only_public_key().0.serialize();
        let min_seq: u64 = 100;
        let redeem = redeem_oracle_enforced_refundable(&xo, &xw, min_seq, &xr).unwrap();
        // The IF body is a 2-of-2 multisig (pubkeys NOT followed by checksig), the refund key IS;
        // checksig_only=false keeps every 0x20<32> push: [oracle, winner, refund].
        let members = parse_redeem_pubkeys(&redeem, false);
        assert_eq!(
            members,
            vec![xo, xw, xr],
            "parse must yield [oracle, winner, refund]"
        );

        // (a) oracle (server) + winner (browser) satisfy the IF branch 2-of-2.
        assert!(
            run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xw), ext_solo(s, &winner));
                assemble_noncustodial_satisfier(
                    "oracle_enforced_refundable",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    true,
                )
                .unwrap()
            }),
            "(a) oracle + winner must claim the IF branch 2-of-2"
        );
        // (b) a forged winner signature (non-winner) fails: the chain binds the winner key.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xw), ext_solo(s, &outsider));
                assemble_noncustodial_satisfier(
                    "oracle_enforced_refundable",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    true,
                )
                .unwrap()
            }),
            "(b) a forged winner signature must not satisfy the IF branch"
        );
        // (c) refund key with input.sequence >= min_seq satisfies the outer ELSE (CSV refund).
        assert!(
            run_spend_generic(&redeem, 0, min_seq, |s| {
                let rsig = ext_solo(s, &refund);
                assemble_noncustodial_satisfier(
                    "oracle_enforced_refundable",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&rsig),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "(c) the funder must reclaim once the UTXO has aged min_sequence"
        );
        // (d) refund BELOW min_seq fails - the CSV has not matured.
        assert!(
            !run_spend_generic(&redeem, 0, min_seq - 1, |s| {
                let rsig = ext_solo(s, &refund);
                assemble_noncustodial_satisfier(
                    "oracle_enforced_refundable",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&rsig),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "(d) the refund must be rejected before the relative timelock matures"
        );
        // (e1) a non-member key cannot take the refund branch even at maturity.
        assert!(
            !run_spend_generic(&redeem, 0, min_seq, |s| {
                let osig = ext_solo(s, &outsider);
                assemble_noncustodial_satisfier(
                    "oracle_enforced_refundable",
                    true,
                    &redeem,
                    &members,
                    &empty_sigs(),
                    Some(&osig),
                    None,
                    None,
                    true,
                )
                .unwrap()
            }),
            "(e) a non-refund key cannot take the refund branch (no theft)"
        );
        // (e2) the oracle alone (no winner) cannot claim the IF branch 2-of-2: a single sig fails.
        assert!(
            !run_spend_generic(&redeem, 0, 0, |s| {
                let osig = ext_solo(s, &oracle);
                let mut sigs = std::collections::HashMap::new();
                sigs.insert(hex::encode(xw), ext_solo(s, &oracle)); // oracle masquerading as the winner
                assemble_noncustodial_satisfier(
                    "oracle_enforced_refundable",
                    false,
                    &redeem,
                    &members,
                    &sigs,
                    None,
                    None,
                    Some(&osig),
                    true,
                )
                .unwrap()
            }),
            "(e) the oracle alone cannot satisfy the 2-of-2 claim"
        );
    }

    #[test]
    fn noncustodial_deploy_funding_p2pk_spend() {
        // The wallet-funded deploy (3.1) spends the deployer's 32-byte schnorr P2PK UTXO to
        // fund the lock; its signature_script is push65(sig) verified against
        // `<pubkey> OpCheckSig`. Prove that exact funding spend executes, and that a wrong
        // key fails (so a forged funding signature cannot move the deployer's coins).
        use kaspa_consensus_core::tx::{ScriptPublicKey, ScriptVec};
        // Mirror run_spend_generic's borrow structure (a plain fn) but for a P2PK input.
        fn run_p2pk(
            p2pk_spk: &ScriptPublicKey,
            make_sig: impl Fn(&SignableTransaction) -> Vec<u8>,
        ) -> bool {
            let prev = TransactionOutpoint {
                transaction_id: kaspa_hashes::Hash::from_bytes([9u8; 32]),
                index: 0,
            };
            let tx = Transaction::new(
                0,
                vec![TransactionInput {
                    previous_outpoint: prev,
                    signature_script: vec![],
                    sequence: 0,
                    sig_op_count: 1,
                }],
                vec![TransactionOutput {
                    value: 90_000_000,
                    script_public_key: p2pk_spk.clone(),
                }],
                0,
                SubnetworkId::from_bytes([0u8; 20]),
                0,
                vec![0xaa, 0x20, 1, 2, 3],
            );
            let entries = vec![UtxoEntry {
                amount: 100_000_000,
                script_public_key: p2pk_spk.clone(),
                block_daa_score: 1,
                is_coinbase: false,
            }];
            let mut signable = SignableTransaction::with_entries(tx, entries);
            let sig_script = make_sig(&signable);
            signable.tx.inputs[0].signature_script = sig_script;
            let verifiable = signable.as_verifiable();
            let (input, entry) = verifiable.populated_inputs().next().unwrap();
            let mut reused = SigHashReusedValues::new();
            let cache = Cache::new(10_000);
            let mut engine = TxScriptEngine::from_transaction_input(
                &verifiable,
                input,
                0,
                entry,
                &mut reused,
                &cache,
            )
            .unwrap();
            engine.execute().is_ok()
        }
        let kp = test_keypair(61);
        let xonly = kp.x_only_public_key().0.serialize();
        let mut p2pk = Vec::with_capacity(34);
        p2pk.push(0x20);
        p2pk.extend_from_slice(&xonly);
        p2pk.push(0xac);
        let p2pk_spk = ScriptPublicKey::new(0, ScriptVec::from_slice(&p2pk));
        let sign = |s: &SignableTransaction, k: &Keypair| -> [u8; 64] {
            let mut reused = SigHashReusedValues::new();
            let h = calc_schnorr_signature_hash(&s.as_verifiable(), 0, SIG_HASH_ALL, &mut reused);
            let msg = secp256k1::Message::from_digest_slice(h.as_bytes().as_slice()).unwrap();
            *k.sign_schnorr(msg).as_ref()
        };
        assert!(
            run_p2pk(&p2pk_spk, |s| push65(&sign(s, &kp))),
            "non-custodial deploy funding P2PK spend must execute"
        );
        let wrong = test_keypair(62);
        assert!(
            !run_p2pk(&p2pk_spk, |s| push65(&sign(s, &wrong))),
            "a wrong key must not satisfy the funding P2PK spend"
        );
    }

    /// PIECE 2 (wallet-signable deploy): the deploy_plan exposes each input/output scriptPublicKey
    /// as `version_u16_BE || script` hex so the browser can rebuild the EXACT funding tx. That hex
    /// MUST be the canonical on-chain ScriptPublicKey serialization (the form the wallet's
    /// ScriptPublicKey(version, script) reconstructs and the node commits), or the rebuilt tx
    /// diverges and the wallet signatures fail submit-deploy's strict verify. Pin the encoding to a
    /// round-trip against the consensus-core serde form so any drift in the spk_hex helper fails CI.
    #[test]
    fn deploy_plan_spk_hex_is_canonical_version_be_prefixed() {
        // A real P2SH lock spk (the deploy's output 0) and a P2PK spk (a funding input / change).
        let redeem = redeem_singlesig(&[7u8; 32]).unwrap();
        let p2sh = p2sh_script_pubkey(&redeem);
        let mut p2pk = Vec::with_capacity(34);
        p2pk.push(0x20);
        p2pk.extend_from_slice(&[9u8; 32]);
        p2pk.push(0xac);
        let p2pk_spk = ScriptPublicKey::new(0, ScriptVec::from_slice(&p2pk));

        // The SAME closure prepare_deploy_handler uses: version (BE u16) || script bytes.
        let spk_hex = |spk: &ScriptPublicKey| -> String {
            let mut v = spk.version().to_be_bytes().to_vec();
            v.extend_from_slice(spk.script());
            hex::encode(v)
        };
        for spk in [&p2sh, &p2pk_spk] {
            let h = spk_hex(spk);
            let bytes = hex::decode(&h).unwrap();
            // Canonical layout: first 2 bytes = version (BE), rest = script.
            assert!(
                bytes.len() >= 2,
                "spk hex must carry the 2-byte version prefix"
            );
            let ver = u16::from_be_bytes([bytes[0], bytes[1]]);
            assert_eq!(ver, spk.version(), "version prefix must be the BE u16");
            assert_eq!(
                &bytes[2..],
                spk.script(),
                "script bytes must follow the version verbatim"
            );
        }
    }

    /// CROSS-LANGUAGE SATISFIER GOLDEN PARITY (the consensus-critical money-path gate).
    ///
    /// This pins the REAL `assemble_noncustodial_satisfier` output, for every kind+branch the
    /// non-custodial spend path supports, to the SAME shared golden fixture the frontend
    /// `buildSatisfier` is pinned to (`tests/fixtures/satisfier_golden.json` at the repo root,
    /// also asserted by frontend/src/lib/redeemer/covenantRedeemer.golden.test.js). Both
    /// emitters compare against one neutral file, so any byte drift on EITHER side fails CI.
    ///
    /// Method (matches the spend handlers exactly): build the production redeem per kind via the
    /// `redeem_*` builders with DISTINCT deterministic keypairs (so each parsed member is
    /// identifiable), parse members with the SAME `checksig_only` flag the spend handlers use
    /// (multisig / oracle / oracle_enforced / oracle_enforced_refundable = false, else true),
    /// feed the fixture's FIXED placeholder sigs + preimage into the slot the chosen branch
    /// consumes, strip the trailing redeem-script push, and assert byte equality. The assembler
    /// only PLACES signatures (it does not verify them), so placeholder bytes are sound here.
    #[test]
    fn satisfier_golden_cross_language_parity() {
        use std::collections::HashMap;

        // Inputs into one assembly call. `solo`/`oracle` are owned options so a branch can hand
        // the placeholder bytes to whichever slot it consumes.
        struct Slots {
            kind: &'static str,
            branch_refund: bool,
            checksig_only: bool,
            sigs: HashMap<String, [u8; 64]>,
            solo: Option<[u8; 64]>,
            preimage: Option<Vec<u8>>,
            oracle: Option<[u8; 64]>,
            winner_is_a: bool,
        }

        // The fixture lives at the repo root; CARGO_MANIFEST_DIR is backend, so go up one dir to
        // the root then into tests/fixtures.
        let fixture_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("satisfier_golden.json");
        let raw = std::fs::read_to_string(&fixture_path)
            .unwrap_or_else(|e| panic!("read golden fixture {}: {e}", fixture_path.display()));
        let doc: serde_json::Value =
            serde_json::from_str(&raw).expect("golden fixture is valid JSON");

        // Fixed inputs (must match tests/fixtures/satisfier_golden.json `fixed_inputs`).
        let fi = &doc["fixed_inputs"];
        let read_sig = |key: &str| -> [u8; 64] {
            let h = fi[key]
                .as_str()
                .unwrap_or_else(|| panic!("fixed_inputs.{key} missing"));
            let v = hex::decode(h).unwrap_or_else(|_| panic!("fixed_inputs.{key} not hex"));
            assert_eq!(v.len(), 64, "fixed_inputs.{key} must be 64 bytes");
            let mut a = [0u8; 64];
            a.copy_from_slice(&v);
            a
        };
        let sig_a = read_sig("sig_a");
        let sig_b = read_sig("sig_b");
        let sig_refund = read_sig("sig_refund");
        let sig_oracle = read_sig("sig_oracle");
        let preimage = {
            let h = fi["preimage"]
                .as_str()
                .expect("fixed_inputs.preimage missing");
            hex::decode(h).expect("fixed_inputs.preimage not hex")
        };

        // Distinct deterministic keypairs so each member pubkey is identifiable.
        let xo = |k: &Keypair| k.x_only_public_key().0.serialize();
        let lock_daa: u64 = 1_000;
        let min_seq: u64 = 144;
        let k_single = test_keypair(11);
        let k_recv = test_keypair(20);
        let k_send = test_keypair(21);
        let k_ms_a = test_keypair(30);
        let k_ms_b = test_keypair(31);
        let k_p1 = test_keypair(40);
        let k_p2 = test_keypair(41);
        let k_owner = test_keypair(50);
        let k_heir = test_keypair(51);
        let k_oracle = test_keypair(60);
        let k_winner = test_keypair(61);
        let k_e_oracle = test_keypair(70);
        let k_e_a = test_keypair(71);
        let k_e_b = test_keypair(72);
        let k_e_refund = test_keypair(73);
        let k_er_oracle = test_keypair(80);
        let k_er_winner = test_keypair(81);
        let k_er_refund = test_keypair(82);
        let k_bos_a = test_keypair(90);
        let k_bos_b = test_keypair(91);
        let k_bos_refund = test_keypair(92);

        // Any 32-byte value works for the hashlock-style branches: the assembler never checks the
        // preimage against the redeem hash (the on-chain OpBlake2b does; here we only pin layout).
        let h32 = [0xee_u8; 32];

        // Production redeems. oracle / oracle_enforced are redeem_multisig([oracle, winner], 2).
        let r_singlesig = redeem_singlesig(&xo(&k_single)).unwrap();
        let r_timelock = redeem_timelock(lock_daa, &xo(&k_single)).unwrap();
        let r_rcsv = redeem_relative_timelock(min_seq, &xo(&k_single)).unwrap();
        let r_hashlock = redeem_hashlock(&h32, &xo(&k_single)).unwrap();
        let r_htlc = redeem_htlc(&h32, &xo(&k_recv), lock_daa, &xo(&k_send)).unwrap();
        let r_multisig = redeem_multisig(&[xo(&k_ms_a), xo(&k_ms_b)], 2).unwrap();
        let r_channel = redeem_channel(&xo(&k_p1), &xo(&k_p2), lock_daa).unwrap();
        let r_deadman = redeem_deadman(&xo(&k_owner), &xo(&k_heir), lock_daa).unwrap();
        let r_oracle = redeem_multisig(&[xo(&k_oracle), xo(&k_winner)], 2).unwrap();
        let r_escrow = redeem_oracle_escrow(&xo(&k_e_oracle), &xo(&k_e_a), &xo(&k_e_b)).unwrap();
        let r_escrow_ref = redeem_oracle_escrow_refundable(
            &xo(&k_e_oracle),
            &xo(&k_e_a),
            &xo(&k_e_b),
            min_seq,
            &xo(&k_e_refund),
        )
        .unwrap();
        let r_enforced_ref = redeem_oracle_enforced_refundable(
            &xo(&k_er_oracle),
            &xo(&k_er_winner),
            min_seq,
            &xo(&k_er_refund),
        )
        .unwrap();
        let r_bos = redeem_binary_oracle_select(
            &h32,
            &xo(&k_bos_a),
            &h32,
            &xo(&k_bos_b),
            min_seq,
            &xo(&k_bos_refund),
        )
        .unwrap();

        // A sigs map with one (pubkey -> placeholder sig) entry.
        let one = |pk: [u8; 32], sig: [u8; 64]| -> HashMap<String, [u8; 64]> {
            let mut m = HashMap::new();
            m.insert(hex::encode(pk), sig);
            m
        };

        // Run one assembly and strip the trailing redeem push to recover the satisfier CONTENT.
        // The redeem push is a constant suffix independent of the satisfier content, so assembling
        // with an EMPTY satisfier recovers the suffix; assert-and-strip it.
        let content = |redeem: &[u8], s: Slots| -> Vec<u8> {
            let members = parse_redeem_pubkeys(redeem, s.checksig_only);
            let full = assemble_noncustodial_satisfier(
                s.kind,
                s.branch_refund,
                redeem,
                &members,
                &s.sigs,
                s.solo.as_ref(),
                s.preimage.as_deref(),
                s.oracle.as_ref(),
                s.winner_is_a,
            )
            .unwrap_or_else(|e| panic!("assemble {}/{}: {e}", s.kind, s.branch_refund));
            let suffix =
                p2sh_sigscript(redeem.to_vec(), Vec::new()).expect("empty-satisfier redeem push");
            assert!(
                full.ends_with(&suffix),
                "{}: assembled sig_script does not end with the redeem push",
                s.kind
            );
            full[..full.len() - suffix.len()].to_vec()
        };

        // Map (kind, branch) -> the satisfier CONTENT, routing the fixed placeholders into the
        // slot the branch consumes (mirrors the JS golden test's argsFor exactly).
        let actual = |kind: &str, branch: &str| -> Vec<u8> {
            let plain = |k: &'static str, redeem: &[u8], solo: [u8; 64]| {
                content(
                    redeem,
                    Slots {
                        kind: k,
                        branch_refund: false,
                        checksig_only: true,
                        sigs: HashMap::new(),
                        solo: Some(solo),
                        preimage: None,
                        oracle: None,
                        winner_is_a: true,
                    },
                )
            };
            match (kind, branch) {
                ("singlesig", "claim") => plain("singlesig", &r_singlesig, sig_a),
                ("timelock", "claim") => plain("timelock", &r_timelock, sig_a),
                ("rcsv", "claim") => plain("rcsv", &r_rcsv, sig_a),
                ("hashlock", "claim") => content(
                    &r_hashlock,
                    Slots {
                        kind: "hashlock",
                        branch_refund: false,
                        checksig_only: true,
                        sigs: HashMap::new(),
                        solo: Some(sig_a),
                        preimage: Some(preimage.clone()),
                        oracle: None,
                        winner_is_a: true,
                    },
                ),
                ("htlc", "claim") => content(
                    &r_htlc,
                    Slots {
                        kind: "htlc",
                        branch_refund: false,
                        checksig_only: true,
                        sigs: HashMap::new(),
                        solo: Some(sig_a),
                        preimage: Some(preimage.clone()),
                        oracle: None,
                        winner_is_a: true,
                    },
                ),
                ("htlc", "refund") => content(
                    &r_htlc,
                    Slots {
                        kind: "htlc",
                        branch_refund: true,
                        checksig_only: true,
                        sigs: HashMap::new(),
                        solo: Some(sig_a),
                        preimage: None,
                        oracle: None,
                        winner_is_a: true,
                    },
                ),
                ("multisig", "claim") => {
                    let mut sigs = HashMap::new();
                    sigs.insert(hex::encode(xo(&k_ms_a)), sig_a);
                    sigs.insert(hex::encode(xo(&k_ms_b)), sig_b);
                    content(
                        &r_multisig,
                        Slots {
                            kind: "multisig",
                            branch_refund: false,
                            checksig_only: false,
                            sigs,
                            solo: None,
                            preimage: None,
                            oracle: None,
                            winner_is_a: true,
                        },
                    )
                }
                ("channel", "close") => {
                    // close pushes sig_p2 then sig_p1 -> p1=sig_a, p2=sig_b.
                    let mut sigs = HashMap::new();
                    sigs.insert(hex::encode(xo(&k_p1)), sig_a);
                    sigs.insert(hex::encode(xo(&k_p2)), sig_b);
                    content(
                        &r_channel,
                        Slots {
                            kind: "channel",
                            branch_refund: false,
                            checksig_only: true,
                            sigs,
                            solo: None,
                            preimage: None,
                            oracle: None,
                            winner_is_a: true,
                        },
                    )
                }
                ("channel", "refund") => content(
                    &r_channel,
                    Slots {
                        kind: "channel",
                        branch_refund: true,
                        checksig_only: true,
                        sigs: one(xo(&k_p1), sig_a),
                        solo: None,
                        preimage: None,
                        oracle: None,
                        winner_is_a: true,
                    },
                ),
                ("deadman", "claim") => content(
                    &r_deadman,
                    Slots {
                        kind: "deadman",
                        branch_refund: false,
                        checksig_only: true,
                        sigs: HashMap::new(),
                        solo: Some(sig_a),
                        preimage: None,
                        oracle: None,
                        winner_is_a: true,
                    },
                ),
                ("deadman", "refund") => content(
                    &r_deadman,
                    Slots {
                        kind: "deadman",
                        branch_refund: true,
                        checksig_only: true,
                        sigs: HashMap::new(),
                        solo: Some(sig_a),
                        preimage: None,
                        oracle: None,
                        winner_is_a: true,
                    },
                ),
                ("oracle", "claim") | ("oracle_enforced", "claim") => {
                    // [oracle, winner]; oracle=sig_oracle (oracle slot), winner=sig_a (keyed).
                    let k: &'static str = if kind == "oracle" {
                        "oracle"
                    } else {
                        "oracle_enforced"
                    };
                    content(
                        &r_oracle,
                        Slots {
                            kind: k,
                            branch_refund: false,
                            checksig_only: false,
                            sigs: one(xo(&k_winner), sig_a),
                            solo: None,
                            preimage: None,
                            oracle: Some(sig_oracle),
                            winner_is_a: true,
                        },
                    )
                }
                ("oracle_escrow", "revealA") => content(
                    &r_escrow,
                    Slots {
                        kind: "oracle_escrow",
                        branch_refund: false,
                        checksig_only: true,
                        sigs: one(xo(&k_e_a), sig_a),
                        solo: None,
                        preimage: None,
                        oracle: Some(sig_oracle),
                        winner_is_a: true,
                    },
                ),
                ("oracle_escrow", "revealB") => content(
                    &r_escrow,
                    Slots {
                        kind: "oracle_escrow",
                        branch_refund: false,
                        checksig_only: true,
                        sigs: one(xo(&k_e_b), sig_b),
                        solo: None,
                        preimage: None,
                        oracle: Some(sig_oracle),
                        winner_is_a: false,
                    },
                ),
                ("oracle_enforced_refundable", "claim") => content(
                    &r_enforced_ref,
                    Slots {
                        kind: "oracle_enforced_refundable",
                        branch_refund: false,
                        checksig_only: false,
                        sigs: one(xo(&k_er_winner), sig_a),
                        solo: None,
                        preimage: None,
                        oracle: Some(sig_oracle),
                        winner_is_a: true,
                    },
                ),
                ("oracle_enforced_refundable", "refund") => content(
                    &r_enforced_ref,
                    Slots {
                        kind: "oracle_enforced_refundable",
                        branch_refund: true,
                        checksig_only: false,
                        sigs: one(xo(&k_er_refund), sig_refund),
                        solo: None,
                        preimage: None,
                        oracle: None,
                        winner_is_a: true,
                    },
                ),
                ("oracle_escrow_refundable", "revealA") => content(
                    &r_escrow_ref,
                    Slots {
                        kind: "oracle_escrow_refundable",
                        branch_refund: false,
                        checksig_only: true,
                        sigs: one(xo(&k_e_a), sig_a),
                        solo: None,
                        preimage: None,
                        oracle: Some(sig_oracle),
                        winner_is_a: true,
                    },
                ),
                ("oracle_escrow_refundable", "revealB") => content(
                    &r_escrow_ref,
                    Slots {
                        kind: "oracle_escrow_refundable",
                        branch_refund: false,
                        checksig_only: true,
                        sigs: one(xo(&k_e_b), sig_b),
                        solo: None,
                        preimage: None,
                        oracle: Some(sig_oracle),
                        winner_is_a: false,
                    },
                ),
                ("oracle_escrow_refundable", "refund") => content(
                    &r_escrow_ref,
                    Slots {
                        kind: "oracle_escrow_refundable",
                        branch_refund: true,
                        checksig_only: true,
                        sigs: one(xo(&k_e_refund), sig_refund),
                        solo: None,
                        preimage: None,
                        oracle: None,
                        winner_is_a: true,
                    },
                ),
                ("binary_oracle_select", "revealA") => content(
                    &r_bos,
                    Slots {
                        kind: "binary_oracle_select",
                        branch_refund: false,
                        checksig_only: true,
                        sigs: one(xo(&k_bos_a), sig_a),
                        solo: None,
                        preimage: Some(preimage.clone()),
                        oracle: None,
                        winner_is_a: true,
                    },
                ),
                ("binary_oracle_select", "revealB") => content(
                    &r_bos,
                    Slots {
                        kind: "binary_oracle_select",
                        branch_refund: false,
                        checksig_only: true,
                        sigs: one(xo(&k_bos_b), sig_b),
                        solo: None,
                        preimage: Some(preimage.clone()),
                        oracle: None,
                        winner_is_a: false,
                    },
                ),
                ("binary_oracle_select", "refund") => content(
                    &r_bos,
                    Slots {
                        kind: "binary_oracle_select",
                        branch_refund: true,
                        checksig_only: true,
                        sigs: one(xo(&k_bos_refund), sig_refund),
                        solo: None,
                        preimage: None,
                        oracle: None,
                        winner_is_a: true,
                    },
                ),
                _ => panic!("golden fixture has a vector this test does not map: {kind}/{branch}"),
            }
        };

        let vectors = doc["vectors"]
            .as_array()
            .expect("fixture.vectors is an array");
        assert!(!vectors.is_empty(), "golden fixture has no vectors");
        let mut checked = 0usize;
        for v in vectors {
            let kind = v["kind"].as_str().expect("vector.kind");
            let branch = v["branch"].as_str().expect("vector.branch");
            let expected = v["expected_satisfier_hex"]
                .as_str()
                .expect("vector.expected_satisfier_hex");
            let got = hex::encode(actual(kind, branch));
            assert_eq!(
                got, expected,
                "satisfier byte drift for {kind}/{branch}: Rust assemble_noncustodial_satisfier no longer matches tests/fixtures/satisfier_golden.json (and therefore the frontend buildSatisfier). Regenerate via scripts/gen-satisfier-golden.mjs and update BOTH emitters if intentional."
            );
            checked += 1;
        }
        // Every kind+branch the non-custodial assembler supports must be covered by the fixture.
        assert_eq!(
            checked, 23,
            "expected 23 golden satisfier vectors, checked {checked}"
        );
    }

    /// CROSS-LANGUAGE REDEEM (LOCK) GOLDEN PARITY (the consensus-critical lock-path gate).
    ///
    /// Sibling of satisfier_golden_cross_language_parity, but for the LOCK side. The redeem
    /// (lock) builder golden tests/fixtures/redeem_golden.json was previously only checked
    /// JS-side (frontend composer.redeem.test.js, which composes atomic leaves). This pins the
    /// REAL Rust redeem_* builders to that SAME shared fixture, so any byte drift on EITHER side
    /// fails CI. The fixture was captured from the live /api/covenant/p2sh/prepare-deploy on
    /// testnet-12, i.e. the real Rust ScriptBuilder output.
    ///
    /// Mapping (fixed_inputs xonly/p1/p2/hash/lock_daa/rcsv_seq feed the production builders):
    ///   leaves.singlesig                       = redeem_singlesig(xonly)
    ///   leaves.hashlock                        = redeem_hashlock(hash, xonly)
    ///   leaves.timelock                        = redeem_timelock(lock_daa, xonly)
    ///   leaves.rcsv                            = redeem_relative_timelock(rcsv_seq, xonly)
    ///   composites.htlc_OR_hashlock_timelock   = redeem_htlc(hash, xonly, lock_daa, xonly)
    ///   composites.channel_OR_AND_p1p2_timelock_p1 = redeem_channel(p1, p2, lock_daa)
    /// (the htlc composite reuses xonly for both receiver and sender; the channel backstop
    /// timelock uses p1, matching the JS composer.redeem.test.js vectors.)
    #[test]
    fn redeem_golden_cross_language_parity() {
        let fixture_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("redeem_golden.json");
        let raw = std::fs::read_to_string(&fixture_path)
            .unwrap_or_else(|e| panic!("read redeem golden {}: {e}", fixture_path.display()));
        let doc: serde_json::Value =
            serde_json::from_str(&raw).expect("redeem golden fixture is valid JSON");

        let fi = &doc["fixed_inputs"];
        let read32 = |key: &str| -> [u8; 32] {
            let h = fi[key]
                .as_str()
                .unwrap_or_else(|| panic!("fixed_inputs.{key} missing"));
            let v = hex::decode(h).unwrap_or_else(|_| panic!("fixed_inputs.{key} not hex"));
            assert_eq!(v.len(), 32, "fixed_inputs.{key} must be 32 bytes");
            let mut a = [0u8; 32];
            a.copy_from_slice(&v);
            a
        };
        let read_u64 = |key: &str| -> u64 {
            fi[key]
                .as_u64()
                .unwrap_or_else(|| panic!("fixed_inputs.{key} must be a u64"))
        };
        let xonly = read32("xonly");
        let hash_of_ab32 = read32("hash_of_ab32");
        let p1 = read32("p1");
        let p2 = read32("p2");
        let lock_daa = read_u64("lock_daa");
        let rcsv_seq = read_u64("rcsv_seq");

        // Each leaf/composite the JS golden pins, regenerated by the production Rust builder.
        let expect = |path: &[&str]| -> String {
            let mut node = &doc;
            for p in path {
                node = &node[*p];
            }
            node.as_str()
                .unwrap_or_else(|| panic!("redeem golden missing {}", path.join(".")))
                .to_string()
        };

        // Leaves.
        assert_eq!(
            hex::encode(redeem_singlesig(&xonly).unwrap()),
            expect(&["leaves", "singlesig"]),
            "redeem_singlesig byte drift vs tests/fixtures/redeem_golden.json (and the JS composer leaf)"
        );
        assert_eq!(
            hex::encode(redeem_hashlock(&hash_of_ab32, &xonly).unwrap()),
            expect(&["leaves", "hashlock"]),
            "redeem_hashlock byte drift vs tests/fixtures/redeem_golden.json"
        );
        assert_eq!(
            hex::encode(redeem_timelock(lock_daa, &xonly).unwrap()),
            expect(&["leaves", "timelock"]),
            "redeem_timelock byte drift vs tests/fixtures/redeem_golden.json (add_lock_time operand)"
        );
        assert_eq!(
            hex::encode(redeem_relative_timelock(rcsv_seq, &xonly).unwrap()),
            expect(&["leaves", "rcsv"]),
            "redeem_relative_timelock byte drift vs tests/fixtures/redeem_golden.json"
        );

        // Composites: htlc = OR(hashlock, timelock); channel = OR(AND(p1, p2), timelock p1).
        assert_eq!(
            hex::encode(redeem_htlc(&hash_of_ab32, &xonly, lock_daa, &xonly).unwrap()),
            expect(&["composites", "htlc_OR_hashlock_timelock"]),
            "redeem_htlc byte drift vs tests/fixtures/redeem_golden.json (IF/ELSE ladder)"
        );
        assert_eq!(
            hex::encode(redeem_channel(&p1, &p2, lock_daa).unwrap()),
            expect(&["composites", "channel_OR_AND_p1p2_timelock_p1"]),
            "redeem_channel byte drift vs tests/fixtures/redeem_golden.json (AND verify-form + OR)"
        );
    }

    /// CANONICAL SIGHASH GOLDEN (Rust side). The schnorr sighash for a covenant spend is the
    /// consensus value that decides which signatures the node accepts; it was previously not
    /// cross-checked Rust<->browser (the JS wasm test mocks it). This pins the backend
    /// calc_schnorr_signature_hash over a FIXED, deterministic native-subnetwork covenant spend
    /// to tests/fixtures/sighash_vector.json. A later frontend task asserts the browser wasm
    /// path produces the SAME 32-byte sighash over the SAME fixed spend, making this the
    /// canonical interop anchor. See docs/SIGHASH_PARITY.md for the empty-payload divergence
    /// (this fixture deliberately uses the NON-empty payload both stacks already agree on).
    ///
    /// The fixed spend (documented in the fixture's _generation): one input spending a P2SH
    /// singlesig covenant over the fixed xonly key, one output to a fixed destination script,
    /// lock_time 0, sequence 0, native subnetwork, gas 0, and the backend non-empty spend
    /// payload marker "covex-p2sh-spend". The UTXO entry script_public_key is the P2SH wrapper
    /// of the redeem (exactly what calc_schnorr_signature_hash commits to for a P2SH spend).
    /// All values are pinned in the fixture; the test rebuilds the tx and asserts the 32-byte
    /// sighash hex equals the committed value.
    #[test]
    fn sighash_vector_matches_committed_golden() {
        let fixture_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("sighash_vector.json");
        let raw = std::fs::read_to_string(&fixture_path)
            .unwrap_or_else(|e| panic!("read sighash vector {}: {e}", fixture_path.display()));
        let doc: serde_json::Value =
            serde_json::from_str(&raw).expect("sighash vector fixture is valid JSON");
        let s = &doc["spend"];
        let get_str = |v: &serde_json::Value, k: &str| -> String {
            v[k].as_str()
                .unwrap_or_else(|| panic!("sighash vector spend.{k} missing"))
                .to_string()
        };
        let get_u64 = |v: &serde_json::Value, k: &str| -> u64 {
            v[k].as_u64()
                .unwrap_or_else(|| panic!("sighash vector spend.{k} must be a u64"))
        };

        // Redeem: P2SH singlesig over the fixed xonly key. Rebuild it from the fixed pubkey so
        // the test exercises the real redeem_singlesig builder, then assert it matches the
        // fixture pinned redeem hex (defense against an accidental fixture edit).
        let xonly_v = hex::decode(get_str(s, "redeem_singlesig_xonly")).expect("xonly hex");
        assert_eq!(xonly_v.len(), 32, "redeem_singlesig_xonly must be 32 bytes");
        let mut xonly = [0u8; 32];
        xonly.copy_from_slice(&xonly_v);
        let redeem = redeem_singlesig(&xonly).unwrap();
        assert_eq!(
            hex::encode(&redeem),
            get_str(s, "redeem_hex"),
            "sighash vector redeem_hex no longer matches redeem_singlesig(xonly)"
        );
        let p2sh_spk = p2sh_script_pubkey(&redeem);

        // Input outpoint (pinned txid + index).
        let txid_v = hex::decode(get_str(s, "input_txid")).expect("input_txid hex");
        assert_eq!(txid_v.len(), 32, "input_txid must be 32 bytes");
        let mut txid_bytes = [0u8; 32];
        txid_bytes.copy_from_slice(&txid_v);
        let transaction_id = kaspa_consensus_core::tx::TransactionId::from_bytes(txid_bytes);
        let input_index = get_u64(s, "input_index") as u32;
        let sequence = get_u64(s, "input_sequence");
        let sig_op_count = get_u64(s, "input_sig_op_count") as u8;

        let inputs = vec![TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id,
                index: input_index,
            },
            signature_script: vec![],
            sequence,
            sig_op_count,
        }];

        // Output: fixed value to a fixed destination script (version + script bytes pinned).
        let out_value = get_u64(s, "output_value");
        let dest_script_v =
            hex::decode(get_str(s, "output_script_hex")).expect("output_script hex");
        let dest_script_version = get_u64(s, "output_script_version") as u16;
        let dest_script =
            ScriptPublicKey::new(dest_script_version, ScriptVec::from_slice(&dest_script_v));
        let outputs = vec![TransactionOutput {
            value: out_value,
            script_public_key: dest_script,
        }];

        let payload = get_str(s, "payload_utf8").into_bytes();
        assert_eq!(
            payload,
            hex::decode(get_str(s, "payload_hex")).expect("payload_hex"),
            "sighash vector payload_utf8 and payload_hex disagree"
        );
        let lock_time = get_u64(s, "lock_time");
        let gas = get_u64(s, "gas");

        let unsigned = Transaction::new_non_finalized(
            0,
            inputs,
            outputs,
            lock_time,
            SubnetworkId::from_bytes([0u8; 20]), // native subnetwork
            gas,
            payload,
        );
        let utxo_amount = get_u64(s, "utxo_amount");
        let utxo_block_daa = get_u64(s, "utxo_block_daa_score");
        let entries = vec![UtxoEntry {
            amount: utxo_amount,
            script_public_key: p2sh_spk,
            block_daa_score: utxo_block_daa,
            is_coinbase: false,
        }];
        let signable = SignableTransaction::with_entries(unsigned, entries);

        let mut reused = SigHashReusedValues::new();
        let sig_hash =
            calc_schnorr_signature_hash(&signable.as_verifiable(), 0, SIG_HASH_ALL, &mut reused);
        let got = hex::encode(sig_hash.as_bytes());
        let expected = doc["expected_sighash_hex"]
            .as_str()
            .expect("expected_sighash_hex missing");
        assert_eq!(
            got, expected,
            "schnorr sighash drift for the canonical covenant spend: backend \
             calc_schnorr_signature_hash no longer matches tests/fixtures/sighash_vector.json. \
             If intentional, regenerate the fixture AND re-assert the browser path against it \
             (see docs/SIGHASH_PARITY.md)."
        );
    }
    // The dust-floor guard on the flat-fee P2SH spend. The single output is amount - TX_FEE and
    // must clear DUST_THRESHOLD; otherwise the node rejects the tx (and a sub-dust output would
    // be unspendable). This is the exact predicate the spend handler uses before broadcasting.
    fn spend_output_too_small(amount: u64) -> bool {
        amount <= TX_FEE || amount - TX_FEE < DUST_THRESHOLD
    }

    #[test]
    fn flat_fee_spend_rejects_sub_dust_outputs() {
        // At or below the fee: nothing left to pay out.
        assert!(spend_output_too_small(0));
        assert!(spend_output_too_small(TX_FEE));
        // Above the fee but the remainder is still below the dust floor.
        assert!(spend_output_too_small(TX_FEE + DUST_THRESHOLD - 1));
        // Exactly fee + dust floor is the first acceptable amount.
        assert!(!spend_output_too_small(TX_FEE + DUST_THRESHOLD));
        assert!(!spend_output_too_small(1_000_000_000));
    }

    // ─────────────── on-chain test safety interlock ───────────────
    //
    // The three #[ignore]d proof-settled on-chain tests that used to live here went with their
    // covenant kinds on 2026-09-07, and the two helpers that only they called (the network
    // reader and the dev-key/address binding check) went with them rather than being silenced
    // with an allow. The consensus-level covenant tests that remain live under covenant/ and
    // carry their own interlock.
    //
    // What stays is the DECISION this interlock is built around, and the ceiling it enforces.
    // Both are still exercised by the tests below, and both still matter: any future on-chain
    // test reaches for them rather than restating the rule. Two independent things must be true
    // before a single satoshi can move, and neither has a default that says yes.

    /// Refuse to spend unless a human deliberately said so, in words, for this network.
    ///
    /// Returns false when the test should SKIP. An unset variable is a skip, never a spend: the
    /// failure mode of a forgotten variable must be "nothing happened", not "money moved".
    /// Mainnet needs its own separate acknowledgement, so a value set once for a cheap network
    /// cannot silently authorise the expensive one.
    /// The DECISION, pure. Separated from the environment on purpose: a guard whose logic can
    /// only be exercised by mutating process-wide state cannot be graded by a parallel test
    /// suite, so the test would end up restating the rule and silently drifting from it. This is
    /// the function the tests actually call.
    fn onchain_spend_authorised_with(ack: &str, mainnet_ack: &str, network: &str) -> bool {
        if ack.trim() != "yes-run-onchain-tests" {
            return false;
        }
        if is_mainnet(network) && mainnet_ack.trim() != "i-understand-this-spends-real-kas" {
            return false;
        }
        true
    }

    /// The most sompi an on-chain test may put at risk (stake + spend fee), asserted BEFORE any
    /// signature happens. Default 0.06 KAS: just above the tests' own 0.05 stake + 0.01 fee, so
    /// the suite runs unchanged while a fat-fingered stake or a tampered constant refuses
    /// instead of reaching for a real balance. COVEX_ONCHAIN_TEST_MAX_SOMPI raises it for a
    /// deliberately larger run; garbage in the variable falls back to the small default, never
    /// to "unlimited".
    fn onchain_spend_ceiling_sompi() -> u64 {
        std::env::var("COVEX_ONCHAIN_TEST_MAX_SOMPI")
            .ok()
            .and_then(|v| v.trim().parse::<u64>().ok())
            .unwrap_or(6_000_000)
    }

    /// The P2PK address a secret key ACTUALLY controls, on a given network.
    ///
    /// This exists because the comment beside the old `let dev_addr = ...DEV_WALLET_1_ADDRESS_TN12`
    /// read "Sanity: the key derives the expected dev address (P2PK)" while the code simply
    /// assigned a constant. Nothing derived anything and nothing compared anything. A wrong key in
    /// the environment would build and sign transactions against an address it does not control,
    /// which on mainnet means constructing real spends on a false assumption.
    fn p2pk_address_for(seckey: &[u8; 32], network: &str) -> Result<String, String> {
        let xonly = xonly_from_seckey(seckey)?;
        Ok(Address::new(
            prefix_for_network(network),
            kaspa_addresses::Version::PubKey,
            &xonly,
        )
        .to_string())
    }

    /// M13: Covex must never invent an oracle key.
    ///
    /// "Covex holds no oracle key" is the product's central claim: it is in
    /// CONTRIBUTING.md, in the catalog copy, and in this function's own doc comment. A hostile
    /// critic replaced the error arm below with `Ok([0x02u8; 32])` on 2026-08-10, so every oracle
    /// covenant deployed without an explicit resolver would have locked to a key baked into the
    /// binary, a covenant Covex could never release, and ALL 309 SHIPPED TESTS PASSED.
    ///
    /// There is a boot-time guard for COVEX_ORACLE_KEY and REFEREE_KEY in the environment, and it
    /// is tested. Nothing asserted that the BUILDER refuses to make a key up. This does.
    #[test]
    fn covex_never_invents_an_oracle_key() {
        // Absent, empty, and whitespace-only must all be hard errors, never a default key.
        for absent in [None, Some(String::new()), Some("   ".to_string())] {
            let got = resolve_oracle_xonly(&absent);
            assert!(
                got.is_err(),
                "an absent resolver key must be a build-time error, never a server-held default"
            );
            let msg = got.unwrap_err();
            assert!(
                msg.contains("oracle_pubkey_hex") && msg.contains("Covex holds no oracle key"),
                "the error must name what the caller has to supply and why: {msg}"
            );
        }

        // An explicit key is still honoured, or the assertion above would pass on a function
        // that simply always fails.
        let explicit = "aa".repeat(32);
        let ok = resolve_oracle_xonly(&Some(explicit.clone())).expect("explicit key accepted");
        assert_eq!(ok, [0xAAu8; 32]);

        // And a malformed key is refused rather than silently padded or truncated.
        assert!(resolve_oracle_xonly(&Some("aabb".to_string())).is_err());
        assert!(resolve_oracle_xonly(&Some("zz".repeat(32))).is_err());
    }

    /// VERIFY THE VERIFIER. The interlock above is the only thing standing between `cargo test`
    /// and a real mainnet spend, so it is graded here rather than trusted. These run in the normal
    /// suite: they never touch a node and never move anything.
    #[test]
    fn onchain_spend_stays_refused_without_an_explicit_acknowledgement() {
        // The REAL predicate, not a copy of it. onchain_spend_authorised is a thin env reader
        // over this function, so breaking the rule breaks this test.
        let decide = onchain_spend_authorised_with;

        // Unset is a SKIP, never a spend. A forgotten variable must mean nothing happened.
        assert!(!decide("", "", "mainnet"));
        assert!(!decide("", "", "testnet-12"));
        // A near miss is still a refusal: no prefix matching, no truthiness, no "1"/"true".
        for near in [
            "yes",
            "true",
            "1",
            "YES-RUN-ONCHAIN-TESTS",
            "yes-run-onchain-test",
        ] {
            assert!(
                !decide(near, "i-understand-this-spends-real-kas", "mainnet"),
                "{near}"
            );
        }
        // The generic acknowledgement alone must NOT authorise mainnet.
        assert!(!decide("yes-run-onchain-tests", "", "mainnet"));
        assert!(!decide("yes-run-onchain-tests", "yes", "mainnet"));
        // Both, exactly, and only then.
        assert!(decide(
            "yes-run-onchain-tests",
            "i-understand-this-spends-real-kas",
            "mainnet"
        ));
        // And every mainnet spelling is caught, because is_mainnet is prefix-based on purpose.
        assert!(!decide("yes-run-onchain-tests", "", "mainnet-foo"));
    }

    /// The at-risk ceiling: small by default, raised only by an explicit variable, and garbage
    /// falls back to the small default rather than to "unlimited". Env-owning, so it takes the
    /// shared lock like every other test that mutates process state.
    #[test]
    fn onchain_spend_ceiling_defaults_small_and_never_falls_open() {
        let _guard = DEPLOY_GATE_ENV_TEST_LOCK.lock().unwrap();
        std::env::remove_var("COVEX_ONCHAIN_TEST_MAX_SOMPI");
        assert_eq!(
            onchain_spend_ceiling_sompi(),
            6_000_000,
            "unset -> the small default"
        );
        std::env::set_var("COVEX_ONCHAIN_TEST_MAX_SOMPI", "250000000");
        assert_eq!(
            onchain_spend_ceiling_sompi(),
            250_000_000,
            "explicit raise honoured"
        );
        std::env::set_var("COVEX_ONCHAIN_TEST_MAX_SOMPI", "not-a-number");
        assert_eq!(
            onchain_spend_ceiling_sompi(),
            6_000_000,
            "garbage must fall back to the SMALL default, never fall open"
        );
        std::env::set_var("COVEX_ONCHAIN_TEST_MAX_SOMPI", "-5");
        assert_eq!(
            onchain_spend_ceiling_sompi(),
            6_000_000,
            "negative is garbage too"
        );
        std::env::remove_var("COVEX_ONCHAIN_TEST_MAX_SOMPI");
    }

    /// A key must control the address the test intends to spend from, and the check must be a
    /// real derivation rather than a comment describing one.
    #[test]
    fn a_key_derives_its_own_address_and_a_different_key_does_not() {
        let k1 = test_keypair(0xA1).secret_key().secret_bytes();
        let k2 = test_keypair(0xA2).secret_key().secret_bytes();

        let a1 = p2pk_address_for(&k1, "mainnet").expect("derive");
        let a2 = p2pk_address_for(&k2, "mainnet").expect("derive");
        assert_ne!(a1, a2, "two different keys must not derive one address");
        assert!(a1.starts_with("kaspa:"), "mainnet address prefix, got {a1}");

        // The same key on a testnet must NOT produce the mainnet string, or the binding check
        // would pass against the wrong chain's address.
        let t1 = p2pk_address_for(&k1, "testnet-12").expect("derive");
        assert_ne!(a1, t1);
        assert!(t1.starts_with("kaspatest:"), "testnet prefix, got {t1}");

        // Derivation is deterministic, so the binding assertion cannot be flaky.
        assert_eq!(a1, p2pk_address_for(&k1, "mainnet").unwrap());
    }

    /// The network default is mainnet, because mainnet is the product.
    #[test]
    fn onchain_tests_default_to_mainnet() {
        // Restated rather than calling the env-reading helper, for the same anti-race reason.
        fn pick(v: Option<&str>) -> String {
            v.map(|x| x.trim().to_string())
                .filter(|x| !x.is_empty())
                .unwrap_or_else(|| "mainnet".to_string())
        }
        assert_eq!(pick(None), "mainnet");
        assert_eq!(pick(Some("")), "mainnet");
        assert_eq!(pick(Some("   ")), "mainnet");
        assert_eq!(pick(Some("testnet-12")), "testnet-12");
    }

    /// The dev wallet selector must never resolve an unknown network to a testnet identity.
    #[test]
    fn dev_wallet_selection_fails_toward_mainnet() {
        use crate::dev_wallets as dw;
        assert_eq!(
            dw::dev_wallet_1_for_network("mainnet"),
            dw::DEV_WALLET_1_ADDRESS_MAINNET
        );
        assert_eq!(
            dw::dev_wallet_1_for_network("testnet-12"),
            dw::DEV_WALLET_1_ADDRESS_TN12
        );
        assert_eq!(
            dw::dev_wallet_1_for_network("testnet-10"),
            dw::DEV_WALLET_1_ADDRESS_TN10
        );
        // An unrecognised or empty string resolves to MAINNET, never to a testnet wallet.
        for unknown in ["", "devnet", "simnet", "mainnet-foo", "garbage"] {
            assert_eq!(
                dw::dev_wallet_1_for_network(unknown),
                dw::DEV_WALLET_1_ADDRESS_MAINNET,
                "unknown network {unknown} must not resolve to a testnet identity"
            );
        }
        // The three published addresses must be distinct, or the binding check proves nothing.
        assert_ne!(
            dw::DEV_WALLET_1_ADDRESS_MAINNET,
            dw::DEV_WALLET_2_ADDRESS_MAINNET
        );
        assert_ne!(
            dw::DEV_WALLET_1_ADDRESS_MAINNET,
            dw::DEV_WALLET_1_ADDRESS_TN12
        );
        assert!(dw::DEV_WALLET_1_ADDRESS_MAINNET.starts_with("kaspa:"));
        assert!(dw::DEV_WALLET_2_ADDRESS_MAINNET.starts_with("kaspa:"));
    }

    #[test]
    fn mainnet_foo_is_treated_as_mainnet_by_every_gate() {
        // The single helper itself.
        assert!(is_mainnet("mainnet"), "exact mainnet");
        assert!(is_mainnet("mainnet-1"), "mainnet-1");
        assert!(
            is_mainnet("mainnet-foo"),
            "crafted mainnet-foo must be mainnet (fail-closed)"
        );
        assert!(!is_mainnet("testnet-10"), "tn10 is not mainnet");
        assert!(!is_mainnet("testnet-12"), "tn12 is not mainnet");
        // Address prefix: a mainnet-ish string must yield the Mainnet prefix (never a testnet addr).
        assert_eq!(
            prefix_for_network("mainnet-foo"),
            Prefix::Mainnet,
            "prefix gate"
        );
        assert_eq!(
            prefix_for_network("testnet-12"),
            Prefix::Testnet,
            "tn prefix"
        );
        // The oracle freeze both deploy handlers share: mainnet-foo refuses every oracle kind.
        assert!(
            oracle_kinds_frozen_on_mainnet("mainnet-foo", "oracle_enforced").is_err(),
            "oracle freeze on mainnet-foo"
        );
        // The non-custodial KEYSTONE: a raw private key on a mainnet-foo network is refused (the
        // exact-match bypass this whole piece closes). use_dev_mode=false, non-empty key.
        let raw_key_hex = "11".repeat(32);
        assert!(
            resolve_signing_key("mainnet-foo", "kaspa:qtest", &raw_key_hex, false).is_err(),
            "raw mainnet-foo key must be refused by the keystone"
        );
        // And dev mode on mainnet-foo is refused too.
        assert!(
            resolve_signing_key("mainnet-foo", "kaspa:qtest", "", true).is_err(),
            "dev mode on mainnet-foo must be refused"
        );
    }

    fn spend_request_for_signing_gate(network: &str) -> P2shSpendRequest {
        P2shSpendRequest {
            network: network.to_string(),
            deploy_tx_id: "00".repeat(32),
            private_key_hex: String::new(),
            use_dev_mode: false,
            destination_addr: "kaspa:qtest".to_string(),
            preimage_hex: None,
            signer_keys_hex: None,
            htlc_mode: None,
            channel_mode: None,
            timedecay_mode: None,
            select_mode: None,
            redeem_script_hex: None,
            redeem_kind: None,
            outpoint_index: None,
        }
    }

    #[test]
    fn p2sh_spend_rejects_every_server_signing_input_on_mainnet() {
        for network in ["mainnet", "mainnet-1", "mainnet-foo"] {
            let mut dev_mode = spend_request_for_signing_gate(network);
            dev_mode.use_dev_mode = true;
            assert!(
                reject_mainnet_server_signing(&dev_mode).is_err(),
                "dev mode must be rejected on {network}"
            );

            let mut single_key = spend_request_for_signing_gate(network);
            single_key.private_key_hex = "11".repeat(32);
            assert!(
                reject_mainnet_server_signing(&single_key).is_err(),
                "private_key_hex must be rejected on {network}"
            );

            let mut signer_keys = spend_request_for_signing_gate(network);
            signer_keys.signer_keys_hex = Some(vec!["22".repeat(32), "33".repeat(32)]);
            assert!(
                reject_mainnet_server_signing(&signer_keys).is_err(),
                "signer_keys_hex must be rejected on {network}"
            );

            let mut combined = spend_request_for_signing_gate(network);
            combined.use_dev_mode = true;
            combined.private_key_hex = "44".repeat(32);
            combined.signer_keys_hex = Some(vec!["55".repeat(32)]);
            assert!(
                reject_mainnet_server_signing(&combined).is_err(),
                "dev mode plus raw keys must be rejected on {network}"
            );
        }

        let clean = spend_request_for_signing_gate("mainnet");
        assert!(reject_mainnet_server_signing(&clean).is_ok());

        let mut testnet = spend_request_for_signing_gate("testnet-10");
        testnet.use_dev_mode = true;
        testnet.private_key_hex = "66".repeat(32);
        testnet.signer_keys_hex = Some(vec!["77".repeat(32)]);
        assert!(reject_mainnet_server_signing(&testnet).is_ok());
    }

    /// The oracle freeze is the ONE mainnet gate the deploy handlers apply to the co-sign kinds,
    /// so it must classify every mainnet spelling as mainnet (prefix, never equality) and every
    /// oracle kind spelling as an oracle kind (prefix, never equality), while leaving the
    /// deterministic primitives and every testnet open. Ported from the prefix-variant test of
    /// the proof-setup gate that went with the on-chain proof kinds (2026-09-07): the
    /// freeze it used to duplicate is now the only thing between a mainnet deploy and a
    /// resolver-keyed payout path.
    #[test]
    fn oracle_freeze_covers_every_mainnet_prefix_variant_and_kind_spelling() {
        for net in ["mainnet", "mainnet-1", "mainnet-foo", "mainnetx"] {
            for kind in [
                "oracle_enforced",
                "oracle_escrow",
                "oracle_enforced_refundable",
                "oracle_escrow_refundable",
                "oracle_escrow_refundable:720",
                " oracle_enforced ",
                "oracle",
            ] {
                let r = oracle_kinds_frozen_on_mainnet(net, kind);
                assert!(r.is_err(), "'{kind}' on '{net}' must be frozen (got {r:?})");
                let msg = r.unwrap_err();
                assert!(
                    msg.contains("frozen on mainnet") && msg.contains(kind.trim()),
                    "the refusal must name the freeze and the kind: {msg}"
                );
            }
            for kind in [
                "singlesig",
                "hashlock",
                "timelock:1000",
                "multisig",
                "htlc",
                "rcsv:144",
                "binary_oracle_select",
                "escrow_bound:720",
                "winner_bound",
                "",
            ] {
                assert!(
                    oracle_kinds_frozen_on_mainnet(net, kind).is_ok(),
                    "'{kind}' has no resolver in its payout path and must stay deployable on '{net}'"
                );
            }
        }
        for net in ["testnet-10", "testnet-12", "devnet", "simnet", ""] {
            for kind in ["oracle_enforced", "oracle_escrow_refundable:720"] {
                assert!(
                    oracle_kinds_frozen_on_mainnet(net, kind).is_ok(),
                    "'{kind}' must stay open off mainnet ('{net}')"
                );
            }
        }
    }

    /// BOTH deploy handlers must call the shared freeze, and call it BEFORE the redeem parser
    /// runs (a freeze after the parser is a freeze after the fact). Graded against the shipping
    /// source text, the same way this crate pins its other money-path claims: a refactor
    /// that drops the call from one handler, or moves it below the parser, fails the test run
    /// rather than silently making one path weaker than the other.
    #[test]
    fn both_deploy_handlers_apply_the_shared_oracle_freeze_before_parsing() {
        let src = include_str!("covenant_builder.rs");
        let call = "oracle_kinds_frozen_on_mainnet(&req.network, &req.redeem.kind)";
        for (handler, parser) in [
            (
                "pub async fn p2sh_deploy_handler(",
                "parse_redeem_spec(&req.redeem",
            ),
            (
                "pub async fn prepare_deploy_handler(",
                "build_redeem_from_spec(&req.redeem",
            ),
        ] {
            let start = src
                .find(handler)
                .unwrap_or_else(|| panic!("{handler} not found in the shipping source"));
            let body = &src[start..];
            let call_at = body
                .find(call)
                .unwrap_or_else(|| panic!("{handler} does not apply {call}"));
            let parse_at = body
                .find(parser)
                .unwrap_or_else(|| panic!("{handler} does not reach {parser}"));
            assert!(
                call_at < parse_at,
                "{handler} must apply the shared oracle freeze BEFORE it parses the redeem spec"
            );
        }
    }

    // ── PIECE 3: KIP-10 output-binding covenants (WinnerTakesAllBound / EscrowBound) ──────────────

    /// push_p2pk_spk must produce EXACTLY the version-prefixed scriptPublicKey byte string that the
    /// on-chain OpTxOutputSpk (0xc3) pushes for a standard P2PK output, pinned to the on-chain TN12
    /// GOLDEN VECTOR in docs/KIP10_DETERMINISTIC_COVENANTS_SPEC.md section 4 (resolved 2026-06-25 by
    /// spend 0e10765e...; the with-length and bare-script forms were consensus-rejected). The form
    /// is [version_u16_LE=0x0000][0x20][xonly 32][0xac] = 36 script bytes, pushed via OpData (0x24).
    /// This is THE load-bearing interop anchor: if these bytes are wrong, the OpEqual against the
    /// real output spk never matches and the covenant is unspendable (or, far worse if it were the
    /// other way, mis-bound). The push includes the canonical OpData36 (0x24) length prefix.
    #[test]
    fn push_p2pk_spk_matches_onchain_golden_vector() {
        let xonly = hex::decode("d83d04fa71379caea93eb11ebb6ba62f629ac05384a4c5bc7a7e165ff9b1d02d")
            .unwrap();
        let mut x = [0u8; 32];
        x.copy_from_slice(&xonly);
        let mut out = Vec::new();
        push_p2pk_spk(&mut out, &x).unwrap();
        // The spk bytes the opcode pushes (no length prefix): 000020<xonly>ac (36 bytes).
        let expected_spk =
            hex::decode("000020d83d04fa71379caea93eb11ebb6ba62f629ac05384a4c5bc7a7e165ff9b1d02dac")
                .unwrap();
        assert_eq!(expected_spk.len(), 36, "golden spk must be 36 bytes");
        // push_p2pk_spk emits a CANONICAL data push of those 36 bytes: OpData36 (0x24) then the spk.
        assert_eq!(
            out[0], 0x24,
            "must be an OpData36 canonical push (36 = 0x24)"
        );
        assert_eq!(
            &out[1..],
            &expected_spk[..],
            "pushed spk must equal the on-chain golden vector"
        );
    }

    /// The winner-bound A2 redeem must contain, IN ORDER, the KIP-10 binding opcode sequence that
    /// enforces WHO IS PAID: the exactly-one-input bind (OpTxInputCount NUM(1) OpNumEqualVerify -
    /// the equal-value sweep defense, critic F3), the exactly-one-output bind (OpTxOutputCount
    /// NUM(1) OpNumEqualVerify - the skim defense), the amount bind (OpTxInputIndex OpTxInputAmount
    /// PUSH(fee) OpSub NUM(0) OpTxOutputAmount OpNumEqualVerify), and the recipient bind (NUM(0)
    /// OpTxOutputSpk PUSH(P2PK_SPK(winner)) OpEqualVerify), then PUSH(winner) OpCheckSig.
    #[test]
    fn winner_bound_a2_emits_the_kip10_binding_opcodes_in_order() {
        let winner = [0x55u8; 32];
        let fee = 10_000u64;
        let r = redeem_winner_takes_all_bound(&winner, fee, true).unwrap();

        // Input-count sweep defense FIRST (critic F3), then the output-count skim defense (spec R2).
        assert_eq!(
            r[0], OP_TX_INPUT_COUNT,
            "must open with OpTxInputCount (0xb3)"
        );
        assert_eq!(r[1], 0x51, "NUM(1) is OP_1 (0x51)");
        assert_eq!(
            r[2], OP_NUM_EQUAL_VERIFY,
            "exactly-one-input bind via OpNumEqualVerify"
        );
        assert_eq!(r[3], OP_TX_OUTPUT_COUNT, "then OpTxOutputCount (0xb4)");
        assert_eq!(r[4], 0x51, "NUM(1) is OP_1 (0x51)");
        assert_eq!(
            r[5], OP_NUM_EQUAL_VERIFY,
            "exactly-one-output bind via OpNumEqualVerify"
        );
        // Then the amount + spk introspection opcodes must all be present in order.
        let idx = |op: u8| r.iter().position(|&b| b == op).expect("opcode present");
        let p_in_idx = idx(OP_TX_INPUT_INDEX);
        let p_in_amt = idx(OP_TX_INPUT_AMOUNT);
        let p_sub = idx(OP_SUB_BYTE);
        let p_out_amt = idx(OP_TX_OUTPUT_AMOUNT);
        let p_out_spk = idx(OP_TX_OUTPUT_SPK);
        assert!(p_in_idx < p_in_amt, "OpTxInputIndex before OpTxInputAmount");
        assert!(
            p_in_amt < p_sub,
            "OpTxInputAmount before OpSub (amount - fee)"
        );
        assert!(p_sub < p_out_amt, "OpSub before OpTxOutputAmount");
        assert!(p_out_amt < p_out_spk, "amount bind before the spk bind");
        // The winner P2PK spk bytes must be embedded (so the recipient is BOUND).
        let mut spk = Vec::new();
        push_p2pk_spk(&mut spk, &winner).unwrap();
        let spk_payload = &spk[1..]; // drop the OpData36 length byte.
        assert!(
            r.windows(spk_payload.len()).any(|w| w == spk_payload),
            "the winner P2PK spk must be embedded so OpEqual binds the recipient"
        );
        // A2 ends in the winner OpCheckSig.
        assert_eq!(
            *r.last().unwrap(),
            OpCheckSig,
            "A2 winner_bound ends in OpCheckSig"
        );
        // sig_op_count parity: winner_bound:1 -> 1.
        assert_eq!(
            SpendKind::parse("winner_bound:1").unwrap().sig_op_count(),
            1,
            "A2 winner_bound has one sig op"
        );
        // A1 (pure binding) ends in OpEqual and has ZERO sig ops.
        let a1 = redeem_winner_takes_all_bound(&winner, fee, false).unwrap();
        assert_eq!(
            *a1.last().unwrap(),
            OP_EQUAL_BYTE,
            "A1 winner_bound ends in OpEqual"
        );
        assert_eq!(
            SpendKind::parse("winner_bound:0").unwrap().sig_op_count(),
            0,
            "A1 winner_bound has zero sig ops"
        );
    }

    /// THE LOAD-BEARING NEGATIVE TEST (output binding = who-is-paid enforcement). A redeem bound to
    /// winner A and a redeem bound to winner B must differ ONLY in the embedded P2PK spk + winner
    /// pushes, and the bound bytes are the recipient's OWN spk - so a spend that redirects/skims the
    /// output to a DIFFERENT recipient pushes a DIFFERENT spk for OpTxOutputSpk to compare against,
    /// which the baked OpEqual/OpEqualVerify rejects. We prove this at the byte level (the production
    /// kaspa-txscript 0.15 engine CANNOT execute the 0xb4/0xc2/0xc3 opcodes - it maps them as
    /// OpUnknown* / InvalidOpcode - so a local TxScriptEngine run is NOT a valid oracle for KIP-10;
    /// see the engine-rejects-introspection test below). The full consensus skim-rejection is proven
    /// by the on-chain TN12 golden vector (spec sections 1/4/7-8 R1) and is re-runnable as the
    /// section-7 e2e once COVEX_KIP10_BOUND_ENABLED is set. The amount bind is analogous: a wrong
    /// output amount fails OpNumEqualVerify against (input - fee).
    #[test]
    fn winner_bound_binds_the_recipient_a_skim_to_another_payee_cannot_match() {
        let winner_a = [0xAAu8; 32];
        let winner_b = [0xBBu8; 32]; // a "skim" recipient (a different payee).
        let fee = 10_000u64;
        let ra = redeem_winner_takes_all_bound(&winner_a, fee, true).unwrap();
        let rb = redeem_winner_takes_all_bound(&winner_b, fee, true).unwrap();
        assert_eq!(ra.len(), rb.len(), "same shape, different bound recipient");

        // The two scripts must differ ONLY where the recipient is embedded (the P2PK spk push that
        // OpTxOutputSpk is compared against, and the trailing OpCheckSig pubkey). Every other byte
        // (the count/amount binding opcodes, the fee) is identical. So the ONLY thing that decides
        // who can be paid is the bound recipient - a redirect to winner_b cannot satisfy ra.
        let diffs: Vec<usize> = ra
            .iter()
            .zip(rb.iter())
            .enumerate()
            .filter(|(_, (x, y))| x != y)
            .map(|(i, _)| i)
            .collect();
        // The recipient appears twice (the bound spk's 32 key bytes + the checksig 32 key bytes).
        assert_eq!(
            diffs.len(),
            64,
            "exactly the 2x32 recipient key bytes differ, nothing else"
        );

        // The bound spk in ra is winner_a's (NOT winner_b's), so an output paying winner_b yields a
        // different OpTxOutputSpk value and the baked OpEqualVerify against winner_a's spk fails.
        let mut spk_a = Vec::new();
        push_p2pk_spk(&mut spk_a, &winner_a).unwrap();
        let mut spk_b = Vec::new();
        push_p2pk_spk(&mut spk_b, &winner_b).unwrap();
        let pa = &spk_a[1..];
        let pb = &spk_b[1..];
        assert!(
            ra.windows(pa.len()).any(|w| w == pa),
            "ra binds winner_a's spk"
        );
        assert!(
            !ra.windows(pb.len()).any(|w| w == pb),
            "ra must NOT contain winner_b's spk (no skim path)"
        );
    }

    /// The escrow-bound redeem must be the IF/IF/ELSE choreography (each payout branch output-bound)
    /// + a CSV refund tail, and each branch must bind its OWN party's spk. sig_op_count = 3.
    #[test]
    fn escrow_bound_has_two_bound_branches_and_a_csv_refund() {
        let a = [0x11u8; 32];
        let b = [0x22u8; 32];
        let refund = [0x33u8; 32];
        let fee = 10_000u64;
        let r = redeem_escrow_bound(&a, &b, fee, 144, &refund).unwrap();
        assert_eq!(r[0], OpIf, "must open with OP_IF");
        assert_eq!(*r.last().unwrap(), OpEndIf, "must close with OP_ENDIF");
        // Both parties' spks bound; the refund key present; a CSV in the refund tail.
        for (label, key) in [("party_a", &a), ("party_b", &b)] {
            let mut spk = Vec::new();
            push_p2pk_spk(&mut spk, key).unwrap();
            let p = &spk[1..];
            assert!(
                r.windows(p.len()).any(|w| w == p),
                "{label} spk must be bound"
            );
        }
        assert!(
            r.windows(32).any(|w| w == refund),
            "refund key must be present"
        );
        assert!(
            r.contains(&OpCheckSequenceVerify),
            "refund branch must use CSV"
        );
        assert!(r.contains(&OpElse), "must have ELSE branches");
        // Two OpTxOutputCount binds (one per payout branch), each a skim defense.
        let count_binds = r.iter().filter(|&&b| b == OP_TX_OUTPUT_COUNT).count();
        assert_eq!(
            count_binds, 2,
            "each payout branch must carry the exactly-one-output skim defense"
        );
        // And two OpTxInputCount binds (one per payout branch), each a sweep defense (critic F3).
        let input_binds = r.iter().filter(|&&b| b == OP_TX_INPUT_COUNT).count();
        assert_eq!(
            input_binds, 2,
            "each payout branch must carry the exactly-one-input sweep defense"
        );
        assert_eq!(
            SpendKind::parse("escrow_bound:144").unwrap().sig_op_count(),
            3,
            "escrow_bound has 3 static sig ops (one per branch)"
        );
    }

    /// CRITIC F3 REGRESSION (the equal-value sweep). The output binding is PER-INPUT: each input's
    /// copy of the script checks outputs[0].amount against ITS OWN inputs[thisIdx].amount. Without
    /// an input-count bind, two equal-value UTXOs at the same bound address could be swept into one
    /// transaction with a single output of (amount - fee): both copies see one output of the right
    /// size, both pass, and a whole UTXO's value becomes miner fee. In the A1 form no signature is
    /// needed, so ANYONE could build that sweep. This test asserts the closure structurally: every
    /// OpTxOutputCount bind in every bound shape is IMMEDIATELY preceded by the byte triple
    /// [OpTxInputCount, OP_1, OpNumEqualVerify], so no output-binding block can exist without its
    /// input-count bind. (The vendored 0.15 engine cannot execute 0xb3/0xb4, so the proof is at the
    /// byte level here and at consensus level in the on-chain e2e; see the honesty-guard test.)
    #[test]
    fn every_bound_output_binding_carries_the_input_count_sweep_defense() {
        let k1 = [0x55u8; 32];
        let k2 = [0x66u8; 32];
        let refund = [0x77u8; 32];
        let fee = 10_000u64;
        let shapes: Vec<(&str, Vec<u8>)> = vec![
            (
                "winner_bound A1",
                redeem_winner_takes_all_bound(&k1, fee, false).unwrap(),
            ),
            (
                "winner_bound A2",
                redeem_winner_takes_all_bound(&k1, fee, true).unwrap(),
            ),
            (
                "escrow_bound",
                redeem_escrow_bound(&k1, &k2, fee, 144, &refund).unwrap(),
            ),
        ];
        for (label, r) in &shapes {
            let out_binds: Vec<usize> = r
                .iter()
                .enumerate()
                .filter(|(_, &b)| b == OP_TX_OUTPUT_COUNT)
                .map(|(i, _)| i)
                .collect();
            assert!(
                !out_binds.is_empty(),
                "{label}: must contain at least one output-count bind"
            );
            for i in out_binds {
                assert!(
                    i >= 3,
                    "{label}: output-count bind at {i} leaves no room for the input-count triple"
                );
                assert_eq!(
                    &r[i - 3..i],
                    &[OP_TX_INPUT_COUNT, 0x51, OP_NUM_EQUAL_VERIFY],
                    "{label}: the bind at {i} must be immediately preceded by \
                     OpTxInputCount OP_1 OpNumEqualVerify (the sweep defense)"
                );
            }
            // Exact parity: one input-count bind per output-count bind, never fewer.
            let n_in = r.iter().filter(|&&b| b == OP_TX_INPUT_COUNT).count();
            let n_out = r.iter().filter(|&&b| b == OP_TX_OUTPUT_COUNT).count();
            assert_eq!(
                n_in, n_out,
                "{label}: input-count binds must match output-count binds"
            );
        }
    }

    /// CRITIC F4 GATE (part 1): the structural parser the spend path builds the bound tx from
    /// must recover the EXACT baked fee and recipient for every bound shape, across every
    /// script-number encoding add_i64 produces (OP_0, small-int opcodes, 1..8 byte pushes).
    /// A wrong fee or recipient here signs a spend consensus rejects, i.e. unspendable funds.
    #[test]
    fn parse_bound_bindings_recovers_the_baked_fee_and_recipient_for_every_bound_shape() {
        let winner = [0x55u8; 32];
        let a = [0x11u8; 32];
        let b = [0x22u8; 32];
        let refund = [0x33u8; 32];
        // Every add_i64 encoding class: OP_0, OP_1..OP_16 boundary, one-byte, multi-byte,
        // sign-padded (0x80 needs a trailing 0x00), and a realistic large fee.
        for fee in [0u64, 1, 16, 17, 127, 128, 255, 10_000, 5_000_000_000] {
            for require_sig in [false, true] {
                let r = redeem_winner_takes_all_bound(&winner, fee, require_sig).unwrap();
                let blocks = parse_bound_bindings(&r).unwrap();
                assert_eq!(
                    blocks,
                    vec![(fee, winner)],
                    "winner_bound fee={fee} require_sig={require_sig}"
                );
            }
            let r = redeem_escrow_bound(&a, &b, fee, 144, &refund).unwrap();
            let blocks = parse_bound_bindings(&r).unwrap();
            assert_eq!(
                blocks,
                vec![(fee, a), (fee, b)],
                "escrow_bound fee={fee}: branch A then branch B, refund carries no binding"
            );
        }
        // A non-bound script parses to NO blocks (nothing to enforce), not an error.
        assert_eq!(parse_bound_bindings(&[0x51, 0xac]).unwrap(), vec![]);
    }

    /// CRITIC F4 GATE (part 1b): the parser fails CLOSED. A truncated script, a recipient push
    /// that is not a P2PK spk, and the F5 wrapped-negative fee are refusals, never guesses.
    #[test]
    fn parse_bound_bindings_fails_closed_on_malformed_or_wrapped_scripts() {
        let winner = [0x55u8; 32];
        let good = redeem_winner_takes_all_bound(&winner, 10_000, true).unwrap();
        // Truncated mid-push: cut inside the trailing winner key push.
        assert!(parse_bound_bindings(&good[..good.len() - 10]).is_err());
        // The bound spk push mutated so it is no longer a P2PK spk (trailing 0xac -> 0xab).
        let mut bad_spk = good.clone();
        let spk_pos = bad_spk
            .windows(35)
            .position(|w| w[0] == 0x00 && w[1] == 0x00 && w[2] == 0x20 && w[3..35] == winner)
            .expect("bound spk present");
        bad_spk[spk_pos + 35] = 0xab;
        assert!(parse_bound_bindings(&bad_spk).is_err());
        // The F5 shape: u64::MAX wraps to -1 (OP_1NEGATE). Deployed = unspendable; say so.
        let wrapped = redeem_winner_takes_all_bound(&winner, u64::MAX, false).unwrap();
        let e = parse_bound_bindings(&wrapped).unwrap_err();
        assert!(
            e.contains("negative"),
            "wrapped fee must be named, got: {e}"
        );
    }

    /// CRITIC F4 GATE (part 2): every deployable bound kind stays on the non-custodial allowlist.
    /// Before 2026-08-10 prepare_spend_handler refused winner_bound and escrow_bound, so their
    /// correct satisfier arms were unreachable and a deploy had NO working spend path.
    #[test]
    fn noncustodial_wallet_kinds_keep_every_bound_kind_spendable() {
        for kind in ["winner_bound", "escrow_bound"] {
            assert!(
                NONCUSTODIAL_WALLET_KINDS.contains(&kind),
                "{kind} missing from NONCUSTODIAL_WALLET_KINDS: its deploys have no spend path (critic F4)"
            );
        }
        // And the kinds the arms below rely on are all still present (no accidental removal).
        for kind in [
            "singlesig",
            "hashlock",
            "timelock",
            "multisig",
            "htlc",
            "channel",
            "deadman",
            "rcsv",
            "binary_oracle_select",
        ] {
            assert!(NONCUSTODIAL_WALLET_KINDS.contains(&kind), "{kind} dropped");
        }
    }

    /// CRITIC F4 GATE (part 3): the member-key layout the prepare handler and the satisfier both
    /// index into. escrow_bound must expose EXACTLY [party_a, party_b, refund] via the push-aware
    /// parser. This test ALSO pins the trap that made the push-aware parser necessary: the raw
    /// scanner reads inside pushed data, and a binding block's spk payload ends in 0xac, so it
    /// double-counts every bound party ([a, a, b, b, refund]) - an index-based lookup over THAT
    /// list routes claim_b to party_a's key and the refund to party_b's.
    #[test]
    fn escrow_bound_redeem_exposes_exactly_the_three_branch_keys_in_order() {
        let a = [0x11u8; 32];
        let b = [0x22u8; 32];
        let refund = [0x33u8; 32];
        let r = redeem_escrow_bound(&a, &b, 10_000, 144, &refund).unwrap();
        let members = parse_checksig_keys_pushaware(&r);
        assert_eq!(members, vec![a, b, refund], "member layout is load-bearing");
        // The documented trap, pinned so nobody "simplifies" back to the raw scanner.
        assert_eq!(
            parse_redeem_pubkeys(&r, true),
            vec![a, a, b, b, refund],
            "the raw scanner double-counts bound parties; if this ever changes, re-check every caller"
        );
    }

    /// CRITIC F4 GATE (part 4): the satisfier arms produce the exact branch-selector bytes for
    /// every bound branch, byte-for-byte against a hand-assembled expectation. winner_bound A1
    /// takes NO signature (empty satisfier): the redeem's introspection IS the spend condition.
    #[test]
    fn bound_kind_noncustodial_satisfiers_select_each_branch_exactly() {
        let a = [0x11u8; 32];
        let b = [0x22u8; 32];
        let refund = [0x33u8; 32];
        let sig = [0x77u8; 64];
        let esc = redeem_escrow_bound(&a, &b, 10_000, 144, &refund).unwrap();
        let members = parse_checksig_keys_pushaware(&esc);
        let empty_sigs = std::collections::HashMap::new();
        let expect = |redeem: &[u8], sat: Vec<u8>| p2sh_sigscript(redeem.to_vec(), sat).unwrap();
        // claim_a: <sig> OP_TRUE.
        let got = assemble_noncustodial_satisfier(
            "escrow_bound",
            false,
            &esc,
            &members,
            &empty_sigs,
            Some(&sig),
            None,
            None,
            true,
        )
        .unwrap();
        let mut sat = push65(&sig);
        sat.push(OpTrue);
        assert_eq!(got, expect(&esc, sat), "claim_a selector bytes");
        // claim_b: <sig> OP_TRUE OP_FALSE.
        let got = assemble_noncustodial_satisfier(
            "escrow_bound",
            false,
            &esc,
            &members,
            &empty_sigs,
            Some(&sig),
            None,
            None,
            false,
        )
        .unwrap();
        let mut sat = push65(&sig);
        sat.push(OpTrue);
        sat.push(OpFalse);
        assert_eq!(got, expect(&esc, sat), "claim_b selector bytes");
        // refund: <sig> OP_FALSE OP_FALSE.
        let got = assemble_noncustodial_satisfier(
            "escrow_bound",
            true,
            &esc,
            &members,
            &empty_sigs,
            Some(&sig),
            None,
            None,
            true,
        )
        .unwrap();
        let mut sat = push65(&sig);
        sat.push(OpFalse);
        sat.push(OpFalse);
        assert_eq!(got, expect(&esc, sat), "refund selector bytes");
        // The named-key defense: a sigs map that lacks the requested branch's key is refused.
        let mut wrong = std::collections::HashMap::new();
        wrong.insert(hex::encode(a), sig);
        assert!(
            assemble_noncustodial_satisfier(
                "escrow_bound",
                false,
                &esc,
                &members,
                &wrong,
                None,
                None,
                None,
                false,
            )
            .is_err(),
            "claim_b with only party_a's signature must be refused"
        );
        // winner_bound A2: <sig> alone. A1: EMPTY satisfier, no signature to give.
        let winner = [0x55u8; 32];
        let a2 = redeem_winner_takes_all_bound(&winner, 10_000, true).unwrap();
        let got = assemble_noncustodial_satisfier(
            "winner_bound",
            false,
            &a2,
            &[],
            &empty_sigs,
            Some(&sig),
            None,
            None,
            true,
        )
        .unwrap();
        assert_eq!(got, expect(&a2, push65(&sig)), "A2 satisfier bytes");
        let a1 = redeem_winner_takes_all_bound(&winner, 10_000, false).unwrap();
        let got = assemble_noncustodial_satisfier(
            "winner_bound",
            false,
            &a1,
            &[],
            &empty_sigs,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        assert_eq!(got, expect(&a1, Vec::new()), "A1 empty satisfier bytes");
    }

    /// HONESTY GUARD: the production kaspa-txscript 0.15 engine does NOT implement the KIP-10
    /// introspection opcodes (it maps 0xb4/0xbe/0xc2/0xc3 as OpUnknown* returning InvalidOpcode), so
    /// a local TxScriptEngine run of a winner-bound redeem ABORTS regardless of the output - it can
    /// neither accept a valid spend nor selectively reject a skim. This is WHY the negative test
    /// above asserts the binding at the byte level + relies on the on-chain TN12 golden vector for
    /// the consensus proof, instead of running a (vacuously-rejecting) local engine. The v2.0.1
    /// rusty-kaspa migration (the spike/kaspa-2.0.1 worktree) is the path to a live-engine local
    /// test. This test pins that limitation so a future engine upgrade (which would make the run
    /// meaningful) is noticed here.
    #[test]
    fn production_engine_cannot_execute_kip10_introspection_opcodes() {
        let winner = test_keypair(71);
        let xonly = winner.x_only_public_key().0.serialize();
        let redeem = redeem_winner_takes_all_bound(&xonly, TX_FEE, true).unwrap();
        // Drive the real engine with a single output paying the winner the bound amount - even the
        // CORRECT spend cannot pass on the 0.15 engine because it lacks the introspection opcodes.
        let ok = run_spend_generic(&redeem, 0, 0, |s| {
            // A2 witness = the winner signature (the binding is enforced by the redeem, not here).
            build_p2sh_signature_script(s, 0, &winner, &redeem, &[]).unwrap()
        });
        assert!(
            !ok,
            "the vendored 0.15 engine must reject a KIP-10 redeem (it lacks 0xb4/0xc2/0xc3); the live node enforces it. If this ever passes, the engine gained KIP-10 support and the negative test should be upgraded to a real skim-rejection run."
        );
    }

    /// The KIP-10 deploy gate must FAIL CLOSED by default (the builder + bytes are ready, but the
    /// TN12 lock/redirect-reject/valid-spend e2e for these kinds has not been run), and open only
    /// when COVEX_KIP10_BOUND_ENABLED is truthy.
    #[test]
    fn kip10_bound_deploy_gate_is_fail_closed() {
        // This is the test whose remove_var was one half of the observed flake, PROVEN: with this
        // guard deleted and everything else identical, the catalog round-trip test went red on the
        // first full release run with "KIP-10 output-bound covenants are not enabled yet" on
        // p2sh_escrow_bound, and green on the second. The guard both excludes the sibling that
        // needs the flag ON and clears the var on entry, so the fail-closed assertion below cannot
        // pass vacuously on a machine that exports it.
        let _env = deploy_gate_env_guard();
        std::env::remove_var("COVEX_KIP10_BOUND_ENABLED");
        assert!(
            kip10_introspection_available().is_err(),
            "must be fail-closed when the flag is unset (default off)"
        );
        std::env::set_var("COVEX_KIP10_BOUND_ENABLED", "1");
        assert!(
            kip10_introspection_available().is_ok(),
            "must open when COVEX_KIP10_BOUND_ENABLED=1"
        );
        std::env::set_var("COVEX_KIP10_BOUND_ENABLED", "0");
        assert!(
            kip10_introspection_available().is_err(),
            "must be fail-closed when explicitly disabled"
        );
        std::env::remove_var("COVEX_KIP10_BOUND_ENABLED");
    }

    /// Phase 2 of the Atlas track: BUTTON TRUTH. The curated descriptor registry
    /// (shared/covenant-actions/registry.json) gives every action a witness template with
    /// typed placeholders. This corpus is the engine half of that promise: it interprets
    /// each template with real keys and real preimages, runs the composed spend through
    /// the real consensus engine (must ACCEPT), then flips one bit inside the first
    /// signature (must REJECT). The parity assertion makes a registry action without an
    /// engine proof impossible: actions == proven scenarios, read from the registry
    /// itself. scripts/check-action-descriptors.mjs cross-pins the same templates to the
    /// declared inputs and asserts this module stays wired into the ci-local fast slice.
    mod action_witness_corpus {
        use super::*;

        fn registry_path() -> std::path::PathBuf {
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("shared")
                .join("covenant-actions")
                .join("registry.json")
        }

        /// Everything a kind's templates can reference: the redeem script, fixed
        /// pubkey-role keypairs, the ordered variable key family, preimages per hash
        /// role, and the numeric params (locks, ages, thresholds) by role.
        struct KindCtx {
            redeem: Vec<u8>,
            keys: Vec<(&'static str, Keypair)>,
            var_keys: Vec<Keypair>,
            preimages: Vec<(&'static str, Vec<u8>)>,
            nums: Vec<(&'static str, u64)>,
        }

        impl KindCtx {
            fn key(&self, role: &str) -> &Keypair {
                &self
                    .keys
                    .iter()
                    .find(|(r, _)| *r == role)
                    .unwrap_or_else(|| panic!("no keypair for role '{role}'"))
                    .1
            }
            fn preimage(&self, role: &str) -> &[u8] {
                &self
                    .preimages
                    .iter()
                    .find(|(r, _)| *r == role)
                    .unwrap_or_else(|| panic!("no preimage for role '{role}'"))
                    .1
            }
            fn num(&self, role: &str) -> u64 {
                self.nums
                    .iter()
                    .find(|(r, _)| *r == role)
                    .unwrap_or_else(|| panic!("no numeric param for role '{role}'"))
                    .1
            }
        }

        fn xonly(kp: &Keypair) -> [u8; 32] {
            kp.x_only_public_key().0.serialize()
        }

        /// One deterministic context per roster kind, built by the same redeem builders
        /// the decompiler's templates are generated from. A kind added to the registry
        /// without an arm here fails the corpus by construction.
        fn ctx_for(kind: &str) -> Option<KindCtx> {
            let lock = 9_000u64;
            let seq = 64u64;
            Some(match kind {
                "singlesig" => {
                    let kp = test_keypair(101);
                    let redeem = redeem_singlesig(&xonly(&kp)).unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![("xonly_pubkey", kp)],
                        var_keys: vec![],
                        preimages: vec![],
                        nums: vec![],
                    }
                }
                "hashlock" => {
                    let kp = test_keypair(102);
                    let pre = b"atlas-phase2-hashlock-preimage".to_vec();
                    let h = blake2b256(&pre);
                    let redeem = redeem_hashlock(&h, &xonly(&kp)).unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![("xonly_pubkey", kp)],
                        var_keys: vec![],
                        preimages: vec![("hash", pre)],
                        nums: vec![],
                    }
                }
                "timelock" => {
                    let kp = test_keypair(103);
                    let redeem = redeem_timelock(lock, &xonly(&kp)).unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![("xonly_pubkey", kp)],
                        var_keys: vec![],
                        preimages: vec![],
                        nums: vec![("lock_daa", lock)],
                    }
                }
                "rcsv" => {
                    let kp = test_keypair(104);
                    let redeem = redeem_relative_timelock(seq, &xonly(&kp)).unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![("xonly_pubkey", kp)],
                        var_keys: vec![],
                        preimages: vec![],
                        nums: vec![("min_sequence", seq)],
                    }
                }
                "htlc" => {
                    let recv = test_keypair(105);
                    let send = test_keypair(106);
                    let pre = b"atlas-phase2-htlc-preimage".to_vec();
                    let h = blake2b256(&pre);
                    let redeem = redeem_htlc(&h, &xonly(&recv), lock, &xonly(&send)).unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![("receiver_pubkey", recv), ("sender_pubkey", send)],
                        var_keys: vec![],
                        preimages: vec![("hash", pre)],
                        nums: vec![("lock_daa", lock)],
                    }
                }
                "channel" => {
                    let p1 = test_keypair(107);
                    let p2 = test_keypair(108);
                    let redeem = redeem_channel(&xonly(&p1), &xonly(&p2), lock).unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![("p1", p1), ("p2", p2)],
                        var_keys: vec![],
                        preimages: vec![],
                        nums: vec![("lock_daa", lock)],
                    }
                }
                "deadman" => {
                    let owner = test_keypair(109);
                    let heir = test_keypair(110);
                    let redeem = redeem_deadman(&xonly(&owner), &xonly(&heir), lock).unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![("owner", owner), ("heir", heir)],
                        var_keys: vec![],
                        preimages: vec![],
                        nums: vec![("lock_daa", lock)],
                    }
                }
                "oracle_escrow" => {
                    let oracle = test_keypair(111);
                    let a = test_keypair(112);
                    let b = test_keypair(113);
                    let redeem =
                        redeem_oracle_escrow(&xonly(&oracle), &xonly(&a), &xonly(&b)).unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![("oracle", oracle), ("player_a", a), ("player_b", b)],
                        var_keys: vec![],
                        preimages: vec![],
                        nums: vec![],
                    }
                }
                "binary_oracle_select" => {
                    let wa = test_keypair(114);
                    let wb = test_keypair(115);
                    let rf = test_keypair(116);
                    let pre_a = b"atlas-phase2-outcome-a-secret".to_vec();
                    let pre_b = b"atlas-phase2-outcome-b-secret".to_vec();
                    let h_a = blake2b256(&pre_a);
                    let h_b = blake2b256(&pre_b);
                    let redeem = redeem_binary_oracle_select(
                        &h_a,
                        &xonly(&wa),
                        &h_b,
                        &xonly(&wb),
                        seq,
                        &xonly(&rf),
                    )
                    .unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![("winner_a", wa), ("winner_b", wb), ("refund", rf)],
                        var_keys: vec![],
                        preimages: vec![("h_a", pre_a), ("h_b", pre_b)],
                        nums: vec![("min_sequence", seq)],
                    }
                }
                "oracle_escrow_refundable" => {
                    let oracle = test_keypair(117);
                    let a = test_keypair(118);
                    let b = test_keypair(119);
                    let rf = test_keypair(120);
                    let redeem = redeem_oracle_escrow_refundable(
                        &xonly(&oracle),
                        &xonly(&a),
                        &xonly(&b),
                        seq,
                        &xonly(&rf),
                    )
                    .unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![
                            ("oracle", oracle),
                            ("player_a", a),
                            ("player_b", b),
                            ("refund", rf),
                        ],
                        var_keys: vec![],
                        preimages: vec![],
                        nums: vec![("min_sequence", seq)],
                    }
                }
                "oracle_enforced_refundable" => {
                    let oracle = test_keypair(121);
                    let winner = test_keypair(122);
                    let rf = test_keypair(123);
                    let redeem = redeem_oracle_enforced_refundable(
                        &xonly(&oracle),
                        &xonly(&winner),
                        seq,
                        &xonly(&rf),
                    )
                    .unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![("oracle", oracle), ("winner", winner), ("refund", rf)],
                        var_keys: vec![],
                        preimages: vec![],
                        nums: vec![("min_sequence", seq)],
                    }
                }
                "multisig" => {
                    let kps = vec![test_keypair(124), test_keypair(125), test_keypair(126)];
                    let xs: Vec<[u8; 32]> = kps.iter().map(xonly).collect();
                    let redeem = redeem_multisig(&xs, 2).unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![],
                        var_keys: kps,
                        preimages: vec![],
                        nums: vec![("threshold", 2)],
                    }
                }
                "timedecay" => {
                    let kps = vec![test_keypair(127), test_keypair(128), test_keypair(129)];
                    let xs: Vec<[u8; 32]> = kps.iter().map(xonly).collect();
                    let redeem = redeem_timedecay_multisig(&xs, 2, 1, lock).unwrap();
                    KindCtx {
                        redeem,
                        keys: vec![],
                        var_keys: kps,
                        preimages: vec![],
                        nums: vec![("req_now", 2), ("req_after", 1), ("lock_daa", lock)],
                    }
                }
                _ => return None,
            })
        }

        /// Interpret a witness template into satisfier bytes for this transaction, in
        /// template token order (which IS byte order, bottom of stack first).
        fn compose(template: &str, ctx: &KindCtx, signable: &SignableTransaction) -> Vec<u8> {
            let msg = sighash_msg(signable);
            let mut out = Vec::new();
            for tok in template.split_whitespace() {
                if let Some(role) = tok.strip_prefix("sig(").and_then(|t| t.strip_suffix(')')) {
                    let sig: [u8; 64] = *ctx.key(role).sign_schnorr(msg).as_ref();
                    out.extend(push65(&sig));
                } else if let Some(arg) =
                    tok.strip_prefix("sigs(").and_then(|t| t.strip_suffix(')'))
                {
                    let (_fmt, count_role) = arg
                        .split_once(':')
                        .unwrap_or_else(|| panic!("malformed sigs token '{tok}'"));
                    let n = ctx.num(count_role) as usize;
                    assert!(
                        n >= 1 && n <= ctx.var_keys.len(),
                        "sigs count {n} outside the key family"
                    );
                    for kp in ctx.var_keys.iter().take(n) {
                        let sig: [u8; 64] = *kp.sign_schnorr(msg).as_ref();
                        out.extend(push65(&sig));
                    }
                } else if let Some(role) = tok
                    .strip_prefix("preimage(")
                    .and_then(|t| t.strip_suffix(')'))
                {
                    let mut b = ScriptBuilder::new();
                    b.add_data(ctx.preimage(role)).expect("preimage push");
                    out.extend(b.drain());
                } else if tok == "select(true)" {
                    out.push(0x51); // OpTrue
                } else if tok == "select(false)" {
                    out.push(0x00); // OpFalse
                } else {
                    panic!("unknown witness token '{tok}'");
                }
            }
            out
        }

        /// The transaction shape a branch needs, read from the action's preconditions: a
        /// DAA lock sets tx.lock_time (with the non-final zero sequence), a relative age
        /// sets the input sequence. No preconditions means both zero.
        fn timing_for(action: &serde_json::Value, ctx: &KindCtx) -> (u64, u64) {
            let mut lock_time = 0u64;
            let mut sequence = 0u64;
            for pre in action["preconditions"]
                .as_array()
                .expect("preconditions array")
            {
                let role = pre["param_role"].as_str().expect("param_role");
                match pre["check"].as_str().expect("check") {
                    "daa_reached" => lock_time = ctx.num(role),
                    "utxo_aged" => sequence = ctx.num(role),
                    other => panic!("unknown precondition '{other}'"),
                }
            }
            (lock_time, sequence)
        }

        /// The parity oracle: every action in the registry must prove ACCEPT with its
        /// composed witness and REJECT with one flipped signature bit, actions == proven
        /// scenarios, counted from the registry itself. A new action without a proof, or
        /// a template that does not spend, fails this suite.
        #[test]
        fn every_registry_action_accepts_composed_and_rejects_mutated() {
            let raw = std::fs::read_to_string(registry_path())
                .unwrap_or_else(|e| panic!("read {}: {e}", registry_path().display()));
            let reg: serde_json::Value =
                serde_json::from_str(&raw).expect("registry is valid JSON");
            let entries = reg.as_object().expect("registry is an object");
            assert!(!entries.is_empty(), "an empty registry proves nothing");

            let mut actions = 0usize;
            let mut proven = 0usize;
            for (kind, entry) in entries {
                let listed = entry["actions"].as_array().expect("actions array");
                let live: Vec<&serde_json::Value> = listed
                    .iter()
                    .filter(|a| a["simulatable"].as_bool() == Some(true))
                    .collect();
                if live.is_empty() {
                    // Inert kind: Atlas engine_executable is false for this kind, so the
                    // panel renders no live control. This corpus still signs with
                    // kaspa-txscript 0.15.0. Introspection bytes that the Atlas marks
                    // executable run on the v2 oracle; this pool is not proven here.
                    // The descriptor gate pins simulatable to that kind flag.
                    continue;
                }
                let ctx = ctx_for(kind).unwrap_or_else(|| {
                    panic!("kind '{kind}' has no corpus context; extend ctx_for in the same change that adds a kind")
                });
                for action in live {
                    actions += 1;
                    let branch = action["branch"].as_str().expect("branch name");
                    let template = action["witness"].as_str().expect("witness template");
                    assert!(
                        action["simulatable"].as_bool() == Some(true),
                        "[{kind}/{branch}] simulatable must be true for an engine-proven action; a false one renders inert and never reaches this corpus"
                    );
                    let (lock_time, sequence) = timing_for(action, &ctx);
                    let redeem = ctx.redeem.clone();
                    let accept = run_spend_generic(&redeem, lock_time, sequence, |s| {
                        let mut script = compose(template, &ctx, s);
                        let mut b = ScriptBuilder::new();
                        b.add_data(&redeem).expect("redeem push");
                        script.extend(b.drain());
                        script
                    });
                    assert!(
                        accept,
                        "[{kind}/{branch}] the composed witness must satisfy the covenant in the real engine"
                    );
                    let reject = run_spend_generic(&redeem, lock_time, sequence, |s| {
                        let mut script = compose(template, &ctx, s);
                        script[1] ^= 0x01; // one bit inside the first signature
                        let mut b = ScriptBuilder::new();
                        b.add_data(&redeem).expect("redeem push");
                        script.extend(b.drain());
                        script
                    });
                    assert!(
                        !reject,
                        "[{kind}/{branch}] a one-bit signature mutation must be rejected by the engine"
                    );
                    eprintln!(
                        "PROVEN {kind}/{branch}: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time {lock_time}, sequence {sequence})"
                    );
                    proven += 1;
                }
            }
            assert_eq!(
                actions, proven,
                "parity: every registry action must carry both engine proofs"
            );
            assert!(actions > 0, "zero actions graded is not a pass");
            eprintln!("PARITY: {actions} actions, {proven} proven scenarios");
        }
    }

    /// Atlas phase 5(a): the neutral pack fixture, graded by the REAL blake2b256.
    ///
    /// Packs recognize covenant families by script commitment, never by product name. The
    /// in-repo neutral fixture pack carries its redeem scripts as evidence beside their
    /// commitments; this module is the Rust half of the pact with
    /// scripts/check-covenant-packs.mjs: the writer computes each commitment with the
    /// consensus blake2b256 and the grader re-verifies on every run, plus asserts every
    /// carried redeem DECOMPILES to a matched, re-emit-verified roster kind (a pack fixture
    /// may only ever describe scripts the roster speaks). The mjs gate recomputes the same
    /// commitments with its own hash implementation, so the two implementations are pinned
    /// to each other through this one committed fixture.
    mod covenant_pack_fixtures {
        use super::*;
        use crate::decompiler;

        fn fixture_path() -> std::path::PathBuf {
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("tests")
                .join("fixtures")
                .join("pack_fixtures")
                .join("neutral-pack.json")
        }

        fn family() -> Vec<(&'static str, Vec<u8>, &'static str)> {
            let kp_a = test_keypair(151);
            let kp_b = test_keypair(152);
            let xa = kp_a.x_only_public_key().0.serialize();
            let xb = kp_b.x_only_public_key().0.serialize();
            let pre_a = b"atlas-phase5-family-secret-a".to_vec();
            let pre_b = b"atlas-phase5-family-secret-b".to_vec();
            vec![
                (
                    "hashlock",
                    redeem_hashlock(&blake2b256(&pre_a), &xa).unwrap(),
                    "Family lock A",
                ),
                (
                    "hashlock",
                    redeem_hashlock(&blake2b256(&pre_b), &xb).unwrap(),
                    "Family lock B",
                ),
                (
                    "timelock",
                    redeem_timelock(12_000, &xa).unwrap(),
                    "Family maturity lock",
                ),
            ]
        }

        /// The always-on grader: every fixture commitment must equal the consensus
        /// blake2b256 of its carried redeem, and every redeem must decode verified to the
        /// kind the pack names for it.
        #[test]
        fn pack_fixture_commitments_hold_and_decode_verified() {
            let raw = std::fs::read_to_string(fixture_path()).unwrap_or_else(|e| {
                panic!(
                    "read {}: {e}. Regenerate with: cargo test --release write_pack_fixture -- --ignored",
                    fixture_path().display()
                )
            });
            let doc: serde_json::Value =
                serde_json::from_str(&raw).expect("pack fixture is valid JSON");
            let covenants = doc["covenants"]
                .as_array()
                .expect("pack has a covenants array");
            assert!(
                !covenants.is_empty(),
                "an empty pack fixture grades nothing"
            );
            for c in covenants {
                let label = c["display_label"].as_str().unwrap_or("?");
                let redeem =
                    hex::decode(c["redeem_hex"].as_str().expect("redeem_hex")).expect("hex");
                let commitment = c["script_commitment"].as_str().expect("script_commitment");
                assert_eq!(
                    hex::encode(blake2b256(&redeem)),
                    commitment,
                    "[{label}] the committed script_commitment is not the consensus blake2b256 of the carried redeem"
                );
                let d = decompiler::decompile(&redeem);
                assert!(
                    d.matched && d.verified,
                    "[{label}] a pack fixture redeem must decode matched and re-emit verified"
                );
                let kind = c["descriptor_kind"].as_str().expect("descriptor_kind");
                assert!(
                    d.kind.starts_with(kind),
                    "[{label}] pack names kind '{kind}' but the decoder says '{}'",
                    d.kind
                );
            }
        }

        /// The writer: regenerates the fixture. Ignored so a normal run cannot rewrite its
        /// own evidence; run explicitly when the family changes:
        ///   cargo test --release write_pack_fixture -- --ignored
        #[test]
        #[ignore]
        fn write_pack_fixture() {
            let covenants: Vec<serde_json::Value> = family()
                .into_iter()
                .map(|(kind, redeem, label)| {
                    serde_json::json!({
                        "script_commitment": hex::encode(blake2b256(&redeem)),
                        "redeem_hex": hex::encode(&redeem),
                        "descriptor_kind": kind,
                        "display_label": label,
                    })
                })
                .collect();
            let commitments: Vec<serde_json::Value> = covenants
                .iter()
                .map(|c| c["script_commitment"].clone())
                .collect();
            let doc = serde_json::json!({
                "_comment": "GENERATED neutral pack fixture for the Atlas phase 5 pack mechanism. Commitments are the consensus blake2b256 of the carried redeems, written by covenant_builder::tests::covenant_pack_fixtures::write_pack_fixture and re-graded on every run; scripts/check-covenant-packs.mjs recomputes them independently, pinning the two hash implementations to each other. DO NOT hand-edit.",
                "pack_name": "Neutral Fixture Family",
                "version": 1,
                "recognition": { "script_commitments": commitments },
                "covenants": covenants,
            });
            let out = format!("{}\n", serde_json::to_string_pretty(&doc).unwrap());
            std::fs::create_dir_all(fixture_path().parent().unwrap()).unwrap();
            std::fs::write(fixture_path(), out).unwrap();
            eprintln!("wrote {}", fixture_path().display());
        }
    }
}

// The MAINNET on-chain covenant proof lives in the repo-root `covenant/` folder together with
// its runner script, health preflight and receipts - one place for everything an operator
// touches when spending real KAS. The #[path] keeps it compiled into this bin exactly like the
// inline `mod tests` above (same `use super::*` access), just sourced from that folder.
#[cfg(test)]
#[path = "../../covenant/onchain_mainnet.rs"]
mod covenant_onchain_mainnet;

// The rest of the mainnet covenant suite (singlesig / CLTV / CSV / 2-of-2 / HTLC / deadman /
// binary oracle select / the table settlement) - same folder, same rules: mainnet-only,
// manual-only, fee-adaptive, and every reject-proof must be script-caused.
#[cfg(test)]
#[path = "../../covenant/onchain_suite.rs"]
mod covenant_onchain_suite;

// The KIP-10 output-binding e2e (lock -> redirect-reject -> valid-spend) - the mainnet
// evidence COVEX_KIP10_BOUND_ENABLED's gate demands, run with the CSV refund tail as the
// escape hatch so a mis-baked bound branch can never strand the stake.
#[cfg(test)]
#[path = "../../covenant/onchain_kip10.rs"]
mod covenant_onchain_kip10;

#[cfg(all(test, covex_private_sources))] #[rustfmt::skip]
#[path = "../../covenant/onchain_raffle.rs"]
mod covenant_onchain_raffle;

// DEPLOY-ONLY operator utility (not a proof): locks a hashlock stake, emits its recovery
// kit, and deliberately leaves it unclaimed so the operator can exercise the /recover
// holder journey in a real browser against mainnet.
#[cfg(test)]
#[path = "../../covenant/onchain_deploy_only.rs"]
mod covenant_onchain_deploy_only;

// FAMILY A of the covenant expansion track: the time-decay ladder, inheritance ladder,
// cosigner escape hatch, vesting tranches and cancelable payment proofs, plus the two
// refund-branch debts (HTLC CLTV, binary select CSV) - same folder, same rules.
#[cfg(test)]
#[path = "../../covenant/onchain_family_a.rs"]
mod covenant_onchain_family_a;

// FAMILY B: the hash-based commit-reveal kinds - n-ary oracle selector, equivocation
// slashing bond, routed HTLC hop, open puzzle bounty (snipe caveat stated verbatim),
// and two-of-three oracle consensus. Same folder, same rules.
#[cfg(test)]
#[path = "../../covenant/onchain_family_b.rs"]
mod covenant_onchain_family_b;
