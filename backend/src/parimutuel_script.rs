//! Parimutuel bid redeem: one UTXO per bettor, same frozen participant list in every bid.
//!
//! Settle (no winner signature): `<preimage> OP_TRUE`. The chain checks blake2b(preimage) is
//! exactly one of the two committed hashes, the ordered input amounts and the split
//! (including the fee). The program does not bind input outpoints to roster tickets.
//! Automatic settlement stays closed. Refunds require the owner signature and CSV.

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
    checked_stakes_sum(&p.yes)?
        .checked_add(checked_stakes_sum(&p.no)?)
        .ok_or("total stakes exceed the amount range")?;
    Ok(())
}

pub(crate) fn checked_stakes_sum(legs: &[Leg]) -> BResult<u64> {
    legs.iter().try_fold(0_u64, |sum, leg| {
        if leg.stake == 0 || i64::try_from(leg.stake).is_err() {
            return Err("each stake must be a positive script amount".into());
        }
        sum.checked_add(leg.stake)
            .ok_or_else(|| "side stakes exceed the amount range".to_string())
    })
}

pub fn payouts(
    winners: &[Leg],
    losers_total: u64,
    fee_bps: u16,
    tx_fee: u64,
) -> Result<(Vec<u64>, u64), String> {
    let win_total = checked_stakes_sum(winners)?;
    if win_total == 0 {
        return Err("no winning stake".into());
    }
    if fee_bps > 1_000 {
        return Err("fee_bps cannot exceed 10 percent".into());
    }
    // Bound the pot before multiplying. Every product below then fits u128,
    // including the largest representable pot times an individual stake.
    let pot = u128::from(win_total.checked_add(losers_total).ok_or("pot overflow")?);
    let fee = pot * u128::from(fee_bps) / 10_000;
    let tx = u128::from(tx_fee);
    if fee + tx >= pot {
        return Err("fee exceeds the pot".into());
    }
    let dist = pot - fee - tx;
    let fee_u64 = u64::try_from(fee).map_err(|_| "fee overflow".to_string())?;
    let mut amounts = Vec::with_capacity(winners.len());
    let mut allocated = 0u128;
    for (i, w) in winners.iter().enumerate() {
        let a = if i + 1 == winners.len() {
            dist.checked_sub(allocated)
                .ok_or("payout total exceeds the pot")?
        } else {
            dist * u128::from(w.stake) / u128::from(win_total)
        };
        let a64 = u64::try_from(a).map_err(|_| "payout overflow".to_string())?;
        i64::try_from(a64).map_err(|_| "payout exceeds the script amount range")?;
        amounts.push(a64);
        allocated += a;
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
        push_i64(out, i64::try_from(leg.stake).map_err(|_| "stake overflow")?)?;
        out.push(OP_NUM_EQUAL_VERIFY);
    }
    Ok(())
}

fn emit_output_payouts(out: &mut Vec<u8>, p: &ParimutuelParams, yes_won: bool) -> BResult<()> {
    let (winners, losers_total) = if yes_won {
        (&p.yes, checked_stakes_sum(&p.no)?)
    } else {
        (&p.no, checked_stakes_sum(&p.yes)?)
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
        push_i64(out, i64::try_from(*amt).map_err(|_| "amount overflow")?)?;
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
        push_i64(out, i64::try_from(fee).map_err(|_| "fee overflow")?)?;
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
    fn large_legs_and_pot_are_checked_before_script_encoding() {
        let half = Leg {
            xonly: pk(1),
            stake: i64::MAX as u64,
        };
        let pair = [half.clone(), half.clone()];
        let (amounts, fee) = payouts(&pair, 1, 0, 1).unwrap();
        assert_eq!(amounts, vec![half.stake, half.stake]);
        assert_eq!(fee, 0);
        assert!(payouts(&pair, 2, 0, 1).is_err());
        assert!(payouts(&pair[..1], 2, 0, 1).is_err());
        assert!(checked_stakes_sum(&[half.clone(), half.clone(), half]).is_err());
        for stake in [0, (i64::MAX as u64) + 1, u64::MAX] {
            let leg = Leg {
                xonly: pk(2),
                stake,
            };
            assert!(checked_stakes_sum(&[leg]).is_err());
        }
        assert!(payouts(&pair, 1, 1_001, 1).is_err());
    }

    #[test]
    fn payout_conserves_integer_sompi_across_unbalanced_rosters() {
        for n in 1..MAX_LEGS {
            let winners: Vec<_> = (0..n)
                .map(|i| Leg {
                    xonly: pk(i as u8),
                    stake: 50_000_000 + i as u64 * 701_345_159,
                })
                .collect();
            for losers in [50_000_000, 135_678_999, 9_876_543_210] {
                for bps in [0, 1, 200, 1_000] {
                    let (amounts, fee) = payouts(&winners, losers, bps, 1_000_000).unwrap();
                    let pot = checked_stakes_sum(&winners).unwrap() + losers;
                    assert_eq!(fee, pot * u64::from(bps) / 10_000);
                    assert_eq!(amounts.iter().sum::<u64>() + fee + 1_000_000, pot);
                }
            }
        }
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

    #[test]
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
        // The pushed destination scripts themselves end in CheckSig (0xac).
        // Inspect only instruction boundaries of this redeem, including both branches.
        let decoded = crate::disassembler::disassemble(&r, true);
        assert!(decoded.error.is_none(), "{:?}", decoded.error);
        let ops: Vec<_> = decoded.tokens.iter().map(|t| t.opcode).collect();
        assert!(ops.contains(&OpBlake2b));
        assert!(ops.contains(&OP_TX_OUTPUT_SPK));
        assert!(ops.contains(&OP_TX_INPUT_AMOUNT));
        let refund = ops.iter().rposition(|op| *op == OpElse).unwrap();
        assert!(!ops[..refund].contains(&OpCheckSig));
        assert_eq!(ops.iter().filter(|op| **op == OpCheckSig).count(), 1);
        assert!(ops.ends_with(&[OpCheckSig, OpEndIf]));
        assert!(
            r.iter().filter(|b| **b == OpCheckSig).count() > 1,
            "exercise embedded payee scripts"
        );
    }
}
