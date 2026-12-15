//! Ticket-draw e2e on mainnet. Compiles the 10-ticket redeem, locks the 2 KAS seed,
//! proves a wrong buy is consensus-rejected, proves a draw before ten tickets is
//! consensus-rejected, then refunds the seed. A one-ticket buy is included when the
//! wallet can cover 10 KAS; the refund then returns that ticket plus the seed.
//!
//! This is not a 10,000-ticket machine. It is the ticket redeem that exists.

use super::covenant_onchain_mainnet::{
    explorer_tx, required_fee_from_err, EXPLORER_ADDR,
};
use super::covenant_onchain_suite::{assert_script_reject, ctx, deploy, spend_p2sh};
use super::*;
use crate::raffle::{
    blake2b256, draw_witness, redeem_raffle, Board, RaffleTerms, SEED_SOMPI,
};
use kaspa_addresses::Prefix;
use kaspa_consensus_core::hashing::sighash::{calc_schnorr_signature_hash, SigHashReusedValues};
use kaspa_consensus_core::hashing::sighash_type::SIG_HASH_ALL;
use kaspa_consensus_core::subnets::SubnetworkId;
use kaspa_consensus_core::tx::{
    SignableTransaction, Transaction, TransactionId, TransactionInput, TransactionOutpoint,
    TransactionOutput, UtxoEntry,
};
use kaspa_rpc_core::RpcTransaction;
use kaspa_txscript::script_builder::ScriptBuilder;

fn buy_satisfier(owner: &[u8; 32], hash: &[u8; 32]) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_data(owner).map_err(|e| format!("owner push: {e}"))?;
    b.add_data(hash).map_err(|e| format!("hash push: {e}"))?;
    b.add_i64(1).map_err(|e| format!("buy flag: {e}"))?;
    Ok(b.drain())
}

fn refund_satisfier() -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_i64(0).map_err(|e| format!("flag: {e}"))?;
    b.add_i64(0).map_err(|e| format!("flag: {e}"))?;
    Ok(b.drain())
}

fn draw_satisfier(creator_secret: &[u8], ticket_secrets: &[&[u8]]) -> BResult<Vec<u8>> {
    let items = draw_witness(creator_secret, ticket_secrets);
    let mut b = ScriptBuilder::new();
    for item in items {
        if item.is_empty() {
            b.add_i64(0).map_err(|e| format!("empty push: {e}"))?;
        } else if item.len() == 1 && item[0] == 1 {
            b.add_i64(1).map_err(|e| format!("one push: {e}"))?;
        } else {
            b.add_data(&item).map_err(|e| format!("draw push: {e}"))?;
        }
    }
    Ok(b.drain())
}

#[tokio::test]
#[ignore]
async fn mainnet_ticket_redeem_compile_reject_then_refund() {
    let Some(c) = ctx().await else { return };
    let info = c.client.get_server_info().await.expect("server info");
    let daa = info.virtual_daa_score;
    let creator_secret = b"covex-ticket-redeem-proof-secret";
    let terms = RaffleTerms {
        creator: c.x1,
        fee_key: c.x1,
        commitment: blake2b256(creator_secret),
        refund_after: daa,
        seed_sompi: SEED_SOMPI,
    };
    let empty = Board::empty();
    let redeem = redeem_raffle(&empty, &terms).expect("ticket redeem compiles");
    let p2sh = p2sh_address(&redeem, Prefix::Mainnet).expect("p2sh");
    eprintln!("compiled ticket redeem: {} bytes", redeem.len());
    eprintln!("p2sh: {p2sh}");
    eprintln!("  explorer: {EXPLORER_ADDR}/{p2sh}");

    let (txid, _fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        SEED_SOMPI,
        "[ticket]",
    )
    .await;
    let ins = [(txid, 0u32, entry.0, entry.1, entry.2)];
    let owner = c.x1;
    let ticket_secret = b"covex-ticket-one";
    let ticket_hash = blake2b256(ticket_secret);

    eprintln!("[ticket] BAD BUY: output does not grow by one ticket (must fail)...");
    let bad_buy = spend_p2sh(
        &c.client,
        &redeem,
        &ins,
        &[(c.addr1.clone(), entry.0.saturating_sub(300_000))],
        0,
        0,
        1,
        &|_, _| buy_satisfier(&owner, &ticket_hash),
    )
    .await;
    match bad_buy {
        Err(e) => assert_script_reject("[ticket] BAD BUY", &e),
        Ok(id) => panic!("BINDING FAILURE: bad ticket buy ACCEPTED as {id}"),
    }

    eprintln!("[ticket] BAD DRAW: ten tickets are not sold (must fail)...");
    let bad_draw = spend_p2sh(
        &c.client,
        &redeem,
        &ins,
        &[
            (c.addr1.clone(), 9_800_000_000),
            (c.addr1.clone(), 200_000_000),
            (c.addr1.clone(), SEED_SOMPI),
        ],
        0,
        0,
        1,
        &|_, _| draw_satisfier(creator_secret, &[]),
    )
    .await;
    match bad_draw {
        Err(e) => assert_script_reject("[ticket] BAD DRAW", &e),
        Ok(id) => panic!("BINDING FAILURE: premature draw ACCEPTED as {id}"),
    }

    eprintln!("[ticket] REFUND: seed returns after the refund score...");
    let refund = spend_p2sh(
        &c.client,
        &redeem,
        &ins,
        &[(c.addr1.clone(), SEED_SOMPI)],
        daa,
        0,
        1,
        &|_, _| refund_satisfier(),
    )
    .await;
    let refund_txid = match refund {
        Ok(id) => id,
        Err(e) if required_fee_from_err(&e).is_some() => panic!(
            "refund rejected for fees ({e}) - recover with lock_time {daa} and two false flags"
        ),
        Err(e) => panic!("ticket seed refund must be accepted, but: {e}"),
    };

    eprintln!("[ticket] REFUND txid = {refund_txid}");
    eprintln!("        explorer  = {}", explorer_tx(&refund_txid));
    eprintln!("================ TICKET REDEEM: PASS ================");
    eprintln!(" compiled      : {} bytes", redeem.len());
    eprintln!(" p2sh          : {p2sh}");
    eprintln!(" lock txid     : {txid} ({})", explorer_tx(&txid));
    eprintln!(" bad buy       : REJECTED by the script");
    eprintln!(" premature draw: REJECTED by the script");
    eprintln!(
        " seed refund   : {refund_txid} ({})",
        explorer_tx(&refund_txid)
    );
    eprintln!("=====================================================");
}

fn p2sh_sigscript_unbounded(satisfier: &[u8], redeem: &[u8]) -> Vec<u8> {
    let mut script = satisfier.to_vec();
    script.push(0x4d);
    let n = redeem.len() as u16;
    script.extend_from_slice(&n.to_le_bytes());
    script.extend_from_slice(redeem);
    script
}

/// Recover the 2 KAS seed locked by the compile test. The usual P2SH helper cannot
/// push a 2800-byte redeem (builder limit 520). This path uses a raw push and a
/// second input that pays the miner fee.
#[tokio::test]
#[ignore]
async fn mainnet_ticket_redeem_recover_seed() {
    let Some(c) = ctx().await else { return };
    let creator_secret = b"covex-ticket-redeem-proof-secret";
    let terms = RaffleTerms {
        creator: c.x1,
        fee_key: c.x1,
        commitment: blake2b256(creator_secret),
        refund_after: 565_768_305,
        seed_sompi: SEED_SOMPI,
    };
    let redeem = redeem_raffle(&Board::empty(), &terms).expect("same redeem");
    let p2sh = p2sh_address(&redeem, Prefix::Mainnet).expect("p2sh");
    let locked = c
        .client
        .get_utxos_by_addresses(vec![p2sh.clone()])
        .await
        .expect("p2sh utxos");
    let u = locked
        .iter()
        .find(|u| u.utxo_entry.amount == SEED_SOMPI)
        .expect("seed utxo still at the ticket p2sh");
    let wallet_utxos = c
        .client
        .get_utxos_by_addresses(vec![c.addr1.clone()])
        .await
        .expect("wallet utxos");
    let fee = 800_000u64;
    let pay = wallet_utxos
        .iter()
        .find(|u| u.utxo_entry.amount > fee + 10_000)
        .expect("wallet utxo for miner fee");
    let change = pay.utxo_entry.amount - fee;
    let p2sh_spk = p2sh_script_pubkey(&redeem);
    let inputs = vec![
        TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: u.outpoint.transaction_id,
                index: u.outpoint.index,
            },
            signature_script: vec![],
            sequence: 0,
            sig_op_count: 1,
        },
        TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: pay.outpoint.transaction_id,
                index: pay.outpoint.index,
            },
            signature_script: vec![],
            sequence: 0,
            sig_op_count: 1,
        },
    ];
    let outputs = vec![
        TransactionOutput {
            value: SEED_SOMPI,
            script_public_key: script_pub_key_from_address(&c.addr1.to_string()).expect("spk"),
        },
        TransactionOutput {
            value: change,
            script_public_key: pay.utxo_entry.script_public_key.clone(),
        },
    ];
    let unsigned = Transaction::new_non_finalized(
        0,
        inputs,
        outputs,
        565_768_305,
        SubnetworkId::from_bytes([0u8; 20]),
        0,
        b"covex-ticket-refund".to_vec(),
    );
    let entries = vec![
        UtxoEntry {
            amount: u.utxo_entry.amount,
            script_public_key: p2sh_spk,
            block_daa_score: u.utxo_entry.block_daa_score,
            is_coinbase: u.utxo_entry.is_coinbase,
        },
        UtxoEntry {
            amount: pay.utxo_entry.amount,
            script_public_key: pay.utxo_entry.script_public_key.clone(),
            block_daa_score: pay.utxo_entry.block_daa_score,
            is_coinbase: pay.utxo_entry.is_coinbase,
        },
    ];
    let mut signable = SignableTransaction::with_entries(unsigned, entries);
    let satisfier = refund_satisfier().expect("refund flags");
    signable.tx.inputs[0].signature_script = p2sh_sigscript_unbounded(&satisfier, &redeem);
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), 1, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice()).expect("msg");
    let sig: [u8; 64] = *c.kp1.sign_schnorr(msg).as_ref();
    let mut p2pk = vec![0x41u8];
    p2pk.extend_from_slice(&sig);
    p2pk.push(0x01);
    signable.tx.inputs[1].signature_script = p2pk;
    signable.tx.finalize();
    match c
        .client
        .submit_transaction(RpcTransaction::from(&signable.tx), false)
        .await
    {
        Ok(id) => {
            eprintln!("[ticket] RECOVERED seed in {id}");
            eprintln!("        explorer  = {}", explorer_tx(&id));
        }
        Err(e) => panic!("seed recovery failed: {e}"),
    }
}
