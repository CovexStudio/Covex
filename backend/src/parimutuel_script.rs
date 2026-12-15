//! Parimutuel bid redeem: one UTXO per bettor, same frozen participant list in every bid.
//!
//! Settle (no winner signature): `<preimage> OP_TRUE`. The chain checks blake2b(preimage) is
//! exactly one of the two committed hashes, that every baked bid is an input at its baked
//! stake, and that outputs pay the parimutuel split (plus the baked fee). A relayer can
//! broadcast. Refund: owner signature after CSV if the market never settles.

use crate::covenant_builder::{
    push_p2pk_spk, BResult, OP_EQUAL_VERIFY_BYTE, OP_NUM_EQUAL_VERIFY, OP_TX_INPUT_AMOUNT,
    OP_TX_INPUT_COUNT, OP_TX_OUTPUT_AMOUNT, OP_TX_OUTPUT_COUNT, OP_TX_OUTPUT_SPK,
};
use kaspa_txscript::opcodes::codes::*;
use kaspa_txscript::script_builder::ScriptBuilder;

pub const MAX_LEGS: usize = 8;
pub const DEFAULT_FEE_BPS: u16 = 200;
pub const DEFAULT_TX_FEE_SOMPI: u64 = 1_000_000;
pub const DEFAULT_CSV_DAA: u64 = 432_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Leg {
    pub xonly: [u8; 32],
    pub stake: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParimutuelParams {
    pub owner: [u8; 32],
    pub side: u8,
    pub stake_sompi: u64,
    pub h_a: [u8; 32],
    pub h_b: [u8; 32],
    pub yes: Vec<Leg>,
    pub no: Vec<Leg>,
    pub fee_bps: u16,
    pub tx_fee_sompi: u64,
    pub fee_pk: [u8; 32],
    pub min_sequence: u64,
}

fn push_data(out: &mut Vec<u8>, data: &[u8]) -> BResult<()> {
    let mut b = ScriptBuilder::new();
    b.add_data(data).map_err(|e| format!("push data: {e}"))?;
    out.extend_from_slice(&b.drain());
    Ok(())
}

fn push_i64(out: &mut Vec<u8>, n: i64) -> BResult<()> {
    let mut b = ScriptBuilder::new();
    b.add_i64(n).map_err(|e| format!("push i64 {n}: {e}"))?;
    out.extend_from_slice(&b.drain());
    Ok(())
}

fn push_csv(out: &mut Vec<u8>, min_sequence: u64) -> BResult<()> {
    let mut b = ScriptBuilder::new();
    b.add_lock_time(min_sequence)
        .map_err(|e| format!("csv lock: {e}"))?;
    b.add_op(OpCheckSequenceVerify)
        .map_err(|e| format!("csv op: {e}"))?;
    out.extend_from_slice(&b.drain());
    Ok(())
}

pub fn sort_legs(mut legs: Vec<Leg>) -> Vec<Leg> {
    legs.sort_by(|a, b| a.xonly.cmp(&b.xonly).then(a.stake.cmp(&b.stake)));
    legs
}

pub fn validate_params(p: &ParimutuelParams) -> Result<(), String> {
    if p.side > 1 {
        return Err("side must be 0 (YES) or 1 (NO)".into());
    }
    if p.yes.is_empty() || p.no.is_empty() {
        return Err("a parimutuel lock needs at least one YES stake and one NO stake".into());
    }
    if p.yes.len() + p.no.len() > MAX_LEGS {
        return Err(format!("at most {MAX_LEGS} tickets in one market"));
    }
    if p.stake_sompi == 0 {
        return Err("stake must be positive".into());
    }
    let mine = if p.side == 0 { &p.yes } else { &p.no };
    if !mine
        .iter()
        .any(|l| l.xonly == p.owner && l.stake == p.stake_sompi)
    {
        return Err(
            "this ticket's owner and stake must appear on its side of the frozen list".into(),
        );
    }
    if p.fee_bps > 1_000 {
        return Err("fee_bps cannot exceed 10 percent".into());
    }
    Ok(())
}

pub fn payouts(
    winners: &[Leg],
    losers_total: u64,
    fee_bps: u16,
    tx_fee: u64,
) -> Result<(Vec<u64>, u64), String> {
    if winners.iter().any(|w| w.stake == 0) {
        return Err("each winner stake must be positive".into());
    }
    let win_total: u128 = winners.iter().map(|w| w.stake as u128).sum();
    if win_total == 0 {
        return Err("no winning stake".into());
    }
    let pot = win_total.saturating_add(losers_total as u128);
    let fee = pot.saturating_mul(fee_bps as u128) / 10_000;
    let tx = tx_fee as u128;
    if fee.saturating_add(tx) >= pot {
        return Err("fee exceeds the pot".into());
    }
    let dist = pot - fee - tx;
    let fee_u64 = u64::try_from(fee).map_err(|_| "fee overflow".to_string())?;
    let mut amounts = Vec::with_capacity(winners.len());
    let mut allocated = 0u128;
    for (i, w) in winners.iter().enumerate() {
        let a = if i + 1 == winners.len() {
            dist.saturating_sub(allocated)
        } else {
            dist.saturating_mul(w.stake as u128) / win_total
        };
        let a64 = u64::try_from(a).map_err(|_| "payout overflow".to_string())?;
        amounts.push(a64);
        allocated = allocated.saturating_add(a);
    }
    Ok((amounts, fee_u64))
}

fn emit_input_bindings(out: &mut Vec<u8>, p: &ParimutuelParams) -> BResult<()> {
    let n_in = (p.yes.len() + p.no.len()) as i64;
    out.push(OP_TX_INPUT_COUNT);
    push_i64(out, n_in)?;
    out.push(OP_NUM_EQUAL_VERIFY);
    for (i, leg) in (0_i64..).zip(p.yes.iter().chain(p.no.iter())) {
        push_i64(out, i)?;
        out.push(OP_TX_INPUT_AMOUNT);
        push_i64(out, leg.stake as i64)?;
        out.push(OP_NUM_EQUAL_VERIFY);
    }
    Ok(())
}

fn emit_output_payouts(out: &mut Vec<u8>, p: &ParimutuelParams, yes_won: bool) -> BResult<()> {
    let (winners, losers_total) = if yes_won {
        let lose: u64 = p.no.iter().map(|l| l.stake).sum();
        (&p.yes, lose)
    } else {
        let lose: u64 = p.yes.iter().map(|l| l.stake).sum();
        (&p.no, lose)
    };
    let (amounts, fee) = payouts(winners, losers_total, p.fee_bps, p.tx_fee_sompi)
        .map_err(|e| format!("payouts: {e}"))?;
    let n_out = (winners.len() + if fee > 0 { 1 } else { 0 }) as i64;
    out.push(OP_TX_OUTPUT_COUNT);
    push_i64(out, n_out)?;
    out.push(OP_NUM_EQUAL_VERIFY);
    for (idx, (leg, amt)) in winners.iter().zip(amounts.iter()).enumerate() {
        push_i64(out, idx as i64)?;
        out.push(OP_TX_OUTPUT_AMOUNT);
        push_i64(out, *amt as i64)?;
        out.push(OP_NUM_EQUAL_VERIFY);
        push_i64(out, idx as i64)?;
        out.push(OP_TX_OUTPUT_SPK);
        push_p2pk_spk(out, &leg.xonly)?;
        out.push(OP_EQUAL_VERIFY_BYTE);
    }
    if fee > 0 {
        let idx = winners.len() as i64;
        push_i64(out, idx)?;
        out.push(OP_TX_OUTPUT_AMOUNT);
        push_i64(out, fee as i64)?;
        out.push(OP_NUM_EQUAL_VERIFY);
        push_i64(out, idx)?;
        out.push(OP_TX_OUTPUT_SPK);
        push_p2pk_spk(out, &p.fee_pk)?;
        out.push(OP_EQUAL_VERIFY_BYTE);
    }
    Ok(())
}

pub fn redeem_parimutuel_bid(p: &ParimutuelParams) -> BResult<Vec<u8>> {
    validate_params(p).map_err(|e| format!("parimutuel: {e}"))?;
    let mut r = Vec::new();
    r.push(OpIf);
    r.push(OpBlake2b);
    r.push(OpDup);
    push_data(&mut r, &p.h_a)?;
    r.push(OpEqual);
    r.push(OpIf);
    r.push(OpDrop);
    emit_output_payouts(&mut r, p, true)?;
    r.push(OpElse);
    push_data(&mut r, &p.h_b)?;
    r.push(OpEqualVerify);
    emit_output_payouts(&mut r, p, false)?;
    r.push(OpEndIf);
    emit_input_bindings(&mut r, p)?;
    r.push(OpTrue);
    r.push(OpElse);
    push_csv(&mut r, p.min_sequence)?;
    push_data(&mut r, &p.owner)?;
    r.push(OpCheckSig);
    r.push(OpEndIf);
    Ok(r)
}

pub fn settle_satisfier(preimage: &[u8], redeem: &[u8]) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_data(preimage).map_err(|e| format!("preimage: {e}"))?;
    b.add_op(OpTrue).map_err(|e| format!("optrue: {e}"))?;
    kaspa_txscript::pay_to_script_hash_signature_script(redeem.to_vec(), b.drain())
        .map_err(|e| format!("p2sh signature script: {e}"))
}

#[allow(dead_code)]
pub fn refund_satisfier(sig: &[u8; 64], redeem: &[u8]) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_data(sig).map_err(|e| format!("sig: {e}"))?;
    b.add_op(OpFalse).map_err(|e| format!("opfalse: {e}"))?;
    b.add_data(redeem).map_err(|e| format!("redeem: {e}"))?;
    Ok(b.drain())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pk(n: u8) -> [u8; 32] {
        let mut a = [0u8; 32];
        a[31] = n;
        a
    }

    #[test]
    fn split_is_stake_proportional_and_conserves_the_pot() {
        let winners = vec![
            Leg {
                xonly: pk(1),
                stake: 2_00000000,
            },
            Leg {
                xonly: pk(2),
                stake: 1_00000000,
            },
        ];
        let (amts, fee) = payouts(&winners, 3_00000000, 200, 1_000000).unwrap();
        assert_eq!(fee, 6_00000000u64 * 200 / 10_000);
        let sum: u64 = amts.iter().sum();
        assert_eq!(sum + fee + 1_000000, 6_00000000);
        // 587_000_000 * 2 / 3 is not an integer. The first share is the floor.
        // The remaining sompi goes to the last share so the two amounts still add up.
        assert_eq!(amts[0], 391_333_333);
        assert_eq!(amts[1], 195_666_667);
        assert_eq!(amts[0] as u128 + 1, amts[1] as u128 * 2);
    }

    #[test]
    fn equal_50kas_winners_do_not_saturate() {
        let winners = vec![
            Leg {
                xonly: pk(1),
                stake: 5_000_000_000,
            },
            Leg {
                xonly: pk(2),
                stake: 5_000_000_000,
            },
        ];
        let (amts, fee) = payouts(&winners, 10_000_000_000, 200, 1_000_000).unwrap();
        assert_eq!(fee, 400_000_000);
        assert_eq!(amts[0], 9_799_500_000);
        assert_eq!(amts[1], 9_799_500_000);
        assert_eq!(amts[0] + amts[1] + fee + 1_000_000, 20_000_000_000);
    }

    fn redeem_has_hashlocks_and_introspection_and_no_winner_checksig_on_settle() {
        let p = ParimutuelParams {
            owner: pk(1),
            side: 0,
            stake_sompi: 1_00000000,
            h_a: pk(10),
            h_b: pk(11),
            yes: vec![Leg {
                xonly: pk(1),
                stake: 1_00000000,
            }],
            no: vec![Leg {
                xonly: pk(2),
                stake: 1_00000000,
            }],
            fee_bps: 200,
            tx_fee_sompi: 1_000000,
            fee_pk: pk(9),
            min_sequence: 100,
        };
        let r = redeem_parimutuel_bid(&p).unwrap();
        assert!(r.contains(&OpBlake2b));
        assert!(r.contains(&OP_TX_OUTPUT_SPK));
        assert!(r.contains(&OP_TX_INPUT_AMOUNT));
        let checksig_count = r.iter().filter(|b| **b == OpCheckSig).count();
        assert_eq!(checksig_count, 1, "only the CSV refund uses CheckSig");
    }
}
