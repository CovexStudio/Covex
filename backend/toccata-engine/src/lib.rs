//! Post-Toccata script execution oracle.
//!
//! Production kaspad is 2.0.1 (rusty-kaspa tag v2.0.1). After Toccata activation
//! DAA 474165565 the node runs this engine with `covenants_enabled`. The crates.io
//! kaspa-txscript 0.15.0 pin in the backend has no such flag and rejects Cat, Mul,
//! and the covenant-era bytes. This crate is that 2.0.1 engine, built apart from
//! the backend so the two `js-sys` pins do not have to unify.
//!
//! Template builders still construct transactions with the 0.15.0 types. Those
//! types are not this type and are not silently reinterpreted here.
//!
//! `covenants_enabled: false` is the pre-activation VM. Callers that simulate a
//! post-activation mainnet spend pass [`post_toccata_flags`].

use kaspa_consensus_core::hashing::sighash::{
    SigHashReusedValuesUnsync, calc_schnorr_signature_hash,
};
use kaspa_consensus_core::hashing::sighash_type::SIG_HASH_ALL;
use kaspa_consensus_core::mass::ComputeBudget;
use kaspa_consensus_core::tx::{
    CovenantBinding, PopulatedTransaction, ScriptPublicKey, Transaction, TransactionId,
    TransactionInput, TransactionOutpoint, TransactionOutput, UtxoEntry, VerifiableTransaction,
};
use kaspa_consensus_core::Hash;
use kaspa_txscript::covenants::CovenantsContext;
use kaspa_txscript::caches::Cache;
use kaspa_txscript::engine_context::EngineCtx;
#[cfg(test)]
use kaspa_txscript::opcodes::codes;
use kaspa_txscript::script_builder::ScriptBuilder;
#[cfg(test)]
use kaspa_txscript::script_builder::ScriptBuilderResult;
use kaspa_txscript::{
    EngineFlags, TxScriptEngine, pay_to_script_hash_script,
    pay_to_script_hash_signature_script_with_flags,
};

/// Outpoint, amounts, and DAA used by every simulated spend in this crate.
/// A signature test must hash a transaction with these same fields.
const SIM_OUTPOINT: [u8; 32] = [9u8; 32];
const SIM_UTXO_SOMPI: u64 = 100_000_000;
const SIM_OUTPUT_SOMPI: u64 = 90_000_000;
const SIM_DAA: u64 = 474_165_565;

pub fn post_toccata_flags() -> EngineFlags {
    EngineFlags { covenants_enabled: true, ..EngineFlags::default() }
}

#[cfg(test)]
fn pre_toccata_flags() -> EngineFlags {
    EngineFlags { covenants_enabled: false, ..EngineFlags::default() }
}

/// A script with no transaction. Introspection opcodes fail closed with
/// `InvalidSource`. Stack, splice, and hash opcodes run.
struct StandaloneTx;

impl VerifiableTransaction for StandaloneTx {
    fn tx(&self) -> &Transaction {
        unimplemented!("standalone script has no transaction")
    }

    fn populated_input(&self, _index: usize) -> (&TransactionInput, &UtxoEntry) {
        unimplemented!("standalone script has no input")
    }

    fn utxo(&self, _index: usize) -> Option<&UtxoEntry> {
        None
    }
}

#[cfg(test)]
fn build_script<F>(flags: EngineFlags, build: F) -> Result<Vec<u8>, String>
where
    F: FnOnce(&mut ScriptBuilder) -> ScriptBuilderResult<&mut ScriptBuilder>,
{
    let mut sb = ScriptBuilder::with_flags(flags);
    build(&mut sb).map_err(|e| format!("{e:?}"))?;
    Ok(sb.drain())
}

/// Run `script` as a bare script on the v2.0.1 engine.
pub fn execute_standalone(script: &[u8], flags: EngineFlags) -> Result<(), String> {
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let mut vm = TxScriptEngine::<StandaloneTx, SigHashReusedValuesUnsync>::from_script(
        script, &reused, &cache, flags,
    );
    vm.execute().map_err(|e| format!("{e:?}"))
}

/// Spend a P2SH output whose scriptPubKey commits to `redeem`. `satisfier` is
/// the witness prefix already encoded as script bytes (empty for a redeem that
/// needs no signature). The engine is v2.0.1 with the caller's flags. This is
/// a simulation: nothing is broadcast.
pub fn execute_p2sh(redeem: &[u8], satisfier: &[u8], flags: EngineFlags) -> Result<(), String> {
    let (tx, entry) = simulation_p2sh(redeem, satisfier, flags)?;
    let populated = PopulatedTransaction::new(&tx, vec![entry]);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let ctx = EngineCtx::new(&cache).with_reused(&reused);
    let mut vm = TxScriptEngine::from_transaction_input(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        flags,
    );
    vm.execute().map_err(|e| format!("{e:?}"))
}

fn simulation_p2sh(redeem: &[u8], satisfier: &[u8], flags: EngineFlags) -> Result<(Transaction, UtxoEntry), String> {
    let spk = pay_to_script_hash_script(redeem);
    let sig_script = pay_to_script_hash_signature_script_with_flags(
        redeem.to_vec(),
        satisfier.to_vec(),
        flags,
    )
    .map_err(|e| format!("{e:?}"))?;
    let input = TransactionInput {
        previous_outpoint: TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(SIM_OUTPOINT),
            index: 0,
        },
        signature_script: sig_script,
        sequence: 0,
        compute_commit: ComputeBudget(0).into(),
    };
    let output = TransactionOutput {
        value: SIM_OUTPUT_SOMPI,
        script_public_key: spk.clone(),
        covenant: None,
    };
    // Version 0: a classic P2SH. Covenant binding fields are a version-1 matter
    // and are not invented for this simulation.
    let tx = Transaction::new(0, vec![input], vec![output], 0, Default::default(), 0, vec![]);
    let entry = UtxoEntry::new(SIM_UTXO_SOMPI, spk, SIM_DAA, false, None);
    Ok((tx, entry))
}

/// Legacy command-line measurements use only synthetic, unsigned fixtures.
/// API plans use measured_replay with their actual input and committed limit.
pub struct ScriptEstimate {
    pub script_units: u64,
    pub compute_budget: u16,
    pub used_sig_ops: u16,
    pub scanned_sig_ops: u64,
}

pub fn estimate_simulation(redeem: &[u8], satisfier: &[u8]) -> Result<ScriptEstimate, String> {
    let flags = post_toccata_flags();
    let (tx, entry) = simulation_p2sh(redeem, satisfier, flags)?;
    let populated = PopulatedTransaction::new(&tx, vec![entry]);
    let limit = kaspa_consensus_core::tx::ComputeCommit::from(ComputeBudget(u16::MAX)).allowed_script_units();
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let ctx = EngineCtx::new(&cache).with_reused(&reused);
    let mut vm = TxScriptEngine::from_transaction_input_with_script_units_limit(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        flags,
        limit,
    );
    vm.execute().map_err(|e| format!("{e:?}"))?;
    let used = vm.used_script_units();
    let budget = ComputeBudget::checked_covering_script_units(used)
        .ok_or("script cost exceeds the maximum compute budget")?;
    let scanned = kaspa_txscript::get_sig_op_count_upper_bound::<PopulatedTransaction<'_>, SigHashReusedValuesUnsync>(
        &populated.tx.inputs[0].signature_script,
        &populated.entries[0].script_public_key,
    );
    Ok(ScriptEstimate {
        script_units: used.0,
        compute_budget: budget.value(),
        used_sig_ops: vm.used_sig_ops(),
        scanned_sig_ops: scanned,
    })
}

/// Schnorr witness prefix for [`execute_p2sh`]. The signature commits to that
/// function's outpoint, amounts, and DAA. It is a simulation witness, not a
/// transaction this process broadcasts.
pub fn sim_schnorr_satisfier(redeem: &[u8], secret: &[u8; 32]) -> Result<Vec<u8>, String> {
    let sk = secp256k1::SecretKey::from_slice(secret).map_err(|e| format!("{e}"))?;
    let kp = secp256k1::Keypair::from_secret_key(secp256k1::SECP256K1, &sk);
    let spk = pay_to_script_hash_script(redeem);
    let blank = TransactionInput {
        previous_outpoint: TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(SIM_OUTPOINT),
            index: 0,
        },
        signature_script: vec![],
        sequence: 0,
        compute_commit: ComputeBudget(0).into(),
    };
    let output = TransactionOutput {
        value: SIM_OUTPUT_SOMPI,
        script_public_key: spk.clone(),
        covenant: None,
    };
    let tx = Transaction::new(0, vec![blank], vec![output], 0, Default::default(), 0, vec![]);
    let entry = UtxoEntry::new(SIM_UTXO_SOMPI, spk, SIM_DAA, false, None);
    let populated = PopulatedTransaction::new(&tx, vec![entry]);
    let reused = SigHashReusedValuesUnsync::new();
    let sighash = calc_schnorr_signature_hash(&populated, 0, SIG_HASH_ALL, &reused);
    let msg = secp256k1::Message::from_digest_slice(sighash.as_bytes().as_slice())
        .map_err(|e| format!("{e}"))?;
    let sig = kp.sign_schnorr(msg);
    let mut satisfier = Vec::with_capacity(65);
    satisfier.push(65);
    satisfier.extend_from_slice(sig.as_ref());
    satisfier.push(SIG_HASH_ALL.to_u8());
    Ok(satisfier)
}

/// Outpoint the template harness uses. It is not the unsigned simulation
/// outpoint, so a signature from one shape cannot satisfy the other.
const TEMPLATE_OUTPOINT: [u8; 32] = [7u8; 32];

/// Schnorr signature push for the version-0 template shape: outpoint `07…07`,
/// 1 KAS in, 0.9 KAS out, empty payload. `lock_time`, `sequence`, and
/// `sig_op_count` are committed by the sighash, so the executed transaction
/// must reuse the same triple. A redeem with one executed `OpCheckSig` uses
/// sigop count 1. HTLC declares 2 because the builder counts both branches.
///
/// The signature is the v2.0.1 sighash. For a native subnetwork and an empty
/// payload that hash is `ZERO_HASH`, which is the kaspad 2.0.1 rule. The
/// vendored 0.15.0 signer does not use that rule, so a signature it produced
/// for this shape is not reused here.
fn template_sig_push(
    redeem: &[u8],
    secret: &[u8; 32],
    lock_time: u64,
    sequence: u64,
    sig_op_count: u8,
) -> Result<Vec<u8>, String> {
    let sk = secp256k1::SecretKey::from_slice(secret).map_err(|e| format!("{e}"))?;
    let kp = secp256k1::Keypair::from_secret_key(secp256k1::SECP256K1, &sk);
    let spk = pay_to_script_hash_script(redeem);
    let blank = TransactionInput::new(
        TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(TEMPLATE_OUTPOINT),
            index: 0,
        },
        vec![],
        sequence,
        sig_op_count,
    );
    let output = TransactionOutput {
        value: SIM_OUTPUT_SOMPI,
        script_public_key: spk.clone(),
        covenant: None,
    };
    let tx = Transaction::new(0, vec![blank], vec![output], lock_time, Default::default(), 0, vec![]);
    let entry = UtxoEntry::new(SIM_UTXO_SOMPI, spk, 1, false, None);
    let populated = PopulatedTransaction::new(&tx, vec![entry]);
    let reused = SigHashReusedValuesUnsync::new();
    let sighash = calc_schnorr_signature_hash(&populated, 0, SIG_HASH_ALL, &reused);
    let msg = secp256k1::Message::from_digest_slice(sighash.as_bytes().as_slice())
        .map_err(|e| format!("{e}"))?;
    let sig = kp.sign_schnorr(msg);
    let mut satisfier = Vec::with_capacity(65);
    satisfier.push(65);
    satisfier.extend_from_slice(sig.as_ref());
    satisfier.push(SIG_HASH_ALL.to_u8());
    Ok(satisfier)
}

fn execute_template_p2sh(
    redeem: &[u8],
    satisfier: Vec<u8>,
    lock_time: u64,
    sequence: u64,
    sig_op_count: u8,
) -> Result<(), String> {
    let flags = post_toccata_flags();
    let sig_script = pay_to_script_hash_signature_script_with_flags(
        redeem.to_vec(),
        satisfier,
        flags,
    )
    .map_err(|e| format!("{e:?}"))?;
    let input = TransactionInput::new(
        TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(TEMPLATE_OUTPOINT),
            index: 0,
        },
        sig_script,
        sequence,
        sig_op_count,
    );
    // Same cap as consensus `check_scripts`: the version-0 sigop field, plus
    // the free per-input allowance. An uncapped meter would accept a spend the
    // node rejects for exceeding that budget.
    let script_units = input.compute_commit.allowed_script_units();
    let spk = pay_to_script_hash_script(redeem);
    let output = TransactionOutput {
        value: SIM_OUTPUT_SOMPI,
        script_public_key: spk.clone(),
        covenant: None,
    };
    let tx = Transaction::new(0, vec![input], vec![output], lock_time, Default::default(), 0, vec![]);
    let entry = UtxoEntry::new(SIM_UTXO_SOMPI, spk, 1, false, None);
    let populated = PopulatedTransaction::new(&tx, vec![entry]);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let ctx = EngineCtx::new(&cache).with_reused(&reused);
    let mut vm = TxScriptEngine::from_transaction_input_with_script_units_limit(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        flags,
        script_units,
    );
    vm.execute().map_err(|e| format!("{e:?}"))
}

/// A direct data push. Template preimages in this crate are at most 75 bytes.
fn push_direct(buf: &mut Vec<u8>, data: &[u8]) -> Result<(), String> {
    if data.len() > 75 {
        return Err("direct push is limited to 75 bytes".to_string());
    }
    buf.push(data.len() as u8);
    buf.extend_from_slice(data);
    Ok(())
}

/// One ordered witness item. `Sig` is a 32-byte secret signed for this same
/// template shape (`lock_time`, `sequence`, and `sig_op_count` included).
/// `Data` is a direct push of at most 75 bytes: a preimage, or the 4-byte
/// dispatch tag a production SilverScript redeem compares first.
///
/// Items are pushed in order, so the first item sits deepest and the last
/// item is on top when the redeem starts. Existing `execute_template_*`
/// helpers keep their own layouts.
pub enum WitnessItem {
    Sig([u8; 32]),
    Data(Vec<u8>),
}

/// Spend `redeem` on the version-0 template shape with an ordered witness.
/// Every signature and the executed transaction share one `lock_time`,
/// `sequence`, and `sig_op_count`. The sigop count is the version-0 budget
/// the node would enforce, not a bypass.
pub fn execute_ordered_witness(
    redeem: &[u8],
    lock_time: u64,
    sequence: u64,
    sig_op_count: u8,
    items: &[WitnessItem],
) -> Result<(), String> {
    let mut satisfier = Vec::new();
    for item in items {
        match item {
            WitnessItem::Sig(secret) => satisfier.extend(template_sig_push(
                redeem,
                secret,
                lock_time,
                sequence,
                sig_op_count,
            )?),
            WitnessItem::Data(data) => push_direct(&mut satisfier, data)?,
        }
    }
    execute_template_p2sh(redeem, satisfier, lock_time, sequence, sig_op_count)
}

/// Sign and spend a singlesig redeem on the version-0 template shape.
pub fn execute_template_singlesig(redeem: &[u8], secret: &[u8; 32]) -> Result<(), String> {
    let satisfier = template_sig_push(redeem, secret, 0, 0, 1)?;
    execute_template_p2sh(redeem, satisfier, 0, 0, 1)
}

/// Sign and spend a hashlock redeem on the same version-0 shape.
/// The witness pushes the signature, then the preimage, so `OpBlake2b`
/// consumes the preimage before `OpCheckSig` consumes the signature.
pub fn execute_template_hashlock(
    redeem: &[u8],
    secret: &[u8; 32],
    preimage: &[u8],
) -> Result<(), String> {
    let mut satisfier = template_sig_push(redeem, secret, 0, 0, 1)?;
    push_direct(&mut satisfier, preimage)?;
    execute_template_p2sh(redeem, satisfier, 0, 0, 1)
}

/// Sign and spend an absolute timelock redeem on the same version-0 shape.
/// `lock_time` is the transaction lock time. `OpCheckLockTimeVerify` accepts
/// it only when it is at least the value in the script and the input sequence
/// is not final. Sequence stays 0, which is not final.
pub fn execute_template_timelock(
    redeem: &[u8],
    secret: &[u8; 32],
    lock_time: u64,
) -> Result<(), String> {
    let satisfier = template_sig_push(redeem, secret, lock_time, 0, 1)?;
    execute_template_p2sh(redeem, satisfier, lock_time, 0, 1)
}

/// Sign and spend a relative timelock (CSV) on the same version-0 shape.
/// `sequence` is the input sequence. `OpCheckSequenceVerify` accepts it only
/// when it is at least the value in the script. Lock time stays 0.
pub fn execute_template_relative_timelock(
    redeem: &[u8],
    secret: &[u8; 32],
    sequence: u64,
) -> Result<(), String> {
    let satisfier = template_sig_push(redeem, secret, 0, sequence, 1)?;
    execute_template_p2sh(redeem, satisfier, 0, sequence, 1)
}

/// Sign and spend an HTLC on the same version-0 shape.
///
/// The redeem is `OP_IF` blake2b-hashlock plus the receiver key, `OP_ELSE`
/// absolute timelock plus the sender key. `claim` pushes the preimage and
/// `OpTrue`. A refund pushes `OpFalse` and no preimage. Sigop count is 2,
/// matching `SpendKind::Htlc`: both branches contain `OpCheckSig`, and only
/// one of them runs. Sequence stays 0, which is not final, so the refund
/// lock can pass.
pub fn execute_template_htlc(
    redeem: &[u8],
    secret: &[u8; 32],
    lock_time: u64,
    claim: bool,
    preimage: &[u8],
) -> Result<(), String> {
    let mut satisfier = template_sig_push(redeem, secret, lock_time, 0, 2)?;
    if claim {
        push_direct(&mut satisfier, preimage)?;
        satisfier.push(kaspa_txscript::opcodes::codes::OpTrue);
    } else {
        satisfier.push(kaspa_txscript::opcodes::codes::OpFalse);
    }
    execute_template_p2sh(redeem, satisfier, lock_time, 0, 2)
}

/// Sign and spend a two-player channel on the same version-0 shape.
///
/// Cooperative close pushes player 2's signature, then player 1's, then
/// `OpTrue`. The timeout refund pushes only player 1's signature and
/// `OpFalse`. Sigop count is 3, matching `SpendKind::Channel`: the close
/// runs two check-sig opcodes and the timeout arm holds a third. Sequence
/// stays 0.
pub fn execute_template_channel(
    redeem: &[u8],
    p1: &[u8; 32],
    p2: &[u8; 32],
    lock_time: u64,
    cooperative: bool,
) -> Result<(), String> {
    let mut satisfier = Vec::new();
    if cooperative {
        satisfier.extend(template_sig_push(redeem, p2, lock_time, 0, 3)?);
        satisfier.extend(template_sig_push(redeem, p1, lock_time, 0, 3)?);
        satisfier.push(kaspa_txscript::opcodes::codes::OpTrue);
    } else {
        satisfier.extend(template_sig_push(redeem, p1, lock_time, 0, 3)?);
        satisfier.push(kaspa_txscript::opcodes::codes::OpFalse);
    }
    execute_template_p2sh(redeem, satisfier, lock_time, 0, 3)
}

/// Sign and spend a dead-man switch on the same version-0 shape.
///
/// The owner branch pushes the signature and `OpTrue` and spends at any lock
/// time. The heir branch pushes the signature and `OpFalse` and spends only
/// once the lock time reaches the script. Sigop count is 2, matching
/// `SpendKind::Deadman`. Sequence stays 0.
pub fn execute_template_deadman(
    redeem: &[u8],
    secret: &[u8; 32],
    lock_time: u64,
    owner_branch: bool,
) -> Result<(), String> {
    let mut satisfier = template_sig_push(redeem, secret, lock_time, 0, 2)?;
    satisfier.push(if owner_branch {
        kaspa_txscript::opcodes::codes::OpTrue
    } else {
        kaspa_txscript::opcodes::codes::OpFalse
    });
    execute_template_p2sh(redeem, satisfier, lock_time, 0, 2)
}

/// Sign and spend a binary-outcome selector on the same version-0 shape.
///
/// `branch` 1 reveals outcome A (`OpTrue` on top). `branch` 2 reveals outcome
/// B (`OpFalse` then `OpTrue`, so the outer condition is false). `branch` 0
/// is the relative-timelock refund (`OpFalse` twice). Sigop count is 3,
/// matching `SpendKind::BinaryOracleSelect`. Lock time stays 0. `sequence`
/// is the input sequence the refund arm compares.
pub fn execute_template_binary_oracle(
    redeem: &[u8],
    secret: &[u8; 32],
    sequence: u64,
    branch: u8,
    preimage: &[u8],
) -> Result<(), String> {
    let mut satisfier = template_sig_push(redeem, secret, 0, sequence, 3)?;
    match branch {
        1 => {
            push_direct(&mut satisfier, preimage)?;
            satisfier.push(kaspa_txscript::opcodes::codes::OpTrue);
        }
        2 => {
            push_direct(&mut satisfier, preimage)?;
            satisfier.push(kaspa_txscript::opcodes::codes::OpTrue);
            satisfier.push(kaspa_txscript::opcodes::codes::OpFalse);
        }
        0 => {
            satisfier.push(kaspa_txscript::opcodes::codes::OpFalse);
            satisfier.push(kaspa_txscript::opcodes::codes::OpFalse);
        }
        _ => return Err("binary branch must be 0, 1, or 2".to_string()),
    }
    execute_template_p2sh(redeem, satisfier, 0, sequence, 3)
}

/// Outpoint for the refreshing-lock shape. It is not the Phase 1 template
/// outpoint `07…07` and not the unsigned simulation outpoint `09…09`.
const KEEP_OUTPOINT: [u8; 32] = [8u8; 32];
/// One KAS. The baked fee is subtracted from this input, not from the Phase 1
/// 0.9 KAS template output.
const KEEP_INPUT_SOMPI: u64 = 100_000_000;

/// One covenant check on a refreshing lock. The signature is always for the
/// transaction this shape builds, so a rejection is the script rule.
/// Phase 1 `execute_template_*` shapes are not used here.
pub enum KeepShape {
    /// One output. Same script public key. Amount is the input minus `fee_sompi`.
    Continuation,
    /// One output. Amount is right. The script public key is a different P2SH.
    Redirect,
    /// One output. Same script public key. Amount is one sompi under the baked fee.
    FeeSkim,
    /// Two outputs. The first is the honest continuation. The script requires one.
    ExtraOutput,
}

/// Spend `redeem` as a refreshing lock on v2.0.1.
///
/// The redeem is the product script: owner `OpCheckSigVerify`, then one input,
/// one output, output amount = input amount minus the fee, output script = input script.
/// Sigop count is 1, matching `SpendKind::Keep`. Version is 0. Lock time and
/// sequence are 0. Nothing is broadcast.
pub fn execute_keep(
    redeem: &[u8],
    secret: &[u8; 32],
    fee_sompi: u64,
    shape: KeepShape,
) -> Result<(), String> {
    if fee_sompi == 0 || fee_sompi >= KEEP_INPUT_SOMPI {
        return Err("keep fee must sit strictly between 0 and the input amount".to_string());
    }
    let honest = KEEP_INPUT_SOMPI - fee_sompi;
    let same = pay_to_script_hash_script(redeem);
    let outputs = match shape {
        KeepShape::Continuation => vec![TransactionOutput {
            value: honest,
            script_public_key: same.clone(),
            covenant: None,
        }],
        KeepShape::Redirect => vec![TransactionOutput {
            value: honest,
            script_public_key: pay_to_script_hash_script(b"not-this-lock"),
            covenant: None,
        }],
        KeepShape::FeeSkim => {
            if honest <= 1 {
                return Err("fee skim needs an honest output above 1 sompi".to_string());
            }
            vec![TransactionOutput {
                value: honest - 1,
                script_public_key: same.clone(),
                covenant: None,
            }]
        }
        KeepShape::ExtraOutput => vec![
            TransactionOutput {
                value: honest,
                script_public_key: same.clone(),
                covenant: None,
            },
            TransactionOutput {
                value: 1,
                script_public_key: same.clone(),
                covenant: None,
            },
        ],
    };
    execute_shaped_p2sh(redeem, secret, KEEP_INPUT_SOMPI, &same, outputs, KEEP_OUTPOINT, 0, &[])
}

/// Outpoint for the pay-list shape. It is not the refreshing-lock outpoint.
const WHITELIST_OUTPOINT: [u8; 32] = [6u8; 32];

/// One covenant check on a pay list. The signature is for the transaction this
/// shape builds. `Pay` of a key the redeem does not list is the reject case.
pub enum WhitelistShape {
    /// One output pays this 32-byte key the input minus `fee_sompi`.
    Pay([u8; 32]),
    /// One output pays this key one sompi under that amount.
    FeeSkim([u8; 32]),
    /// Two outputs. The first pays this key the honest amount.
    ExtraOutput([u8; 32]),
}

/// A version-0 pay-to-pubkey script. The product redeem compares these bytes
/// with a leading version of zero, which is `00 00` in either endianness.
fn p2pk_spk(xonly: &[u8; 32]) -> kaspa_consensus_core::tx::ScriptPublicKey {
    let mut script = Vec::with_capacity(34);
    script.push(0x20);
    script.extend_from_slice(xonly);
    script.push(0xac);
    kaspa_consensus_core::tx::ScriptPublicKey::from_vec(0, script)
}

/// Spend `redeem` as a pay list on v2.0.1.
///
/// The redeem is the product script: owner `OpCheckSigVerify`, one input, one
/// output, output amount = input amount minus the fee, and the output script
/// equal to one listed pay-to-pubkey script. Sigop count is 1, matching
/// `SpendKind::Whitelist`. Version is 0. Nothing is broadcast.
pub fn execute_whitelist(
    redeem: &[u8],
    secret: &[u8; 32],
    fee_sompi: u64,
    shape: WhitelistShape,
) -> Result<(), String> {
    if fee_sompi == 0 || fee_sompi >= KEEP_INPUT_SOMPI {
        return Err("whitelist fee must sit strictly between 0 and the input amount".to_string());
    }
    let honest = KEEP_INPUT_SOMPI - fee_sompi;
    let input_spk = pay_to_script_hash_script(redeem);
    let recipient = match shape {
        WhitelistShape::Pay(key) | WhitelistShape::FeeSkim(key) | WhitelistShape::ExtraOutput(key) => key,
    };
    let dest = p2pk_spk(&recipient);
    let outputs = match shape {
        WhitelistShape::Pay(_) => vec![TransactionOutput {
            value: honest,
            script_public_key: dest,
            covenant: None,
        }],
        WhitelistShape::FeeSkim(_) => {
            if honest <= 1 {
                return Err("fee skim needs an honest output above 1 sompi".to_string());
            }
            vec![TransactionOutput {
                value: honest - 1,
                script_public_key: dest,
                covenant: None,
            }]
        }
        WhitelistShape::ExtraOutput(_) => vec![
            TransactionOutput {
                value: honest,
                script_public_key: dest.clone(),
                covenant: None,
            },
            TransactionOutput {
                value: 1,
                script_public_key: dest,
                covenant: None,
            },
        ],
    };
    execute_shaped_p2sh(
        redeem,
        secret,
        KEEP_INPUT_SOMPI,
        &input_spk,
        outputs,
        WHITELIST_OUTPOINT,
        0,
        &[],
    )
}

fn execute_shaped_p2sh(
    redeem: &[u8],
    secret: &[u8; 32],
    input_sompi: u64,
    input_spk: &kaspa_consensus_core::tx::ScriptPublicKey,
    outputs: Vec<TransactionOutput>,
    outpoint: [u8; 32],
    sequence: u64,
    after_sig: &[u8],
) -> Result<(), String> {
    let flags = post_toccata_flags();
    let sig_op_count = 1u8;
    let mut satisfier = shaped_sig_push(
        secret,
        sig_op_count,
        outpoint,
        input_sompi,
        input_spk,
        &outputs,
        sequence,
    )?;
    satisfier.extend_from_slice(after_sig);
    let sig_script = pay_to_script_hash_signature_script_with_flags(
        redeem.to_vec(),
        satisfier,
        flags,
    )
    .map_err(|e| format!("{e:?}"))?;
    let input = TransactionInput::new(
        TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(outpoint),
            index: 0,
        },
        sig_script,
        sequence,
        sig_op_count,
    );
    let script_units = input.compute_commit.allowed_script_units();
    let tx = Transaction::new(0, vec![input], outputs, 0, Default::default(), 0, vec![]);
    let entry = UtxoEntry::new(input_sompi, input_spk.clone(), 1, false, None);
    let populated = PopulatedTransaction::new(&tx, vec![entry]);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let ctx = EngineCtx::new(&cache).with_reused(&reused);
    let mut vm = TxScriptEngine::from_transaction_input_with_script_units_limit(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        flags,
        script_units,
    );
    vm.execute().map_err(|e| format!("{e:?}"))
}

fn shaped_sig_push(
    secret: &[u8; 32],
    sig_op_count: u8,
    outpoint: [u8; 32],
    input_sompi: u64,
    input_spk: &kaspa_consensus_core::tx::ScriptPublicKey,
    outputs: &[TransactionOutput],
    sequence: u64,
) -> Result<Vec<u8>, String> {
    let sk = secp256k1::SecretKey::from_slice(secret).map_err(|e| format!("{e}"))?;
    let kp = secp256k1::Keypair::from_secret_key(secp256k1::SECP256K1, &sk);
    let blank = TransactionInput::new(
        TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(outpoint),
            index: 0,
        },
        vec![],
        sequence,
        sig_op_count,
    );
    let tx = Transaction::new(0, vec![blank], outputs.to_vec(), 0, Default::default(), 0, vec![]);
    let entry = UtxoEntry::new(input_sompi, input_spk.clone(), 1, false, None);
    let populated = PopulatedTransaction::new(&tx, vec![entry]);
    let reused = SigHashReusedValuesUnsync::new();
    let sighash = calc_schnorr_signature_hash(&populated, 0, SIG_HASH_ALL, &reused);
    let msg = secp256k1::Message::from_digest_slice(sighash.as_bytes().as_slice())
        .map_err(|e| format!("{e}"))?;
    let sig = kp.sign_schnorr(msg);
    let mut satisfier = Vec::with_capacity(65);
    satisfier.push(65);
    satisfier.extend_from_slice(sig.as_ref());
    satisfier.push(SIG_HASH_ALL.to_u8());
    Ok(satisfier)
}

/// Outpoint id for a parimutuel settlement. Input `i` uses this id and index `i`.
const PARI_OUTPOINT: [u8; 32] = [5u8; 32];
/// Outpoint for a parimutuel refund. One input, index 0.
const PARI_REFUND_OUTPOINT: [u8; 32] = [4u8; 32];

/// One settlement output. The script public key is the version-0 pay-to-pubkey
/// script for `xonly`, which is the form the product redeem compares.
pub struct PariOutput {
    pub value: u64,
    pub xonly: [u8; 32],
}

/// Settle one ticket of a parimutuel redeem on v2.0.1.
///
/// `input_amounts` are in the redeem's baked order (YES legs, then NO legs).
/// Only `executed_input` carries this redeem's P2SH and the preimage witness.
/// The other inputs carry the baked amounts under a different locking script:
/// this redeem checks those amounts, not those locking scripts. Outputs are
/// winner pay-to-pubkey scripts, then the fee key when the fee is non-zero.
/// Sigop count is 1. Version is 0. Nothing is broadcast.
pub fn execute_parimutuel_settle(
    redeem: &[u8],
    executed_input: usize,
    preimage: &[u8],
    input_amounts: &[u64],
    outputs: &[PariOutput],
) -> Result<(), String> {
    if input_amounts.is_empty() || input_amounts.len() > 8 {
        return Err("parimutuel settle needs 1 to 8 inputs".to_string());
    }
    if executed_input >= input_amounts.len() {
        return Err("executed input is outside the stake list".to_string());
    }
    if outputs.is_empty() || outputs.len() > 9 {
        return Err("parimutuel settle needs 1 to 9 outputs".to_string());
    }
    let flags = post_toccata_flags();
    let mut satisfier = Vec::new();
    push_direct(&mut satisfier, preimage)?;
    satisfier.push(kaspa_txscript::opcodes::codes::OpTrue);
    let sig_script = pay_to_script_hash_signature_script_with_flags(
        redeem.to_vec(),
        satisfier,
        flags,
    )
    .map_err(|e| format!("{e:?}"))?;
    let mut inputs = Vec::with_capacity(input_amounts.len());
    let mut entries = Vec::with_capacity(input_amounts.len());
    for (i, amount) in input_amounts.iter().enumerate() {
        let spk = if i == executed_input {
            pay_to_script_hash_script(redeem)
        } else {
            pay_to_script_hash_script(&[0xee, i as u8])
        };
        inputs.push(TransactionInput::new(
            TransactionOutpoint {
                transaction_id: TransactionId::from_bytes(PARI_OUTPOINT),
                index: i as u32,
            },
            if i == executed_input { sig_script.clone() } else { Vec::new() },
            0,
            1,
        ));
        entries.push(UtxoEntry::new(*amount, spk, 1, false, None));
    }
    let tx_outputs: Vec<TransactionOutput> = outputs
        .iter()
        .map(|output| TransactionOutput {
            value: output.value,
            script_public_key: p2pk_spk(&output.xonly),
            covenant: None,
        })
        .collect();
    let script_units = inputs[executed_input].compute_commit.allowed_script_units();
    let tx = Transaction::new(0, inputs, tx_outputs, 0, Default::default(), 0, vec![]);
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let ctx = EngineCtx::new(&cache).with_reused(&reused);
    let mut vm = TxScriptEngine::from_transaction_input_with_script_units_limit(
        &populated,
        &populated.tx.inputs[executed_input],
        executed_input,
        &populated.entries[executed_input],
        ctx,
        flags,
        script_units,
    );
    vm.execute().map_err(|e| format!("{e:?}"))
}

/// Refund one parimutuel ticket after its relative lock.
///
/// The refund arm is the owner's signature and `OpCheckSequenceVerify`. It does
/// not bind the output. Sigop count is 1. Version is 0. Nothing is broadcast.
pub fn execute_parimutuel_refund(
    redeem: &[u8],
    secret: &[u8; 32],
    sequence: u64,
    input_sompi: u64,
    output_value: u64,
    recipient: &[u8; 32],
) -> Result<(), String> {
    let input_spk = pay_to_script_hash_script(redeem);
    let outputs = vec![TransactionOutput {
        value: output_value,
        script_public_key: p2pk_spk(recipient),
        covenant: None,
    }];
    execute_shaped_p2sh(
        redeem,
        secret,
        input_sompi,
        &input_spk,
        outputs,
        PARI_REFUND_OUTPOINT,
        sequence,
        &[kaspa_txscript::opcodes::codes::OpFalse],
    )
}

/// Outpoint for a winner-bound spend. One input uses index 0. An extra-input
/// rejection uses index 1 for the second coin.
const WINNER_OUTPOINT: [u8; 32] = [3u8; 32];

/// Spend a winner-bound redeem on v2.0.1.
///
/// `secret` is the winner key for the signed form. `None` is the unsigned form:
/// the script result is the output binding itself. `shape` 0 pays `recipient`
/// the input minus `fee_sompi`. Shape 1 lowers that output by one sompi. Shape
/// 2 adds a second output. Shape 3 adds a second input. The redeem decides
/// which recipient is legal. Sigop count is 1 when a signature is present and
/// 0 when it is not. Version is 0. Nothing is broadcast.
pub fn execute_winner_bound(
    redeem: &[u8],
    secret: Option<[u8; 32]>,
    fee_sompi: u64,
    recipient: [u8; 32],
    shape: u8,
) -> Result<(), String> {
    if fee_sompi == 0 || fee_sompi >= KEEP_INPUT_SOMPI {
        return Err("winner fee must sit strictly between 0 and the input amount".to_string());
    }
    if shape > 3 {
        return Err("winner shape must be 0, 1, 2, or 3".to_string());
    }
    let honest = KEEP_INPUT_SOMPI - fee_sompi;
    let dest = p2pk_spk(&recipient);
    let outputs = match shape {
        1 => {
            if honest <= 1 {
                return Err("fee skim needs an honest output above 1 sompi".to_string());
            }
            vec![TransactionOutput {
                value: honest - 1,
                script_public_key: dest,
                covenant: None,
            }]
        }
        2 => vec![
            TransactionOutput {
                value: honest,
                script_public_key: dest.clone(),
                covenant: None,
            },
            TransactionOutput {
                value: 1,
                script_public_key: dest,
                covenant: None,
            },
        ],
        _ => vec![TransactionOutput {
            value: honest,
            script_public_key: dest,
            covenant: None,
        }],
    };
    let input_count = if shape == 3 { 2 } else { 1 };
    let sig_op_count = if secret.is_some() { 1u8 } else { 0u8 };
    let flags = post_toccata_flags();
    let input_spk = pay_to_script_hash_script(redeem);
    let mut inputs = Vec::with_capacity(input_count);
    let mut entries = Vec::with_capacity(input_count);
    for i in 0..input_count {
        let spk = if i == 0 {
            input_spk.clone()
        } else {
            pay_to_script_hash_script(&[0xee, 0x03])
        };
        inputs.push(TransactionInput::new(
            TransactionOutpoint {
                transaction_id: TransactionId::from_bytes(WINNER_OUTPOINT),
                index: i as u32,
            },
            vec![],
            0,
            if i == 0 { sig_op_count } else { 0 },
        ));
        let amount = if i == 0 { KEEP_INPUT_SOMPI } else { 1_000 };
        entries.push(UtxoEntry::new(amount, spk, 1, false, None));
    }
    if let Some(secret) = secret {
        let satisfier = sign_input(
            &secret,
            sig_op_count,
            &inputs,
            &entries,
            &outputs,
            0,
        )?;
        let sig_script = pay_to_script_hash_signature_script_with_flags(
            redeem.to_vec(),
            satisfier,
            flags,
        )
        .map_err(|e| format!("{e:?}"))?;
        inputs[0].signature_script = sig_script;
    } else {
        inputs[0].signature_script = pay_to_script_hash_signature_script_with_flags(
            redeem.to_vec(),
            vec![],
            flags,
        )
        .map_err(|e| format!("{e:?}"))?;
    }
    let script_units = inputs[0].compute_commit.allowed_script_units();
    let tx = Transaction::new(0, inputs, outputs, 0, Default::default(), 0, vec![]);
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let ctx = EngineCtx::new(&cache).with_reused(&reused);
    let mut vm = TxScriptEngine::from_transaction_input_with_script_units_limit(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        flags,
        script_units,
    );
    vm.execute().map_err(|e| format!("{e:?}"))
}

fn sign_input(
    secret: &[u8; 32],
    sig_op_count: u8,
    inputs: &[TransactionInput],
    entries: &[UtxoEntry],
    outputs: &[TransactionOutput],
    index: usize,
) -> Result<Vec<u8>, String> {
    let sk = secp256k1::SecretKey::from_slice(secret).map_err(|e| format!("{e}"))?;
    let kp = secp256k1::Keypair::from_secret_key(secp256k1::SECP256K1, &sk);
    let mut blank_inputs = inputs.to_vec();
    blank_inputs[index].signature_script.clear();
    if let Some(commit) = blank_inputs[index].compute_commit.sig_op_count() {
        if commit != sig_op_count {
            return Err("sigop count on the signed input does not match".to_string());
        }
    }
    let tx = Transaction::new(0, blank_inputs, outputs.to_vec(), 0, Default::default(), 0, vec![]);
    let populated = PopulatedTransaction::new(&tx, entries.to_vec());
    let reused = SigHashReusedValuesUnsync::new();
    let sighash = calc_schnorr_signature_hash(&populated, index, SIG_HASH_ALL, &reused);
    let msg = secp256k1::Message::from_digest_slice(sighash.as_bytes().as_slice())
        .map_err(|e| format!("{e}"))?;
    let sig = kp.sign_schnorr(msg);
    let mut satisfier = Vec::with_capacity(65);
    satisfier.push(65);
    satisfier.extend_from_slice(sig.as_ref());
    satisfier.push(SIG_HASH_ALL.to_u8());
    Ok(satisfier)
}

/// Outpoint for an escrow-bound spend. One input uses index 0. An extra-input
/// rejection uses index 1 for the second coin.
const ESCROW_OUTPOINT: [u8; 32] = [2u8; 32];

/// Spend an escrow-bound redeem on v2.0.1.
///
/// `branch` 0 pays party A: the witness is the signature, then `OpTrue`.
/// `branch` 1 pays party B: the signature, then `OpTrue`, then `OpFalse`, so
/// the outer condition is false and the inner condition is true. `branch` 2
/// is the relative-lock refund: the signature, then `OpFalse` twice. Shape 0
/// pays `recipient` the input minus `fee_sompi`. Shape 1 lowers that output
/// by one sompi. Shape 2 adds a second output. Shape 3 adds a second input.
/// The pay arms decide which recipient is legal. The refund arm checks the
/// signature and the sequence. It does not bind the output. Sigop count is 3.
/// Version is 0. Nothing is broadcast.
pub fn execute_escrow_bound(
    redeem: &[u8],
    secret: &[u8; 32],
    fee_sompi: u64,
    sequence: u64,
    recipient: [u8; 32],
    branch: u8,
    shape: u8,
) -> Result<(), String> {
    if fee_sompi == 0 || fee_sompi >= KEEP_INPUT_SOMPI {
        return Err("escrow fee must sit strictly between 0 and the input amount".to_string());
    }
    if shape > 3 {
        return Err("escrow shape must be 0, 1, 2, or 3".to_string());
    }
    let after_sig: &[u8] = match branch {
        0 => &[kaspa_txscript::opcodes::codes::OpTrue],
        1 => &[
            kaspa_txscript::opcodes::codes::OpTrue,
            kaspa_txscript::opcodes::codes::OpFalse,
        ],
        2 => &[
            kaspa_txscript::opcodes::codes::OpFalse,
            kaspa_txscript::opcodes::codes::OpFalse,
        ],
        _ => return Err("escrow branch must be 0, 1, or 2".to_string()),
    };
    let honest = KEEP_INPUT_SOMPI - fee_sompi;
    let dest = p2pk_spk(&recipient);
    let outputs = match shape {
        1 => {
            if honest <= 1 {
                return Err("fee skim needs an honest output above 1 sompi".to_string());
            }
            vec![TransactionOutput {
                value: honest - 1,
                script_public_key: dest,
                covenant: None,
            }]
        }
        2 => vec![
            TransactionOutput {
                value: honest,
                script_public_key: dest.clone(),
                covenant: None,
            },
            TransactionOutput {
                value: 1,
                script_public_key: dest,
                covenant: None,
            },
        ],
        _ => vec![TransactionOutput {
            value: honest,
            script_public_key: dest,
            covenant: None,
        }],
    };
    let input_count = if shape == 3 { 2 } else { 1 };
    let sig_op_count = 3u8;
    let flags = post_toccata_flags();
    let input_spk = pay_to_script_hash_script(redeem);
    let mut inputs = Vec::with_capacity(input_count);
    let mut entries = Vec::with_capacity(input_count);
    for i in 0..input_count {
        let spk = if i == 0 {
            input_spk.clone()
        } else {
            pay_to_script_hash_script(&[0xee, 0x02])
        };
        inputs.push(TransactionInput::new(
            TransactionOutpoint {
                transaction_id: TransactionId::from_bytes(ESCROW_OUTPOINT),
                index: i as u32,
            },
            vec![],
            if i == 0 { sequence } else { 0 },
            if i == 0 { sig_op_count } else { 0 },
        ));
        let amount = if i == 0 { KEEP_INPUT_SOMPI } else { 1_000 };
        entries.push(UtxoEntry::new(amount, spk, 1, false, None));
    }
    let mut satisfier = sign_input(secret, sig_op_count, &inputs, &entries, &outputs, 0)?;
    satisfier.extend_from_slice(after_sig);
    let sig_script = pay_to_script_hash_signature_script_with_flags(
        redeem.to_vec(),
        satisfier,
        flags,
    )
    .map_err(|e| format!("{e:?}"))?;
    inputs[0].signature_script = sig_script;
    let script_units = inputs[0].compute_commit.allowed_script_units();
    let tx = Transaction::new(0, inputs, outputs, 0, Default::default(), 0, vec![]);
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let ctx = EngineCtx::new(&cache).with_reused(&reused);
    let mut vm = TxScriptEngine::from_transaction_input_with_script_units_limit(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        flags,
        script_units,
    );
    vm.execute().map_err(|e| format!("{e:?}"))
}

/// One P2SH input and the redeem the next output must carry.
/// The amount state lives inside those redeems. The locking script is the
/// P2SH of the redeem. Nothing in this value is broadcast.
pub struct CovenantLeg {
    pub redeem: Vec<u8>,
    pub witness: Vec<u8>,
    pub value: u64,
}

/// One covenant output. The locking script is the P2SH of `redeem`.
/// The output carries the same covenant id as the input. Nothing is broadcast.
pub struct CovenantOutput {
    pub redeem: Vec<u8>,
    pub value: u64,
}

const COVENANT_OUTPOINT: [u8; 32] = [4u8; 32];
const COVENANT_SIGOP: u8 = 160;
/// One legacy signature, in version-1 compute-budget units (1000 grams / 100).
/// Version 1 sighash does not commit this field. The node rejects a nonzero
/// sigop count on a version-1 input.
pub(crate) const COVENANT_COMPUTE_BUDGET: u16 = 10;

/// One UTXO line for the address record.
/// A covenant id is included only when it is 32 bytes.
/// An authorizing input is included only together with that id.
pub fn format_utxo_covenant_line(
    txid: &str,
    index: u32,
    covenant_id: Option<&str>,
    authorizing_input: Option<u16>,
) -> String {
    let id = covenant_id.unwrap_or("").trim();
    let present = id.len() == 64 && id.chars().all(|c| c.is_ascii_hexdigit());
    if present {
        match authorizing_input {
            Some(input) => format!("{txid} {index} {} {input}", id.to_ascii_lowercase()),
            None => format!("{txid} {index} {}", id.to_ascii_lowercase()),
        }
    } else {
        format!("{txid} {index}")
    }
}

fn covenant_input(outpoint: TransactionOutpoint, signature_script: Vec<u8>, version: u16) -> TransactionInput {
    if version >= 1 {
        TransactionInput::new_with_compute_budget(outpoint, signature_script, 0, COVENANT_COMPUTE_BUDGET)
    } else {
        TransactionInput::new(outpoint, signature_script, 0, COVENANT_SIGOP)
    }
}

fn covenant_tx(
    covenant_id: [u8; 32],
    redeem: &[u8],
    witness: &[u8],
    input_value: u64,
    lock_time: u64,
    version: u16,
    outpoint: [u8; 32],
    outputs: &[CovenantOutput],
) -> Result<(Transaction, Vec<UtxoEntry>), String> {
    // The historical engine can execute a synthetic v0 script against
    // bound outputs. A real v0 transaction cannot carry that binding.
    if version != 1 && !(version == 0 && outpoint == COVENANT_OUTPOINT) {
        return Err("a covenant output requires transaction version 1".to_string());
    }
    if outputs.is_empty() || outputs.len() > 8 {
        return Err("covenant execution needs 1 to 8 outputs".to_string());
    }
    let flags = post_toccata_flags();
    let id = Hash::from_bytes(covenant_id);
    let sig = pay_to_script_hash_signature_script_with_flags(redeem.to_vec(), witness.to_vec(), flags)
        .map_err(|err| format!("{err:?}"))?;
    let tx_input = covenant_input(
        TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(outpoint),
            index: 0,
        },
        sig,
        version,
    );
    let entry = UtxoEntry::new(
        input_value,
        pay_to_script_hash_script(redeem),
        SIM_DAA,
        false,
        Some(id),
    );
    let tx_outputs = outputs
        .iter()
        .map(|output| TransactionOutput {
            value: output.value,
            script_public_key: pay_to_script_hash_script(&output.redeem),
            covenant: Some(CovenantBinding {
                authorizing_input: 0,
                covenant_id: id,
            }),
        })
        .collect();
    let tx = Transaction::new(version, vec![tx_input], tx_outputs, lock_time, Default::default(), 0, vec![]);
    Ok((tx, vec![entry]))
}

/// Sighash for a covenant spend with an empty witness.
///
/// The outpoint is 32 bytes of `0x04`, the sigop count is 160, and the DAA is
/// the post-Toccata score. A signature over any other shape will not verify.
/// This function does not sign and does not broadcast.
/// The covenant id a plain input must use for these outputs.
///
/// The hash covers the outpoint and each output's index, value, and script.
/// It does not cover a covenant binding. This function does not broadcast.
pub fn genesis_covenant_id(outpoint: [u8; 32], outputs: &[CovenantOutput]) -> Result<[u8; 32], String> {
    let paired = outputs
        .iter()
        .enumerate()
        .map(|(index, output)| {
            (
                index as u32,
                CovenantOutput {
                    redeem: output.redeem.clone(),
                    value: output.value,
                },
            )
        })
        .collect::<Vec<_>>();
    genesis_covenant_id_at(outpoint, 0, &paired)
}

/// Same hash as [`genesis_covenant_id`], with the funding output index and each
/// authorized output index supplied by the caller. The binding is not hashed.
/// This function does not broadcast.
pub fn genesis_covenant_id_at(
    outpoint: [u8; 32],
    index: u32,
    outputs: &[(u32, CovenantOutput)],
) -> Result<[u8; 32], String> {
    if outputs.is_empty() || outputs.len() > 8 {
        return Err("a state output list is 1 to 8 outputs".to_string());
    }
    let tx_outputs = outputs
        .iter()
        .map(|(_, output)| TransactionOutput {
            value: output.value,
            script_public_key: pay_to_script_hash_script(&output.redeem),
            covenant: None,
        })
        .collect::<Vec<_>>();
    let id = kaspa_consensus_core::hashing::covenant_id::covenant_id(
        TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(outpoint),
            index,
        },
        outputs.iter().enumerate().map(|(slot, (output_index, _))| (*output_index, &tx_outputs[slot])),
    );
    let raw = id.as_bytes();
    let slice = raw.as_slice();
    if slice.len() != 32 {
        return Err("genesis covenant id was not 32 bytes".to_string());
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(slice);
    Ok(out)
}

pub fn covenant_sighash(
    covenant_id: [u8; 32],
    redeem: &[u8],
    input_value: u64,
    lock_time: u64,
    version: u16,
    outputs: &[CovenantOutput],
) -> Result<[u8; 32], String> {
    let (tx, entries) = covenant_tx(
        covenant_id,
        redeem,
        &[],
        input_value,
        lock_time,
        version,
        COVENANT_OUTPOINT,
        outputs,
    )?;
    let populated = PopulatedTransaction::new(&tx, entries);
    let reused = SigHashReusedValuesUnsync::new();
    let sighash = calc_schnorr_signature_hash(&populated, 0, SIG_HASH_ALL, &reused);
    let raw = sighash.as_bytes();
    let slice = raw.as_slice();
    if slice.len() != 32 {
        return Err("sighash was not 32 bytes".to_string());
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(slice);
    Ok(out)
}

/// What an encoder can say about one covenant output.
///
/// `submit` is always false. This function does not construct a node client
/// and does not broadcast. `may_submit` is true only for version 1, a
/// signature that verifies against that sighash, and an outpoint other than
/// the local simulation id.
pub struct CovenantInspection {
    pub authorizing_input: u16,
    pub covenant_id: [u8; 32],
    pub version: u16,
    pub outpoint: [u8; 32],
    pub simulation_outpoint: bool,
    pub signature_matches: bool,
    pub may_submit: bool,
    pub submit: bool,
    pub sighash: [u8; 32],
}

pub fn inspect_covenant_output(
    covenant_id: [u8; 32],
    redeem: &[u8],
    input_value: u64,
    lock_time: u64,
    version: u16,
    outpoint: [u8; 32],
    outputs: &[CovenantOutput],
    pubkey: Option<&[u8; 32]>,
    signature: Option<&[u8; 64]>,
) -> Result<CovenantInspection, String> {
    let covenant_id = if outpoint == COVENANT_OUTPOINT {
        covenant_id
    } else {
        genesis_covenant_id(outpoint, outputs)?
    };
    let (tx, entries) = covenant_tx(
        covenant_id,
        redeem,
        &[],
        input_value,
        lock_time,
        version,
        outpoint,
        outputs,
    )?;
    let binding = tx.outputs[0]
        .covenant
        .ok_or_else(|| "the covenant output has no binding".to_string())?;
    if binding.authorizing_input != 0 {
        return Err("the authorizing input is not 0".to_string());
    }
    let populated = PopulatedTransaction::new(&tx, entries);
    let reused = SigHashReusedValuesUnsync::new();
    let sighash = calc_schnorr_signature_hash(&populated, 0, SIG_HASH_ALL, &reused);
    let mut sighash_bytes = [0u8; 32];
    sighash_bytes.copy_from_slice(sighash.as_bytes().as_slice());
    let signature_matches = match (pubkey, signature) {
        (Some(key), Some(sig)) => verify_schnorr(&sighash_bytes, key, sig),
        _ => false,
    };
    let simulation_outpoint = outpoint == COVENANT_OUTPOINT;
    let may_submit = version == 1 && signature_matches && !simulation_outpoint;
    let mut id_bytes = [0u8; 32];
    id_bytes.copy_from_slice(binding.covenant_id.as_bytes().as_slice());
    Ok(CovenantInspection {
        authorizing_input: binding.authorizing_input,
        covenant_id: id_bytes,
        version: tx.version,
        outpoint,
        simulation_outpoint,
        signature_matches,
        may_submit,
        submit: false,
        sighash: sighash_bytes,
    })
}

/// Inspect a continuation. The output keeps the input covenant id.
///
/// A real outpoint does not become a new genesis id here. The simulation
/// outpoint and the local simulation id are refused. This function does not
/// open a socket.
pub fn inspect_continuation_output(
    covenant_id: [u8; 32],
    redeem: &[u8],
    input_value: u64,
    lock_time: u64,
    version: u16,
    outpoint: [u8; 32],
    outputs: &[CovenantOutput],
    pubkey: Option<&[u8; 32]>,
    signature: Option<&[u8; 64]>,
) -> Result<CovenantInspection, String> {
    if outpoint == COVENANT_OUTPOINT {
        return Err("a continuation outpoint is not the local simulation id".to_string());
    }
    if covenant_id == [7u8; 32] {
        return Err("the local simulation id is not a continuation".to_string());
    }
    let genesis = genesis_covenant_id(outpoint, outputs)?;
    if genesis == covenant_id {
        return Err("this id is the genesis id of these outputs".to_string());
    }
    let (tx, entries) = covenant_tx(
        covenant_id,
        redeem,
        &[],
        input_value,
        lock_time,
        version,
        outpoint,
        outputs,
    )?;
    let populated = PopulatedTransaction::new(&tx, entries);
    CovenantsContext::from_tx(&populated).map_err(|err| format!("{err:?}"))?;
    let binding = tx.outputs[0]
        .covenant
        .ok_or_else(|| "the continuation output has no binding".to_string())?;
    if binding.authorizing_input != 0 {
        return Err("the authorizing input is not 0".to_string());
    }
    let mut id_bytes = [0u8; 32];
    id_bytes.copy_from_slice(binding.covenant_id.as_bytes().as_slice());
    if id_bytes != covenant_id {
        return Err("the continuation output changed the covenant id".to_string());
    }
    let reused = SigHashReusedValuesUnsync::new();
    let sighash = calc_schnorr_signature_hash(&populated, 0, SIG_HASH_ALL, &reused);
    let mut sighash_bytes = [0u8; 32];
    sighash_bytes.copy_from_slice(sighash.as_bytes().as_slice());
    let signature_matches = match (pubkey, signature) {
        (Some(key), Some(sig)) => verify_schnorr(&sighash_bytes, key, sig),
        _ => false,
    };
    let may_submit = version == 1 && signature_matches;
    Ok(CovenantInspection {
        authorizing_input: binding.authorizing_input,
        covenant_id: id_bytes,
        version: tx.version,
        outpoint,
        simulation_outpoint: false,
        signature_matches,
        may_submit,
        submit: false,
        sighash: sighash_bytes,
    })
}

/// Build a continuation transaction. The output covenant id is the one passed in.
///
/// This does not construct a client and does not open a socket.
pub fn prepare_continuation_rpc(
    covenant_id: [u8; 32],
    redeem: &[u8],
    input_value: u64,
    lock_time: u64,
    version: u16,
    outpoint: [u8; 32],
    outputs: &[CovenantOutput],
    pubkey: &[u8; 32],
    signature: &[u8; 64],
    node_url: &str,
    witness: &[u8],
) -> Result<kaspa_rpc_core::RpcTransaction, String> {
    let seen = inspect_continuation_output(
        covenant_id,
        redeem,
        input_value,
        lock_time,
        version,
        outpoint,
        outputs,
        Some(pubkey),
        Some(signature),
    )?;
    submit_guard(seen.version, seen.signature_matches, &seen.outpoint, node_url)?;
    let (tx, _) = covenant_tx(
        seen.covenant_id,
        redeem,
        witness,
        input_value,
        lock_time,
        version,
        outpoint,
        outputs,
    )?;
    let rpc = kaspa_rpc_core::RpcTransaction::from(&tx);
    let binding = rpc
        .outputs
        .first()
        .and_then(|output| output.covenant.as_ref())
        .ok_or_else(|| "the continuation output lost its binding".to_string())?;
    let mut got = [0u8; 32];
    got.copy_from_slice(binding.0.covenant_id.as_bytes().as_slice());
    if got != covenant_id {
        return Err("the continuation rpc changed the covenant id".to_string());
    }
    Ok(rpc)
}

/// Refuse a submit before any socket is opened.
///
/// The node URL must be passed in by the caller. This function does not
/// read the process environment and does not construct a client.
pub fn submit_guard(version: u16, signature_matches: bool, outpoint: &[u8; 32], node_url: &str) -> Result<(), String> {
    if version != 1 {
        return Err("transaction version must be 1".to_string());
    }
    if !signature_matches {
        return Err("the signature does not match the version-1 sighash".to_string());
    }
    if *outpoint == COVENANT_OUTPOINT {
        return Err("the outpoint is the local simulation id".to_string());
    }
    let url = node_url.trim();
    if url.is_empty() {
        return Err("the node url is empty".to_string());
    }
    if !(url.starts_with("ws://") || url.starts_with("wss://")) {
        return Err("the node url must be an explicit websocket url".to_string());
    }
    Ok(())
}

/// Build the v2 RPC transaction after the submit guard.
///
/// This returns the transaction the node would receive, including the
/// covenant binding. It does not construct a client and does not open a
/// socket. The binary opens a socket only after this returns Ok.
pub fn prepare_covenant_rpc(
    covenant_id: [u8; 32],
    redeem: &[u8],
    input_value: u64,
    lock_time: u64,
    version: u16,
    outpoint: [u8; 32],
    outputs: &[CovenantOutput],
    pubkey: &[u8; 32],
    signature: &[u8; 64],
    node_url: &str,
) -> Result<kaspa_rpc_core::RpcTransaction, String> {
    prepare_covenant_rpc_with_witness(
        covenant_id,
        redeem,
        input_value,
        lock_time,
        version,
        outpoint,
        outputs,
        pubkey,
        signature,
        node_url,
        &[],
    )
}

/// Same as [`prepare_covenant_rpc`], with the witness bytes in the signature
/// script. The sighash still ignores that script. This function does not open
/// a socket.
pub fn prepare_covenant_rpc_with_witness(
    covenant_id: [u8; 32],
    redeem: &[u8],
    input_value: u64,
    lock_time: u64,
    version: u16,
    outpoint: [u8; 32],
    outputs: &[CovenantOutput],
    pubkey: &[u8; 32],
    signature: &[u8; 64],
    node_url: &str,
    witness: &[u8],
) -> Result<kaspa_rpc_core::RpcTransaction, String> {
    let seen = inspect_covenant_output(
        covenant_id,
        redeem,
        input_value,
        lock_time,
        version,
        outpoint,
        outputs,
        Some(pubkey),
        Some(signature),
    )?;
    submit_guard(seen.version, seen.signature_matches, &seen.outpoint, node_url)?;
    let (tx, _) = covenant_tx(
        seen.covenant_id,
        redeem,
        witness,
        input_value,
        lock_time,
        version,
        outpoint,
        outputs,
    )?;
    let rpc = kaspa_rpc_core::RpcTransaction::from(&tx);
    if rpc.outputs.first().and_then(|output| output.covenant.as_ref()).is_none() {
        return Err("the rpc output lost the covenant binding".to_string());
    }
    Ok(rpc)
}

/// A version-1 spend of a covenant output to a plain script.
///
/// The output has no covenant binding. The input carries a compute budget and
/// a sigop count of 0. This function does not open a socket.
pub fn prepare_plain_exit_rpc(
    redeem: &[u8],
    witness: &[u8],
    outpoint: [u8; 32],
    plain_script: &[u8],
    output_value: u64,
) -> Result<kaspa_rpc_core::RpcTransaction, String> {
    let flags = post_toccata_flags();
    let sig = pay_to_script_hash_signature_script_with_flags(redeem.to_vec(), witness.to_vec(), flags)
        .map_err(|err| format!("{err:?}"))?;
    let tx_input = TransactionInput::new_with_compute_budget(
        TransactionOutpoint {
            transaction_id: TransactionId::from_bytes(outpoint),
            index: 0,
        },
        sig,
        0,
        COVENANT_COMPUTE_BUDGET,
    );
    let tx = Transaction::new(
        1,
        vec![tx_input],
        vec![TransactionOutput {
            value: output_value,
            script_public_key: ScriptPublicKey::from_vec(0, plain_script.to_vec()),
            covenant: None,
        }],
        0,
        Default::default(),
        0,
        vec![],
    );
    let rpc = kaspa_rpc_core::RpcTransaction::from(&tx);
    if rpc.outputs.first().and_then(|output| output.covenant.as_ref()).is_some() {
        return Err("the exit output kept a covenant binding".to_string());
    }
    if rpc.inputs.first().is_none_or(|input| input.sig_op_count != 0) {
        return Err("the exit input kept a sigop count".to_string());
    }
    Ok(rpc)
}

fn verify_schnorr(message: &[u8], pubkey: &[u8; 32], signature: &[u8; 64]) -> bool {
    let Ok(key) = secp256k1::XOnlyPublicKey::from_slice(pubkey) else {
        return false;
    };
    let Ok(sig) = secp256k1::schnorr::Signature::from_slice(signature) else {
        return false;
    };
    let Ok(msg) = secp256k1::Message::from_digest_slice(message) else {
        return false;
    };
    sig.verify(&msg, &key).is_ok()
}

/// Run one covenant input against one or more covenant outputs.
///
/// `execute_replay` still builds every output with no covenant. This function
/// is the explicit mode. Nothing is broadcast.
pub fn execute_covenant_tx(
    covenant_id: [u8; 32],
    input: CovenantLeg,
    lock_time: u64,
    version: u16,
    outputs: &[CovenantOutput],
) -> Result<(), String> {
    let (tx, entries) = covenant_tx(
        covenant_id,
        &input.redeem,
        &input.witness,
        input.value,
        lock_time,
        version,
        COVENANT_OUTPOINT,
        outputs,
    )?;
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let cov = CovenantsContext::from_tx(&populated).map_err(|err| format!("{err:?}"))?;
    let ctx = EngineCtx::new(&cache).with_reused(&reused).with_covenants_ctx(&cov);
    let mut vm = TxScriptEngine::from_transaction_input(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        post_toccata_flags(),
    );
    vm.execute().map_err(|err| format!("{err:?}"))
}

/// Run one covenant input against one covenant output.
///
/// `execute_replay` still builds every output with no covenant. This function
/// is the explicit mode: the UTXO and the output share `covenant_id`.
/// Spend one covenant input to one plain script.
///
/// The output has no covenant binding. The input UTXO carries `covenant_id`.
/// Nothing is broadcast and no node client is constructed.
pub fn execute_covenant_exit(
    covenant_id: [u8; 32],
    redeem: &[u8],
    witness: &[u8],
    input_value: u64,
    plain_script: Vec<u8>,
    output_value: u64,
) -> Result<(), String> {
    let flags = post_toccata_flags();
    let id = Hash::from_bytes(covenant_id);
    let sig = pay_to_script_hash_signature_script_with_flags(redeem.to_vec(), witness.to_vec(), flags)
        .map_err(|err| format!("{err:?}"))?;
    let tx_input = TransactionInput::new(
        TransactionOutpoint {
            transaction_id: TransactionId::from_bytes([6u8; 32]),
            index: 0,
        },
        sig,
        0,
        0,
    );
    let entry = UtxoEntry::new(
        input_value,
        pay_to_script_hash_script(redeem),
        SIM_DAA,
        false,
        Some(id),
    );
    let output = TransactionOutput {
        value: output_value,
        script_public_key: ScriptPublicKey::from_vec(0, plain_script),
        covenant: None,
    };
    let tx = Transaction::new(1, vec![tx_input], vec![output], 0, Default::default(), 0, vec![]);
    let populated = PopulatedTransaction::new(&tx, vec![entry]);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let cov = CovenantsContext::from_tx(&populated).map_err(|err| format!("{err:?}"))?;
    let ctx = EngineCtx::new(&cache).with_reused(&reused).with_covenants_ctx(&cov);
    let mut vm = TxScriptEngine::from_transaction_input(
        &populated,
        &populated.tx.inputs[0],
        0,
        &populated.entries[0],
        ctx,
        flags,
    );
    vm.execute().map_err(|err| format!("{err:?}"))
}

pub fn execute_covenant(
    covenant_id: [u8; 32],
    input: CovenantLeg,
    output_redeem: Vec<u8>,
    output_value: u64,
) -> Result<(), String> {
    execute_covenant_tx(
        covenant_id,
        input,
        0,
        0,
        &[CovenantOutput {
            redeem: output_redeem,
            value: output_value,
        }],
    )
}

/// Run one posted program as input 1 beside one amount-state redeem.
///
/// Input 0 is the amount-state lock. Both inputs share covenant id
/// 32 bytes of 0x07. The amount witness names 1000. The executed script
/// is input 1. This is that known pair. It is not a general extra-input
/// switch. Nothing is broadcast.
pub fn execute_amount_pair(
    program_redeem: &[u8],
    program_witness: &[u8],
    amount_redeem: &[u8],
) -> Result<(), String> {
    const PAY_TAG: [u8; 4] = [0x24, 0x9d, 0x2e, 0xbf];
    const AMOUNT: i64 = 1_000;
    if amount_redeem.is_empty() || program_redeem.is_empty() {
        return Err("the amount-state redeem and the program redeem are both required".to_string());
    }
    let flags = post_toccata_flags();
    let covenant_id = Hash::from_bytes([7u8; 32]);
    let mut builder = ScriptBuilder::with_flags(flags);
    builder
        .add_data(&AMOUNT.to_le_bytes())
        .map_err(|err| format!("{err:?}"))?;
    builder.add_data(&PAY_TAG).map_err(|err| format!("{err:?}"))?;
    let amount_witness = builder.drain();
    let redeems = [amount_redeem, program_redeem];
    let witnesses = [amount_witness.as_slice(), program_witness];
    let mut inputs = Vec::with_capacity(2);
    let mut entries = Vec::with_capacity(2);
    for index in 0..2 {
        let sig = pay_to_script_hash_signature_script_with_flags(
            redeems[index].to_vec(),
            witnesses[index].to_vec(),
            flags,
        )
        .map_err(|err| format!("{err:?}"))?;
        let mut txid = [4u8; 32];
        txid[0] = index as u8;
        inputs.push(TransactionInput::new(
            TransactionOutpoint {
                transaction_id: TransactionId::from_bytes(txid),
                index: 0,
            },
            sig,
            0,
            160,
        ));
        entries.push(UtxoEntry::new(
            1_000,
            pay_to_script_hash_script(redeems[index]),
            474_165_565,
            false,
            Some(covenant_id),
        ));
    }
    let tx = Transaction::new(
        0,
        inputs,
        vec![TransactionOutput {
            value: 1_000,
            script_public_key: pay_to_script_hash_script(program_redeem),
            covenant: Some(CovenantBinding {
                authorizing_input: 0,
                covenant_id,
            }),
        }],
        0,
        Default::default(),
        0,
        vec![],
    );
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let cov = CovenantsContext::from_tx(&populated).map_err(|err| format!("{err:?}"))?;
    let ctx = EngineCtx::new(&cache).with_reused(&reused).with_covenants_ctx(&cov);
    let mut vm = TxScriptEngine::from_transaction_input(
        &populated,
        &populated.tx.inputs[1],
        1,
        &populated.entries[1],
        ctx,
        flags,
    );
    vm.execute().map_err(|err| format!("{err:?}"))
}

/// Execute one input of a caller-supplied version-0-or-later transaction.
///
/// The blob is little-endian. Outputs carry no covenant. A native empty
/// payload hashes as `ZERO_HASH` on this engine. Nothing is broadcast.
///
/// Layout: version u16, lock time u64, payload length u32, payload, input
/// count u16, then each input as outpoint (32 bytes plus index u32), sequence
/// u64, sigop u8, signature-script length u32, signature script, utxo amount
/// u64, locking-script version u16, locking-script length u32, locking script,
/// DAA u64, coinbase u8. Then output count u16, each output as value u64,
/// script version u16, script length u32, script. Then the executed input
/// index as u16. No trailing bytes.
pub fn execute_replay(blob: &[u8]) -> Result<(), String> {
    replay(blob, ReplayScope::General).map(|_| ())
}

/// Maximum binary stdin length for a compiled one-input preview.
pub const METER_INPUT_LIMIT: usize = 512 * 1024;

/// Consumption recorded by the native engine after a successful replay.
pub struct ReplayUsage {
    pub used_script_units: u64,
    pub allowed_script_units: u64,
    pub used_sig_ops: u16,
}

/// Run a v0 one-input, one-output preview with the original input limit.
pub fn measured_replay(blob: &[u8]) -> Result<ReplayUsage, String> {
    if blob.len() > METER_INPUT_LIMIT {
        return Err("meter input is too large".to_string());
    }
    replay(blob, ReplayScope::Preview)
}

/// Maximum transport size for a complete version 1 replay, in bytes.
pub const REPLAY_V1_LIMIT: usize = 2 * 1024 * 1024;

/// Run legacy authoring fixtures using the v0 layout of execute_replay.
/// The extended v1 layout has its own entry point and is never inferred.
pub fn author_replay_v0(blob: &[u8]) -> Result<ReplayUsage, String> {
    if blob.len() > REPLAY_V1_LIMIT || !blob.starts_with(&[0, 0]) {
        return Err("replay requires a bounded version 0 record".into());
    }
    replay(blob, ReplayScope::General)
}

/// Decode the little-endian record emitted by the backend's replay_blob_v2.
/// A v1 input has a mandatory budget after the zero sigop byte and an
/// optional covenant id after coinbase. Each output has an optional binding.
/// Only the selected script is executed. The caller must check every input.
pub fn execute_replay_v1(blob: &[u8]) -> Result<ReplayUsage, String> {
    if blob.len() > REPLAY_V1_LIMIT {
        return Err("replay frame too large".into());
    }
    replay(blob, ReplayScope::Covenant)
}

#[derive(Clone, Copy, PartialEq)]
enum ReplayScope {
    Covenant,
    General,
    Preview,
}

fn replay(blob: &[u8], scope: ReplayScope) -> Result<ReplayUsage, String> {
    let mut cur = ReplayCursor { raw: blob, at: 0 };
    let version = cur.u16("version")?;
    let v1 = scope == ReplayScope::Covenant;
    if v1 && version != 1 {
        return Err("replay requires transaction version 1".into());
    }
    if scope == ReplayScope::Preview && version != 0 {
        return Err("meter requires a version 0 transaction".to_string());
    }
    let lock_time = cur.u64("lock time")?;
    let payload_len = cur.u32("payload length")? as usize;
    if payload_len > 100_000 {
        return Err("replay payload is too large".to_string());
    }
    let payload = cur.vec(payload_len, "payload")?;
    let input_count = cur.u16("input count")? as usize;
    if scope == ReplayScope::Preview && input_count != 1 {
        return Err("meter requires one input".to_string());
    }
    if input_count == 0 || input_count > 16 {
        return Err("replay needs 1 to 16 inputs".to_string());
    }
    let mut available = 0u64;
    let mut outpoints = std::collections::HashSet::new();
    let mut inputs = Vec::with_capacity(input_count);
    let mut entries = Vec::with_capacity(input_count);
    for _ in 0..input_count {
        let mut txid = [0u8; 32];
        txid.copy_from_slice(cur.take(32, "outpoint")?);
        let index = cur.u32("outpoint index")?;
        let sequence = cur.u64("sequence")?;
        let sigop = cur.u8("sigop")?;
        let budget = if v1 {
            if sigop != 0 || cur.u8("budget flag")? != 1 || !outpoints.insert((txid, index)) {
                return Err("replay requires a distinct outpoint, a budget and zero sigops".into());
            }
            Some(cur.u16("compute budget")?)
        } else {
            None
        };
        let sig_len = cur.u32("signature script length")? as usize;
        if sig_len > (if v1 { 250_000 } else { 100_000 }) {
            return Err("replay signature script is too large".to_string());
        }
        let sig_script = cur.vec(sig_len, "signature script")?;
        let amount = cur.u64("utxo amount")?;
        let spk_version = cur.u16("utxo script version")?;
        if v1 {
            if spk_version != 0 || amount == 0 {
                return Err("replay requires a positive coin with a supported script".into());
            }
            available = available.checked_add(amount)
                .filter(|total| *total <= kaspa_consensus_core::constants::MAX_SOMPI)
                .ok_or("replay input sum exceeds the sompi range")?;
        }
        if scope == ReplayScope::Preview && spk_version != 0 {
            return Err("meter requires a version 0 utxo script".to_string());
        }
        let spk_len = cur.u32("utxo script length")? as usize;
        if spk_len > 10_000 {
            return Err("replay locking script is too large".to_string());
        }
        let spk = cur.vec(spk_len, "utxo script")?;
        let daa = cur.u64("utxo daa")?;
        let coinbase = cur.u8("coinbase")?;
        if coinbase > 1 {
            return Err("coinbase must be 0 or 1".to_string());
        }
        let outpoint = TransactionOutpoint { transaction_id: TransactionId::from_bytes(txid), index };
        inputs.push(match budget {
            Some(value) => TransactionInput::new_with_compute_budget(outpoint, sig_script, sequence, value),
            None => TransactionInput::new(outpoint, sig_script, sequence, sigop),
        });
        let covenant_id = if v1 && cur.present("coin covenant flag")? {
            Some(cur.covenant_id()?)
        } else {
            None
        };
        entries.push(UtxoEntry::new(
            amount,
            ScriptPublicKey::from_vec(spk_version, spk),
            daa,
            coinbase == 1,
            covenant_id,
        ));
    }
    let output_count = cur.u16("output count")? as usize;
    if scope == ReplayScope::Preview && output_count != 1 {
        return Err("meter requires one output".to_string());
    }
    if output_count == 0 || output_count > 16 {
        return Err("replay needs 1 to 16 outputs".to_string());
    }
    let mut outputs = Vec::with_capacity(output_count);
    for _ in 0..output_count {
        let value = cur.u64("output value")?;
        let spk_version = cur.u16("output script version")?;
        if v1 {
            if spk_version != 0 || value == 0 {
                return Err("replay requires a positive output with a supported script".into());
            }
            available = available.checked_sub(value).ok_or("replay outputs exceed inputs")?;
        }
        if scope == ReplayScope::Preview && spk_version != 0 {
            return Err("meter requires a version 0 output script".to_string());
        }
        let spk_len = cur.u32("output script length")? as usize;
        if spk_len > 10_000 {
            return Err("replay output script is too large".to_string());
        }
        let spk = cur.vec(spk_len, "output script")?;
        let covenant = if v1 && cur.present("binding flag")? {
            let authorizing_input = cur.u16("authorizing input")?;
            if usize::from(authorizing_input) >= input_count {
                return Err("replay output binding names a missing input".into());
            }
            Some(CovenantBinding { authorizing_input, covenant_id: cur.covenant_id()? })
        } else {
            None
        };
        outputs.push(TransactionOutput {
            value,
            script_public_key: ScriptPublicKey::from_vec(spk_version, spk),
            covenant,
        });
    }
    let execute_index = cur.u16("execute index")? as usize;
    if cur.at != cur.raw.len() {
        return Err("replay blob has trailing bytes".to_string());
    }
    if execute_index >= inputs.len() {
        return Err("execute index is outside the inputs".to_string());
    }
    let flags = post_toccata_flags();
    let script_units = inputs[execute_index].compute_commit.allowed_script_units();
    let tx = Transaction::new(version, inputs, outputs, lock_time, Default::default(), 0, payload);
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let ctx = EngineCtx::new(&cache).with_reused(&reused);
    let covenants;
    let ctx = if v1 {
        covenants = CovenantsContext::from_tx(&populated)
            .map_err(|_| "invalid covenant context".to_string())?;
        ctx.with_covenants_ctx(&covenants)
    } else {
        ctx
    };
    let mut vm = TxScriptEngine::from_transaction_input_with_script_units_limit(
        &populated,
        &populated.tx.inputs[execute_index],
        execute_index,
        &populated.entries[execute_index],
        ctx,
        flags,
        script_units,
    );
    vm.execute().map_err(|e| format!("{e:?}"))?;
    Ok(ReplayUsage {
        used_script_units: vm.used_script_units().0,
        allowed_script_units: script_units.0,
        used_sig_ops: vm.used_sig_ops(),
    })
}

struct ReplayCursor<'a> {
    raw: &'a [u8],
    at: usize,
}

impl<'a> ReplayCursor<'a> {
    fn present(&mut self, name: &str) -> Result<bool, String> {
        match self.u8(name)? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(format!("replay invalid {name}")),
        }
    }

    fn covenant_id(&mut self) -> Result<Hash, String> {
        let mut bytes = [0; 32];
        bytes.copy_from_slice(self.take(32, "covenant id")?);
        Ok(Hash::from_bytes(bytes))
    }

    fn take(&mut self, n: usize, what: &str) -> Result<&'a [u8], String> {
        let end = self.at.checked_add(n).ok_or_else(|| format!("replay blob truncated at {what}"))?;
        if end > self.raw.len() {
            return Err(format!("replay blob truncated at {what}"));
        }
        let start = self.at;
        self.at = end;
        Ok(&self.raw[start..end])
    }

    fn u8(&mut self, what: &str) -> Result<u8, String> {
        Ok(self.take(1, what)?[0])
    }

    fn u16(&mut self, what: &str) -> Result<u16, String> {
        let b = self.take(2, what)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    fn u32(&mut self, what: &str) -> Result<u32, String> {
        let b = self.take(4, what)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn u64(&mut self, what: &str) -> Result<u64, String> {
        let b = self.take(8, what)?;
        let mut raw = [0u8; 8];
        raw.copy_from_slice(b);
        Ok(u64::from_le_bytes(raw))
    }

    fn vec(&mut self, n: usize, what: &str) -> Result<Vec<u8>, String> {
        Ok(self.take(n, what)?.to_vec())
    }
}

#[cfg(test)]
fn cat_redeem(expected: &[u8]) -> Result<Vec<u8>, String> {
    let flags = post_toccata_flags();
    build_script(flags, |sb| {
        sb.add_data(&[0x0a])?
            .add_data(&[0x0b])?
            .add_op(codes::OpCat)?
            .add_data(expected)?
            .add_op(codes::OpEqual)
    })
}

#[cfg(test)]
fn error_kind(err: &str) -> &'static str {
    if err.contains("OpcodeDisabled") {
        "disabled"
    } else if err.contains("InvalidOpcode") {
        "invalid"
    } else if err.contains("OpcodeReserved") {
        "reserved"
    } else {
        "other"
    }
}

/// Byte sets from the `matches!` bodies of the disassembler classifiers.
/// Ranges (`0xdb..=0xff`) and single bytes are both collected. A parse that
/// finds nothing fails the sweep instead of treating every byte as executable.
#[cfg(test)]
fn classifier_bytes(src: &str, fn_name: &str) -> Vec<u8> {
    let marker = format!("fn {fn_name}");
    let start = src.find(&marker).unwrap_or_else(|| panic!("fn {fn_name} missing from disassembler"));
    let after = &src[start..];
    let open = after.find('{').unwrap_or_else(|| panic!("fn {fn_name} has no body"));
    let mut depth = 0i32;
    let mut end = open;
    for (i, c) in after[open..].char_indices() {
        match c {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    end = open + i;
                    break;
                }
            }
            _ => {}
        }
    }
    let body = &after[open..=end];
    let mut out = Vec::new();
    let mut i = 0;
    let bytes = body.as_bytes();
    while i + 4 <= bytes.len() {
        if bytes[i] == b'0' && bytes[i + 1] == b'x' {
            if let Ok(lo) = u8::from_str_radix(&body[i + 2..i + 4], 16) {
                let rest = &body[i + 4..];
                let rest_trim = rest.trim_start();
                if let Some(tail) = rest_trim.strip_prefix("..=") {
                    let tail = tail.trim_start();
                    if tail.len() >= 4 && tail.as_bytes()[0] == b'0' && tail.as_bytes()[1] == b'x' {
                        if let Ok(hi) = u8::from_str_radix(&tail[2..4], 16) {
                            for b in lo..=hi {
                                out.push(b);
                            }
                            i += 4;
                            continue;
                        }
                    }
                }
                out.push(lo);
                i += 4;
                continue;
            }
        }
        i += 1;
    }
    out.sort_unstable();
    out.dedup();
    assert!(!out.is_empty(), "classifier {fn_name} parsed empty");
    out
}

// Both fixture families must compile with the same audited binary, even
// when the configured tool directory is outside the operator's home.
#[cfg(test)]
fn pinned_test_compiler() -> std::path::PathBuf {
    const PIN: &str = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f";
    let compiler = std::env::var_os("SILVERC_PATH")
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute() && path.is_file())
        .expect("Set SILVERC_PATH to the absolute path of the pinned silverc binary");
    let out = std::process::Command::new("sha256sum")
        .arg("--")
        .arg(&compiler)
        .output()
        .expect("sha256sum silverc");
    assert!(out.status.success(), "sha256sum failed");
    let result = String::from_utf8_lossy(&out.stdout);
    assert_eq!(result.split_whitespace().next(), Some(PIN), "silverc pin moved");
    compiler
}

#[cfg(test)]
mod winner_payout_engine;
#[cfg(test)]
mod lineage_engine;

#[cfg(test)]
mod tests {
    use super::*;

    const DISASSEMBLER: &str = include_str!("../../src/disassembler.rs");

    /// `OpChainblockSeqCommit`. A bare `from_script` has no `SeqCommitAccessor`,
    /// and the v2.0.1 opcode returns `InvalidOpcode` in that case only. The
    /// disassembler does not classify the byte as reserved-unknown.
    const SEQ_COMMIT: u8 = 0xd4;

    #[test]
    fn a_utxo_line_includes_a_covenant_id_only_when_it_is_32_bytes() {
        let txid = "ab".repeat(32);
        assert_eq!(format_utxo_covenant_line(&txid, 0, None, Some(0)), format!("{txid} 0"));
        assert_eq!(format_utxo_covenant_line(&txid, 1, Some(""), None), format!("{txid} 1"));
        assert_eq!(format_utxo_covenant_line(&txid, 2, Some("aa"), Some(1)), format!("{txid} 2"));
        assert_eq!(
            format_utxo_covenant_line(&txid, 3, Some(&"zz".repeat(32)), None),
            format!("{txid} 3")
        );
        let id = "CD".repeat(32);
        assert_eq!(
            format_utxo_covenant_line(&txid, 4, Some(id.as_str()), None),
            format!("{txid} 4 {}", id.to_ascii_lowercase())
        );
        assert_eq!(
            format_utxo_covenant_line(&txid, 5, Some(id.as_str()), Some(0)),
            format!("{txid} 5 {} 0", id.to_ascii_lowercase())
        );
    }

    #[test]
    fn op_cat_p2sh_spend_succeeds() {
        let redeem = cat_redeem(&[0x0a, 0x0b]).unwrap();
        execute_p2sh(&redeem, &[], post_toccata_flags())
            .expect("OpCat redeem must spend under covenants_enabled");
    }

    #[test]
    fn op_cat_p2sh_spend_rejects_mismatch() {
        let redeem = cat_redeem(&[0x0a, 0x0c]).unwrap();
        let err = execute_p2sh(&redeem, &[], post_toccata_flags()).unwrap_err();
        assert_eq!(error_kind(&err), "other", "{err}");
    }

    #[test]
    fn reenabled_opcodes_succeed() {
        let flags = post_toccata_flags();
        let substr = build_script(flags, |sb| {
            sb.add_data(b"abcd")?
                .add_i64(1)?
                .add_i64(3)?
                .add_op(codes::OpSubstr)?
                .add_data(b"bc")?
                .add_op(codes::OpEqual)
        })
        .unwrap();
        execute_standalone(&substr, flags).expect("OpSubstr");

        let mul = build_script(flags, |sb| {
            sb.add_i64(6)?.add_i64(7)?.add_op(codes::OpMul)?.add_i64(42)?.add_op(codes::OpEqual)
        })
        .unwrap();
        execute_standalone(&mul, flags).expect("OpMul");

        let invert = build_script(flags, |sb| {
            sb.add_data(&[0x00])?
                .add_op(codes::OpInvert)?
                .add_data(&[0xff])?
                .add_op(codes::OpEqual)
        })
        .unwrap();
        execute_standalone(&invert, flags).expect("OpInvert");

        // BLAKE3("") from the BLAKE3 spec.
        let empty_blake3: [u8; 32] = [
            0xaf, 0x13, 0x49, 0xb9, 0xf5, 0xf9, 0xa1, 0xa6, 0xa0, 0x40, 0x4d, 0xea, 0x36, 0xdc,
            0xc9, 0x49, 0x9b, 0xcb, 0x25, 0xc9, 0xad, 0xc1, 0x12, 0xb7, 0xcc, 0x9a, 0x93, 0xca,
            0xe4, 0x1f, 0x32, 0x62,
        ];
        let blake = build_script(flags, |sb| {
            sb.add_op(codes::OpFalse)?
                .add_op(codes::OpBlake3)?
                .add_data(&empty_blake3)?
                .add_op(codes::OpEqual)
        })
        .unwrap();
        execute_standalone(&blake, flags).expect("OpBlake3");

        let num = build_script(flags, |sb| {
            sb.add_i64(1)?
                .add_i64(1)?
                .add_op(codes::OpNum2Bin)?
                .add_data(&[0x01])?
                .add_op(codes::OpEqual)
        })
        .unwrap();
        execute_standalone(&num, flags).expect("OpNum2Bin");
    }

    #[test]
    fn disabled_and_invalid_stay_closed() {
        let flags = post_toccata_flags();
        let left = build_script(flags, |sb| sb.add_data(&[1, 2, 3])?.add_i64(1)?.add_op(codes::OpLeft)).unwrap();
        let err = execute_standalone(&left, flags).unwrap_err();
        assert_eq!(error_kind(&err), "disabled", "{err}");

        let err = execute_standalone(&[0xca], flags).unwrap_err();
        assert_eq!(error_kind(&err), "invalid", "{err}");
        let err = execute_standalone(&[0xff], flags).unwrap_err();
        assert_eq!(error_kind(&err), "invalid", "{err}");
        let err = execute_standalone(&[0x65], flags).unwrap_err();
        assert_eq!(error_kind(&err), "reserved", "{err}");

        let cat = cat_redeem(&[0x0a, 0x0b]).unwrap();
        let err = execute_standalone(&cat, pre_toccata_flags()).unwrap_err();
        assert_eq!(error_kind(&err), "disabled", "{err}");
    }

    #[test]
    fn classifier_sweep_matches_engine() {
        let disabled = classifier_bytes(DISASSEMBLER, "is_disabled_byte");
        let unknown = classifier_bytes(DISASSEMBLER, "is_unknown_byte");
        let illegal = classifier_bytes(DISASSEMBLER, "is_always_illegal_byte");
        assert_eq!(disabled.len(), 6, "post-Toccata disabled set is six bytes: {disabled:?}");
        assert!(unknown.contains(&0xca) && unknown.contains(&0xff));
        assert!(!unknown.contains(&SEQ_COMMIT), "seqcommit is named and executable when an accessor is attached");
        assert!(illegal.contains(&0x65) && illegal.contains(&0x66));

        let flags = post_toccata_flags();
        for byte in 0x4fu8..=0xff {
            let is_disabled = disabled.contains(&byte);
            let is_unknown = unknown.contains(&byte);
            let is_illegal = illegal.contains(&byte);
            let err = execute_standalone(&[byte], flags).err();
            let kind = err.as_deref().map(error_kind).unwrap_or("ok");
            if byte == SEQ_COMMIT {
                assert!(!is_disabled && !is_unknown && !is_illegal);
                assert_eq!(
                    kind, "invalid",
                    "bare seqcommit has no accessor and returns InvalidOpcode: {err:?}"
                );
                continue;
            }
            if is_disabled {
                assert_eq!(kind, "disabled", "{byte:#x} {err:?}");
            } else if is_unknown {
                assert_eq!(kind, "invalid", "{byte:#x} {err:?}");
            } else if is_illegal {
                assert_ne!(kind, "ok", "{byte:#x} must fail");
            } else {
                assert_ne!(kind, "disabled", "{byte:#x} executed as disabled: {err:?}");
                assert_ne!(kind, "invalid", "{byte:#x} executed as invalid: {err:?}");
            }
        }
    }

    #[test]
    fn schnorr_p2sh_spend_succeeds() {
        let secret = secp256k1::SecretKey::from_slice(&[0x11; 32]).unwrap();
        let kp = secp256k1::Keypair::from_secret_key(secp256k1::SECP256K1, &secret);
        let xonly = kp.x_only_public_key().0.serialize();
        let flags = post_toccata_flags();
        let redeem = build_script(flags, |sb| sb.add_data(&xonly)?.add_op(codes::OpCheckSig)).unwrap();
        let secret_bytes = [0x11u8; 32];
        let satisfier = sim_schnorr_satisfier(&redeem, &secret_bytes).expect("sim satisfier");
        execute_p2sh(&redeem, &satisfier, flags).expect("schnorr P2SH spend");
        let bad_sat = sim_schnorr_satisfier(&redeem, &[0x22u8; 32]).expect("wrong-key satisfier");
        assert!(execute_p2sh(&redeem, &bad_sat, flags).is_err(), "wrong key must fail");
    }

    #[test]
    fn template_singlesig_spends_with_v2_sighash() {
        let secret = [0x0bu8; 32];
        let kp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&secret).unwrap(),
        );
        let xonly = kp.x_only_public_key().0.serialize();
        let flags = post_toccata_flags();
        let redeem = build_script(flags, |sb| sb.add_data(&xonly)?.add_op(codes::OpCheckSig)).unwrap();
        execute_template_singlesig(&redeem, &secret).expect("template singlesig");
        let wrong = [0x63u8; 32];
        assert!(execute_template_singlesig(&redeem, &wrong).is_err(), "wrong key must fail");
    }

    #[test]
    fn ordered_witness_signs_the_same_template_shape() {
        let secret = [0x0bu8; 32];
        let kp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&secret).unwrap(),
        );
        let xonly = kp.x_only_public_key().0.serialize();
        let flags = post_toccata_flags();
        let redeem = build_script(flags, |sb| sb.add_data(&xonly)?.add_op(codes::OpCheckSig)).unwrap();
        execute_ordered_witness(&redeem, 0, 0, 1, &[WitnessItem::Sig(secret)])
            .expect("ordered witness singlesig");
        let wrong = [0x63u8; 32];
        assert!(
            execute_ordered_witness(&redeem, 0, 0, 1, &[WitnessItem::Sig(wrong)]).is_err(),
            "wrong key must fail"
        );

        let preimage = b"covex-secret-preimage-v1";
        let hash = blake2b256(preimage);
        let hashlock = build_script(flags, |sb| {
            sb.add_op(codes::OpBlake2b)?
                .add_data(&hash)?
                .add_op(codes::OpEqualVerify)?
                .add_data(&xonly)?
                .add_op(codes::OpCheckSig)
        })
        .unwrap();
        execute_ordered_witness(
            &hashlock,
            0,
            0,
            1,
            &[WitnessItem::Sig(secret), WitnessItem::Data(preimage.to_vec())],
        )
        .expect("ordered witness hashlock");
        assert!(
            execute_ordered_witness(
                &hashlock,
                0,
                0,
                1,
                &[
                    WitnessItem::Sig(secret),
                    WitnessItem::Data(b"wrong-preimage".to_vec()),
                ],
            )
            .is_err(),
            "wrong preimage must fail"
        );
    }

    #[test]
    fn template_hashlock_spends_with_v2_sighash() {
        let secret = [0x16u8; 32];
        let preimage = b"covex-secret-preimage-v1";
        let hash = blake2b256(preimage);
        let kp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&secret).unwrap(),
        );
        let xonly = kp.x_only_public_key().0.serialize();
        let flags = post_toccata_flags();
        let redeem = build_script(flags, |sb| {
            sb.add_op(codes::OpBlake2b)?
                .add_data(&hash)?
                .add_op(codes::OpEqualVerify)?
                .add_data(&xonly)?
                .add_op(codes::OpCheckSig)
        })
        .unwrap();
        execute_template_hashlock(&redeem, &secret, preimage).expect("template hashlock");
        assert!(
            execute_template_hashlock(&redeem, &secret, b"wrong-preimage").is_err(),
            "wrong preimage must fail"
        );
        let wrong = [0x62u8; 32];
        assert!(
            execute_template_hashlock(&redeem, &wrong, preimage).is_err(),
            "wrong key must fail"
        );
    }

    #[test]
    fn template_timelock_spends_with_v2_sighash() {
        let secret = [0x37u8; 32];
        let lock_daa = 1_000_000u64;
        let kp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&secret).unwrap(),
        );
        let xonly = kp.x_only_public_key().0.serialize();
        let flags = post_toccata_flags();
        let redeem = build_script(flags, |sb| {
            sb.add_lock_time(lock_daa)?
                .add_op(codes::OpCheckLockTimeVerify)?
                .add_data(&xonly)?
                .add_op(codes::OpCheckSig)
        })
        .unwrap();
        execute_template_timelock(&redeem, &secret, lock_daa).expect("spend at the lock");
        execute_template_timelock(&redeem, &secret, lock_daa + 50).expect("spend after the lock");
        assert!(
            execute_template_timelock(&redeem, &secret, lock_daa - 1).is_err(),
            "spend before the lock must fail"
        );
        let wrong = [0x63u8; 32];
        assert!(
            execute_template_timelock(&redeem, &wrong, lock_daa).is_err(),
            "wrong key must fail"
        );
    }

    #[test]
    fn template_relative_timelock_spends_with_v2_sighash() {
        let secret = [0x5fu8; 32];
        let min_seq = 100u64;
        let kp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&secret).unwrap(),
        );
        let xonly = kp.x_only_public_key().0.serialize();
        let flags = post_toccata_flags();
        let redeem = build_script(flags, |sb| {
            sb.add_lock_time(min_seq)?
                .add_op(codes::OpCheckSequenceVerify)?
                .add_data(&xonly)?
                .add_op(codes::OpCheckSig)
        })
        .unwrap();
        execute_template_relative_timelock(&redeem, &secret, min_seq).expect("spend at the minimum");
        execute_template_relative_timelock(&redeem, &secret, min_seq + 50).expect("spend above the minimum");
        assert!(
            execute_template_relative_timelock(&redeem, &secret, min_seq - 1).is_err(),
            "sequence one below the script must fail"
        );
        let wrong = [0x60u8; 32];
        assert!(
            execute_template_relative_timelock(&redeem, &wrong, min_seq).is_err(),
            "wrong key must fail"
        );
    }

    #[test]
    fn template_htlc_spends_with_v2_sighash() {
        let receiver = [0x47u8; 32];
        let sender = [0x48u8; 32];
        let preimage = b"atomic-swap-secret";
        let hash = blake2b256(preimage);
        let lock_daa = 2_000_000u64;
        let rkp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&receiver).unwrap(),
        );
        let skp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&sender).unwrap(),
        );
        let rpk = rkp.x_only_public_key().0.serialize();
        let spk = skp.x_only_public_key().0.serialize();
        let flags = post_toccata_flags();
        let redeem = build_script(flags, |sb| {
            sb.add_op(codes::OpIf)?
                .add_op(codes::OpBlake2b)?
                .add_data(&hash)?
                .add_op(codes::OpEqualVerify)?
                .add_data(&rpk)?
                .add_op(codes::OpCheckSig)?
                .add_op(codes::OpElse)?
                .add_lock_time(lock_daa)?
                .add_op(codes::OpCheckLockTimeVerify)?
                .add_data(&spk)?
                .add_op(codes::OpCheckSig)?
                .add_op(codes::OpEndIf)
        })
        .unwrap();
        execute_template_htlc(&redeem, &receiver, 0, true, preimage).expect("receiver claim");
        assert!(
            execute_template_htlc(&redeem, &receiver, 0, true, b"wrong").is_err(),
            "wrong preimage must fail"
        );
        assert!(
            execute_template_htlc(&redeem, &sender, 0, true, preimage).is_err(),
            "claim branch requires the receiver key"
        );
        execute_template_htlc(&redeem, &sender, lock_daa, false, b"").expect("sender refund");
        assert!(
            execute_template_htlc(&redeem, &sender, lock_daa - 1, false, b"").is_err(),
            "refund before the lock must fail"
        );
        assert!(
            execute_template_htlc(&redeem, &receiver, lock_daa, false, b"").is_err(),
            "refund branch requires the sender key"
        );
    }

    #[test]
    fn template_channel_spends_with_v2_sighash() {
        let p1 = [0x47u8; 32];
        let p2 = [0x48u8; 32];
        let wrong = [0x63u8; 32];
        let lock_daa = 5_000u64;
        let kp1 = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&p1).unwrap(),
        );
        let kp2 = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&p2).unwrap(),
        );
        let p1x = kp1.x_only_public_key().0.serialize();
        let p2x = kp2.x_only_public_key().0.serialize();
        let flags = post_toccata_flags();
        let redeem = build_script(flags, |sb| {
            sb.add_op(codes::OpIf)?
                .add_data(&p1x)?
                .add_op(codes::OpCheckSigVerify)?
                .add_data(&p2x)?
                .add_op(codes::OpCheckSig)?
                .add_op(codes::OpElse)?
                .add_lock_time(lock_daa)?
                .add_op(codes::OpCheckLockTimeVerify)?
                .add_data(&p1x)?
                .add_op(codes::OpCheckSig)?
                .add_op(codes::OpEndIf)
        })
        .unwrap();
        execute_template_channel(&redeem, &p1, &p2, 0, true).expect("cooperative close");
        assert!(
            execute_template_channel(&redeem, &p1, &wrong, 0, true).is_err(),
            "cooperative close needs both player keys"
        );
        assert!(
            execute_template_channel(&redeem, &p1, &p2, 0, false).is_err(),
            "refund before the timeout must fail"
        );
        execute_template_channel(&redeem, &p1, &p2, lock_daa, false).expect("funder refund");
        assert!(
            execute_template_channel(&redeem, &wrong, &p2, lock_daa, false).is_err(),
            "only the funder can refund"
        );
    }

    #[test]
    fn template_deadman_spends_with_v2_sighash() {
        let owner = [0x5bu8; 32];
        let heir = [0x5cu8; 32];
        let lock_daa = 3_000_000u64;
        let okp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&owner).unwrap(),
        );
        let hkp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&heir).unwrap(),
        );
        let ox = okp.x_only_public_key().0.serialize();
        let hx = hkp.x_only_public_key().0.serialize();
        let flags = post_toccata_flags();
        let redeem = build_script(flags, |sb| {
            sb.add_op(codes::OpIf)?
                .add_data(&ox)?
                .add_op(codes::OpCheckSig)?
                .add_op(codes::OpElse)?
                .add_lock_time(lock_daa)?
                .add_op(codes::OpCheckLockTimeVerify)?
                .add_data(&hx)?
                .add_op(codes::OpCheckSig)?
                .add_op(codes::OpEndIf)
        })
        .unwrap();
        execute_template_deadman(&redeem, &owner, 0, true).expect("owner spends now");
        assert!(
            execute_template_deadman(&redeem, &heir, 0, true).is_err(),
            "the live branch requires the owner key"
        );
        execute_template_deadman(&redeem, &heir, lock_daa, false).expect("heir after the lock");
        assert!(
            execute_template_deadman(&redeem, &heir, lock_daa - 1, false).is_err(),
            "heir before the lock must fail"
        );
        assert!(
            execute_template_deadman(&redeem, &owner, lock_daa, false).is_err(),
            "the inheritance branch requires the heir key"
        );
    }

    #[test]
    fn template_binary_oracle_spends_with_v2_sighash() {
        let winner_a = [0x51u8; 32];
        let winner_b = [0x52u8; 32];
        let refund = [0x53u8; 32];
        let secret_a = b"outcome-A-secret-v1";
        let secret_b = b"outcome-B-secret-v1";
        let hash_a = blake2b256(secret_a);
        let hash_b = blake2b256(secret_b);
        let min_seq = 144u64;
        let akp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&winner_a).unwrap(),
        );
        let bkp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&winner_b).unwrap(),
        );
        let rkp = secp256k1::Keypair::from_secret_key(
            secp256k1::SECP256K1,
            &secp256k1::SecretKey::from_slice(&refund).unwrap(),
        );
        let ax = akp.x_only_public_key().0.serialize();
        let bx = bkp.x_only_public_key().0.serialize();
        let rx = rkp.x_only_public_key().0.serialize();
        let flags = post_toccata_flags();
        let redeem = build_script(flags, |sb| {
            sb.add_op(codes::OpIf)?
                .add_op(codes::OpBlake2b)?
                .add_data(&hash_a)?
                .add_op(codes::OpEqualVerify)?
                .add_data(&ax)?
                .add_op(codes::OpCheckSig)?
                .add_op(codes::OpElse)?
                .add_op(codes::OpIf)?
                .add_op(codes::OpBlake2b)?
                .add_data(&hash_b)?
                .add_op(codes::OpEqualVerify)?
                .add_data(&bx)?
                .add_op(codes::OpCheckSig)?
                .add_op(codes::OpElse)?
                .add_lock_time(min_seq)?
                .add_op(codes::OpCheckSequenceVerify)?
                .add_data(&rx)?
                .add_op(codes::OpCheckSig)?
                .add_op(codes::OpEndIf)?
                .add_op(codes::OpEndIf)
        })
        .unwrap();
        execute_template_binary_oracle(&redeem, &winner_a, 0, 1, secret_a).expect("outcome A");
        execute_template_binary_oracle(&redeem, &winner_b, 0, 2, secret_b).expect("outcome B");
        assert!(
            execute_template_binary_oracle(&redeem, &winner_a, 0, 1, b"nope").is_err(),
            "a bad attestation must fail"
        );
        assert!(
            execute_template_binary_oracle(&redeem, &winner_b, 0, 1, secret_a).is_err(),
            "outcome A requires winner A's key"
        );
        execute_template_binary_oracle(&redeem, &refund, min_seq, 0, b"").expect("refund at the minimum");
        assert!(
            execute_template_binary_oracle(&redeem, &refund, min_seq - 1, 0, b"").is_err(),
            "refund one sequence below the script must fail"
        );
    }
}

#[cfg(test)]
fn blake2b256(data: &[u8]) -> [u8; 32] {
    let digest = blake2b_simd::Params::new()
        .hash_length(32)
        .to_state()
        .update(data)
        .finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(digest.as_bytes());
    out
}

#[cfg(all(test, covex_private_sources))]
mod chess_clock;

#[cfg(all(test, covex_private_sources))]
mod chess_open;

#[cfg(all(test, covex_private_sources))]
mod chess_timeout;

#[cfg(all(test, covex_private_sources))]
mod chess_fee;

#[cfg(test)]
mod covenant_encode;

#[cfg(test)]
mod crowd_entry;

#[cfg(test)]
fn decode_hex_bytes(s: &str) -> Vec<u8> {
    assert!(s.len() % 2 == 0, "odd hex length");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("hex"))
        .collect()
}

#[cfg(test)]
fn sha256_hex(path: &std::path::Path) -> String {
    let out = std::process::Command::new("sha256sum")
        .arg(path)
        .output()
        .expect("sha256sum is required to lock sample sources");
    assert!(
        out.status.success(),
        "sha256sum failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout)
        .expect("sha256sum utf8")
        .split_whitespace()
        .next()
        .expect("sha256sum output")
        .to_string()
}

#[cfg(test)]
struct SampleCase {
    id: String,
    accept: bool,
    lock_time: u64,
    sequence: u64,
    sigop: u8,
    items: Vec<WitnessItem>,
}

#[cfg(test)]
fn parse_sample_cases(text: &str) -> Vec<SampleCase> {
    let mut cases = Vec::new();
    let mut cur: Option<SampleCase> = None;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut parts = line.split_whitespace();
        let head = parts.next().expect("line");
        if head == "case" {
            if let Some(done) = cur.take() {
                assert!(!done.items.is_empty(), "case {} has no witness", done.id);
                cases.push(done);
            }
            let id = parts.next().expect("case id").to_string();
            let expect = parts.next().expect("accept or reject");
            assert!(expect == "accept" || expect == "reject", "{id}");
            let lock_time: u64 = parts.next().expect("lock").parse().expect("lock");
            let sequence: u64 = parts.next().expect("seq").parse().expect("seq");
            let sigop: u8 = parts.next().expect("sigop").parse().expect("sigop");
            assert!(parts.next().is_none(), "trailing junk on case {id}");
            cur = Some(SampleCase {
                id,
                accept: expect == "accept",
                lock_time,
                sequence,
                sigop,
                items: Vec::new(),
            });
        } else if head == "sig" || head == "push" {
            let hex = parts.next().expect("hex");
            assert!(parts.next().is_none(), "trailing junk");
            let bytes = decode_hex_bytes(hex);
            let case = cur.as_mut().expect("item before case");
            if head == "sig" {
                assert_eq!(bytes.len(), 32, "sig must be 32 bytes");
                let mut key = [0u8; 32];
                key.copy_from_slice(&bytes);
                case.items.push(WitnessItem::Sig(key));
            } else {
                assert!(!bytes.is_empty() && bytes.len() <= 75, "push length");
                case.items.push(WitnessItem::Data(bytes));
            }
        } else {
            panic!("unknown sample line: {line}");
        }
    }
    if let Some(done) = cur {
        assert!(!done.items.is_empty(), "case {} has no witness", done.id);
        cases.push(done);
    }
    cases
}

/// Production `entry` samples for the eight Phase 1 kinds. The redeem hex is
/// what silverc v1.0.0 emitted. Each case spends that redeem on the version-0
/// template shape: an accept must pass, a reject must fail. This does not
/// replace the `covenant_builder` goldens.
#[test]
fn phase1_silverscript_samples_spend_on_v2() {
    const KINDS: &[&str] = &[
        "singlesig",
        "hashlock",
        "timelock",
        "relative_timelock",
        "htlc",
        "channel",
        "deadman",
        "binary_oracle_select",
    ];
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("samples/phase1");
    let mut found: Vec<_> = std::fs::read_dir(&root)
        .expect("samples/phase1")
        .map(|ent| ent.expect("dirent").file_name().into_string().expect("utf8"))
        .collect();
    found.sort();
    let mut expect: Vec<&str> = KINDS.to_vec();
    expect.sort();
    assert_eq!(found, expect, "sample set drifted");
    for kind in KINDS {
        let dir = root.join(kind);
        let mut meta = std::collections::BTreeMap::new();
        for line in std::fs::read_to_string(dir.join("meta.txt")).expect("meta").lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let (k, v) = line.split_once(' ').expect("meta field");
            meta.insert(k.to_string(), v.to_string());
        }
        assert_eq!(meta.get("kind").map(String::as_str), Some(*kind));
        assert_eq!(
            meta.get("compiler_sha256_prefix").map(String::as_str),
            Some("1548bbdd442ae3bc")
        );
        let source = dir.join("source.sil");
        assert_eq!(
            sha256_hex(&source),
            meta.get("source_sha256").expect("source hash").as_str(),
            "{kind} source drifted"
        );
        let redeem = decode_hex_bytes(std::fs::read_to_string(dir.join("redeem.hex")).expect("redeem").trim());
        assert!(!redeem.is_empty(), "{kind} redeem");
        let cases = parse_sample_cases(&std::fs::read_to_string(dir.join("cases.txt")).expect("cases"));
        assert!(cases.iter().any(|c| c.accept), "{kind} needs an accept");
        assert!(cases.iter().any(|c| !c.accept), "{kind} needs a reject");
        for case in cases {
            let result = execute_ordered_witness(
                &redeem,
                case.lock_time,
                case.sequence,
                case.sigop,
                &case.items,
            );
            if case.accept {
                result.unwrap_or_else(|e| panic!("{kind} {} must pass: {e}", case.id));
            } else {
                assert!(result.is_err(), "{kind} {} must fail", case.id);
            }
        }
    }
}
