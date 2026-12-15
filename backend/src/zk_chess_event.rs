//! Kaspa Chess Event redeem (byte-identical to frontend script.js).

pub type BResult<T> = Result<T, String>;

const OP_FALSE: u8 = 0x00;
const OP_IF: u8 = 0x63;
const OP_ELSE: u8 = 0x67;
const OP_ENDIF: u8 = 0x68;
const OP_DROP: u8 = 0x75;
const OP_EQUAL_VERIFY: u8 = 0x88;
const OP_CHECKSIG: u8 = 0xac;
const OP_CSV: u8 = 0xb1;
const OP_TX_INPUT_COUNT: u8 = 0xb3;
const OP_TX_OUTPUT_COUNT: u8 = 0xb4;
const OP_TX_INPUT_AMOUNT: u8 = 0xbe;
const OP_TX_OUTPUT_AMOUNT: u8 = 0xc2;
const OP_TX_OUTPUT_SPK: u8 = 0xc3;
const OP_SUB: u8 = 0x94;
const OP_NUM_EQUAL_VERIFY: u8 = 0x9d;

fn push_data(out: &mut Vec<u8>, bytes: &[u8]) -> BResult<()> {
    if bytes.len() <= 75 {
        out.push(bytes.len() as u8);
        out.extend_from_slice(bytes);
        Ok(())
    } else {
        Err("push too large".into())
    }
}

fn push_number(out: &mut Vec<u8>, n: u64) -> BResult<()> {
    if n == 0 {
        out.push(OP_FALSE);
        return Ok(());
    }
    let mut v = n;
    let mut bytes = Vec::new();
    while v > 0 {
        bytes.push((v & 0xff) as u8);
        v >>= 8;
    }
    if bytes.last().copied().unwrap_or(0) & 0x80 != 0 {
        bytes.push(0x00);
    }
    push_data(out, &bytes)
}

fn push_p2pk_spk(out: &mut Vec<u8>, xonly: &[u8; 32]) -> BResult<()> {
    let mut spk = [0u8; 36];
    spk[2] = 0x20;
    spk[3..35].copy_from_slice(xonly);
    spk[35] = 0xac;
    push_data(out, &spk)
}

pub fn redeem_zk_chess_event(
    match_id: &[u8; 32],
    p1: &[u8; 32],
    p2: &[u8; 32],
    stake_sompi: u64,
    min_sequence: u64,
    fee_sompi: u64,
) -> BResult<Vec<u8>> {
    if stake_sompi == 0 {
        return Err("stake_sompi must be > 0".into());
    }
    let _ = fee_sompi; // protocol fee is 0 on timeout; winner-path fee is not live
    let mut r = Vec::new();
    r.push(OP_IF);
    push_data(&mut r, match_id)?;
    r.push(OP_DROP);
    push_number(&mut r, stake_sompi)?;
    r.push(OP_DROP);
    push_data(&mut r, p1)?;
    r.push(OP_DROP);
    push_data(&mut r, p2)?;
    r.push(OP_DROP);
    r.push(OP_FALSE);
    r.push(OP_ELSE);
    push_number(&mut r, min_sequence)?;
    r.push(OP_CSV);
    r.push(OP_TX_INPUT_COUNT);
    push_number(&mut r, 2)?;
    r.push(OP_NUM_EQUAL_VERIFY);
    push_number(&mut r, 0)?;
    r.push(OP_TX_INPUT_AMOUNT);
    push_number(&mut r, stake_sompi)?;
    r.push(OP_NUM_EQUAL_VERIFY);
    push_number(&mut r, 1)?;
    r.push(OP_TX_INPUT_AMOUNT);
    push_number(&mut r, stake_sompi)?;
    r.push(OP_NUM_EQUAL_VERIFY);
    r.push(OP_TX_OUTPUT_COUNT);
    push_number(&mut r, 2)?;
    r.push(OP_NUM_EQUAL_VERIFY);
    push_number(&mut r, 0)?;
    r.push(OP_TX_OUTPUT_AMOUNT);
    push_number(&mut r, stake_sompi)?;
    r.push(OP_NUM_EQUAL_VERIFY);
    push_number(&mut r, 0)?;
    r.push(OP_TX_OUTPUT_SPK);
    push_p2pk_spk(&mut r, p1)?;
    r.push(OP_EQUAL_VERIFY);
    push_number(&mut r, 1)?;
    r.push(OP_TX_OUTPUT_AMOUNT);
    push_number(&mut r, stake_sompi)?;
    r.push(OP_NUM_EQUAL_VERIFY);
    push_number(&mut r, 1)?;
    r.push(OP_TX_OUTPUT_SPK);
    push_p2pk_spk(&mut r, p2)?;
    r.push(OP_EQUAL_VERIFY);
    r.push(OP_IF);
    push_data(&mut r, p1)?;
    r.push(OP_CHECKSIG);
    r.push(OP_ELSE);
    push_data(&mut r, p2)?;
    r.push(OP_CHECKSIG);
    r.push(OP_ENDIF);
    r.push(OP_ENDIF);
    let _ = OP_SUB;
    Ok(r)
}

#[allow(dead_code)]
pub fn winner_branch_has_checksig(redeem: &[u8]) -> bool {
    let mut i = 0usize;
    let mut depth = 0i32;
    let mut in_winner = false;
    while i < redeem.len() {
        let op = redeem[i];
        if (1..=0x4b).contains(&op) {
            i += 1 + op as usize;
            continue;
        }
        if op == 0x4c {
            let n = *redeem.get(i + 1).unwrap_or(&0) as usize;
            i += 2 + n;
            continue;
        }
        if op == OP_IF {
            depth += 1;
            if depth == 1 {
                in_winner = true;
            }
            i += 1;
            continue;
        }
        if op == OP_ELSE && depth == 1 {
            in_winner = false;
            i += 1;
            continue;
        }
        if op == OP_ENDIF {
            depth -= 1;
            i += 1;
            continue;
        }
        if in_winner && op == OP_CHECKSIG {
            return true;
        }
        i += 1;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn golden_matches_js_and_win_branch_has_no_checksig() {
        let r = redeem_zk_chess_event(
            &[0xab; 32],
            &[0x11; 32],
            &[0x22; 32],
            100_000_000,
            432_000,
            0,
        )
        .unwrap();
        assert_eq!(
            hex::encode(&r),
            "6320abababababababababababababababababababababababababababababababab750400e1f505752011111111111111111111111111111111111111111111111111111111111111117520222222222222222222222222222222222222222222222222222222222222222275006703809706b1b301029d00be0400e1f5059d0101be0400e1f5059db401029d00c20400e1f5059d00c3240000201111111111111111111111111111111111111111111111111111111111111111ac880101c20400e1f5059d0101c3240000202222222222222222222222222222222222222222222222222222222222222222ac8863201111111111111111111111111111111111111111111111111111111111111111ac67202222222222222222222222222222222222222222222222222222222222222222ac6868"
        );
        assert!(
            !winner_branch_has_checksig(&r),
            "loser pubkey is not required on the IF-win branch"
        );
    }
}
