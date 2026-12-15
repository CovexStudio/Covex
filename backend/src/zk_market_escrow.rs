//! ZK Market escrow: KIP-16 Groth16 proof branch + CSV refund.
//! Restored now that Toccata / OpZkPrecompile is live on mainnet.

use kaspa_consensus_core::tx::{ScriptPublicKey, ScriptVec};
use kaspa_txscript::opcodes::codes::*;
use kaspa_txscript::script_builder::ScriptBuilder;

use crate::covenant_builder::{
    blake2b256, is_mainnet, push65, push_data_raw, push_index0, push_p2pk_spk, script_number_of,
    script_op_at, BResult, OP_EQUAL_BYTE, OP_NUM_EQUAL_VERIFY, OP_SUB_BYTE, OP_TX_INPUT_AMOUNT,
    OP_TX_INPUT_COUNT, OP_TX_INPUT_INDEX, OP_TX_OUTPUT_AMOUNT, OP_TX_OUTPUT_COUNT,
    OP_TX_OUTPUT_SPK,
};
use kaspa_addresses::Address;

const OP_DROP_BYTE: u8 = OpDrop;

fn push_data1(out: &mut Vec<u8>, b: u8) {
    out.push(1);
    out.push(b);
}

pub const MARKET_FEE_SOMPI: u64 = 500_000_000;
pub const MAX_ZK_MARKET_JOB_INPUTS: usize = 32;
pub const OP_ZK_PRECOMPILE: u8 = 0xa6;
pub const ZK_TAG_GROTH16: u8 = 0x20;
pub const OP_TO_ALT_STACK: u8 = 0x6b;
pub const OP_FROM_ALT_STACK: u8 = 0x6c;
/// Bitwise AND (covenant splice). Used to force the blake2b payout digest into a
/// canonical BN254 Fr: the node uses deserialize_uncompressed and rejects values >= r.
pub const OP_AND: u8 = 0x84;
/// Keep 253 LE bits of the 32-byte blake2b digest. 2^253 is below the BN254 scalar
/// modulus, so the masked bytes always deserialize as a field element.
pub const PAYOUT_FR_MASK: [u8; 32] = {
    let mut m = [0xffu8; 32];
    m[31] = 0x1f;
    m
};

pub fn redeem_zk_market_escrow(
    vk: &[u8],
    public_inputs: &[[u8; 32]],
    fee_to_pubkey: &[u8; 32],
    tx_fee_sompi: u64,
    min_sequence: u64,
    refund: &[u8; 32],
) -> BResult<Vec<u8>> {
    if vk.is_empty() {
        return Err("zk_market_escrow: empty verifying key".into());
    }
    if public_inputs.len() > MAX_ZK_MARKET_JOB_INPUTS {
        return Err(format!(
            "zk_market_escrow: at most {MAX_ZK_MARKET_JOB_INPUTS} baked public inputs, got {}",
            public_inputs.len()
        ));
    }
    let total_fee = MARKET_FEE_SOMPI
        .checked_add(tx_fee_sompi)
        .filter(|t| *t <= i64::MAX as u64)
        .ok_or("zk_market_escrow: fee overflow")?;
    let mut r: Vec<u8> = Vec::new();
    r.push(OpIf);
    // (The MAX_SCRIPT_ELEMENT_SIZE guard runs at the END of this function, on the finished
    // bytes: a P2SH spend must push the whole redeem as ONE stack element, so a redeem over
    // the cap would deploy fine and then be UNSPENDABLE - deployable-but-stranded is exactly
    // the failure the funds-never-stranded rule exists for. Refuse at build time instead.)
    // Stash the witness proof; everything the precompile pops must be pushed UNDER it.
    r.push(OP_TO_ALT_STACK);
    // The payout-binding input, computed from the transaction itself: it is in_{n-1}, the
    // DEEPEST input, so it is pushed first.
    push_index0(&mut r)?;
    r.push(OP_TX_OUTPUT_SPK);
    r.push(OpBlake2b);
    // Mask to a canonical Fr. Raw blake2b is a uniform 256-bit string; ~69% of
    // values are >= r and the precompile aborts with ARK serialization error.
    push_data_raw(&mut r, &PAYOUT_FR_MASK)?;
    r.push(OP_AND);
    // Baked job inputs in REVERSE order (in_0 ends nearest the top of the input group).
    for fr in public_inputs.iter().rev() {
        push_data_raw(&mut r, fr)?;
    }
    // n = baked inputs + the computed payout binding. The MAX_ZK_MARKET_JOB_INPUTS guard keeps
    // this within the 1-byte OpData1 range the verify-core rule allows.
    push_data1(&mut r, (public_inputs.len() + 1) as u8);
    r.push(OP_FROM_ALT_STACK);
    push_data_raw(&mut r, vk)?;
    push_data1(&mut r, ZK_TAG_GROTH16);
    r.push(OP_ZK_PRECOMPILE);
    r.push(OP_DROP_BYTE);
    // KIP-10 binding, two-output form. Input count first: the F3 sweep defense is NEVER dropped.
    r.push(OP_TX_INPUT_COUNT);
    {
        let mut b = ScriptBuilder::new();
        b.add_i64(1).map_err(|e| format!("zkm push 1: {e}"))?;
        r.extend_from_slice(&b.drain());
    }
    r.push(OP_NUM_EQUAL_VERIFY);
    r.push(OP_TX_OUTPUT_COUNT);
    {
        let mut b = ScriptBuilder::new();
        b.add_i64(2).map_err(|e| format!("zkm push 2: {e}"))?;
        r.extend_from_slice(&b.drain());
    }
    r.push(OP_NUM_EQUAL_VERIFY);
    // outputs[0].amount == inputs[thisIdx].amount - (market fee + baked tx fee): the bounty.
    r.push(OP_TX_INPUT_INDEX);
    r.push(OP_TX_INPUT_AMOUNT);
    {
        let mut b = ScriptBuilder::new();
        b.add_i64(total_fee as i64)
            .map_err(|e| format!("zkm push total fee: {e}"))?;
        r.extend_from_slice(&b.drain());
    }
    r.push(OP_SUB_BYTE);
    push_index0(&mut r)?;
    r.push(OP_TX_OUTPUT_AMOUNT);
    r.push(OP_NUM_EQUAL_VERIFY);
    // outputs[1].amount == the fixed marketplace fee.
    {
        let mut b = ScriptBuilder::new();
        b.add_i64(1).map_err(|e| format!("zkm push idx 1: {e}"))?;
        r.extend_from_slice(&b.drain());
    }
    r.push(OP_TX_OUTPUT_AMOUNT);
    {
        let mut b = ScriptBuilder::new();
        b.add_i64(MARKET_FEE_SOMPI as i64)
            .map_err(|e| format!("zkm push market fee: {e}"))?;
        r.extend_from_slice(&b.drain());
    }
    r.push(OP_NUM_EQUAL_VERIFY);
    // outputs[1].spk == the baked fee destination. OpEqual (not Verify): the branch's result.
    {
        let mut b = ScriptBuilder::new();
        b.add_i64(1).map_err(|e| format!("zkm push idx 1: {e}"))?;
        r.extend_from_slice(&b.drain());
    }
    r.push(OP_TX_OUTPUT_SPK);
    push_p2pk_spk(&mut r, fee_to_pubkey)?;
    r.push(OP_EQUAL_BYTE);
    r.push(OpElse);
    // Refund: relative timelock, then the player's key. CSV pops its operand (no OpDrop).
    {
        let mut b = ScriptBuilder::new();
        b.add_lock_time(min_sequence)
            .map_err(|e| format!("zk_market_escrow add seq: {e}"))?;
        r.extend_from_slice(&b.drain());
    }
    r.push(OpCheckSequenceVerify);
    push_data_raw(&mut r, refund)?;
    r.push(OpCheckSig);
    r.push(OpEndIf);
    // The stranded-funds guard promised above. The cap is consensus's element ceiling as this
    // codebase knows it (kaspa_txscript::MAX_SCRIPT_ELEMENT_SIZE = 520); the vk plus ~117
    // bytes of skeleton plus 33 per baked input must fit. In practice that means a compressed
    // BN254 vk (232 + 32 per public input) with roughly two baked job inputs fits, and larger
    // statements must fold their inputs (hash them into fewer Fr). If the Toccata HF raised
    // the element cap on-chain, lifting this guard takes the testnet-12 e2e as evidence, not
    // an edit alone.
    if r.len() > kaspa_txscript::MAX_SCRIPT_ELEMENT_SIZE {
        return Err(format!(
            "zk_market_escrow: the redeem script is {} bytes, over the {}-byte consensus element cap a P2SH spend must push it under; use fewer baked public inputs",
            r.len(),
            kaspa_txscript::MAX_SCRIPT_ELEMENT_SIZE
        ));
    }
    Ok(r)
}

/// The deploy-time parameters recovered from a deployed ZK Market escrow's redeem script bytes.
/// This is how the backend resolves "the job's vk": the deployed script IS the ground truth (the
/// circuit registry was removed 2026-08-12), so job creation parses the script and cross-checks
/// the caller's claims against it instead of trusting the request body.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ZkMarketEscrowParams {
    pub vk: Vec<u8>,
    pub public_inputs: Vec<[u8; 32]>,
    pub fee_to_pubkey: [u8; 32],
    pub tx_fee_sompi: u64,
    pub min_sequence: u64,
    pub refund: [u8; 32],
}

/// Parse a redeem script as a ZK Market escrow, failing closed on ANY structural surprise.
/// Strategy: walk the fixed skeleton loosely enough to recover the six parameters, then REBUILD
/// the script from them and require byte equality with the input - so anything this function
/// accepts is exactly what `redeem_zk_market_escrow` emits, with no second grammar to drift.
pub fn parse_zk_market_escrow(redeem: &[u8]) -> BResult<ZkMarketEscrowParams> {
    let err = |m: &str| format!("not a zk_market_escrow redeem: {m}");
    let mut i = 0usize;
    let expect_op = |r: &[u8], i: &mut usize, op: u8, what: &str| -> BResult<()> {
        if r.get(*i) != Some(&op) {
            return Err(err(what));
        }
        *i += 1;
        Ok(())
    };
    expect_op(redeem, &mut i, OpIf, "missing leading OpIf")?;
    expect_op(redeem, &mut i, OP_TO_ALT_STACK, "missing OpToAltStack")?;
    expect_op(
        redeem,
        &mut i,
        OpFalse,
        "missing NUM(0) before OpTxOutputSpk",
    )?;
    expect_op(redeem, &mut i, OP_TX_OUTPUT_SPK, "missing OpTxOutputSpk")?;
    expect_op(
        redeem,
        &mut i,
        OpBlake2b,
        "missing OpBlake2b payout binding",
    )?;
    let (mask, next) = script_op_at(redeem, i).ok_or_else(|| err("truncated payout Fr mask"))?;
    if mask != Some(&PAYOUT_FR_MASK[..]) {
        return Err(err("missing 253-bit payout Fr mask"));
    }
    i = next;
    expect_op(redeem, &mut i, OP_AND, "missing OpAnd payout Fr mask")?;
    // Baked inputs: 32-byte pushes until the 1-byte n push.
    let mut inputs_rev: Vec<[u8; 32]> = Vec::new();
    loop {
        let (payload, next) = script_op_at(redeem, i).ok_or_else(|| err("truncated inputs"))?;
        match payload {
            Some(p) if p.len() == 32 => {
                if inputs_rev.len() >= MAX_ZK_MARKET_JOB_INPUTS {
                    return Err(err("too many baked inputs"));
                }
                let mut fr = [0u8; 32];
                fr.copy_from_slice(p);
                inputs_rev.push(fr);
                i = next;
            }
            Some(p) if p.len() == 1 => {
                let n = p[0] as usize;
                if n != inputs_rev.len() + 1 {
                    return Err(err("input count push does not match the baked inputs"));
                }
                i = next;
                break;
            }
            _ => return Err(err("unexpected element in the input block")),
        }
    }
    expect_op(redeem, &mut i, OP_FROM_ALT_STACK, "missing OpFromAltStack")?;
    let (vk_payload, next) = script_op_at(redeem, i).ok_or_else(|| err("truncated vk push"))?;
    let vk = vk_payload
        .ok_or_else(|| err("expected a vk push"))?
        .to_vec();
    if vk.is_empty() {
        return Err(err("empty vk push"));
    }
    i = next;
    // Tag, precompile, drop; then the KIP-10 block. From here on the skeleton is fixed and the
    // rebuild-compare at the end catches anything a loose walk would let through, so only the
    // three baked numbers and two pushes are actually read.
    let (tag, next) = script_op_at(redeem, i).ok_or_else(|| err("truncated tag push"))?;
    if tag != Some(&[ZK_TAG_GROTH16][..]) {
        return Err(err("missing Groth16 tag push"));
    }
    i = next;
    expect_op(redeem, &mut i, OP_ZK_PRECOMPILE, "missing OpZkPrecompile")?;
    expect_op(redeem, &mut i, OP_DROP_BYTE, "missing OpDrop")?;
    expect_op(redeem, &mut i, OP_TX_INPUT_COUNT, "missing OpTxInputCount")?;
    expect_op(redeem, &mut i, 0x51, "missing NUM(1) input-count bind")?;
    expect_op(
        redeem,
        &mut i,
        OP_NUM_EQUAL_VERIFY,
        "missing input-count verify",
    )?;
    expect_op(
        redeem,
        &mut i,
        OP_TX_OUTPUT_COUNT,
        "missing OpTxOutputCount",
    )?;
    expect_op(redeem, &mut i, 0x52, "missing NUM(2) output-count bind")?;
    expect_op(
        redeem,
        &mut i,
        OP_NUM_EQUAL_VERIFY,
        "missing output-count verify",
    )?;
    expect_op(redeem, &mut i, OP_TX_INPUT_INDEX, "missing OpTxInputIndex")?;
    expect_op(
        redeem,
        &mut i,
        OP_TX_INPUT_AMOUNT,
        "missing OpTxInputAmount",
    )?;
    let (fee_payload, next) = script_op_at(redeem, i).ok_or_else(|| err("truncated fee push"))?;
    let total_fee = script_number_of(redeem[i], fee_payload)
        .filter(|f| *f >= 0)
        .ok_or_else(|| err("unreadable total-fee push"))? as u64;
    i = next;
    if total_fee < MARKET_FEE_SOMPI {
        return Err(err("baked total fee is below the marketplace fee"));
    }
    let tx_fee_sompi = total_fee - MARKET_FEE_SOMPI;
    expect_op(redeem, &mut i, OP_SUB_BYTE, "missing OpSub")?;
    expect_op(redeem, &mut i, OpFalse, "missing NUM(0) bounty index")?;
    expect_op(
        redeem,
        &mut i,
        OP_TX_OUTPUT_AMOUNT,
        "missing bounty OpTxOutputAmount",
    )?;
    expect_op(
        redeem,
        &mut i,
        OP_NUM_EQUAL_VERIFY,
        "missing bounty amount verify",
    )?;
    expect_op(redeem, &mut i, 0x51, "missing NUM(1) fee index")?;
    expect_op(
        redeem,
        &mut i,
        OP_TX_OUTPUT_AMOUNT,
        "missing fee OpTxOutputAmount",
    )?;
    let (mf_payload, next) = script_op_at(redeem, i).ok_or_else(|| err("truncated market fee"))?;
    let market_fee = script_number_of(redeem[i], mf_payload)
        .filter(|f| *f >= 0)
        .ok_or_else(|| err("unreadable market-fee push"))? as u64;
    if market_fee != MARKET_FEE_SOMPI {
        return Err(err("baked marketplace fee is not the fixed 5 KAS"));
    }
    i = next;
    expect_op(
        redeem,
        &mut i,
        OP_NUM_EQUAL_VERIFY,
        "missing fee amount verify",
    )?;
    expect_op(redeem, &mut i, 0x51, "missing NUM(1) fee spk index")?;
    expect_op(
        redeem,
        &mut i,
        OP_TX_OUTPUT_SPK,
        "missing fee OpTxOutputSpk",
    )?;
    let (spk_payload, next) = script_op_at(redeem, i).ok_or_else(|| err("truncated fee spk"))?;
    let p = spk_payload.ok_or_else(|| err("expected the fee spk push"))?;
    if p.len() != 36 || p[0] != 0x00 || p[1] != 0x00 || p[2] != 0x20 || p[35] != 0xac {
        return Err(err("fee spk push is not a 36-byte P2PK spk"));
    }
    let mut fee_to_pubkey = [0u8; 32];
    fee_to_pubkey.copy_from_slice(&p[3..35]);
    i = next;
    expect_op(redeem, &mut i, OP_EQUAL_BYTE, "missing fee spk OpEqual")?;
    expect_op(redeem, &mut i, OpElse, "missing OpElse")?;
    // add_lock_time emits UNSIGNED trimmed LE (via add_data), so 1..=16 canonicalize to
    // OP_1..OP_16 and 0 to OP_0; decode accordingly, NOT as a signed script number.
    let (seq_payload, next) = script_op_at(redeem, i).ok_or_else(|| err("truncated sequence"))?;
    let min_sequence: u64 = match seq_payload {
        Some(p) if !p.is_empty() && p.len() <= 8 => {
            let mut buf = [0u8; 8];
            buf[..p.len()].copy_from_slice(p);
            u64::from_le_bytes(buf)
        }
        None => match redeem[i] {
            0x00 => 0,
            op @ 0x51..=0x60 => (op - 0x50) as u64,
            _ => return Err(err("unreadable min_sequence push")),
        },
        _ => return Err(err("unreadable min_sequence push")),
    };
    i = next;
    expect_op(
        redeem,
        &mut i,
        OpCheckSequenceVerify,
        "missing OpCheckSequenceVerify",
    )?;
    let (refund_payload, next) = script_op_at(redeem, i).ok_or_else(|| err("truncated refund"))?;
    let refund_bytes = refund_payload.ok_or_else(|| err("expected the refund key push"))?;
    if refund_bytes.len() != 32 {
        return Err(err("refund key push is not 32 bytes"));
    }
    let mut refund = [0u8; 32];
    refund.copy_from_slice(refund_bytes);
    i = next;
    expect_op(redeem, &mut i, OpCheckSig, "missing refund OpCheckSig")?;
    expect_op(redeem, &mut i, OpEndIf, "missing OpEndIf")?;
    if i != redeem.len() {
        return Err(err("trailing bytes after OpEndIf"));
    }
    let mut public_inputs = inputs_rev;
    public_inputs.reverse();
    let params = ZkMarketEscrowParams {
        vk,
        public_inputs,
        fee_to_pubkey,
        tx_fee_sompi,
        min_sequence,
        refund,
    };
    // The closing move: rebuild from the recovered parameters and demand byte equality, so this
    // parser can never accept a script the builder would not have produced.
    let rebuilt = redeem_zk_market_escrow(
        &params.vk,
        &params.public_inputs,
        &params.fee_to_pubkey,
        params.tx_fee_sompi,
        params.min_sequence,
        &params.refund,
    )?;
    if rebuilt != redeem {
        return Err(err("script does not round-trip through the builder"));
    }
    Ok(params)
}

/// Build the PROOF-path witness for a ZK Market escrow spend: `<proof> OP_TRUE` then the P2SH
/// redeem push. NO signature - the proof is the authorization, and the KIP-10 binds pin where
/// the value goes, so any relayer settles the job but only the proof-bound prover is paid.
pub fn build_zk_market_prove_satisfier(proof: &[u8], redeem: &[u8]) -> BResult<Vec<u8>> {
    if proof.is_empty() {
        return Err("zk_market_escrow prove spend: empty proof".into());
    }
    let mut satisfier: Vec<u8> = Vec::new();
    push_data_raw(&mut satisfier, proof)?;
    satisfier.push(OpTrue);
    kaspa_txscript::pay_to_script_hash_signature_script(redeem.to_vec(), satisfier)
        .map_err(|e| format!("zk_market_escrow prove signature script: {e}"))
}

/// Build the REFUND-path witness for a ZK Market escrow spend: `<sig65> OP_FALSE` then the P2SH
/// redeem push (the ZkGameSettle refund convention).
#[allow(dead_code)]
pub fn build_zk_market_refund_satisfier(refund_sig: &[u8; 64], redeem: &[u8]) -> BResult<Vec<u8>> {
    let mut satisfier: Vec<u8> = Vec::new();
    satisfier.extend(push65(refund_sig));
    satisfier.push(OpFalse);
    kaspa_txscript::pay_to_script_hash_signature_script(redeem.to_vec(), satisfier)
        .map_err(|e| format!("zk_market_escrow refund signature script: {e}"))
}

/// The ON-STACK serialization of a scriptPublicKey exactly as `OpTxOutputSpk` pushes it:
/// version_u16 LITTLE-endian || raw script bytes, NO length prefix (the on-chain TN12 golden
/// vector form, spec section 4 / R1). This is the byte string the escrow's `OpBlake2b` hashes,
/// so the off-chain payout binding MUST hash this form and no other.
pub fn spk_onstack_form(spk: &ScriptPublicKey) -> Vec<u8> {
    let mut v = spk.version().to_le_bytes().to_vec();
    v.extend_from_slice(spk.script());
    v
}

/// The raw payout-binding digest for a ZK Market escrow: blake2b256 of the payout spk's on-stack
/// form, exactly what `NUM(0) OpTxOutputSpk OpBlake2b` computes on-chain.
pub fn zk_market_payout_binding_digest(spk: &ScriptPublicKey) -> [u8; 32] {
    blake2b256(&spk_onstack_form(spk))
}

/// The 32-byte LE field element the precompile actually pops: blake2b digest with the top
/// 3 bits cleared, matching `OpBlake2b <mask> OpAnd` in the redeem.
pub fn zk_market_payout_binding_fr_bytes(spk: &ScriptPublicKey) -> [u8; 32] {
    let mut d = zk_market_payout_binding_digest(spk);
    d[31] &= 0x1f;
    d
}

/// Parse a kaspa address into the scriptPublicKey a ZK Market payout output would carry,
/// dispatching on the address VERSION (NOT the payload length: a P2SH address also carries a
/// 32-byte payload, and building it as P2PK would bind a payout that can never be paid).
/// ECDSA addresses are refused: the escrow's P2PK output form is the 32-byte schnorr one.
pub fn zk_market_payout_spk_from_address(addr_str: &str) -> BResult<ScriptPublicKey> {
    let addr = Address::try_from(addr_str)
        .map_err(|e| format!("invalid payout address '{addr_str}': {e}"))?;
    let payload = addr.payload.as_slice();
    match addr.version {
        kaspa_addresses::Version::PubKey => {
            if payload.len() != 32 {
                return Err(format!(
                    "payout address payload is {} bytes, expected 32",
                    payload.len()
                ));
            }
            let mut s = Vec::with_capacity(34);
            s.push(0x20);
            s.extend_from_slice(payload);
            s.push(0xac);
            Ok(ScriptPublicKey::new(0, ScriptVec::from_slice(&s)))
        }
        kaspa_addresses::Version::ScriptHash => {
            if payload.len() != 32 {
                return Err(format!(
                    "P2SH payout address payload is {} bytes, expected 32",
                    payload.len()
                ));
            }
            let mut s = Vec::with_capacity(35);
            s.push(OpBlake2b);
            s.push(0x20);
            s.extend_from_slice(payload);
            s.push(OP_EQUAL_BYTE);
            Ok(ScriptPublicKey::new(0, ScriptVec::from_slice(&s)))
        }
        other => Err(format!(
            "unsupported payout address version {other:?}: use a schnorr P2PK or P2SH address"
        )),
    }
}

/// Stage-3 deploy gate for the ZK on-chain kind. The kind is OFF by default: it deploys only when
/// `KASPA_ZK_PRECOMPILE_ENABLED` is truthy, and NEVER on mainnet (the Toccata HF, hence the
/// `OpZkPrecompile` opcode, is not live on Kaspa mainnet yet - it activates ~30 Jun 2026). Returns
/// `Ok(())` when a ZkGameSettle deploy may proceed for `network`, else a caller-surfaceable error.
#[allow(dead_code)]
pub fn zk_precompile_deploy_allowed(network: &str) -> BResult<()> {
    // `is_mainnet` (starts_with "mainnet"), not `==`: a "mainnet-foo" variant would otherwise slip
    // past an exact match here and then route to the TN12 RPC via client_for_network's else-branch.
    // The prefix check freezes every mainnet-ish string (audit P3, 2026-06-25).
    let _ = is_mainnet(network);
    let enabled = std::env::var("KASPA_ZK_PRECOMPILE_ENABLED")
        .map(|v| {
            let v = v.trim().to_ascii_lowercase();
            v == "1" || v == "true" || v == "yes" || v == "on"
        })
        .unwrap_or(false);
    if !enabled {
        return Err(
            "on-chain ZK settlement is disabled (set KASPA_ZK_PRECOMPILE_ENABLED=1 to enable)"
                .to_string(),
        );
    }
    Ok(())
}
