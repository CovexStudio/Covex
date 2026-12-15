//! Continuation covenants: a coin whose spend must recreate the same rules.
//!
//! `Keep` is the kernel. One input, one output, the output script is the input
//! script, and the output amount is the input amount minus a fee baked into the
//! script. The owner signs. A redirect, a second output, or a larger fee fails.
//!
//! The weighted-draw helpers are the payout rule for a later covenant. They are not
//! a deployable lock: an open ticket sale still needs a buy transaction that
//! grows the locked balance, and that spend is not assembled yet.

use kaspa_txscript::opcodes::codes::{OpCheckSigVerify, OpEqual, OpNumEqualVerify, OpSub};
use kaspa_txscript::script_builder::ScriptBuilder;

pub const KEEP_FEE_SOMPI: u64 = 100_000;
pub const KEEP_FEE_MIN_SOMPI: u64 = 10_000;
pub const KEEP_FEE_MAX_SOMPI: u64 = 10_000_000;
/// A continuation output below this is dust. The locked amount must clear the fee plus this.
pub const KEEP_OUTPUT_FLOOR_SOMPI: u64 = 10_000;

pub const OP_TX_INPUT_COUNT: u8 = 0xb3;
pub const OP_TX_OUTPUT_COUNT: u8 = 0xb4;
pub const OP_TX_INPUT_INDEX: u8 = 0xb9;
pub const OP_TX_INPUT_SPK: u8 = 0xbf;
pub const OP_TX_INPUT_AMOUNT: u8 = 0xbe;
pub const OP_TX_OUTPUT_AMOUNT: u8 = 0xc2;
pub const OP_TX_OUTPUT_SPK: u8 = 0xc3;
const OP_BOOLOR: u8 = 0x9b;
const MAX_WHITELIST: usize = 8;

/// Redeem script for a refreshing lock.
///
/// Stack on entry: the owner's signature. The script pushes the owner key and
/// checks it, then requires exactly one input and one output, the output script
/// equal to this input's script, and the output amount equal to this input's
/// amount minus `fee_sompi`.
pub fn redeem_keep(owner: &[u8; 32], fee_sompi: u64) -> Result<Vec<u8>, String> {
    if !(KEEP_FEE_MIN_SOMPI..=KEEP_FEE_MAX_SOMPI).contains(&fee_sompi) {
        return Err(format!(
            "refreshing-lock fee must be {KEEP_FEE_MIN_SOMPI} to {KEEP_FEE_MAX_SOMPI} sompi"
        ));
    }
    let mut b = ScriptBuilder::new();
    b.add_data(owner).map_err(|e| format!("keep owner: {e}"))?;
    b.add_op(OpCheckSigVerify)
        .map_err(|e| format!("keep checksig: {e}"))?;
    let mut script = b.drain();
    script.push(OP_TX_INPUT_COUNT);
    script.push(0x51); // OP_1
    script.push(OpNumEqualVerify);
    script.push(OP_TX_OUTPUT_COUNT);
    script.push(0x51);
    script.push(OpNumEqualVerify);
    script.push(OP_TX_INPUT_INDEX);
    script.push(OP_TX_INPUT_AMOUNT);
    let mut fee_push = ScriptBuilder::new();
    fee_push
        .add_i64(fee_sompi as i64)
        .map_err(|e| format!("keep fee: {e}"))?;
    script.extend(fee_push.drain());
    script.push(OpSub);
    script.push(0x00); // output 0
    script.push(OP_TX_OUTPUT_AMOUNT);
    script.push(OpNumEqualVerify);
    script.push(OP_TX_INPUT_INDEX);
    script.push(OP_TX_INPUT_SPK);
    script.push(0x00);
    script.push(OP_TX_OUTPUT_SPK);
    script.push(OpEqual);
    Ok(script)
}

fn push_p2pk_spk(out: &mut Vec<u8>, xonly: &[u8; 32]) {
    let mut spk = Vec::with_capacity(36);
    spk.extend_from_slice(&0u16.to_le_bytes());
    spk.push(0x20);
    spk.extend_from_slice(xonly);
    spk.push(0xac);
    out.push(spk.len() as u8);
    out.extend(spk);
}

fn check_fee(fee_sompi: u64) -> Result<(), String> {
    if !(KEEP_FEE_MIN_SOMPI..=KEEP_FEE_MAX_SOMPI).contains(&fee_sompi) {
        return Err(format!(
            "baked fee must be {KEEP_FEE_MIN_SOMPI} to {KEEP_FEE_MAX_SOMPI} sompi"
        ));
    }
    Ok(())
}

/// The owner signs. One output pays the full amount minus the baked fee, and
/// that output's script must be one of the listed keys.
pub fn redeem_whitelist(
    owner: &[u8; 32],
    recipients: &[[u8; 32]],
    fee_sompi: u64,
) -> Result<Vec<u8>, String> {
    check_fee(fee_sompi)?;
    if recipients.is_empty() || recipients.len() > MAX_WHITELIST {
        return Err(format!("a pay list needs 1 to {MAX_WHITELIST} keys"));
    }
    let mut seen = Vec::with_capacity(recipients.len());
    for key in recipients {
        if seen.contains(key) {
            return Err("a pay list key is repeated".into());
        }
        seen.push(*key);
    }
    let mut b = ScriptBuilder::new();
    b.add_data(owner)
        .map_err(|e| format!("whitelist owner: {e}"))?;
    b.add_op(OpCheckSigVerify)
        .map_err(|e| format!("whitelist checksig: {e}"))?;
    let mut script = b.drain();
    script.push(OP_TX_INPUT_COUNT);
    script.push(0x51);
    script.push(OpNumEqualVerify);
    script.push(OP_TX_OUTPUT_COUNT);
    script.push(0x51);
    script.push(OpNumEqualVerify);
    script.push(OP_TX_INPUT_INDEX);
    script.push(OP_TX_INPUT_AMOUNT);
    let mut fee_push = ScriptBuilder::new();
    fee_push
        .add_i64(fee_sompi as i64)
        .map_err(|e| format!("whitelist fee: {e}"))?;
    script.extend(fee_push.drain());
    script.push(OpSub);
    script.push(0x00);
    script.push(OP_TX_OUTPUT_AMOUNT);
    script.push(OpNumEqualVerify);
    for (i, key) in recipients.iter().enumerate() {
        push_p2pk_spk(&mut script, key);
        script.push(0x00);
        script.push(OP_TX_OUTPUT_SPK);
        script.push(OpEqual);
        if i > 0 {
            script.push(OP_BOOLOR);
        }
    }
    Ok(script)
}

/// Keys this pay-list script will accept as the sole output.
pub fn whitelist_keys(script: &[u8]) -> Vec<[u8; 32]> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while i + 37 <= script.len() {
        if script[i] == 36
            && script[i + 1] == 0
            && script[i + 2] == 0
            && script[i + 3] == 0x20
            && script[i + 36] == 0xac
        {
            let mut key = [0u8; 32];
            key.copy_from_slice(&script[i + 4..i + 36]);
            out.push(key);
            i += 37;
            continue;
        }
        i += 1;
    }
    out
}

pub fn keep_stake_covers_fee(stake_sompi: u64, fee_sompi: u64) -> Result<(), String> {
    let floor = fee_sompi.saturating_add(KEEP_OUTPUT_FLOOR_SOMPI);
    if stake_sompi <= floor {
        Err(format!(
            "refreshing lock needs more than {floor} sompi so the continuation output clears the baked fee"
        ))
    } else {
        Ok(())
    }
}

/// 98 percent of `balance` to the winner, the rest to the fee.
///
/// The remainder stays with the fee so a balance that is not divisible by 10_000
/// does not lose sompi and does not overpay the winner.
#[allow(dead_code)] // The draw covenant's spend path is the next piece that calls this.
pub fn raffle_shares(balance: u64) -> Result<(u64, u64), String> {
    if balance < 10_000 {
        return Err("draw balance must be at least 10000 sompi".into());
    }
    let winner = balance / 10_000 * 9_800;
    let fee = balance - winner;
    if winner == 0 || fee == 0 {
        return Err("raffle split left a zero output".into());
    }
    Ok((winner, fee))
}

/// Weighted draw. `counts[i]` is how many tickets buyer i holds.
/// `draw` is in `0..total`. The winner is the buyer whose cumulative range contains it.
#[allow(dead_code)] // The draw covenant's spend path is the next piece that calls this.
pub fn raffle_index(counts: &[u64], draw: u64) -> Result<usize, String> {
    if counts.is_empty() || counts.contains(&0) {
        return Err("every buyer needs at least one ticket".into());
    }
    let total: u128 = counts.iter().map(|n| *n as u128).sum();
    if total == 0 || draw as u128 >= total {
        return Err("draw is outside the ticket range".into());
    }
    let mut cursor = 0u128;
    for (i, n) in counts.iter().enumerate() {
        cursor += *n as u128;
        if (draw as u128) < cursor {
            return Ok(i);
        }
    }
    Err("draw did not land in a ticket range".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owner() -> [u8; 32] {
        [0x11; 32]
    }

    struct Tx {
        input_count: i64,
        output_count: i64,
        input_index: i64,
        input_amount: i64,
        output_amount: i64,
        input_spk: Vec<u8>,
        output_spk: Vec<u8>,
        sig_ok: bool,
    }

    fn decode_num(bytes: &[u8]) -> i64 {
        if bytes.is_empty() {
            return 0;
        }
        let mut n = 0i64;
        for (i, b) in bytes.iter().enumerate() {
            n |= (*b as i64) << (8 * i);
        }
        if bytes.last().copied().unwrap_or(0) & 0x80 != 0 {
            n &= !(0x80i64 << (8 * (bytes.len() - 1)));
            n = -n;
        }
        n
    }

    fn run(script: &[u8], tx: &Tx) -> Result<bool, String> {
        let mut stack: Vec<Vec<u8>> = vec![vec![0x01]];
        let mut i = 0usize;
        while i < script.len() {
            let op = script[i];
            i += 1;
            if (1..=75).contains(&op) {
                let n = op as usize;
                if i + n > script.len() {
                    return Err("truncated push".into());
                }
                stack.push(script[i..i + n].to_vec());
                i += n;
                continue;
            }
            match op {
                0x00 => stack.push(vec![]),
                0x51 => stack.push(vec![1]),
                0xad => {
                    let key = stack.pop().ok_or("checksig key")?;
                    let _sig = stack.pop().ok_or("checksig sig")?;
                    if key.as_slice() != owner() || !tx.sig_ok {
                        return Err("signature rejected".into());
                    }
                }
                0xb3 => stack.push(encode_num(tx.input_count)),
                0xb4 => stack.push(encode_num(tx.output_count)),
                0xb9 => stack.push(encode_num(tx.input_index)),
                0xbe | 0xbf | 0xc2 | 0xc3 => {
                    let idx = decode_num(&stack.pop().ok_or("index")?);
                    if idx != 0 {
                        return Err("only index 0 is bound".into());
                    }
                    match op {
                        0xbe => stack.push(encode_num(tx.input_amount)),
                        0xbf => stack.push(tx.input_spk.clone()),
                        0xc2 => stack.push(encode_num(tx.output_amount)),
                        0xc3 => stack.push(tx.output_spk.clone()),
                        _ => unreachable!(),
                    }
                }
                0x94 => {
                    let b = decode_num(&stack.pop().ok_or("sub")?);
                    let a = decode_num(&stack.pop().ok_or("sub")?);
                    stack.push(encode_num(a - b));
                }
                0x9b => {
                    let b = decode_num(&stack.pop().ok_or("boolor")?);
                    let a = decode_num(&stack.pop().ok_or("boolor")?);
                    stack.push(vec![u8::from(a != 0 || b != 0)]);
                }
                0x9d => {
                    let b = decode_num(&stack.pop().ok_or("numeq")?);
                    let a = decode_num(&stack.pop().ok_or("numeq")?);
                    if a != b {
                        return Err(format!("numbers differ: {a} vs {b}"));
                    }
                }
                0x87 => {
                    let b = stack.pop().ok_or("eq")?;
                    let a = stack.pop().ok_or("eq")?;
                    stack.push(vec![u8::from(a == b)]);
                }
                other => return Err(format!("opcode 0x{other:02x} is not in the keep runner")),
            }
        }
        match stack.last() {
            Some(v) if v == &[1] => Ok(true),
            Some(v) => Err(format!("script ended on {v:?}")),
            None => Err("empty stack".into()),
        }
    }

    fn encode_num(n: i64) -> Vec<u8> {
        if n == 0 {
            return vec![];
        }
        if (1..=16).contains(&n) {
            return vec![n as u8];
        }
        let mut v = n.unsigned_abs();
        let mut out = Vec::new();
        while v > 0 {
            out.push((v & 0xff) as u8);
            v >>= 8;
        }
        if out.last().copied().unwrap_or(0) & 0x80 != 0 {
            out.push(0x00);
        }
        if n < 0 {
            let last = out.len() - 1;
            out[last] |= 0x80;
        }
        out
    }

    fn happy() -> (Vec<u8>, Tx) {
        let spk = b"p2sh-spk".to_vec();
        let tx = Tx {
            input_count: 1,
            output_count: 1,
            input_index: 0,
            input_amount: 100_000_000,
            output_amount: 100_000_000 - KEEP_FEE_SOMPI as i64,
            input_spk: spk.clone(),
            output_spk: spk,
            sig_ok: true,
        };
        (redeem_keep(&owner(), KEEP_FEE_SOMPI).unwrap(), tx)
    }

    #[test]
    fn keep_accepts_a_same_script_continuation() {
        let (script, tx) = happy();
        assert!(run(&script, &tx).unwrap());
    }

    #[test]
    fn keep_rejects_a_redirect_a_fee_skim_and_an_extra_output() {
        let (script, mut tx) = happy();
        tx.output_spk = b"somewhere-else".to_vec();
        assert!(run(&script, &tx).is_err());
        tx.output_spk = tx.input_spk.clone();
        tx.output_amount -= 1;
        assert!(run(&script, &tx).is_err());
        tx.output_amount += 1;
        tx.output_count = 2;
        assert!(run(&script, &tx).is_err());
        tx.output_count = 1;
        tx.sig_ok = false;
        assert!(run(&script, &tx).is_err());
    }

    #[test]
    fn keep_fee_is_the_only_value_that_leaves() {
        let balance = 1_000_000_000_000u64; // 10_000 KAS
        assert!(keep_stake_covers_fee(balance, KEEP_FEE_SOMPI).is_ok());
        assert!(keep_stake_covers_fee(KEEP_FEE_SOMPI, KEEP_FEE_SOMPI).is_err());
    }

    #[test]
    fn whitelist_pays_only_a_listed_key() {
        let listed = [0x22u8; 32];
        let other = [0x33u8; 32];
        let script = redeem_whitelist(&owner(), &[listed, other], KEEP_FEE_SOMPI).unwrap();
        assert_eq!(whitelist_keys(&script), vec![listed, other]);
        let spk = p2pk(&listed);
        let tx = Tx {
            input_count: 1,
            output_count: 1,
            input_index: 0,
            input_amount: 100_000_000,
            output_amount: 100_000_000 - KEEP_FEE_SOMPI as i64,
            input_spk: b"covenant".to_vec(),
            output_spk: spk,
            sig_ok: true,
        };
        assert!(run(&script, &tx).unwrap());
        let mut stolen = tx;
        stolen.output_spk = p2pk(&owner());
        assert!(run(&script, &stolen).is_err());
        assert!(redeem_whitelist(&owner(), &[], KEEP_FEE_SOMPI).is_err());
        assert!(redeem_whitelist(&owner(), &[[1u8; 32], [1u8; 32]], KEEP_FEE_SOMPI).is_err());
    }

    fn p2pk(key: &[u8; 32]) -> Vec<u8> {
        let mut spk = vec![0, 0, 0x20];
        spk.extend_from_slice(key);
        spk.push(0xac);
        spk
    }

    #[test]
    fn raffle_pays_98_percent_and_weights_tickets() {
        let (winner, fee) = raffle_shares(1_000_000_000_000).unwrap();
        assert_eq!(winner, 980_000_000_000);
        assert_eq!(fee, 20_000_000_000);
        assert_eq!(winner + fee, 1_000_000_000_000);
        let counts = [1u64, 40, 159];
        assert_eq!(raffle_index(&counts, 0).unwrap(), 0);
        assert_eq!(raffle_index(&counts, 1).unwrap(), 1);
        assert_eq!(raffle_index(&counts, 40).unwrap(), 1);
        assert_eq!(raffle_index(&counts, 41).unwrap(), 2);
        assert!(raffle_index(&counts, 200).is_err());
    }
}
