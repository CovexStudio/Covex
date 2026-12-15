//! A 10-ticket draw whose spend is enforced by the script.
//!
//! Ten tickets of 10 KAS. One opened ticket is paid 98 KAS. The fee key
//! is paid 2 KAS. The creator's seed is paid back to the creator. A key's
//! chance is how many of the sold tickets it holds.
//!
//! The creator commits to a secret before the first sale. Each buyer commits to
//! a secret in the same spend that adds the ticket price. The draw opens every
//! secret and pays once. After the refund score, each sold ticket is paid back
//! and the seed returns to the creator.
//!
//! The rules are the same bytes in every state. The board is the opening push.
//! A buy is valid only when the next output is this same machine with that one
//! ticket appended and the locked amount increased by exactly one ticket.

use blake2b_simd::Params;
use kaspa_addresses::{Address, Version};

pub const TICKETS: usize = 10;
pub const TICKET_SOMPI: u64 = 1_000_000_000;
pub const TARGET_SOMPI: u64 = TICKET_SOMPI * TICKETS as u64;
pub const SEED_SOMPI: u64 = 200_000_000;
const STATE_LEN: usize = 8 + TICKETS * 64;
const LOCK_TIME_THRESHOLD: u64 = 500_000_000_000;

const OP_IF: u8 = 0x63;
const OP_ELSE: u8 = 0x67;
const OP_ENDIF: u8 = 0x68;
const OP_VERIFY: u8 = 0x69;
const OP_DROP: u8 = 0x75;
const OP_DUP: u8 = 0x76;
const OP_PICK: u8 = 0x79;
const OP_ROLL: u8 = 0x7a;
const OP_SWAP: u8 = 0x7c;
const OP_CAT: u8 = 0x7e;
const OP_SUBSTR: u8 = 0x7f;
const OP_SIZE: u8 = 0x82;
const OP_EQUAL: u8 = 0x87;
const OP_EQUALVERIFY: u8 = 0x88;
const OP_NOT: u8 = 0x91;
const OP_ADD: u8 = 0x93;
const OP_SUB: u8 = 0x94;
const OP_MUL: u8 = 0x95;
const OP_MOD: u8 = 0x97;
const OP_BOOLOR: u8 = 0x9b;
const OP_NUMEQUAL: u8 = 0x9c;
const OP_NUMEQUALVERIFY: u8 = 0x9d;
const OP_LESSTHAN: u8 = 0x9f;
const OP_AND: u8 = 0x84;
const OP_BLAKE2B: u8 = 0xaa;
const OP_CHECKLOCKTIMEVERIFY: u8 = 0xb0;
const OP_TX_OUTPUT_COUNT: u8 = 0xb4;
const OP_TX_INPUT_INDEX: u8 = 0xb9;
const OP_TX_INPUT_AMOUNT: u8 = 0xbe;
const OP_TX_OUTPUT_AMOUNT: u8 = 0xc2;
const OP_TX_OUTPUT_SPK: u8 = 0xc3;
const OP_NUM2BIN: u8 = 0xcd;
const OP_BIN2NUM: u8 = 0xce;
const OP_NOP: u8 = 0x61;

const STATE_HEADER: [u8; 3] = [0x4d, 0x88, 0x02];
const DIGEST_MASK: [u8; 8] = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f];

pub fn ticket_shares() -> (u64, u64) {
    let (winner, fee) = crate::continuation::raffle_shares(TARGET_SOMPI).expect("100 KAS splits");
    (winner, fee)
}

pub fn blake2b256(data: &[u8]) -> [u8; 32] {
    let digest = Params::new()
        .hash_length(32)
        .to_state()
        .update(data)
        .finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(digest.as_bytes());
    out
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Slot {
    pub owner: [u8; 32],
    pub secret_hash: [u8; 32],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Board {
    pub slots: Vec<Option<Slot>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RaffleTerms {
    pub creator: [u8; 32],
    pub fee_key: [u8; 32],
    pub commitment: [u8; 32],
    pub refund_after: u64,
    pub seed_sompi: u64,
}

/// The input whose script is running, and the outputs that script can see.
#[derive(Clone, Debug)]
pub struct SpendView {
    pub input_index: i64,
    pub input_amount: u64,
    pub outputs: Vec<(u64, Vec<u8>)>,
    pub lock_time: u64,
    pub sequence: u64,
    pub input_count: i64,
    pub payload: Vec<u8>,
}

impl Board {
    pub fn empty() -> Self {
        Self {
            slots: vec![None; TICKETS],
        }
    }

    pub fn filled(&self) -> usize {
        self.slots.iter().filter(|s| s.is_some()).count()
    }

    pub fn buy(&self, owner: [u8; 32], secret_hash: [u8; 32]) -> Result<Self, String> {
        if self.filled() >= TICKETS {
            return Err("the draw is full".into());
        }
        if owner == [0u8; 32] {
            return Err("a ticket key is empty".into());
        }
        let mut next = self.clone();
        next.slots[self.filled()] = Some(Slot { owner, secret_hash });
        Ok(next)
    }

    pub fn draw_index(
        &self,
        creator_secret: &[u8],
        ticket_secrets: &[&[u8]],
    ) -> Result<usize, String> {
        let n = self.filled();
        if n == 0 || ticket_secrets.len() != n {
            return Err("every sold ticket must be opened".into());
        }
        let mut acc = blake2b256(creator_secret).to_vec();
        for (i, secret) in ticket_secrets.iter().enumerate() {
            let slot = self.slots[i].as_ref().ok_or("missing ticket")?;
            if blake2b256(secret) != slot.secret_hash {
                return Err("a ticket secret does not match its commitment".into());
            }
            acc.extend_from_slice(secret);
            acc = blake2b256(&acc).to_vec();
        }
        // Bit 63 is cleared so the script number stays non-negative.
        acc[7] &= 0x7f;
        let mut n_le = [0u8; 8];
        n_le.copy_from_slice(&acc[..8]);
        let value = u64::from_le_bytes(n_le);
        Ok((value % n as u64) as usize)
    }
}

pub fn creator_commitment(secret: &[u8]) -> [u8; 32] {
    blake2b256(secret)
}

pub fn covenant_value(filled: usize, seed_sompi: u64) -> u64 {
    seed_sompi.saturating_add(TICKET_SOMPI.saturating_mul(filled as u64))
}

pub fn p2pk_spk(owner: &[u8; 32]) -> Vec<u8> {
    let mut spk = Vec::with_capacity(36);
    spk.extend_from_slice(&0u16.to_le_bytes());
    spk.push(0x20);
    spk.extend_from_slice(owner);
    spk.push(0xac);
    spk
}

pub fn p2sh_spk(redeem: &[u8]) -> Vec<u8> {
    let hash = blake2b256(redeem);
    let mut spk = Vec::with_capacity(37);
    spk.extend_from_slice(&0u16.to_le_bytes());
    spk.push(OP_BLAKE2B);
    spk.push(0x20);
    spk.extend_from_slice(&hash);
    spk.push(OP_EQUAL);
    spk
}

pub fn p2sh_address(redeem: &[u8]) -> String {
    let hash = blake2b256(redeem);
    Address::new(
        crate::covenant_builder::prefix_for_network("mainnet"),
        Version::ScriptHash,
        &hash,
    )
    .to_string()
}

/// Witness items, bottom to top. The buy flag is true.
pub fn buy_witness(owner: &[u8; 32], secret_hash: &[u8; 32]) -> Vec<Vec<u8>> {
    vec![owner.to_vec(), secret_hash.to_vec(), vec![1]]
}

/// Ticket secrets are in sale order. The outer flag is false and the inner flag is true.
pub fn draw_witness(creator_secret: &[u8], ticket_secrets: &[&[u8]]) -> Vec<Vec<u8>> {
    let mut witness = Vec::with_capacity(ticket_secrets.len() + 3);
    for secret in ticket_secrets.iter().rev() {
        witness.push(secret.to_vec());
    }
    witness.push(creator_secret.to_vec());
    witness.push(vec![1]);
    witness.push(Vec::new());
    witness
}

/// Both branch flags are false.
pub fn refund_witness() -> Vec<Vec<u8>> {
    vec![Vec::new(), Vec::new()]
}

pub fn draw_outputs(winner: &[u8; 32], terms: &RaffleTerms) -> Vec<(u64, Vec<u8>)> {
    let (win, fee) = ticket_shares();
    vec![
        (win, p2pk_spk(winner)),
        (fee, p2pk_spk(&terms.fee_key)),
        (terms.seed_sompi, p2pk_spk(&terms.creator)),
    ]
}

pub fn refund_outputs(board: &Board, terms: &RaffleTerms) -> Vec<(u64, Vec<u8>)> {
    let mut outs = Vec::new();
    for slot in board.slots.iter().flatten().take(board.filled()) {
        outs.push((TICKET_SOMPI, p2pk_spk(&slot.owner)));
    }
    outs.push((terms.seed_sompi, p2pk_spk(&terms.creator)));
    outs
}

/// The redeem script for this board. The same rule bytes follow the board push.
pub fn redeem_raffle(board: &Board, terms: &RaffleTerms) -> Result<Vec<u8>, String> {
    if board.slots.len() != TICKETS {
        return Err("board must hold 10 tickets".into());
    }
    if terms.seed_sompi < 10_000 {
        return Err("seed must clear the dust floor".into());
    }
    if terms.refund_after == 0 || terms.refund_after >= LOCK_TIME_THRESHOLD {
        return Err("refund score must be a DAA score".into());
    }
    let code = emit_code(terms)?;
    let mut script = Vec::new();
    push_data(&mut script, &encode_board(board));
    push_data(&mut script, &code);
    script.extend_from_slice(&code);
    Ok(script)
}

fn encode_board(board: &Board) -> Vec<u8> {
    let mut out = vec![0u8; STATE_LEN];
    out[..8].copy_from_slice(&(board.filled() as u64).to_le_bytes());
    for (i, slot) in board.slots.iter().enumerate() {
        if let Some(s) = slot {
            let at = 8 + i * 64;
            out[at..at + 32].copy_from_slice(&s.owner);
            out[at + 32..at + 64].copy_from_slice(&s.secret_hash);
        }
    }
    out
}

pub fn decode_board(bytes: &[u8]) -> Result<Board, String> {
    if bytes.len() != STATE_LEN {
        return Err("board encoding has the wrong length".into());
    }
    let filled = u64::from_le_bytes(bytes[0..8].try_into().unwrap()) as usize;
    if filled > TICKETS {
        return Err("filled is past the last ticket".into());
    }
    let mut slots = Vec::with_capacity(TICKETS);
    for i in 0..TICKETS {
        let chunk = &bytes[8 + i * 64..8 + (i + 1) * 64];
        if chunk.iter().all(|b| *b == 0) {
            if i < filled {
                return Err("a sold ticket is empty".into());
            }
            slots.push(None);
        } else if i >= filled {
            return Err("an unsold ticket is not empty".into());
        } else {
            let mut owner = [0u8; 32];
            let mut secret_hash = [0u8; 32];
            owner.copy_from_slice(&chunk[..32]);
            secret_hash.copy_from_slice(&chunk[32..]);
            slots.push(Some(Slot { owner, secret_hash }));
        }
    }
    Ok(Board { slots })
}

fn push_data(out: &mut Vec<u8>, data: &[u8]) {
    if data.len() < 76 {
        out.push(data.len() as u8);
    } else if data.len() <= 255 {
        out.push(0x4c);
        out.push(data.len() as u8);
    } else {
        out.push(0x4d);
        out.extend_from_slice(&(data.len() as u16).to_le_bytes());
    }
    out.extend_from_slice(data);
}

fn push_num(out: &mut Vec<u8>, n: i64) {
    if n == 0 {
        out.push(0x00);
        return;
    }
    if (1..=16).contains(&n) {
        out.push(0x50 + n as u8);
        return;
    }
    let encoded = encode_script_num(n, None).expect("script number");
    push_data(out, &encoded);
}

fn roll(out: &mut Vec<u8>, n: i64) {
    push_num(out, n);
    out.push(OP_ROLL);
}

fn pick(out: &mut Vec<u8>, n: i64) {
    push_num(out, n);
    out.push(OP_PICK);
}

fn emit_code(terms: &RaffleTerms) -> Result<Vec<u8>, String> {
    let (winner_pay, fee_pay) = ticket_shares();
    let mut s = Vec::new();
    // Witness flags sit under the board and the rule copy. Bring the outer flag up.
    roll(&mut s, 2);
    s.push(OP_IF);
    let patch_at = emit_buy(&mut s);
    s.push(OP_ELSE);
    roll(&mut s, 2);
    s.push(OP_IF);
    emit_draw(&mut s, terms, winner_pay, fee_pay);
    s.push(OP_ELSE);
    emit_refund(&mut s, terms);
    s.push(OP_ENDIF);
    s.push(OP_ENDIF);
    while s.len() <= 255 {
        s.push(OP_NOP);
    }
    if s.len() > u16::MAX as usize {
        return Err("rule bytes do not fit a two-byte push".into());
    }
    let n = s.len() as u16;
    s[patch_at] = n as u8;
    s[patch_at + 1] = (n >> 8) as u8;
    Ok(s)
}

/// Buy. On entry, top last: owner, hash, state, code.
fn emit_buy(s: &mut Vec<u8>) -> usize {
    // Entry is owner, hash, state, code. Owner is three down, the hash is two down.
    pick(s, 3);
    s.push(OP_SIZE);
    push_num(s, 32);
    s.push(OP_NUMEQUALVERIFY);
    push_data(s, &[0u8; 32]);
    s.push(OP_EQUAL);
    s.push(OP_NOT);
    s.push(OP_VERIFY);

    pick(s, 2);
    s.push(OP_SIZE);
    push_num(s, 32);
    s.push(OP_NUMEQUALVERIFY);
    s.push(OP_DROP);

    pick(s, 1);
    push_num(s, 0);
    push_num(s, 8);
    s.push(OP_SUBSTR);
    s.push(OP_BIN2NUM);
    s.push(OP_DUP);
    push_num(s, TICKETS as i64);
    s.push(OP_LESSTHAN);
    s.push(OP_VERIFY);

    s.push(OP_TX_INPUT_INDEX);
    s.push(OP_TX_INPUT_AMOUNT);
    push_num(s, TICKET_SOMPI as i64);
    s.push(OP_ADD);
    push_num(s, 0);
    s.push(OP_TX_OUTPUT_AMOUNT);
    s.push(OP_NUMEQUALVERIFY);

    s.push(OP_TX_OUTPUT_COUNT);
    s.push(OP_DUP);
    push_num(s, 1);
    s.push(OP_NUMEQUAL);
    s.push(OP_SWAP);
    push_num(s, 2);
    s.push(OP_NUMEQUAL);
    s.push(OP_BOOLOR);
    s.push(OP_VERIFY);
    emit_buy_script(s)
}

/// On entry, top last: owner, hash, state, code, filled.
/// Returns the offset of the two code-length bytes that `emit_code` fills in.
fn emit_buy_script(s: &mut Vec<u8>) -> usize {
    s.push(OP_DUP);
    push_num(s, 64);
    s.push(OP_MUL);
    push_num(s, 8);
    s.push(OP_ADD);
    roll(s, 5);
    roll(s, 5);
    s.push(OP_CAT);

    // The slot being written is still 64 zero bytes.
    pick(s, 1);
    push_num(s, 64);
    s.push(OP_ADD);
    pick(s, 5);
    pick(s, 3);
    roll(s, 2);
    s.push(OP_SUBSTR);
    push_data(s, &[0u8; 64]);
    s.push(OP_EQUALVERIFY);

    pick(s, 2);
    push_num(s, 1);
    s.push(OP_ADD);
    push_num(s, 8);
    s.push(OP_NUM2BIN);

    pick(s, 5);
    push_num(s, 8);
    pick(s, 4);
    s.push(OP_SUBSTR);

    pick(s, 3);
    push_num(s, 64);
    s.push(OP_ADD);
    pick(s, 7);
    s.push(OP_SWAP);
    push_num(s, STATE_LEN as i64);
    s.push(OP_SUBSTR);

    // count || head || slot || tail, including an empty head or an empty tail.
    roll(s, 2);
    roll(s, 2);
    s.push(OP_CAT);
    s.push(OP_SWAP);
    roll(s, 2);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    s.push(OP_CAT);

    s.push(OP_SWAP);
    s.push(OP_DROP);
    s.push(OP_SWAP);
    s.push(OP_DROP);
    roll(s, 2);
    s.push(OP_DROP);

    // header || board || code-header || code || code
    // The rules are pushed once, so the running script can read them, and written
    // once more as the bytes that actually run.
    push_data(s, &STATE_HEADER);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    let patch_at = s.len() + 2;
    s.push(0x03);
    s.push(0x4d);
    s.push(0x00);
    s.push(0x00);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    s.push(OP_CAT);
    s.push(OP_BLAKE2B);
    push_data(s, &[0x00, 0x00, OP_BLAKE2B, 0x20]);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    push_data(s, &[OP_EQUAL]);
    s.push(OP_CAT);
    push_num(s, 0);
    s.push(OP_TX_OUTPUT_SPK);
    s.push(OP_EQUALVERIFY);
    push_num(s, 1);
    patch_at
}

fn emit_draw(s: &mut Vec<u8>, terms: &RaffleTerms, winner_pay: u64, fee_pay: u64) {
    s.push(OP_DROP);
    s.push(OP_DUP);
    push_num(s, 0);
    push_num(s, 8);
    s.push(OP_SUBSTR);
    s.push(OP_BIN2NUM);
    push_num(s, TICKETS as i64);
    s.push(OP_NUMEQUALVERIFY);

    s.push(OP_TX_INPUT_INDEX);
    s.push(OP_TX_INPUT_AMOUNT);
    push_num(s, terms.seed_sompi.saturating_add(TARGET_SOMPI) as i64);
    s.push(OP_NUMEQUALVERIFY);

    s.push(OP_TX_OUTPUT_COUNT);
    s.push(OP_DUP);
    push_num(s, 3);
    s.push(OP_NUMEQUAL);
    s.push(OP_SWAP);
    push_num(s, 4);
    s.push(OP_NUMEQUAL);
    s.push(OP_BOOLOR);
    s.push(OP_VERIFY);

    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_BLAKE2B);
    s.push(OP_DUP);
    push_data(s, &terms.commitment);
    s.push(OP_EQUALVERIFY);
    s.push(OP_SWAP);
    s.push(OP_DROP);

    for i in 0..TICKETS {
        roll(s, 2);
        s.push(OP_DUP);
        s.push(OP_BLAKE2B);
        pick(s, 3);
        let start = 40 + i * 64;
        push_num(s, start as i64);
        push_num(s, (start + 32) as i64);
        s.push(OP_SUBSTR);
        s.push(OP_EQUALVERIFY);
        s.push(OP_CAT);
        s.push(OP_BLAKE2B);
    }

    s.push(OP_DUP);
    push_num(s, 0);
    push_num(s, 8);
    s.push(OP_SUBSTR);
    push_data(s, &DIGEST_MASK);
    s.push(OP_AND);
    s.push(OP_BIN2NUM);
    push_num(s, TICKETS as i64);
    s.push(OP_MOD);
    s.push(OP_SWAP);
    s.push(OP_DROP);

    s.push(OP_DUP);
    push_num(s, 64);
    s.push(OP_MUL);
    push_num(s, 8);
    s.push(OP_ADD);
    pick(s, 2);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    push_num(s, 32);
    s.push(OP_ADD);
    s.push(OP_SUBSTR);
    roll(s, 2);
    s.push(OP_DROP);
    s.push(OP_SWAP);
    s.push(OP_DROP);

    push_data(s, &[0x00, 0x00, 0x20]);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    push_data(s, &[0xac]);
    s.push(OP_CAT);
    require_output(s, 0, winner_pay);

    push_data(s, &p2pk_spk(&terms.fee_key));
    require_output(s, 1, fee_pay);

    push_data(s, &p2pk_spk(&terms.creator));
    require_output(s, 2, terms.seed_sompi);
    push_num(s, 1);
}

fn require_output(s: &mut Vec<u8>, index: i64, amount: u64) {
    // The amount check reads the output and leaves the script on the stack.
    // The script compare then consumes it.
    push_num(s, index);
    s.push(OP_TX_OUTPUT_AMOUNT);
    push_num(s, amount as i64);
    s.push(OP_NUMEQUALVERIFY);
    push_num(s, index);
    s.push(OP_TX_OUTPUT_SPK);
    s.push(OP_EQUALVERIFY);
}

fn emit_refund(s: &mut Vec<u8>, terms: &RaffleTerms) {
    s.push(OP_DROP);
    s.push(OP_DUP);
    push_num(s, 0);
    push_num(s, 8);
    s.push(OP_SUBSTR);
    s.push(OP_BIN2NUM);
    s.push(OP_DUP);
    push_num(s, (TICKETS + 1) as i64);
    s.push(OP_LESSTHAN);
    s.push(OP_VERIFY);

    // Kaspa's check consumes the score. It does not leave it on the stack.
    push_num(s, terms.refund_after as i64);
    s.push(OP_CHECKLOCKTIMEVERIFY);

    s.push(OP_DUP);
    push_num(s, TICKET_SOMPI as i64);
    s.push(OP_MUL);
    push_num(s, terms.seed_sompi as i64);
    s.push(OP_ADD);
    s.push(OP_TX_INPUT_INDEX);
    s.push(OP_TX_INPUT_AMOUNT);
    s.push(OP_NUMEQUALVERIFY);

    s.push(OP_DUP);
    push_num(s, 1);
    s.push(OP_ADD);
    s.push(OP_TX_OUTPUT_COUNT);
    s.push(OP_SWAP);
    s.push(OP_SUB);
    s.push(OP_DUP);
    push_num(s, 0);
    s.push(OP_NUMEQUAL);
    s.push(OP_SWAP);
    push_num(s, 1);
    s.push(OP_NUMEQUAL);
    s.push(OP_BOOLOR);
    s.push(OP_VERIFY);

    for i in 0..TICKETS {
        push_num(s, i as i64);
        pick(s, 1);
        s.push(OP_LESSTHAN);
        s.push(OP_IF);
        pick(s, 1);
        let start = 8 + i * 64;
        push_num(s, start as i64);
        push_num(s, (start + 32) as i64);
        s.push(OP_SUBSTR);
        push_data(s, &[0x00, 0x00, 0x20]);
        s.push(OP_SWAP);
        s.push(OP_CAT);
        push_data(s, &[0xac]);
        s.push(OP_CAT);
        require_output(s, i as i64, TICKET_SOMPI);
        s.push(OP_ENDIF);
    }

    s.push(OP_DUP);
    s.push(OP_TX_OUTPUT_AMOUNT);
    push_num(s, terms.seed_sompi as i64);
    s.push(OP_NUMEQUALVERIFY);
    s.push(OP_DUP);
    s.push(OP_TX_OUTPUT_SPK);
    push_data(s, &p2pk_spk(&terms.creator));
    s.push(OP_EQUALVERIFY);
    s.push(OP_DROP);
    s.push(OP_DROP);
    push_num(s, 1);
}

pub fn buy_is_valid(
    current: &Board,
    next: &Board,
    owner: [u8; 32],
    secret_hash: [u8; 32],
    input_sompi: u64,
    output_sompi: u64,
) -> Result<(), String> {
    let expect = current.buy(owner, secret_hash)?;
    if next != &expect {
        return Err("the next board is not this ticket appended".into());
    }
    if output_sompi != input_sompi.saturating_add(TICKET_SOMPI) {
        return Err("the covenant balance must grow by one ticket".into());
    }
    Ok(())
}

pub fn draw_payout(
    board: &Board,
    creator_secret: &[u8],
    ticket_secrets: &[&[u8]],
    input_sompi: u64,
    seed_sompi: u64,
) -> Result<([u8; 32], u64, u64, u64), String> {
    if board.filled() != TICKETS {
        return Err("the draw waits until every ticket is sold".into());
    }
    if input_sompi != seed_sompi.saturating_add(TARGET_SOMPI) {
        return Err("the draw input is not the seed plus 100 KAS".into());
    }
    let index = board.draw_index(creator_secret, ticket_secrets)?;
    let winner = board.slots[index].as_ref().unwrap().owner;
    let (win, fee) = ticket_shares();
    Ok((winner, win, fee, seed_sompi))
}

/// Run the redeem script the way the script engine runs it after the witness is stacked.
pub fn execute(script: &[u8], witness: &[Vec<u8>], tx: &SpendView) -> Result<(), String> {
    let mut stack: Vec<Vec<u8>> = witness.to_vec();
    let mut alt: Vec<Vec<u8>> = Vec::new();
    let mut cond: Vec<Cond> = Vec::new();
    let mut i = 0usize;
    while i < script.len() {
        let pc = i;
        let op = script[i];
        i += 1;
        if !executing(&cond) {
            if is_push(op) {
                i = skip_push(script, i, op)?;
            } else if op == OP_IF {
                cond.push(Cond::Skip);
            } else if op == OP_ELSE {
                negate_cond(&mut cond)?;
            } else if op == OP_ENDIF {
                cond.pop().ok_or_else(|| at(pc, op, "unbalanced end"))?;
            }
            continue;
        }
        if let Err(err) = step(&mut stack, &mut alt, &mut cond, &mut i, script, op, tx) {
            return Err(format!(
                "{err} at byte {pc} opcode {op:#04x}, stack {}",
                stack_brief(&stack)
            ));
        }
    }
    if !cond.is_empty() {
        return Err("a branch was left open".into());
    }
    match stack.last() {
        Some(top) if truthy(top) => Ok(()),
        Some(_) => Err("the script finished false".into()),
        None => Err("the script finished with an empty stack".into()),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Cond {
    True,
    False,
    Skip,
}

fn executing(cond: &[Cond]) -> bool {
    cond.iter().all(|c| *c == Cond::True)
}

fn negate_cond(cond: &mut [Cond]) -> Result<(), String> {
    let top = cond.last_mut().ok_or("unbalanced else")?;
    *top = match *top {
        Cond::True => Cond::False,
        Cond::False => Cond::True,
        Cond::Skip => Cond::Skip,
    };
    Ok(())
}

fn is_push(op: u8) -> bool {
    op <= 0x60
}

fn skip_push(script: &[u8], mut i: usize, op: u8) -> Result<usize, String> {
    let n = push_len(script, &mut i, op)?;
    if i + n > script.len() {
        return Err("truncated push".into());
    }
    Ok(i + n)
}

fn push_len(script: &[u8], i: &mut usize, op: u8) -> Result<usize, String> {
    if (1..=75).contains(&op) {
        return Ok(op as usize);
    }
    if op == 0x4c {
        let n = *script.get(*i).ok_or("truncated push")? as usize;
        *i += 1;
        return Ok(n);
    }
    if op == 0x4d {
        let b = script.get(*i..*i + 2).ok_or("truncated push")?;
        *i += 2;
        return Ok(u16::from_le_bytes([b[0], b[1]]) as usize);
    }
    if op == 0x4e {
        let b = script.get(*i..*i + 4).ok_or("truncated push")?;
        *i += 4;
        return Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize);
    }
    Ok(0)
}

fn step(
    stack: &mut Vec<Vec<u8>>,
    alt: &mut Vec<Vec<u8>>,
    cond: &mut Vec<Cond>,
    i: &mut usize,
    script: &[u8],
    op: u8,
    tx: &SpendView,
) -> Result<(), String> {
    if op == 0x00 {
        stack.push(Vec::new());
        return Ok(());
    }
    if (1..=75).contains(&op) || matches!(op, 0x4c..=0x4e) {
        let n = push_len(script, i, op)?;
        let data = script.get(*i..*i + n).ok_or("truncated push")?.to_vec();
        *i += n;
        stack.push(data);
        return Ok(());
    }
    if op == 0x4f {
        stack.push(vec![0x81]);
        return Ok(());
    }
    if (0x51..=0x60).contains(&op) {
        stack.push(encode_script_num((op - 0x50) as i64, None)?);
        return Ok(());
    }
    match op {
        OP_NOP => Ok(()),
        OP_IF => {
            let flag = pop(stack)?;
            cond.push(if truthy(&flag) {
                Cond::True
            } else {
                Cond::False
            });
            Ok(())
        }
        OP_ELSE => negate_cond(cond),
        OP_ENDIF => {
            cond.pop().ok_or("unbalanced end")?;
            Ok(())
        }
        OP_VERIFY => {
            let flag = pop(stack)?;
            if truthy(&flag) {
                Ok(())
            } else {
                Err("verify failed".into())
            }
        }
        0x6b => {
            alt.push(pop(stack)?);
            Ok(())
        }
        0x6c => {
            stack.push(alt.pop().ok_or("the side stack is empty")?);
            Ok(())
        }
        OP_DROP => {
            pop(stack)?;
            Ok(())
        }
        OP_DUP => {
            let top = stack.last().cloned().ok_or("empty stack")?;
            stack.push(top);
            Ok(())
        }
        OP_SWAP => {
            let n = stack.len();
            if n < 2 {
                return Err("swap needs two items".into());
            }
            stack.swap(n - 1, n - 2);
            Ok(())
        }
        OP_PICK => {
            let loc = pop_i64(stack)?;
            if loc < 0 || loc as usize >= stack.len() {
                return Err("pick is out of range".into());
            }
            let item = stack[stack.len() - loc as usize - 1].clone();
            stack.push(item);
            Ok(())
        }
        OP_ROLL => {
            let loc = pop_i64(stack)?;
            if loc < 0 || loc as usize >= stack.len() {
                return Err("roll is out of range".into());
            }
            if loc > 0 {
                let from = stack.len() - loc as usize - 1;
                let item = stack.remove(from);
                stack.push(item);
            }
            Ok(())
        }
        OP_CAT => {
            let right = pop(stack)?;
            let mut left = pop(stack)?;
            left.extend_from_slice(&right);
            stack.push(left);
            Ok(())
        }
        OP_SUBSTR => {
            let end = pop_i64(stack)?;
            let start = pop_i64(stack)?;
            let data = pop(stack)?;
            if start < 0 || end < start || end as usize > data.len() {
                return Err(format!("substr {start}..{end} on {} bytes", data.len()));
            }
            stack.push(data[start as usize..end as usize].to_vec());
            Ok(())
        }
        OP_SIZE => {
            let n = stack.last().ok_or("empty stack")?.len() as i64;
            stack.push(encode_script_num(n, None)?);
            Ok(())
        }
        OP_AND => {
            let right = pop(stack)?;
            let left = pop(stack)?;
            if left.len() != right.len() {
                return Err("and lengths differ".into());
            }
            stack.push(left.iter().zip(right).map(|(a, b)| a & b).collect());
            Ok(())
        }
        OP_EQUAL => {
            let right = pop(stack)?;
            let left = pop(stack)?;
            stack.push(if left == right { vec![1] } else { Vec::new() });
            Ok(())
        }
        OP_EQUALVERIFY => {
            let right = pop(stack)?;
            let left = pop(stack)?;
            if left == right {
                Ok(())
            } else {
                let at = left
                    .iter()
                    .zip(right.iter())
                    .position(|(a, b)| a != b)
                    .unwrap_or(left.len());
                Err(format!(
                    "bytes differ ({} vs {}) at {at}: {} vs {}",
                    left.len(),
                    right.len(),
                    hex_prefix(&left),
                    hex_prefix(&right)
                ))
            }
        }
        OP_NOT => {
            let n = pop_i64(stack)?;
            stack.push(encode_script_num(if n == 0 { 1 } else { 0 }, None)?);
            Ok(())
        }
        OP_ADD => bin_num(stack, |a, b| a.checked_add(b).ok_or("add overflow")),
        OP_SUB => bin_num(stack, |a, b| a.checked_sub(b).ok_or("sub overflow")),
        OP_MUL => bin_num(stack, |a, b| a.checked_mul(b).ok_or("mul overflow")),
        OP_MOD => bin_num(stack, |a, b| a.checked_rem(b).ok_or("mod by zero")),
        OP_BOOLOR => {
            let b = pop_i64(stack)?;
            let a = pop_i64(stack)?;
            stack.push(encode_script_num(
                if a != 0 || b != 0 { 1 } else { 0 },
                None,
            )?);
            Ok(())
        }
        OP_NUMEQUAL => {
            let b = pop_i64(stack)?;
            let a = pop_i64(stack)?;
            stack.push(encode_script_num(if a == b { 1 } else { 0 }, None)?);
            Ok(())
        }
        OP_NUMEQUALVERIFY => {
            let b = pop_i64(stack)?;
            let a = pop_i64(stack)?;
            if a == b {
                Ok(())
            } else {
                Err(format!("numbers differ ({a} vs {b})"))
            }
        }
        OP_LESSTHAN => {
            let b = pop_i64(stack)?;
            let a = pop_i64(stack)?;
            stack.push(encode_script_num(if a < b { 1 } else { 0 }, None)?);
            Ok(())
        }
        OP_BLAKE2B => {
            let data = pop(stack)?;
            stack.push(blake2b256(&data).to_vec());
            Ok(())
        }
        OP_CHECKLOCKTIMEVERIFY => {
            let mut bytes = pop(stack)?;
            if bytes.len() > 8 {
                return Err("lock score is wider than 8 bytes".into());
            }
            bytes.resize(8, 0);
            let stack_lock = u64::from_le_bytes(bytes.try_into().unwrap());
            let tx_lock = tx.lock_time;
            let same_kind = (stack_lock < LOCK_TIME_THRESHOLD) == (tx_lock < LOCK_TIME_THRESHOLD);
            if !same_kind {
                return Err("lock score kind does not match the transaction".into());
            }
            if stack_lock > tx_lock {
                return Err(format!(
                    "lock score {stack_lock} is after the transaction {tx_lock}"
                ));
            }
            if tx.sequence == u64::MAX {
                return Err("the input sequence is final".into());
            }
            Ok(())
        }
        OP_TX_OUTPUT_COUNT => {
            stack.push(encode_script_num(tx.outputs.len() as i64, None)?);
            Ok(())
        }
        0xb8 => {
            let end = pop_i64(stack)?;
            let begin = pop_i64(stack)?;
            if begin < 0 || end < begin || end as usize > tx.payload.len() {
                return Err("payload slice is outside the transaction payload".into());
            }
            stack.push(tx.payload[begin as usize..end as usize].to_vec());
            Ok(())
        }
        0xc4 => {
            stack.push(encode_script_num(tx.payload.len() as i64, None)?);
            Ok(())
        }
        0xb3 => {
            stack.push(encode_script_num(tx.input_count, None)?);
            Ok(())
        }
        OP_TX_INPUT_INDEX => {
            stack.push(encode_script_num(tx.input_index, None)?);
            Ok(())
        }
        OP_TX_INPUT_AMOUNT => {
            let idx = pop_i64(stack)?;
            if idx != tx.input_index {
                return Err("amount lookup is not the covenant input".into());
            }
            stack.push(encode_script_num(tx.input_amount as i64, None)?);
            Ok(())
        }
        OP_TX_OUTPUT_AMOUNT => {
            let idx = pop_i64(stack)?;
            let output = output_at(tx, idx)?;
            stack.push(encode_script_num(output.0 as i64, None)?);
            Ok(())
        }
        OP_TX_OUTPUT_SPK => {
            let idx = pop_i64(stack)?;
            let output = output_at(tx, idx)?;
            stack.push(output.1.clone());
            Ok(())
        }
        OP_NUM2BIN => {
            let size = pop_i64(stack)?;
            if !(0..=8).contains(&size) {
                return Err("num2bin size is out of range".into());
            }
            let num = pop_i64(stack)?;
            stack.push(encode_script_num(num, Some(size as usize))?);
            Ok(())
        }
        OP_BIN2NUM => {
            let num = decode_script_num(&pop(stack)?)?;
            stack.push(encode_script_num(num, None)?);
            Ok(())
        }
        other => Err(format!("opcode {other:#04x} is not used by this spend")),
    }
}

fn output_at(tx: &SpendView, idx: i64) -> Result<&(u64, Vec<u8>), String> {
    if idx < 0 {
        return Err("output index is negative".into());
    }
    tx.outputs
        .get(idx as usize)
        .ok_or_else(|| format!("output {idx} is missing"))
}

fn bin_num(
    stack: &mut Vec<Vec<u8>>,
    op: impl Fn(i64, i64) -> Result<i64, &'static str>,
) -> Result<(), String> {
    let b = pop_i64(stack)?;
    let a = pop_i64(stack)?;
    let n = op(a, b)?;
    stack.push(encode_script_num(n, None)?);
    Ok(())
}

fn pop(stack: &mut Vec<Vec<u8>>) -> Result<Vec<u8>, String> {
    stack.pop().ok_or_else(|| "empty stack".into())
}

fn pop_i64(stack: &mut Vec<Vec<u8>>) -> Result<i64, String> {
    decode_script_num(&pop(stack)?)
}

fn truthy(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return false;
    }
    let last = bytes.len() - 1;
    (bytes[last] & 0x7f) != 0 || bytes[..last].iter().any(|b| *b != 0)
}

fn decode_script_num(v: &[u8]) -> Result<i64, String> {
    if v.len() > 8 {
        return Err("script number is wider than 8 bytes".into());
    }
    if v.is_empty() {
        return Ok(0);
    }
    let msb = v[v.len() - 1];
    let sign = 1 - 2 * ((msb >> 7) as i64);
    let first = (msb & 0x7f) as i64;
    let mag = v[..v.len() - 1]
        .iter()
        .rev()
        .fold(first, |acc, byte| (acc << 8) + (*byte as i64));
    Ok(mag * sign)
}

pub(crate) fn encode_script_num(from: i64, size: Option<usize>) -> Result<Vec<u8>, String> {
    let sign = from.signum();
    let mut positive = from.unsigned_abs();
    let mut last_saturated = false;
    let mut number = Vec::new();
    loop {
        if positive == 0 {
            if last_saturated {
                number.push(0);
            }
            break;
        }
        let value = (positive & 0xff) as u8;
        last_saturated = value & 0x80 != 0;
        positive >>= 8;
        number.push(value);
    }
    if let Some(size) = size {
        if number.len() > size {
            return Err(format!("number {from} does not fit in {size} bytes"));
        }
        number.resize(size, 0);
    }
    if sign == -1 {
        let last = number.last_mut().ok_or("negative zero has no byte")?;
        *last |= 0x80;
    }
    Ok(number)
}

fn at(pc: usize, op: u8, msg: &str) -> String {
    format!("{msg} at byte {pc} opcode {op:#04x}")
}

fn hex_prefix(bytes: &[u8]) -> String {
    bytes.iter().take(40).map(|b| format!("{b:02x}")).collect()
}

fn stack_brief(stack: &[Vec<u8>]) -> String {
    stack
        .iter()
        .rev()
        .take(6)
        .map(|item| format!("{}b", item.len()))
        .collect::<Vec<_>>()
        .join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(b: u8) -> [u8; 32] {
        [b; 32]
    }

    fn terms() -> RaffleTerms {
        RaffleTerms {
            creator: key(1),
            fee_key: key(2),
            commitment: creator_commitment(b"creator-secret"),
            refund_after: 600_000_000,
            seed_sompi: SEED_SOMPI,
        }
    }

    fn view(amount: u64, outputs: Vec<(u64, Vec<u8>)>, lock_time: u64) -> SpendView {
        SpendView {
            input_index: 0,
            input_amount: amount,
            outputs,
            lock_time,
            sequence: 0,
            input_count: 1,
            payload: Vec::new(),
        }
    }

    fn fill_board(prefix: &[u8]) -> (Board, Vec<Vec<u8>>) {
        let mut board = Board::empty();
        let mut secrets = Vec::new();
        for i in 0..TICKETS {
            let secret = format!("{}-{i}-ticket-secret", String::from_utf8_lossy(prefix));
            let hash = blake2b256(secret.as_bytes());
            board = board.buy(key(10 + i as u8), hash).unwrap();
            secrets.push(secret.into_bytes());
        }
        (board, secrets)
    }

    #[test]
    fn ten_tickets_fill_one_hundred_kas_and_pay_ninety_eight_percent() {
        let (win, fee) = ticket_shares();
        assert_eq!(TARGET_SOMPI, 10_000_000_000);
        assert_eq!(win, 9_800_000_000);
        assert_eq!(fee, 200_000_000);
        assert_eq!(win + fee, TARGET_SOMPI);
    }

    #[test]
    fn a_buyer_with_more_tickets_owns_more_of_the_draw() {
        let secret = b"creator-secret-32b____________";
        let mut board = Board::empty();
        let mut secrets: Vec<Vec<u8>> = Vec::new();
        for i in 0..TICKETS {
            let sec = vec![i as u8; 16];
            let hash = blake2b256(&sec);
            let owner = if i < 3 { key(1) } else { key(10 + i as u8) };
            board = board.buy(owner, hash).unwrap();
            secrets.push(sec);
        }
        let refs: Vec<&[u8]> = secrets.iter().map(|s| s.as_slice()).collect();
        let index = board.draw_index(secret, &refs).unwrap();
        assert!(index < TICKETS);
        let winner = board.slots[index].as_ref().unwrap();
        let held = board
            .slots
            .iter()
            .filter(|s| s.as_ref().map(|t| t.owner) == Some(winner.owner))
            .count();
        assert!(held >= 1);
        if (0..3).any(|i| i == index) {
            assert_eq!(winner.owner, key(1));
            assert_eq!(held, 3);
        }
    }

    #[test]
    fn a_bad_secret_or_a_short_payment_is_rejected() {
        let mut board = Board::empty();
        let hash = blake2b256(b"ticket-secret");
        board = board.buy(key(2), hash).unwrap();
        let next = board.buy(key(3), blake2b256(b"other")).unwrap();
        assert!(buy_is_valid(
            &board,
            &next,
            key(3),
            blake2b256(b"other"),
            SEED_SOMPI + TICKET_SOMPI,
            SEED_SOMPI + 2 * TICKET_SOMPI
        )
        .is_ok());
        assert!(buy_is_valid(
            &board,
            &next,
            key(9),
            blake2b256(b"other"),
            SEED_SOMPI,
            SEED_SOMPI + TICKET_SOMPI
        )
        .is_err());
        let secrets = vec![b"nope".as_slice()];
        assert!(board.draw_index(b"creator", &secrets).is_err());
        assert_eq!(decode_board(&encode_board(&board)).unwrap(), board);
    }

    #[test]
    fn the_draw_pays_the_opened_winner_and_returns_the_seed() {
        let creator_secret = b"open-me";
        let mut board = Board::empty();
        let mut owned = Vec::new();
        for i in 0..TICKETS {
            let sec = format!("ticket-{i}");
            board = board
                .buy(key(i as u8 + 1), blake2b256(sec.as_bytes()))
                .unwrap();
            owned.push(sec);
        }
        let refs: Vec<&[u8]> = owned.iter().map(|s| s.as_bytes()).collect();
        let (winner, win, fee, seed) = draw_payout(
            &board,
            creator_secret,
            &refs,
            SEED_SOMPI + TARGET_SOMPI,
            SEED_SOMPI,
        )
        .unwrap();
        let index = board.draw_index(creator_secret, &refs).unwrap();
        assert_eq!(winner, key(index as u8 + 1));
        assert_eq!(win + fee, TARGET_SOMPI);
        assert_eq!(seed, SEED_SOMPI);
        assert_eq!(win + fee + seed, SEED_SOMPI + TARGET_SOMPI);
    }

    #[test]
    fn the_redeem_script_carries_one_board_and_one_copy_of_the_rules() {
        let script = redeem_raffle(&Board::empty(), &terms()).unwrap();
        assert!(script.len() < 10_000, "redeem is {} bytes", script.len());
        assert_eq!(&script[..3], &STATE_HEADER);
        let code_len = (script.len() - (3 + STATE_LEN + 3)) / 2;
        assert!(code_len > 255);
        let push_at = 3 + STATE_LEN;
        assert_eq!(script[push_at], 0x4d);
        assert_eq!(
            u16::from_le_bytes([script[push_at + 1], script[push_at + 2]]) as usize,
            code_len
        );
        let code = &script[push_at + 3..push_at + 3 + code_len];
        assert_eq!(code, &script[script.len() - code_len..]);
        let len_bytes = (code_len as u16).to_le_bytes();
        let marker = [0x03, 0x4d, len_bytes[0], len_bytes[1]];
        assert_eq!(code.windows(4).filter(|w| *w == marker).count(), 1);
    }

    #[test]
    fn publish_the_empty_lock_for_the_site() {
        let raw = hex::decode("a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628")
            .unwrap();
        let mut key = [0u8; 32];
        key.copy_from_slice(&raw);
        let raw_c = hex::decode("498db33483a45f21ac4758363dedd336295274ca58827a6a61c0239360854be0")
            .unwrap();
        let mut commitment = [0u8; 32];
        commitment.copy_from_slice(&raw_c);
        let terms = RaffleTerms {
            creator: key,
            fee_key: key,
            commitment,
            refund_after: 580_000_000,
            seed_sompi: SEED_SOMPI,
        };
        let script = redeem_raffle(&Board::empty(), &terms).unwrap();
        let body = serde_json::json!({
            "address": p2sh_address(&script),
            "redeem_hex": hex::encode(&script),
            "refund_after": terms.refund_after,
            "creator": hex::encode(key),
            "commitment": hex::encode(commitment),
            "ticket_kas": 10,
            "winner_kas": 98,
            "fee_kas": 2,
            "seed_kas": 2,
            "tickets": 10,
        });
        std::fs::write(
            "/tmp/raffle-lock.json",
            serde_json::to_string(&body).unwrap(),
        )
        .unwrap();
        assert!(script.len() < 10_000);
    }

    #[test]
    fn num2bin_of_a_small_count_is_eight_little_endian_bytes() {
        let encoded = encode_script_num(1, Some(8)).unwrap();
        assert_eq!(encoded, vec![1, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(decode_script_num(&encoded).unwrap(), 1);
    }

    #[test]
    fn the_buy_script_accepts_one_appended_ticket_and_rejects_a_lie() {
        let t = terms();
        let current = Board::empty();
        let owner = key(7);
        let secret = b"buyer-secret";
        let hash = blake2b256(secret);
        let next = current.buy(owner, hash).unwrap();
        let current_script = redeem_raffle(&current, &t).unwrap();
        let next_script = redeem_raffle(&next, &t).unwrap();
        let input = covenant_value(0, t.seed_sompi);
        let output = covenant_value(1, t.seed_sompi);
        let ok = view(input, vec![(output, p2sh_spk(&next_script))], 0);
        execute(&current_script, &buy_witness(&owner, &hash), &ok).expect("honest buy");

        let short = view(input, vec![(output - 1, p2sh_spk(&next_script))], 0);
        assert!(execute(&current_script, &buy_witness(&owner, &hash), &short).is_err());

        let wrong_lock = view(input, vec![(output, p2pk_spk(&owner))], 0);
        assert!(execute(&current_script, &buy_witness(&owner, &hash), &wrong_lock).is_err());

        let other = current.buy(key(8), hash).unwrap();
        let other_script = redeem_raffle(&other, &t).unwrap();
        let swapped = view(input, vec![(output, p2sh_spk(&other_script))], 0);
        assert!(execute(&current_script, &buy_witness(&owner, &hash), &swapped).is_err());

        let full = fill_board(b"full").0;
        let full_script = redeem_raffle(&full, &t).unwrap();
        let full_input = covenant_value(TICKETS, t.seed_sompi);
        let over = view(
            full_input,
            vec![(full_input + TICKET_SOMPI, p2sh_spk(&next_script))],
            0,
        );
        assert!(execute(&full_script, &buy_witness(&owner, &hash), &over).is_err());

        let change = view(
            input,
            vec![
                (output, p2sh_spk(&next_script)),
                (50_000_000, p2pk_spk(&owner)),
            ],
            0,
        );
        execute(&current_script, &buy_witness(&owner, &hash), &change).expect("change output");
        let extra = view(
            input,
            vec![
                (output, p2sh_spk(&next_script)),
                (1, p2pk_spk(&owner)),
                (1, p2pk_spk(&owner)),
            ],
            0,
        );
        assert!(execute(&current_script, &buy_witness(&owner, &hash), &extra).is_err());
    }

    #[test]
    fn ten_buys_then_the_draw_pays_the_opened_ticket_once() {
        let t = terms();
        let creator_secret = b"creator-secret";
        let mut board = Board::empty();
        let mut secrets = Vec::new();
        for i in 0..TICKETS {
            let secret = format!("sale-{i}");
            let hash = blake2b256(secret.as_bytes());
            let owner = key(20 + i as u8);
            let next = board.buy(owner, hash).unwrap();
            let current_script = redeem_raffle(&board, &t).unwrap();
            let next_script = redeem_raffle(&next, &t).unwrap();
            let input = covenant_value(i, t.seed_sompi);
            let output = covenant_value(i + 1, t.seed_sompi);
            let tx = view(input, vec![(output, p2sh_spk(&next_script))], 0);
            execute(&current_script, &buy_witness(&owner, &hash), &tx).unwrap_or_else(|err| {
                panic!("buy {i} failed: {err}");
            });
            board = next;
            secrets.push(secret.into_bytes());
        }
        let refs: Vec<&[u8]> = secrets.iter().map(|s| s.as_slice()).collect();
        let (winner, win, fee, seed) = draw_payout(
            &board,
            creator_secret,
            &refs,
            SEED_SOMPI + TARGET_SOMPI,
            SEED_SOMPI,
        )
        .unwrap();
        let script = redeem_raffle(&board, &t).unwrap();
        let outputs = draw_outputs(&winner, &t);
        assert_eq!(outputs[0].0, win);
        assert_eq!(outputs[1].0, fee);
        assert_eq!(outputs[2].0, seed);
        assert_eq!(
            outputs[0].0 + outputs[1].0 + outputs[2].0,
            SEED_SOMPI + TARGET_SOMPI
        );
        let tx = view(SEED_SOMPI + TARGET_SOMPI, outputs.clone(), 0);
        execute(&script, &draw_witness(creator_secret, &refs), &tx).expect("honest draw");

        let mut wrong = outputs.clone();
        wrong[0].1 = p2pk_spk(&key(99));
        let bad_winner = view(SEED_SOMPI + TARGET_SOMPI, wrong, 0);
        assert!(execute(&script, &draw_witness(creator_secret, &refs), &bad_winner).is_err());

        let mut short = outputs.clone();
        short[1].0 -= 1;
        let bad_fee = view(SEED_SOMPI + TARGET_SOMPI, short, 0);
        assert!(execute(&script, &draw_witness(creator_secret, &refs), &bad_fee).is_err());

        let mut lied = secrets.clone();
        lied[3] = b"not-the-secret".to_vec();
        let lied_refs: Vec<&[u8]> = lied.iter().map(|s| s.as_slice()).collect();
        let bad_secret = view(SEED_SOMPI + TARGET_SOMPI, outputs.clone(), 0);
        assert!(execute(
            &script,
            &draw_witness(creator_secret, &lied_refs),
            &bad_secret
        )
        .is_err());

        let bad_creator = view(SEED_SOMPI + TARGET_SOMPI, outputs, 0);
        assert!(execute(
            &script,
            &draw_witness(b"other-creator", &refs),
            &bad_creator
        )
        .is_err());

        let early = Board::empty().buy(key(4), blake2b256(b"only-one")).unwrap();
        let early_script = redeem_raffle(&early, &t).unwrap();
        let early_tx = view(
            covenant_value(1, t.seed_sompi),
            draw_outputs(&key(4), &t),
            0,
        );
        assert!(execute(
            &early_script,
            &draw_witness(creator_secret, &[b"only-one"]),
            &early_tx
        )
        .is_err());
    }

    #[test]
    fn the_refund_pays_each_sold_ticket_and_returns_the_seed() {
        let t = terms();
        let mut board = Board::empty();
        for i in 0..3 {
            board = board.buy(key(30 + i), blake2b256(&[i])).unwrap();
        }
        let script = redeem_raffle(&board, &t).unwrap();
        let outputs = refund_outputs(&board, &t);
        assert_eq!(outputs.len(), 4);
        let amount = covenant_value(3, t.seed_sompi);
        assert_eq!(outputs.iter().map(|o| o.0).sum::<u64>(), amount);
        let tx = view(amount, outputs.clone(), t.refund_after);
        execute(&script, &refund_witness(), &tx).expect("honest refund");

        let early = view(amount, outputs.clone(), t.refund_after - 1);
        assert!(execute(&script, &refund_witness(), &early).is_err());

        let mut wrong = outputs.clone();
        wrong[1].1 = p2pk_spk(&key(99));
        let bad_owner = view(amount, wrong, t.refund_after);
        assert!(execute(&script, &refund_witness(), &bad_owner).is_err());

        let mut short = outputs.clone();
        short[0].0 -= 1;
        let bad_amount = view(amount, short, t.refund_after);
        assert!(execute(&script, &refund_witness(), &bad_amount).is_err());

        let mut kept = outputs;
        kept[2].0 = TICKET_SOMPI - 1;
        let short_pay = view(amount, kept, t.refund_after);
        assert!(execute(&script, &refund_witness(), &short_pay).is_err());

        let empty = redeem_raffle(&Board::empty(), &t).unwrap();
        let seed_only = refund_outputs(&Board::empty(), &t);
        let seed_tx = view(t.seed_sompi, seed_only, t.refund_after);
        execute(&empty, &refund_witness(), &seed_tx).expect("unused seed returns");
    }
}
