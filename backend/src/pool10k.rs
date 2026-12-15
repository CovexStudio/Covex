//! A 1,000-ticket draw. One ticket is 10 KAS. One payment can buy many.
//!
//! 100 KAS is 10 tickets, and those 10 tickets are ten shares of the draw.
//! 2% of every payment stays in the covenant. The creator can take that 2%
//! whenever it is there. At 1,000 tickets the opened secret pays 9,800 KAS
//! to the ticket it names. The rules are the same bytes in every state.

use crate::raffle::{self, SpendView};

pub const TICKETS: u64 = 1_000;
pub const TICKET_SOMPI: u64 = 1_000_000_000;
pub const PRIZE_PER_TICKET: u64 = 980_000_000;
pub const FEE_PER_TICKET: u64 = 20_000_000;
pub const SEED_SOMPI: u64 = 200_000_000;
const DEPTH: usize = 10;
const LEAVES: usize = 1 << DEPTH;
const STATE_LEN: usize = 144;
const LEAF_LEN: usize = 48;

const OP_IF: u8 = 0x63;
const OP_ELSE: u8 = 0x67;
const OP_ENDIF: u8 = 0x68;
const OP_VERIFY: u8 = 0x69;
const OP_TOALT: u8 = 0x6b;
const OP_FROMALT: u8 = 0x6c;
const OP_DROP: u8 = 0x75;
const OP_DUP: u8 = 0x76;
const OP_SWAP: u8 = 0x7c;
const OP_CAT: u8 = 0x7e;
const OP_SUBSTR: u8 = 0x7f;
const OP_SIZE: u8 = 0x82;
const OP_EQUAL: u8 = 0x87;
const OP_EQUALVERIFY: u8 = 0x88;
const OP_AND: u8 = 0x84;
const OP_NOT: u8 = 0x91;
const OP_ADD: u8 = 0x93;
const OP_SUB: u8 = 0x94;
const OP_MUL: u8 = 0x95;
const OP_MOD: u8 = 0x97;
const OP_BOOLOR: u8 = 0x9b;
const OP_NUMEQUAL: u8 = 0x9c;
const OP_NUMEQUALVERIFY: u8 = 0x9d;
const OP_LESSTHAN: u8 = 0x9f;
const OP_BLAKE2B: u8 = 0xaa;
const OP_CHECKLOCKTIMEVERIFY: u8 = 0xb0;
const OP_TX_INPUT_COUNT: u8 = 0xb3;
const OP_TX_OUTPUT_COUNT: u8 = 0xb4;
const OP_TX_PAYLOAD_SUBSTR: u8 = 0xb8;
const OP_TX_PAYLOAD_LEN: u8 = 0xc4;
const OP_TX_INPUT_INDEX: u8 = 0xb9;
/// A purchase spends the covenant coin and exactly one payment coin.
const PURCHASE_INPUTS: i64 = 2;
const OP_TX_INPUT_AMOUNT: u8 = 0xbe;
const OP_TX_OUTPUT_AMOUNT: u8 = 0xc2;
const OP_TX_OUTPUT_SPK: u8 = 0xc3;
const OP_NUM2BIN: u8 = 0xcd;
const OP_BIN2NUM: u8 = 0xce;
const OP_NOP: u8 = 0x61;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Purchase {
    pub owner: [u8; 32],
    pub start: u64,
    pub count: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pool {
    pub tickets: u64,
    pub prize: u64,
    pub fee: u64,
    pub entries: Vec<Purchase>,
    pub creator: [u8; 32],
    pub commitment: [u8; 32],
    pub refund_after: u64,
    pub seed: u64,
}

impl Pool {
    pub fn open(creator: [u8; 32], commitment: [u8; 32], refund_after: u64) -> Self {
        Self {
            tickets: 0,
            prize: 0,
            fee: 0,
            entries: Vec::new(),
            creator,
            commitment,
            refund_after,
            seed: SEED_SOMPI,
        }
    }

    pub fn value(&self) -> u64 {
        self.seed + self.prize + self.fee
    }

    pub fn buy(&mut self, owner: [u8; 32], kas: u64) -> Result<(), String> {
        if kas == 0 || !kas.is_multiple_of(10) {
            return Err("a payment has to be a whole number of 10 KAS tickets".into());
        }
        let count = kas / 10;
        if self.tickets + count > TICKETS {
            return Err("that many tickets would pass 1000".into());
        }
        if owner == [0u8; 32] {
            return Err("the ticket key is empty".into());
        }
        self.entries.push(Purchase {
            owner,
            start: self.tickets,
            count,
        });
        self.tickets += count;
        self.prize += count * PRIZE_PER_TICKET;
        self.fee += count * FEE_PER_TICKET;
        Ok(())
    }

    pub fn claim_fee(&mut self) -> Result<u64, String> {
        if self.fee == 0 {
            return Err("there is no fee to claim".into());
        }
        let fee = self.fee;
        self.fee = 0;
        Ok(fee)
    }

    pub fn unwind_last(&mut self) -> Result<Purchase, String> {
        let last = self.entries.pop().ok_or("there is no purchase to return")?;
        self.tickets -= last.count;
        self.prize -= last.count * PRIZE_PER_TICKET;
        Ok(last)
    }

    pub fn winner(&self, secret: &[u8]) -> Result<&Purchase, String> {
        if self.tickets != TICKETS {
            return Err("the draw waits for 1000 tickets".into());
        }
        if raffle::blake2b256(secret) != self.commitment {
            return Err("the secret does not match the commitment".into());
        }
        let index = draw_index(secret);
        self.entries
            .iter()
            .find(|entry| index >= entry.start && index < entry.start + entry.count)
            .ok_or_else(|| format!("no ticket holds index {index}"))
    }
}

pub fn draw_index(secret: &[u8]) -> u64 {
    let digest = raffle::blake2b256(secret);
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&digest[..8]);
    bytes[7] &= 0x7f;
    u64::from_le_bytes(bytes) % TICKETS
}

fn empty_leaf() -> [u8; 32] {
    raffle::blake2b256(&[0u8; LEAF_LEN])
}

fn parent(left: &[u8; 32], right: &[u8; 32]) -> [u8; 32] {
    let mut both = [0u8; 64];
    both[..32].copy_from_slice(left);
    both[32..].copy_from_slice(right);
    raffle::blake2b256(&both)
}

fn leaf_bytes(entry: &Purchase) -> [u8; LEAF_LEN] {
    let mut out = [0u8; LEAF_LEN];
    out[..32].copy_from_slice(&entry.owner);
    out[32..40].copy_from_slice(&entry.start.to_le_bytes());
    out[40..].copy_from_slice(&entry.count.to_le_bytes());
    out
}

fn leaf_hash(entry: &Purchase) -> [u8; 32] {
    raffle::blake2b256(&leaf_bytes(entry))
}

fn leaf_at(pool: &Pool, index: usize) -> [u8; 32] {
    pool.entries
        .get(index)
        .map(leaf_hash)
        .unwrap_or_else(empty_leaf)
}

fn merkle_root(pool: &Pool) -> [u8; 32] {
    let mut level: Vec<[u8; 32]> = (0..LEAVES).map(|i| leaf_at(pool, i)).collect();
    while level.len() > 1 {
        level = level
            .chunks(2)
            .map(|pair| parent(&pair[0], &pair[1]))
            .collect();
    }
    level[0]
}

fn siblings(pool: &Pool, index: usize) -> [[u8; 32]; DEPTH] {
    let mut level: Vec<[u8; 32]> = (0..LEAVES).map(|i| leaf_at(pool, i)).collect();
    let mut out = [[0u8; 32]; DEPTH];
    let mut cursor = index;
    for slot in &mut out {
        let sibling = cursor ^ 1;
        *slot = level[sibling];
        cursor /= 2;
        if level.len() == 1 {
            break;
        }
        level = level
            .chunks(2)
            .map(|pair| parent(&pair[0], &pair[1]))
            .collect();
    }
    out
}

fn bits(index: usize) -> [u8; DEPTH] {
    let mut out = [0u8; DEPTH];
    for (depth, slot) in out.iter_mut().enumerate() {
        *slot = ((index >> depth) & 1) as u8;
    }
    out
}

fn encode_state(pool: &Pool) -> [u8; STATE_LEN] {
    let mut out = [0u8; STATE_LEN];
    out[0..8].copy_from_slice(&pool.tickets.to_le_bytes());
    out[8..16].copy_from_slice(&pool.prize.to_le_bytes());
    out[16..24].copy_from_slice(&pool.fee.to_le_bytes());
    out[24..32].copy_from_slice(&(pool.entries.len() as u64).to_le_bytes());
    out[32..64].copy_from_slice(&merkle_root(pool));
    out[64..96].copy_from_slice(&pool.creator);
    out[96..128].copy_from_slice(&pool.commitment);
    out[128..136].copy_from_slice(&pool.refund_after.to_le_bytes());
    out[136..144].copy_from_slice(&pool.seed.to_le_bytes());
    out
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
    let encoded = raffle::encode_script_num(n, None).expect("script number");
    push_data(out, &encoded);
}

fn push_script_num(witness: &mut Vec<Vec<u8>>, n: i64) {
    if n == 0 {
        witness.push(Vec::new());
        return;
    }
    witness.push(raffle::encode_script_num(n, None).expect("script number"));
}

fn roll(out: &mut Vec<u8>, n: i64) {
    push_num(out, n);
    out.push(0x7a);
}

fn pick(out: &mut Vec<u8>, n: i64) {
    push_num(out, n);
    out.push(0x79);
}

/// Top of stack is bit, sibling, node. Replaces them with the parent.
fn emit_fold_level(s: &mut Vec<u8>) {
    s.push(OP_IF);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    s.push(OP_BLAKE2B);
    s.push(OP_ELSE);
    s.push(OP_CAT);
    s.push(OP_BLAKE2B);
    s.push(OP_ENDIF);
}

fn emit_rotate_under_pair(s: &mut Vec<u8>) {
    roll(s, 2);
    roll(s, 2);
}

/// Top is the node, then bit0, sibling0, bit1, sibling1, ...
fn emit_fold_ready(s: &mut Vec<u8>) {
    emit_rotate_under_pair(s);
    for level in 0..DEPTH {
        emit_fold_level(s);
        if level + 1 != DEPTH {
            emit_rotate_under_pair(s);
        }
    }
}

fn emit_sum_bits(s: &mut Vec<u8>) {
    push_num(s, 0);
    s.push(OP_TOALT);
    for depth in 0..DEPTH {
        s.push(OP_FROMALT);
        s.push(OP_SWAP);
        s.push(OP_DUP);
        push_num(s, 1 << depth);
        s.push(OP_MUL);
        roll(s, 2);
        s.push(OP_ADD);
        s.push(OP_TOALT);
        s.push(OP_DROP);
    }
}

fn emit_u64_field(s: &mut Vec<u8>, start: i64) {
    push_num(s, start);
    push_num(s, start + 8);
    s.push(OP_SUBSTR);
    s.push(OP_BIN2NUM);
}

/// Top is the state this spend names. The payload must be that state and nothing after it.
/// The merkle root inside the state is the purchase list. This script does not read each leaf.
fn emit_payload_commitment(s: &mut Vec<u8>) {
    s.push(OP_DUP);
    push_num(s, STATE_LEN as i64);
    s.push(OP_TX_PAYLOAD_LEN);
    s.push(OP_NUMEQUALVERIFY);
    push_num(s, 0);
    push_num(s, STATE_LEN as i64);
    s.push(OP_TX_PAYLOAD_SUBSTR);
    s.push(OP_EQUALVERIFY);
}

fn carried_payload(pool: &Pool) -> Vec<u8> {
    encode_state(pool).to_vec()
}

fn emit_next_lock(s: &mut Vec<u8>, inner_success: bool, bind_payload: bool) -> usize {
    // Top is the new state. Under it is the code, parked on the alt stack.
    if bind_payload {
        emit_payload_commitment(s);
    }
    push_data(s, &[0x4c, STATE_LEN as u8]);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    s.push(OP_FROMALT);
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
    // The funded draw pushes a success here and another after the branches.
    // The unfunded sibling keeps only the later push.
    if inner_success {
        push_num(s, 1);
    }
    patch_at
}

/// Top is one copy of the state. Consumes it and requires the input value to
/// equal the prize, the fee, and the seed recorded in that state.
fn emit_accounted_input(s: &mut Vec<u8>) {
    s.push(OP_DUP);
    emit_u64_field(s, 8);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    emit_u64_field(s, 16);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    emit_u64_field(s, 136);
    s.push(OP_SWAP);
    s.push(OP_DROP);
    s.push(OP_ADD);
    s.push(OP_ADD);
    s.push(OP_TX_INPUT_INDEX);
    s.push(OP_TX_INPUT_AMOUNT);
    s.push(OP_NUMEQUALVERIFY);
}

/// Top is a 32-byte x-only key. Replaces it with the versioned p2pk script.
fn emit_p2pk(s: &mut Vec<u8>) {
    push_data(s, &[0x00, 0x00, 0x20]);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    push_data(s, &[0xac]);
    s.push(OP_CAT);
}

fn emit_amount_is(s: &mut Vec<u8>, index: i64) {
    push_num(s, index);
    s.push(OP_TX_OUTPUT_AMOUNT);
    s.push(OP_NUMEQUALVERIFY);
}

fn emit_spk_is(s: &mut Vec<u8>, index: i64) {
    push_num(s, index);
    s.push(OP_TX_OUTPUT_SPK);
    s.push(OP_EQUALVERIFY);
}

fn emit_purchase_input_count(s: &mut Vec<u8>) {
    s.push(OP_TX_INPUT_COUNT);
    push_num(s, PURCHASE_INPUTS);
    s.push(OP_NUMEQUALVERIFY);
}

/// The output count must be `low` or `high`. The stack is unchanged.
fn emit_output_count_one_of(s: &mut Vec<u8>, low: i64, high: i64) {
    s.push(OP_TX_OUTPUT_COUNT);
    s.push(OP_DUP);
    push_num(s, low);
    s.push(OP_NUMEQUAL);
    s.push(OP_SWAP);
    push_num(s, high);
    s.push(OP_NUMEQUAL);
    s.push(OP_BOOLOR);
    s.push(OP_VERIFY);
}

/// Top is the 32-byte ticket owner. A second output must pay that owner.
/// One output drops the check. The owner stays on top.
fn emit_buy_change_pays_owner(s: &mut Vec<u8>) {
    s.push(OP_DUP);
    emit_p2pk(s);
    s.push(OP_TX_OUTPUT_COUNT);
    push_num(s, 2);
    s.push(OP_NUMEQUAL);
    s.push(OP_IF);
    push_num(s, 1);
    s.push(OP_TX_OUTPUT_SPK);
    s.push(OP_EQUALVERIFY);
    s.push(OP_ELSE);
    s.push(OP_DROP);
    s.push(OP_ENDIF);
}

fn emit_buy(
    s: &mut Vec<u8>,
    inner_success: bool,
    count_inputs: bool,
    bind_payload: bool,
    bind_shape: bool,
) {
    // A purchase that does not count inputs still reaches the amount check.
    // The published script fails that count before the rest of the branch.
    if bind_shape {
        emit_output_count_one_of(s, 1, 2);
    }
    if count_inputs {
        emit_purchase_input_count(s);
    }
    // Top is check bit 0. Under the ten bits: count, owner, old pairs, new pairs.
    emit_sum_bits(s);
    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    emit_u64_field(s, 24);
    s.push(OP_NUMEQUALVERIFY);

    // Count, with the owner under it.
    s.push(OP_DUP);
    push_num(s, 1);
    s.push(OP_LESSTHAN);
    s.push(OP_NOT);
    s.push(OP_VERIFY);
    s.push(OP_DUP);
    push_num(s, TICKET_SOMPI as i64);
    s.push(OP_MUL);
    s.push(OP_TX_INPUT_INDEX);
    s.push(OP_TX_INPUT_AMOUNT);
    s.push(OP_ADD);
    push_num(s, 0);
    s.push(OP_TX_OUTPUT_AMOUNT);
    s.push(OP_NUMEQUALVERIFY);
    s.push(OP_FROMALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    emit_u64_field(s, 0);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    s.push(OP_ADD);
    push_num(s, (TICKETS + 1) as i64);
    s.push(OP_LESSTHAN);
    s.push(OP_VERIFY);

    // Owner || start || count, then its hash. Alt top is the start, then the count.
    s.push(OP_DUP);
    s.push(OP_SIZE);
    push_num(s, 32);
    s.push(OP_NUMEQUALVERIFY);
    if bind_shape {
        emit_buy_change_pays_owner(s);
    }
    push_data(s, &[0u8; 32]);
    s.push(OP_EQUAL);
    s.push(OP_NOT);
    s.push(OP_VERIFY);
    s.push(OP_FROMALT);
    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_CAT);
    s.push(OP_FROMALT);
    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_CAT);
    s.push(OP_BLAKE2B);
    s.push(OP_TOALT);

    push_data(s, &empty_leaf());
    emit_fold_ready(s);
    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    push_num(s, 32);
    push_num(s, 64);
    s.push(OP_SUBSTR);
    s.push(OP_SWAP);
    s.push(OP_TOALT);
    s.push(OP_EQUALVERIFY);

    s.push(OP_FROMALT);
    emit_fold_ready(s);
    emit_finish_buy(s, inner_success, bind_payload);
}

/// Main stack is the new root, then the ticket count, then the previous state.
/// Leaves the rebuilt state on top. The code stays alone on the alt stack.
fn emit_new_state(s: &mut Vec<u8>) {
    // Park two count copies under one state copy. Later reads pull the state first.
    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_TOALT);

    emit_u64_field(s, 0);
    s.push(OP_SWAP);
    s.push(OP_ADD);
    push_num(s, 8);
    s.push(OP_NUM2BIN);

    // Prize grows by count * 980_000_000. The state copy goes back on top of the spare count.
    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    emit_u64_field(s, 8);
    s.push(OP_SWAP);
    push_num(s, PRIZE_PER_TICKET as i64);
    s.push(OP_MUL);
    s.push(OP_ADD);
    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_CAT);

    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    emit_u64_field(s, 16);
    s.push(OP_SWAP);
    push_num(s, FEE_PER_TICKET as i64);
    s.push(OP_MUL);
    s.push(OP_ADD);
    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_CAT);

    s.push(OP_FROMALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    emit_u64_field(s, 24);
    push_num(s, 1);
    s.push(OP_ADD);
    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_CAT);

    s.push(OP_SWAP);
    s.push(OP_CAT);
    s.push(OP_FROMALT);
    push_num(s, 64);
    push_num(s, STATE_LEN as i64);
    s.push(OP_SUBSTR);
    s.push(OP_CAT);
}

fn emit_finish_buy(s: &mut Vec<u8>, inner_success: bool, bind_payload: bool) {
    // Top is the new root and the kept count is under it. Park both, then
    // bring back state, count, root in the order emit_new_state reads.
    s.push(OP_SWAP);
    s.push(OP_TOALT);
    s.push(OP_TOALT);
    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    emit_new_state(s);
    emit_next_lock(s, inner_success, bind_payload);
}

fn emit_code(creator: &[u8; 32], refund_after: u64) -> Result<Vec<u8>, String> {
    emit_code_ending(creator, refund_after, true, false, false, false)
}

/// One success value on every branch. A purchase counts its inputs and has one
/// output, or two when the change pays the ticket owner. The creator fee, the
/// prize, and the newest return have two outputs, or three when the fee payer
/// receives change. A purchase, the creator fee, and the newest return bind the
/// next state. The prize binds the state being spent.
fn emit_published_code(creator: &[u8; 32], refund_after: u64) -> Result<Vec<u8>, String> {
    emit_code_ending(creator, refund_after, false, true, true, true)
}

fn emit_code_ending(
    creator: &[u8; 32],
    refund_after: u64,
    inner_success: bool,
    count_inputs: bool,
    bind_payload: bool,
    bind_shape: bool,
) -> Result<Vec<u8>, String> {
    let mut s = Vec::new();
    s.push(OP_TOALT);
    s.push(OP_TOALT);
    // Path byte. 1 buy, 2 claim, 3 draw, 4 unwind.
    s.push(OP_DUP);
    push_num(&mut s, 1);
    s.push(0x9c); // OP_NUMEQUAL
    s.push(OP_IF);
    s.push(OP_DROP);
    emit_buy(&mut s, inner_success, count_inputs, bind_payload, bind_shape);
    s.push(OP_ELSE);
    s.push(OP_DUP);
    push_num(&mut s, 2);
    s.push(0x9c);
    s.push(OP_IF);
    s.push(OP_DROP);
    emit_claim(&mut s, creator, inner_success, bind_payload, bind_shape);
    s.push(OP_ELSE);
    s.push(OP_DUP);
    push_num(&mut s, 3);
    s.push(0x9c);
    s.push(OP_IF);
    s.push(OP_DROP);
    emit_draw(&mut s, creator, inner_success, bind_payload, bind_shape);
    s.push(OP_ELSE);
    emit_unwind(&mut s, refund_after, inner_success, bind_payload, bind_shape);
    s.push(OP_ENDIF);
    s.push(OP_ENDIF);
    s.push(OP_ENDIF);
    push_num(&mut s, 1);
    while s.len() <= 255 {
        s.push(OP_NOP);
    }
    // The buy path's next-lock patch sits at a recorded offset. Filled below
    // once the length is known. emit_buy records it by writing zeros.
    let n = s.len() as u16;
    let mut search = 0usize;
    while let Some(rel) = s[search..]
        .windows(4)
        .position(|w| w == [0x03, 0x4d, 0x00, 0x00])
    {
        let at = search + rel;
        s[at + 2] = n as u8;
        s[at + 3] = (n >> 8) as u8;
        search = at + 4;
    }
    Ok(s)
}

fn emit_claim(
    s: &mut Vec<u8>,
    creator: &[u8; 32],
    inner_success: bool,
    bind_payload: bool,
    bind_shape: bool,
) {
    let _ = creator;
    // Two outputs, or three when the fee payer receives change.
    if bind_shape {
        emit_output_count_one_of(s, 2, 3);
    }
    // Alt holds the code, then the state. Main is empty: the path byte was dropped.
    s.push(OP_FROMALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    s.push(OP_DUP);
    emit_u64_field(s, 16);
    s.push(OP_DUP);
    push_num(s, 0);
    s.push(0x9c);
    s.push(OP_NOT);
    s.push(OP_VERIFY);

    s.push(OP_SWAP);
    emit_accounted_input(s);
    s.push(OP_DUP);
    emit_amount_is(s, 1);

    s.push(OP_FROMALT);
    s.push(OP_DUP);
    push_num(s, 64);
    push_num(s, 96);
    s.push(OP_SUBSTR);
    emit_p2pk(s);
    emit_spk_is(s, 1);

    s.push(OP_SWAP);
    s.push(OP_TX_INPUT_INDEX);
    s.push(OP_TX_INPUT_AMOUNT);
    s.push(OP_SWAP);
    s.push(OP_SUB);
    emit_amount_is(s, 0);

    s.push(OP_DUP);
    push_num(s, 0);
    push_num(s, 16);
    s.push(OP_SUBSTR);
    s.push(OP_SWAP);
    push_num(s, 24);
    push_num(s, STATE_LEN as i64);
    s.push(OP_SUBSTR);
    push_data(s, &[0u8; 8]);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    s.push(OP_CAT);
    emit_next_lock(s, inner_success, bind_payload);
}

fn emit_draw(
    s: &mut Vec<u8>,
    creator: &[u8; 32],
    inner_success: bool,
    bind_payload: bool,
    bind_shape: bool,
) {
    let _ = creator;
    // Two outputs, or three when the fee payer receives change.
    if bind_shape {
        emit_output_count_one_of(s, 2, 3);
    }
    // The state is on top of the alt stack. The prize spends it, so the payload
    // is that state and nothing after it, then the state goes back.
    if bind_payload {
        s.push(OP_FROMALT);
        emit_payload_commitment(s);
        s.push(OP_TOALT);
    }
    // Main, bottom to top: secret, merkle pairs, owner, start, count.
    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_TOALT);

    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_SWAP);
    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    s.push(OP_CAT);
    s.push(OP_DUP);
    push_num(s, 0);
    push_num(s, 32);
    s.push(OP_SUBSTR);
    s.push(OP_TOALT);
    s.push(OP_BLAKE2B);
    emit_fold_ready(s);

    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    s.push(OP_DUP);
    push_num(s, 32);
    push_num(s, 64);
    s.push(OP_SUBSTR);
    roll(s, 5);
    s.push(OP_SWAP);
    s.push(OP_EQUALVERIFY);

    s.push(OP_DUP);
    emit_u64_field(s, 0);
    push_num(s, TICKETS as i64);
    s.push(OP_NUMEQUALVERIFY);
    s.push(OP_DUP);
    emit_accounted_input(s);

    pick(s, 4);
    s.push(OP_DUP);
    s.push(OP_BLAKE2B);
    pick(s, 2);
    push_num(s, 96);
    push_num(s, 128);
    s.push(OP_SUBSTR);
    s.push(OP_EQUALVERIFY);
    s.push(OP_BLAKE2B);
    push_num(s, 0);
    push_num(s, 8);
    s.push(OP_SUBSTR);
    push_data(s, &[0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f]);
    s.push(OP_AND);
    s.push(OP_BIN2NUM);
    push_num(s, TICKETS as i64);
    s.push(OP_MOD);

    s.push(OP_DUP);
    pick(s, 3);
    s.push(OP_LESSTHAN);
    s.push(OP_NOT);
    s.push(OP_VERIFY);
    s.push(OP_DUP);
    pick(s, 4);
    pick(s, 4);
    s.push(OP_ADD);
    s.push(OP_LESSTHAN);
    s.push(OP_VERIFY);
    s.push(OP_DROP);

    s.push(OP_TOALT);
    s.push(OP_DROP);
    s.push(OP_DROP);
    s.push(OP_SWAP);
    s.push(OP_DROP);
    s.push(OP_FROMALT);
    s.push(OP_SWAP);
    s.push(OP_TOALT);

    s.push(OP_DUP);
    emit_u64_field(s, 8);
    emit_amount_is(s, 0);
    s.push(OP_DUP);
    s.push(OP_DUP);
    emit_u64_field(s, 16);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    emit_u64_field(s, 136);
    s.push(OP_SWAP);
    s.push(OP_DROP);
    s.push(OP_ADD);
    emit_amount_is(s, 1);
    s.push(OP_DUP);
    push_num(s, 64);
    push_num(s, 96);
    s.push(OP_SUBSTR);
    emit_p2pk(s);
    emit_spk_is(s, 1);
    s.push(OP_DROP);
    s.push(OP_FROMALT);
    emit_p2pk(s);
    emit_spk_is(s, 0);
    if inner_success {
        push_num(s, 1);
    }
}

/// Main is the new root, then the returned ticket count, then the previous state.
/// The fee and the tail stay. Tickets, prize, and the entry count step backward.
fn emit_unwind_state(s: &mut Vec<u8>) {
    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    emit_u64_field(s, 0);
    s.push(OP_SWAP);
    s.push(OP_SUB);
    push_num(s, 8);
    s.push(OP_NUM2BIN);

    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_SWAP);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    emit_u64_field(s, 8);
    s.push(OP_SWAP);
    push_num(s, PRIZE_PER_TICKET as i64);
    s.push(OP_MUL);
    s.push(OP_SUB);
    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_CAT);

    s.push(OP_FROMALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    emit_u64_field(s, 16);
    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_CAT);

    s.push(OP_FROMALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    emit_u64_field(s, 24);
    push_num(s, 1);
    s.push(OP_SUB);
    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_CAT);

    s.push(OP_SWAP);
    s.push(OP_CAT);
    s.push(OP_FROMALT);
    push_num(s, 64);
    push_num(s, STATE_LEN as i64);
    s.push(OP_SUBSTR);
    s.push(OP_CAT);
}

fn emit_unwind(
    s: &mut Vec<u8>,
    refund_after: u64,
    inner_success: bool,
    bind_payload: bool,
    bind_shape: bool,
) {
    // Two outputs, or three when the fee payer receives change.
    // The path byte stays on top.
    if bind_shape {
        emit_output_count_one_of(s, 2, 3);
    }
    // The path byte is still on top in the final else. Only 4 may pass it.
    s.push(OP_DUP);
    push_num(s, 4);
    s.push(0x9c);
    s.push(OP_VERIFY);
    s.push(OP_DROP);

    push_num(s, refund_after as i64);
    s.push(OP_CHECKLOCKTIMEVERIFY);

    emit_sum_bits(s);
    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    emit_u64_field(s, 24);
    push_num(s, 1);
    s.push(OP_SUB);
    s.push(OP_NUMEQUALVERIFY);

    s.push(OP_DUP);
    push_num(s, 1);
    s.push(OP_LESSTHAN);
    s.push(OP_NOT);
    s.push(OP_VERIFY);

    s.push(OP_FROMALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);
    emit_u64_field(s, 0);
    pick(s, 2);
    pick(s, 2);
    s.push(OP_ADD);
    s.push(OP_NUMEQUALVERIFY);

    // The 98% return sits under the state. A second count is parked for the
    // reverse state update. The count still on main becomes the leaf.
    s.push(OP_DUP);
    push_num(s, PRIZE_PER_TICKET as i64);
    s.push(OP_MUL);
    s.push(OP_FROMALT);
    s.push(OP_SWAP);
    s.push(OP_TOALT);
    s.push(OP_TOALT);
    s.push(OP_DUP);
    s.push(OP_TOALT);

    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_SWAP);
    push_num(s, 8);
    s.push(OP_NUM2BIN);
    s.push(OP_SWAP);
    s.push(OP_CAT);
    s.push(OP_CAT);
    s.push(OP_DUP);
    push_num(s, 0);
    push_num(s, 32);
    s.push(OP_SUBSTR);
    s.push(OP_TOALT);
    s.push(OP_BLAKE2B);
    emit_fold_ready(s);

    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    s.push(OP_DUP);
    push_num(s, 32);
    push_num(s, 64);
    s.push(OP_SUBSTR);
    roll(s, 4);
    s.push(OP_SWAP);
    s.push(OP_EQUALVERIFY);

    s.push(OP_TOALT);
    s.push(OP_TOALT);
    s.push(OP_TOALT);
    push_data(s, &empty_leaf());
    emit_fold_ready(s);

    s.push(OP_FROMALT);
    s.push(OP_SWAP);
    s.push(OP_FROMALT);
    s.push(OP_FROMALT);
    emit_unwind_state(s);

    s.push(OP_FROMALT);
    s.push(OP_DUP);
    emit_amount_is(s, 1);
    s.push(OP_TX_INPUT_INDEX);
    s.push(OP_TX_INPUT_AMOUNT);
    s.push(OP_SWAP);
    s.push(OP_SUB);
    emit_amount_is(s, 0);
    s.push(OP_SWAP);
    emit_p2pk(s);
    emit_spk_is(s, 1);
    emit_next_lock(s, inner_success, bind_payload);
}

pub fn redeem(pool: &Pool) -> Result<Vec<u8>, String> {
    if pool.refund_after == 0 || pool.refund_after >= 500_000_000_000 {
        return Err("refund score must be a DAA score".into());
    }
    let code = emit_code(&pool.creator, pool.refund_after)?;
    let mut script = Vec::new();
    push_data(&mut script, &encode_state(pool));
    push_data(&mut script, &code);
    script.extend_from_slice(&code);
    Ok(script)
}

/// Same state machine as `redeem`, with one success value at the end of each
/// branch. Test-only. It does not count purchase inputs, and it must not be paid.
#[cfg(test)]
fn unfunded_one_stack_redeem(pool: &Pool) -> Result<Vec<u8>, String> {
    if pool.refund_after == 0 || pool.refund_after >= 500_000_000_000 {
        return Err("refund score must be a DAA score".into());
    }
    let code = emit_code_ending(&pool.creator, pool.refund_after, false, false, false, false)?;
    let mut script = Vec::new();
    push_data(&mut script, &encode_state(pool));
    push_data(&mut script, &code);
    script.extend_from_slice(&code);
    Ok(script)
}

/// The script the draw address commits to. One stack value on the ticket
/// purchase, the creator fee, the prize, and the newest return. A purchase
/// requires the covenant input and one payment input. It has one output, or
/// two when the change pays the ticket owner. The creator fee, the prize, and
/// the newest return have two outputs, or three when the fee payer receives change.
pub fn published_redeem(pool: &Pool) -> Result<Vec<u8>, String> {
    if pool.refund_after == 0 || pool.refund_after >= 500_000_000_000 {
        return Err("refund score must be a DAA score".into());
    }
    let code = emit_published_code(&pool.creator, pool.refund_after)?;
    let mut script = Vec::new();
    push_data(&mut script, &encode_state(pool));
    push_data(&mut script, &code);
    script.extend_from_slice(&code);
    Ok(script)
}

pub fn published_code(pool: &Pool) -> Result<Vec<u8>, String> {
    if pool.refund_after == 0 || pool.refund_after >= 500_000_000_000 {
        return Err("refund score must be a DAA score".into());
    }
    emit_published_code(&pool.creator, pool.refund_after)
}

fn push_pairs(witness: &mut Vec<Vec<u8>>, index: usize, sibs: &[[u8; 32]; DEPTH]) {
    let flags = bits(index);
    for depth in (0..DEPTH).rev() {
        witness.push(sibs[depth].to_vec());
        push_script_num(witness, flags[depth] as i64);
    }
}

fn buy_witness(before: &Pool, owner: [u8; 32], count: u64) -> Vec<Vec<u8>> {
    let mut witness = Vec::new();
    push_script_num(&mut witness, count as i64);
    let new_index = before.entries.len();
    let mut after = before.clone();
    after.entries.push(Purchase {
        owner,
        start: before.tickets,
        count,
    });
    // Bottom to top: new pairs, old pairs, owner, count, check bits, path.
    push_pairs(&mut witness, new_index, &siblings(&after, new_index));
    push_pairs(&mut witness, new_index, &siblings(before, new_index));
    witness.push(owner.to_vec());
    push_script_num(&mut witness, count as i64);
    for depth in (0..DEPTH).rev() {
        push_script_num(&mut witness, bits(new_index)[depth] as i64);
    }
    push_script_num(&mut witness, 1);
    witness
}

fn view(input: u64, outputs: Vec<(u64, Vec<u8>)>) -> SpendView {
    view_inputs(input, outputs, PURCHASE_INPUTS)
}

fn view_inputs(input: u64, outputs: Vec<(u64, Vec<u8>)>, input_count: i64) -> SpendView {
    SpendView {
        input_index: 0,
        input_amount: input,
        outputs,
        lock_time: 0,
        sequence: 0,
        input_count,
        payload: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(byte: u8) -> [u8; 32] {
        let mut out = [0u8; 32];
        out[31] = byte;
        out
    }

    fn sample() -> Pool {
        Pool::open(key(1), raffle::blake2b256(b"creator-secret"), 580_000_000)
    }

    #[test]
    fn one_hundred_kas_is_ten_tickets_and_the_fee_is_two_percent() {
        let mut pool = sample();
        pool.buy(key(4), 100).unwrap();
        assert_eq!(pool.tickets, 10);
        assert_eq!(pool.entries[0].start, 0);
        assert_eq!(pool.entries[0].count, 10);
        assert_eq!(pool.prize, 10 * PRIZE_PER_TICKET);
        assert_eq!(pool.fee, 10 * FEE_PER_TICKET);
        assert_eq!(pool.prize + pool.fee, 100 * 100_000_000);
        let fee = pool.claim_fee().unwrap();
        assert_eq!(fee, 10 * FEE_PER_TICKET);
        assert_eq!(pool.prize, 10 * PRIZE_PER_TICKET);
        assert!(pool.claim_fee().is_err());
    }

    #[test]
    fn a_full_draw_pays_the_ticket_the_secret_names() {
        let mut pool = sample();
        pool.buy(key(4), 100).unwrap();
        pool.buy(key(5), 9_900).unwrap();
        assert_eq!(pool.tickets, TICKETS);
        assert_eq!(pool.prize, TICKETS * PRIZE_PER_TICKET);
        let winner = pool.winner(b"creator-secret").unwrap();
        let index = draw_index(b"creator-secret");
        assert!(index >= winner.start && index < winner.start + winner.count);
        assert_eq!(pool.prize, 9_800 * 100_000_000);
    }

    #[test]
    fn the_rebuilt_state_matches_the_next_pool() {
        let pool = sample();
        let mut next = pool.clone();
        next.buy(key(4), 100).unwrap();
        let mut witness = Vec::new();
        push_script_num(&mut witness, 10);
        let mut script = Vec::new();
        push_data(&mut script, &encode_state(&pool));
        push_data(&mut script, &merkle_root(&next));
        script.push(OP_SWAP);
        roll(&mut script, 2);
        script.push(OP_SWAP);
        emit_new_state(&mut script);
        push_data(&mut script, &encode_state(&next));
        script.push(OP_EQUALVERIFY);
        push_num(&mut script, 1);
        raffle::execute(&script, &witness, &view(pool.value(), vec![])).expect("state");
    }

    #[test]
    fn the_fold_script_matches_the_empty_root() {
        let pool = sample();
        let mut witness = Vec::new();
        push_pairs(&mut witness, 0, &siblings(&pool, 0));
        let mut script = Vec::new();
        push_data(&mut script, &empty_leaf());
        emit_fold_ready(&mut script);
        push_data(&mut script, &merkle_root(&pool));
        script.push(OP_EQUALVERIFY);
        push_num(&mut script, 1);
        raffle::execute(&script, &witness, &view(SEED_SOMPI, vec![])).expect("fold");
    }

    #[test]
    fn the_empty_root_is_stable() {
        let pool = sample();
        assert_eq!(merkle_root(&pool), merkle_root(&pool));
        assert_ne!(merkle_root(&pool), empty_leaf());
    }

    #[test]
    fn the_buy_script_accepts_ten_tickets_and_rejects_a_lie() {
        let pool = sample();
        let script = redeem(&pool).unwrap();
        assert!(script.len() < 40_000, "redeem is {} bytes", script.len());
        let owner = key(4);
        let witness = buy_witness(&pool, owner, 10);
        let mut next = pool.clone();
        next.buy(owner, 100).unwrap();
        let next_script = redeem(&next).unwrap();
        let input = pool.value();
        let output = next.value();
        let ok = view(input, vec![(output, raffle::p2sh_spk(&next_script))]);
        raffle::execute(&script, &witness, &ok).expect("ten tickets");

        let short = view(input, vec![(output - 1, raffle::p2sh_spk(&next_script))]);
        assert!(raffle::execute(&script, &witness, &short).is_err());
        let stolen = view(input, vec![(output, raffle::p2pk_spk(&owner))]);
        assert!(raffle::execute(&script, &witness, &stolen).is_err());
    }

    /// The v2 oracle binary. This test sets `COVEX_TOCCATA_EXEC` for its own
    /// process and never sets `COVEX_TOCCATA_PREFLIGHT`.
    const TOCCATA_EXEC: &str = "/home/kasparov/work/covex-target-toccata/debug/toccata-exec";

    /// blake2b-256 of `redeem(sample())` before the one-stack sibling existed.
    const FUNDED_SAMPLE_REDEEM_BLAKE2B: &str =
        "401aad078f1397c72a31e2ccdd77d6852f1ac07057fea710e2a26591396a4cd5";

    struct ToccataExecGuard {
        saved: Option<String>,
    }

    impl ToccataExecGuard {
        fn arm() -> Self {
            let saved = std::env::var("COVEX_TOCCATA_EXEC").ok();
            std::env::set_var("COVEX_TOCCATA_EXEC", TOCCATA_EXEC);
            Self { saved }
        }
    }

    impl Drop for ToccataExecGuard {
        fn drop(&mut self) {
            match &self.saved {
                Some(value) => std::env::set_var("COVEX_TOCCATA_EXEC", value),
                None => std::env::remove_var("COVEX_TOCCATA_EXEC"),
            }
        }
    }

    fn consensus_p2sh(redeem: &[u8]) -> kaspa_consensus_core::tx::ScriptPublicKey {
        let lock = crate::covenant_builder::p2sh_script_pubkey(redeem);
        let versioned = raffle::p2sh_spk(redeem);
        assert_eq!(lock.version(), 0);
        assert!(
            versioned.len() > 2 && versioned[..2] == [0, 0],
            "the local p2sh vector keeps a zero version prefix"
        );
        assert_eq!(lock.script(), &versioned[2..]);
        lock
    }

    fn consensus_p2pk(owner: &[u8; 32]) -> kaspa_consensus_core::tx::ScriptPublicKey {
        let versioned = raffle::p2pk_spk(owner);
        assert!(versioned.len() > 2 && versioned[..2] == [0, 0]);
        kaspa_consensus_core::tx::ScriptPublicKey::from_vec(0, versioned[2..].to_vec())
    }

    /// Witness pushes use the 0.15 builder so small integers stay canonical.
    /// The redeem itself is pushed with `push_data` because that builder
    /// refuses an element above 520 bytes, and this redeem is larger.
    fn continuation_signature_script(witness: &[Vec<u8>], redeem: &[u8]) -> Vec<u8> {
        use kaspa_txscript::script_builder::ScriptBuilder;
        let mut builder = ScriptBuilder::new();
        for item in witness {
            builder.add_data(item).expect("witness push");
        }
        let mut script = builder.drain();
        push_data(&mut script, redeem);
        script
    }

    /// One covenant input, optional buyer input, and the outputs the branch pays.
    /// Outpoints are fake. Nothing here is broadcast.
    fn continuation_spend(
        lock: kaspa_consensus_core::tx::ScriptPublicKey,
        covenant_in: u64,
        outputs: Vec<(u64, kaspa_consensus_core::tx::ScriptPublicKey)>,
        witness: &[Vec<u8>],
        redeem: &[u8],
        sigop: u8,
        lock_time: u64,
        extra_input: Option<(u64, kaspa_consensus_core::tx::ScriptPublicKey)>,
    ) -> kaspa_consensus_core::tx::SignableTransaction {
        use kaspa_consensus_core::subnets::SubnetworkId;
        use kaspa_consensus_core::tx::{
            SignableTransaction, Transaction, TransactionInput, TransactionOutpoint, TransactionOutput,
            UtxoEntry,
        };
        let txid = kaspa_hashes::Hash::from_bytes([16u8; 32]);
        let mut inputs = vec![TransactionInput {
            previous_outpoint: TransactionOutpoint { transaction_id: txid, index: 0 },
            signature_script: vec![],
            sequence: 0,
            sig_op_count: sigop,
        }];
        let mut entries = vec![UtxoEntry {
            amount: covenant_in,
            script_public_key: lock,
            block_daa_score: 1,
            is_coinbase: false,
        }];
        if let Some((amount, buyer_lock)) = extra_input {
            inputs.push(TransactionInput {
                previous_outpoint: TransactionOutpoint { transaction_id: txid, index: 1 },
                signature_script: vec![],
                sequence: 0,
                sig_op_count: 0,
            });
            entries.push(UtxoEntry {
                amount,
                script_public_key: buyer_lock,
                block_daa_score: 1,
                is_coinbase: false,
            });
        }
        let tx_outputs = outputs
            .into_iter()
            .map(|(value, script_public_key)| TransactionOutput { value, script_public_key })
            .collect();
        let tx = Transaction::new_non_finalized(
            0,
            inputs,
            tx_outputs,
            lock_time,
            SubnetworkId::from_bytes([0u8; 20]),
            0,
            vec![],
        );
        let mut signed = SignableTransaction::with_entries(tx, entries);
        signed.tx.inputs[0].signature_script = continuation_signature_script(witness, redeem);
        signed.tx.finalize();
        signed
    }

    fn continuation_buy(
        lock: kaspa_consensus_core::tx::ScriptPublicKey,
        output_lock: kaspa_consensus_core::tx::ScriptPublicKey,
        covenant_in: u64,
        output_value: u64,
        witness: &[Vec<u8>],
        redeem: &[u8],
        sigop: u8,
    ) -> kaspa_consensus_core::tx::SignableTransaction {
        use kaspa_consensus_core::subnets::SubnetworkId;
        use kaspa_consensus_core::tx::{
            SignableTransaction, Transaction, TransactionInput, TransactionOutpoint, TransactionOutput,
            UtxoEntry,
        };
        let payment = 10 * TICKET_SOMPI;
        let buyer_lock = consensus_p2pk(&key(9));
        let tx = Transaction::new_non_finalized(
            0,
            vec![
                TransactionInput {
                    previous_outpoint: TransactionOutpoint {
                        transaction_id: kaspa_hashes::Hash::from_bytes([15u8; 32]),
                        index: 0,
                    },
                    signature_script: vec![],
                    sequence: 0,
                    sig_op_count: sigop,
                },
                TransactionInput {
                    previous_outpoint: TransactionOutpoint {
                        transaction_id: kaspa_hashes::Hash::from_bytes([15u8; 32]),
                        index: 1,
                    },
                    signature_script: vec![],
                    sequence: 0,
                    sig_op_count: 0,
                },
            ],
            vec![TransactionOutput {
                value: output_value,
                script_public_key: output_lock,
            }],
            0,
            SubnetworkId::from_bytes([0u8; 20]),
            0,
            vec![],
        );
        let mut signed = SignableTransaction::with_entries(
            tx,
            vec![
                UtxoEntry {
                    amount: covenant_in,
                    script_public_key: lock,
                    block_daa_score: 1,
                    is_coinbase: false,
                },
                UtxoEntry {
                    amount: payment,
                    script_public_key: buyer_lock,
                    block_daa_score: 1,
                    is_coinbase: false,
                },
            ],
        );
        signed.tx.inputs[0].signature_script = continuation_signature_script(witness, redeem);
        signed.tx.finalize();
        signed
    }

    /// The two-input buy plus one extra coin. The purchase script must reject
    /// this before the final stack rule.
    fn continuation_buy_three(
        lock: kaspa_consensus_core::tx::ScriptPublicKey,
        output_lock: kaspa_consensus_core::tx::ScriptPublicKey,
        covenant_in: u64,
        output_value: u64,
        witness: &[Vec<u8>],
        redeem: &[u8],
    ) -> kaspa_consensus_core::tx::SignableTransaction {
        use kaspa_consensus_core::subnets::SubnetworkId;
        use kaspa_consensus_core::tx::{
            SignableTransaction, Transaction, TransactionInput, TransactionOutpoint, TransactionOutput,
            UtxoEntry,
        };
        let payment = 10 * TICKET_SOMPI;
        let buyer_lock = consensus_p2pk(&key(9));
        let extra_lock = consensus_p2pk(&key(8));
        let txid = kaspa_hashes::Hash::from_bytes([15u8; 32]);
        let input = |index: u32, sigop: u8| TransactionInput {
            previous_outpoint: TransactionOutpoint { transaction_id: txid, index },
            signature_script: vec![],
            sequence: 0,
            sig_op_count: sigop,
        };
        let tx = Transaction::new_non_finalized(
            0,
            vec![input(0, 1), input(1, 0), input(2, 0)],
            vec![TransactionOutput { value: output_value, script_public_key: output_lock }],
            0,
            SubnetworkId::from_bytes([0u8; 20]),
            0,
            vec![],
        );
        let entry = |amount, script_public_key| UtxoEntry {
            amount,
            script_public_key,
            block_daa_score: 1,
            is_coinbase: false,
        };
        let mut signed = SignableTransaction::with_entries(
            tx,
            vec![
                entry(covenant_in, lock),
                entry(payment, buyer_lock),
                entry(1, extra_lock),
            ],
        );
        signed.tx.inputs[0].signature_script = continuation_signature_script(witness, redeem);
        signed.tx.finalize();
        signed
    }

    fn replay(signable: &kaspa_consensus_core::tx::SignableTransaction) -> Result<(), String> {
        replay_at(signable, 0)
    }

    fn replay_at(
        signable: &kaspa_consensus_core::tx::SignableTransaction,
        index: usize,
    ) -> Result<(), String> {
        let blob = crate::toccata_oracle::replay_blob(signable, index)?;
        let encoded = hex::encode(blob);
        match crate::toccata_oracle::run_toccata_exec("replay", &[&encoded]) {
            crate::toccata_oracle::ToccataExecOutcome::Finished(out) if out.status.success() => Ok(()),
            crate::toccata_oracle::ToccataExecOutcome::Finished(out) => {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                Err(err)
            }
            crate::toccata_oracle::ToccataExecOutcome::FailedToStart(err) => Err(format!("oracle {err}")),
            crate::toccata_oracle::ToccataExecOutcome::TimedOut => Err("oracle timed out".into()),
        }
    }

    fn is_script_budget(err: &str) -> bool {
        err.contains("ExceededCommittedScriptUnits")
    }

    fn is_blob_error(err: &str) -> bool {
        let err = err.trim();
        err.starts_with("replay ") || err.starts_with("hex length") || err.starts_with("oracle ")
    }

    /// Lowest version-0 sigop count that gets past the script-unit budget.
    /// The result is the engine's rejection. An accept is a harness failure.
    fn lowest_budget_rejection(
        lock: &kaspa_consensus_core::tx::ScriptPublicKey,
        next_lock: &kaspa_consensus_core::tx::ScriptPublicKey,
        covenant_in: u64,
        output_value: u64,
        witness: &[Vec<u8>],
        redeem: &[u8],
    ) -> Result<(u8, String), String> {
        let mut lo = 0u16;
        let mut hi = 255u16;
        let mut found = None;
        let mut last_budget = String::new();
        while lo <= hi {
            let mid = (lo + hi) / 2;
            let tx = continuation_buy(
                lock.clone(),
                next_lock.clone(),
                covenant_in,
                output_value,
                witness,
                redeem,
                mid as u8,
            );
            match replay(&tx) {
                Ok(()) => return Err("the continuation was accepted".into()),
                Err(err) if err.starts_with("oracle ") || is_blob_error(&err) => return Err(err),
                Err(err) if is_script_budget(&err) => {
                    last_budget = err;
                    lo = mid + 1;
                }
                Err(err) => {
                    found = Some((mid as u8, err));
                    if mid == 0 {
                        break;
                    }
                    hi = mid - 1;
                }
            }
        }
        found.ok_or(last_budget)
    }

    /// Lowest version-0 sigop count past the script-unit budget.
    /// `Ok` is an engine accept. A script error is returned with that sigop.
    fn lowest_settled_sigop(
        lock: &kaspa_consensus_core::tx::ScriptPublicKey,
        next_lock: &kaspa_consensus_core::tx::ScriptPublicKey,
        covenant_in: u64,
        output_value: u64,
        witness: &[Vec<u8>],
        redeem: &[u8],
    ) -> Result<(u8, Result<(), String>), String> {
        let mut lo = 0u16;
        let mut hi = 255u16;
        let mut found = None;
        let mut last_budget = String::new();
        while lo <= hi {
            let mid = (lo + hi) / 2;
            let tx = continuation_buy(
                lock.clone(),
                next_lock.clone(),
                covenant_in,
                output_value,
                witness,
                redeem,
                mid as u8,
            );
            match replay(&tx) {
                Ok(()) => {
                    found = Some((mid as u8, Ok(())));
                    if mid == 0 {
                        break;
                    }
                    hi = mid - 1;
                }
                Err(err) if err.starts_with("oracle ") || is_blob_error(&err) => return Err(err),
                Err(err) if is_script_budget(&err) => {
                    last_budget = err;
                    lo = mid + 1;
                }
                Err(err) => {
                    found = Some((mid as u8, Err(err)));
                    if mid == 0 {
                        break;
                    }
                    hi = mid - 1;
                }
            }
        }
        found.ok_or(last_budget)
    }

    #[test]
    fn the_consensus_engine_rejects_a_simulated_ten_ticket_buy_for_a_dirty_stack() {
        let _exec = ToccataExecGuard::arm();
        assert!(
            !crate::toccata_oracle::preflight_enabled(),
            "COVEX_TOCCATA_PREFLIGHT stays off"
        );
        let pool = sample();
        let script = redeem(&pool).expect("redeem");
        assert_eq!(
            hex::encode(raffle::blake2b256(&script)),
            FUNDED_SAMPLE_REDEEM_BLAKE2B,
            "redeem() bytes moved"
        );
        assert_eq!(script.len(), 3507, "redeem() length moved");
        assert!(script.len() < 40_000, "redeem is {} bytes", script.len());
        let owner = key(4);
        let witness = buy_witness(&pool, owner, 10);
        let mut next = pool.clone();
        next.buy(owner, 100).expect("ten tickets");
        let next_script = redeem(&next).expect("next redeem");
        let input = pool.value();
        let output = next.value();
        assert_eq!(output - input, 10 * TICKET_SOMPI);
        raffle::execute(
            &script,
            &witness,
            &view(input, vec![(output, raffle::p2sh_spk(&next_script))]),
        )
        .expect("local ten tickets");

        let lock = consensus_p2sh(&script);
        let next_lock = consensus_p2sh(&next_script);
        let (sigop, honest) = lowest_budget_rejection(&lock, &next_lock, input, output, &witness, &script)
            .expect("oracle verdict");
        assert_eq!(sigop, 1, "sigop 0 is over budget and sigop 1 reaches the stack rule");
        assert!(
            honest.contains("CleanStack(1)"),
            "the honest buy must fail only the final stack rule at sigop {sigop}, got {honest}"
        );
        if sigop > 0 {
            let below = continuation_buy(lock.clone(), next_lock.clone(), input, output, &witness, &script, sigop - 1);
            let err = replay(&below).expect_err("one less sigop must miss the budget");
            assert!(is_script_budget(&err), "lower sigop failed for another reason: {err}");
        }

        let short = continuation_buy(lock.clone(), next_lock, input, output - 1, &witness, &script, sigop);
        let short_err = replay(&short).expect_err("a short output must be rejected");
        assert!(!is_blob_error(&short_err), "short output was a blob error: {short_err}");
        assert!(!is_script_budget(&short_err), "short output must fail the script, not the budget: {short_err}");
        assert!(
            !short_err.contains("CleanStack"),
            "a short output must fail before the final stack rule: {short_err}"
        );

        let stolen = continuation_buy(lock, consensus_p2pk(&owner), input, output, &witness, &script, sigop);
        let stolen_err = replay(&stolen).expect_err("a stolen key must be rejected");
        assert!(!is_blob_error(&stolen_err), "stolen output was a blob error: {stolen_err}");
        assert!(!is_script_budget(&stolen_err), "stolen output must fail the script, not the budget: {stolen_err}");
        assert!(
            !stolen_err.contains("CleanStack"),
            "a stolen key must fail before the final stack rule: {stolen_err}"
        );
        assert!(!crate::toccata_oracle::preflight_enabled());
    }

    #[test]
    fn the_consensus_engine_accepts_an_unfunded_one_stack_ten_ticket_buy() {
        let _exec = ToccataExecGuard::arm();
        assert!(
            !crate::toccata_oracle::preflight_enabled(),
            "COVEX_TOCCATA_PREFLIGHT stays off"
        );
        let pool = sample();
        let funded = redeem(&pool).expect("funded redeem");
        assert_eq!(
            hex::encode(raffle::blake2b256(&funded)),
            FUNDED_SAMPLE_REDEEM_BLAKE2B,
            "redeem() bytes moved"
        );
        let script = unfunded_one_stack_redeem(&pool).expect("unfunded redeem");
        assert_ne!(script, funded, "the unfunded script must differ from the funded redeem");
        assert_eq!(
            funded.len(),
            script.len() + 8,
            "four inner success bytes are in the pushed code and in the executable copy"
        );
        assert!(script.len() < 40_000, "unfunded redeem is {} bytes", script.len());
        let owner = key(4);
        let witness = buy_witness(&pool, owner, 10);
        let mut next = pool.clone();
        next.buy(owner, 100).expect("ten tickets");
        let next_funded = redeem(&next).expect("funded next");
        let next_script = unfunded_one_stack_redeem(&next).expect("unfunded next");
        assert_ne!(next_script, next_funded);
        let input = pool.value();
        let output = next.value();
        assert_eq!(output - input, 10 * TICKET_SOMPI);
        raffle::execute(
            &script,
            &witness,
            &view(input, vec![(output, raffle::p2sh_spk(&next_script))]),
        )
        .expect("local unfunded ten tickets");
        let short_view = view(input, vec![(output - 1, raffle::p2sh_spk(&next_script))]);
        assert!(raffle::execute(&script, &witness, &short_view).is_err());
        let stolen_view = view(input, vec![(output, raffle::p2pk_spk(&owner))]);
        assert!(raffle::execute(&script, &witness, &stolen_view).is_err());

        let lock = consensus_p2sh(&script);
        let next_lock = consensus_p2sh(&next_script);
        let (sigop, honest) = lowest_settled_sigop(&lock, &next_lock, input, output, &witness, &script)
            .expect("oracle verdict");
        assert_eq!(sigop, 1, "sigop 0 is over budget and sigop 1 accepts the unfunded buy");
        honest.expect("the unfunded buy must pass the consensus engine");
        if sigop > 0 {
            let below = continuation_buy(lock.clone(), next_lock.clone(), input, output, &witness, &script, sigop - 1);
            let err = replay(&below).expect_err("one less sigop must miss the budget");
            assert!(is_script_budget(&err), "lower sigop failed for another reason: {err}");
        }

        let short = continuation_buy(lock.clone(), next_lock, input, output - 1, &witness, &script, sigop);
        let short_err = replay(&short).expect_err("a short output must be rejected");
        assert!(!is_blob_error(&short_err), "short output was a blob error: {short_err}");
        assert!(!is_script_budget(&short_err), "short output must fail the script, not the budget: {short_err}");
        assert!(
            !short_err.contains("CleanStack"),
            "a short output must fail before the final stack rule: {short_err}"
        );

        let stolen = continuation_buy(lock, consensus_p2pk(&owner), input, output, &witness, &script, sigop);
        let stolen_err = replay(&stolen).expect_err("a stolen key must be rejected");
        assert!(!is_blob_error(&stolen_err), "stolen output was a blob error: {stolen_err}");
        assert!(!is_script_budget(&stolen_err), "stolen output must fail the script, not the budget: {stolen_err}");
        assert!(
            !stolen_err.contains("CleanStack"),
            "a stolen key must fail before the final stack rule: {stolen_err}"
        );
        assert!(!crate::toccata_oracle::preflight_enabled());
    }

    #[test]
    fn the_consensus_engine_accepts_unfunded_one_stack_fee_draw_return_and_change() {
        let _exec = ToccataExecGuard::arm();
        assert!(
            !crate::toccata_oracle::preflight_enabled(),
            "COVEX_TOCCATA_PREFLIGHT stays off"
        );
        let funded = redeem(&sample()).expect("funded redeem");
        assert_eq!(
            hex::encode(raffle::blake2b256(&funded)),
            FUNDED_SAMPLE_REDEEM_BLAKE2B,
            "redeem() bytes moved"
        );

        let mut fee_pool = sample();
        fee_pool.buy(key(4), 100).unwrap();
        let fee_script = unfunded_one_stack_redeem(&fee_pool).expect("fee redeem");
        let mut after_fee = fee_pool.clone();
        let fee = after_fee.claim_fee().unwrap();
        let after_fee_script = unfunded_one_stack_redeem(&after_fee).expect("fee next");
        let fee_input = fee_pool.value();
        raffle::execute(
            &fee_script,
            &claim_witness(),
            &view(
                fee_input,
                vec![
                    (fee_input - fee, raffle::p2sh_spk(&after_fee_script)),
                    (fee, raffle::p2pk_spk(&fee_pool.creator)),
                ],
            ),
        )
        .expect("local fee");
        let fee_lock = consensus_p2sh(&fee_script);
        let fee_tx = continuation_spend(
            fee_lock.clone(),
            fee_input,
            vec![
                (fee_input - fee, consensus_p2sh(&after_fee_script)),
                (fee, consensus_p2pk(&fee_pool.creator)),
            ],
            &claim_witness(),
            &fee_script,
            1,
            0,
            None,
        );
        replay(&fee_tx).expect("the creator fee must pass the consensus engine");
        let stolen_fee = continuation_spend(
            fee_lock,
            fee_input,
            vec![
                (fee_input - fee, consensus_p2sh(&after_fee_script)),
                (fee, consensus_p2pk(&key(4))),
            ],
            &claim_witness(),
            &fee_script,
            1,
            0,
            None,
        );
        let stolen_fee_err = replay(&stolen_fee).expect_err("a stolen fee must be rejected");
        assert!(!is_blob_error(&stolen_fee_err), "{stolen_fee_err}");
        assert!(!is_script_budget(&stolen_fee_err), "{stolen_fee_err}");
        assert!(!stolen_fee_err.contains("CleanStack"), "{stolen_fee_err}");

        let mut draw_pool = sample();
        draw_pool.buy(key(4), 100).unwrap();
        draw_pool.buy(key(5), 9_900).unwrap();
        let draw_script = unfunded_one_stack_redeem(&draw_pool).expect("draw redeem");
        let winner = draw_pool.winner(b"creator-secret").unwrap().clone();
        let draw_wit = draw_witness(&draw_pool, b"creator-secret");
        let prize = draw_pool.prize;
        let creator_pay = draw_pool.seed + draw_pool.fee;
        raffle::execute(
            &draw_script,
            &draw_wit,
            &view(
                draw_pool.value(),
                vec![
                    (prize, raffle::p2pk_spk(&winner.owner)),
                    (creator_pay, raffle::p2pk_spk(&draw_pool.creator)),
                ],
            ),
        )
        .expect("local draw");
        let draw_tx = continuation_spend(
            consensus_p2sh(&draw_script),
            draw_pool.value(),
            vec![
                (prize, consensus_p2pk(&winner.owner)),
                (creator_pay, consensus_p2pk(&draw_pool.creator)),
            ],
            &draw_wit,
            &draw_script,
            1,
            0,
            None,
        );
        replay(&draw_tx).expect("the full draw payment must pass the consensus engine");
        let mut lie = draw_wit.clone();
        lie[0] = b"other-secret".to_vec();
        let lie_tx = continuation_spend(
            consensus_p2sh(&draw_script),
            draw_pool.value(),
            vec![
                (prize, consensus_p2pk(&winner.owner)),
                (creator_pay, consensus_p2pk(&draw_pool.creator)),
            ],
            &lie,
            &draw_script,
            1,
            0,
            None,
        );
        let lie_err = replay(&lie_tx).expect_err("the wrong secret must be rejected");
        assert!(!is_blob_error(&lie_err), "{lie_err}");
        assert!(!is_script_budget(&lie_err), "{lie_err}");
        assert!(!lie_err.contains("CleanStack"), "{lie_err}");

        let mut unwind_pool = sample();
        unwind_pool.buy(key(4), 100).unwrap();
        unwind_pool.buy(key(5), 50).unwrap();
        let unwind_script = unfunded_one_stack_redeem(&unwind_pool).expect("unwind redeem");
        let last = unwind_pool.entries.last().unwrap().clone();
        let mut after_unwind = unwind_pool.clone();
        after_unwind.unwind_last().unwrap();
        let refund = last.count * PRIZE_PER_TICKET;
        let unwind_input = unwind_pool.value();
        let mut local_unwind = view(
            unwind_input,
            vec![
                (unwind_input - refund, raffle::p2sh_spk(&unfunded_one_stack_redeem(&after_unwind).unwrap())),
                (refund, raffle::p2pk_spk(&last.owner)),
            ],
        );
        local_unwind.lock_time = unwind_pool.refund_after;
        raffle::execute(&unwind_script, &unwind_witness(&unwind_pool), &local_unwind).expect("local return");
        let unwind_lock = consensus_p2sh(&unwind_script);
        let unwind_outputs = vec![
            (unwind_input - refund, consensus_p2sh(&unfunded_one_stack_redeem(&after_unwind).unwrap())),
            (refund, consensus_p2pk(&last.owner)),
        ];
        let unwind_tx = continuation_spend(
            unwind_lock.clone(),
            unwind_input,
            unwind_outputs.clone(),
            &unwind_witness(&unwind_pool),
            &unwind_script,
            1,
            unwind_pool.refund_after,
            None,
        );
        replay(&unwind_tx).expect("the return must pass the consensus engine");
        let early = continuation_spend(
            unwind_lock,
            unwind_input,
            unwind_outputs,
            &unwind_witness(&unwind_pool),
            &unwind_script,
            1,
            unwind_pool.refund_after - 1,
            None,
        );
        let early_err = replay(&early).expect_err("an early return must be rejected");
        assert!(!is_blob_error(&early_err), "{early_err}");
        assert!(!is_script_budget(&early_err), "{early_err}");
        assert!(!early_err.contains("CleanStack"), "{early_err}");

        let open = sample();
        let buy_script = unfunded_one_stack_redeem(&open).expect("buy redeem");
        let owner = key(4);
        let buy_wit = buy_witness(&open, owner, 10);
        let mut bought = open.clone();
        bought.buy(owner, 100).unwrap();
        let next_script = unfunded_one_stack_redeem(&bought).expect("buy next");
        let buy_in = open.value();
        let buy_out = bought.value();
        let change = 50_000_000u64;
        raffle::execute(
            &buy_script,
            &buy_wit,
            &view(
                buy_in,
                vec![
                    (buy_out, raffle::p2sh_spk(&next_script)),
                    (change, raffle::p2pk_spk(&owner)),
                ],
            ),
        )
        .expect("local buy with change");
        let change_tx = continuation_spend(
            consensus_p2sh(&buy_script),
            buy_in,
            vec![
                (buy_out, consensus_p2sh(&next_script)),
                (change, consensus_p2pk(&owner)),
            ],
            &buy_wit,
            &buy_script,
            1,
            0,
            Some((10 * TICKET_SOMPI + change, consensus_p2pk(&key(9)))),
        );
        replay(&change_tx).expect("a ten-ticket buy with change must pass the consensus engine");
        assert!(!crate::toccata_oracle::preflight_enabled());
    }

    /// kaspad 2.1.0 block limits and the default relay rate. Transient mass is 4 per
    /// estimated byte. The transient block limit is 1_000_000, so the relay formula
    /// normalizes it by one half before comparing it with compute mass. The fee is
    /// 100 sompi per gram of the larger of those two. The signature-script limit is
    /// 250_000 bytes. A plurality of 1 is the storage-mass case these standard
    /// scripts fall into: 63 fixed UTXO bytes plus a script of at most 37 bytes.
    const POST_TOCCATA_MAX_SIGNATURE_SCRIPT: u64 = 250_000;
    const POST_TOCCATA_COMPUTE_LIMIT: u64 = 500_000;
    const POST_TOCCATA_STORAGE_LIMIT: u64 = 500_000;
    const POST_TOCCATA_TRANSIENT_LIMIT: u64 = 1_000_000;
    const TRANSIENT_BYTES_TO_MASS: u64 = 4;
    const RELAY_SOMPI_PER_GRAM: u64 = 100;

    struct RelayShape {
        sigscript_len: u64,
        serialized_size: u64,
        compute_mass: u64,
        transient_mass: u64,
        normalized_transient: u64,
        storage_mass: u64,
        miner_fee: u64,
        required_fee: u64,
    }

    fn relay_shape(tx: &kaspa_consensus_core::tx::SignableTransaction) -> RelayShape {
        use kaspa_consensus_core::constants::STORAGE_MASS_PARAMETER;
        use kaspa_consensus_core::mass::{Kip9Version, MassCalculator, transaction_estimated_serialized_size};
        for entry in tx.entries.iter().flatten() {
            let len = entry.script_public_key.script().len();
            assert!(63 + len <= 100, "input script of {len} bytes is past plurality 1");
        }
        for output in &tx.tx.outputs {
            let len = output.script_public_key.script().len();
            assert!(63 + len <= 100, "output script of {len} bytes is past plurality 1");
            assert!(output.value > 0, "a zero output makes storage mass undefined");
        }
        let calc = MassCalculator::new(1, 10, 1_000, STORAGE_MASS_PARAMETER);
        let compute_mass = calc.calc_tx_compute_mass(&tx.tx);
        let storage_mass = calc
            .calc_tx_storage_mass(&tx.as_verifiable(), Kip9Version::Beta)
            .expect("storage mass");
        let serialized_size = transaction_estimated_serialized_size(&tx.tx);
        let transient_mass = serialized_size * TRANSIENT_BYTES_TO_MASS;
        let normalized_transient = transient_mass / 2;
        assert_eq!(transient_mass, normalized_transient * 2);
        let fee_mass = compute_mass.max(normalized_transient);
        let mut required_fee = fee_mass.saturating_mul(RELAY_SOMPI_PER_GRAM);
        if required_fee == 0 {
            required_fee = 100_000;
        }
        let input_sum: u64 = tx.entries.iter().map(|entry| entry.as_ref().unwrap().amount).sum();
        let output_sum: u64 = tx.tx.outputs.iter().map(|output| output.value).sum();
        assert!(input_sum >= output_sum, "outputs exceed inputs");
        RelayShape {
            sigscript_len: tx.tx.inputs[0].signature_script.len() as u64,
            serialized_size,
            compute_mass,
            transient_mass,
            normalized_transient,
            storage_mass,
            miner_fee: input_sum - output_sum,
            required_fee,
        }
    }

    fn assert_block_fit(shape: &RelayShape) {
        assert!(shape.sigscript_len > 3_000, "covenant signature script {}", shape.sigscript_len);
        assert!(
            shape.sigscript_len <= POST_TOCCATA_MAX_SIGNATURE_SCRIPT,
            "signature script {} exceeds {}",
            shape.sigscript_len,
            POST_TOCCATA_MAX_SIGNATURE_SCRIPT
        );
        assert!(shape.compute_mass <= POST_TOCCATA_COMPUTE_LIMIT, "compute {}", shape.compute_mass);
        assert!(shape.storage_mass <= POST_TOCCATA_STORAGE_LIMIT, "storage {}", shape.storage_mass);
        assert!(
            shape.transient_mass <= POST_TOCCATA_TRANSIENT_LIMIT,
            "transient {}",
            shape.transient_mass
        );
    }

    fn report_relay(name: &str, shape: &RelayShape) {
        println!(
            "RELAY {name} sig={} size={} compute={} transient={} norm={} storage={} fee={} required={}",
            shape.sigscript_len,
            shape.serialized_size,
            shape.compute_mass,
            shape.transient_mass,
            shape.normalized_transient,
            shape.storage_mass,
            shape.miner_fee,
            shape.required_fee
        );
    }

    /// 66-byte P2PK push. These bytes are not a signature. They exist so the
    /// mass matches a standard signed input. Nothing is broadcast.
    fn stamp_fee_input(tx: &mut kaspa_consensus_core::tx::SignableTransaction) {
        let mut sig = Vec::with_capacity(66);
        sig.push(0x41);
        sig.extend(std::iter::repeat(0x11u8).take(64));
        sig.push(0x01);
        assert_eq!(sig.len(), 66);
        tx.tx.inputs[1].signature_script = sig;
        tx.tx.inputs[1].sig_op_count = 1;
        tx.tx.finalize();
    }

    fn leave_fee_on_extra_input(
        name: &str,
        lock: kaspa_consensus_core::tx::ScriptPublicKey,
        covenant_in: u64,
        outputs: Vec<(u64, kaspa_consensus_core::tx::ScriptPublicKey)>,
        witness: &[Vec<u8>],
        redeem: &[u8],
        lock_time: u64,
    ) -> kaspa_consensus_core::tx::SignableTransaction {
        let sponsor = consensus_p2pk(&key(9));
        let mut probe = continuation_spend(
            lock.clone(),
            covenant_in,
            outputs.clone(),
            witness,
            redeem,
            1,
            lock_time,
            Some((1, sponsor.clone())),
        );
        stamp_fee_input(&mut probe);
        let required = relay_shape(&probe).required_fee;
        assert!(required > 1, "relay fee {required}");
        let mut tx = continuation_spend(
            lock,
            covenant_in,
            outputs,
            witness,
            redeem,
            1,
            lock_time,
            Some((required, sponsor)),
        );
        stamp_fee_input(&mut tx);
        let shape = relay_shape(&tx);
        assert_eq!(shape.miner_fee, required);
        assert!(shape.miner_fee >= shape.required_fee);
        assert_block_fit(&shape);
        report_relay(name, &shape);
        tx
    }

    #[test]
    fn the_one_stack_spends_fit_post_toccata_mass_when_the_relay_fee_is_left() {
        let _exec = ToccataExecGuard::arm();
        assert!(!crate::toccata_oracle::preflight_enabled(), "COVEX_TOCCATA_PREFLIGHT stays off");
        let funded = redeem(&sample()).expect("funded redeem");
        assert_eq!(
            hex::encode(raffle::blake2b256(&funded)),
            FUNDED_SAMPLE_REDEEM_BLAKE2B,
            "redeem() bytes moved"
        );

        let mut fee_pool = sample();
        fee_pool.buy(key(4), 100).unwrap();
        let fee_script = unfunded_one_stack_redeem(&fee_pool).expect("fee redeem");
        let mut after_fee = fee_pool.clone();
        let fee = after_fee.claim_fee().unwrap();
        let after_fee_script = unfunded_one_stack_redeem(&after_fee).expect("fee next");
        let fee_input = fee_pool.value();
        let fee_outputs = vec![
            (fee_input - fee, consensus_p2sh(&after_fee_script)),
            (fee, consensus_p2pk(&fee_pool.creator)),
        ];
        let zero_fee = continuation_spend(
            consensus_p2sh(&fee_script),
            fee_input,
            fee_outputs.clone(),
            &claim_witness(),
            &fee_script,
            1,
            0,
            None,
        );
        let zero_shape = relay_shape(&zero_fee);
        assert_eq!(zero_shape.miner_fee, 0);
        assert!(zero_shape.required_fee > 0);
        assert_block_fit(&zero_shape);
        report_relay("fee-zero", &zero_shape);
        raffle::execute(
            &fee_script,
            &claim_witness(),
            &view(
                fee_input,
                vec![
                    (fee_input - fee, raffle::p2sh_spk(&after_fee_script)),
                    (fee, raffle::p2pk_spk(&fee_pool.creator)),
                ],
            ),
        )
        .expect("local fee");
        let paid_fee = leave_fee_on_extra_input(
            "fee-paid",
            consensus_p2sh(&fee_script),
            fee_input,
            fee_outputs.clone(),
            &claim_witness(),
            &fee_script,
            0,
        );
        replay(&paid_fee).expect("the creator fee with a relay fee must pass the consensus engine");
        let stolen = leave_fee_on_extra_input(
            "fee-stolen",
            consensus_p2sh(&fee_script),
            fee_input,
            vec![
                (fee_input - fee, consensus_p2sh(&after_fee_script)),
                (fee, consensus_p2pk(&key(4))),
            ],
            &claim_witness(),
            &fee_script,
            0,
        );
        let stolen_err = replay(&stolen).expect_err("a stolen fee must still be rejected");
        assert!(!is_blob_error(&stolen_err), "{stolen_err}");
        assert!(!is_script_budget(&stolen_err), "{stolen_err}");
        assert!(!stolen_err.contains("CleanStack"), "{stolen_err}");

        let mut draw_pool = sample();
        draw_pool.buy(key(4), 100).unwrap();
        draw_pool.buy(key(5), 9_900).unwrap();
        let draw_script = unfunded_one_stack_redeem(&draw_pool).expect("draw redeem");
        let winner = draw_pool.winner(b"creator-secret").unwrap().clone();
        let draw_wit = draw_witness(&draw_pool, b"creator-secret");
        let prize = draw_pool.prize;
        let creator_pay = draw_pool.seed + draw_pool.fee;
        let draw_outputs = vec![
            (prize, consensus_p2pk(&winner.owner)),
            (creator_pay, consensus_p2pk(&draw_pool.creator)),
        ];
        let zero_draw = continuation_spend(
            consensus_p2sh(&draw_script),
            draw_pool.value(),
            draw_outputs.clone(),
            &draw_wit,
            &draw_script,
            1,
            0,
            None,
        );
        let zero_draw_shape = relay_shape(&zero_draw);
        assert_eq!(zero_draw_shape.miner_fee, 0);
        assert!(zero_draw_shape.required_fee > 0);
        assert_block_fit(&zero_draw_shape);
        report_relay("draw-zero", &zero_draw_shape);
        raffle::execute(
            &draw_script,
            &draw_wit,
            &view(
                draw_pool.value(),
                vec![
                    (prize, raffle::p2pk_spk(&winner.owner)),
                    (creator_pay, raffle::p2pk_spk(&draw_pool.creator)),
                ],
            ),
        )
        .expect("local draw");
        let paid_draw = leave_fee_on_extra_input(
            "draw-paid",
            consensus_p2sh(&draw_script),
            draw_pool.value(),
            draw_outputs,
            &draw_wit,
            &draw_script,
            0,
        );
        replay(&paid_draw).expect("the full draw payment with a relay fee must pass the consensus engine");

        let mut unwind_pool = sample();
        unwind_pool.buy(key(4), 100).unwrap();
        unwind_pool.buy(key(5), 50).unwrap();
        let unwind_script = unfunded_one_stack_redeem(&unwind_pool).expect("unwind redeem");
        let last = unwind_pool.entries.last().unwrap().clone();
        let mut after_unwind = unwind_pool.clone();
        after_unwind.unwind_last().unwrap();
        let refund = last.count * PRIZE_PER_TICKET;
        let unwind_input = unwind_pool.value();
        let next_unwind = unfunded_one_stack_redeem(&after_unwind).unwrap();
        let unwind_outputs = vec![
            (unwind_input - refund, consensus_p2sh(&next_unwind)),
            (refund, consensus_p2pk(&last.owner)),
        ];
        let zero_unwind = continuation_spend(
            consensus_p2sh(&unwind_script),
            unwind_input,
            unwind_outputs.clone(),
            &unwind_witness(&unwind_pool),
            &unwind_script,
            1,
            unwind_pool.refund_after,
            None,
        );
        let zero_unwind_shape = relay_shape(&zero_unwind);
        assert_eq!(zero_unwind_shape.miner_fee, 0);
        assert!(zero_unwind_shape.required_fee > 0);
        assert_block_fit(&zero_unwind_shape);
        report_relay("return-zero", &zero_unwind_shape);
        let mut local_unwind = view(
            unwind_input,
            vec![
                (unwind_input - refund, raffle::p2sh_spk(&next_unwind)),
                (refund, raffle::p2pk_spk(&last.owner)),
            ],
        );
        local_unwind.lock_time = unwind_pool.refund_after;
        raffle::execute(&unwind_script, &unwind_witness(&unwind_pool), &local_unwind).expect("local return");
        let paid_unwind = leave_fee_on_extra_input(
            "return-paid",
            consensus_p2sh(&unwind_script),
            unwind_input,
            unwind_outputs,
            &unwind_witness(&unwind_pool),
            &unwind_script,
            unwind_pool.refund_after,
        );
        replay(&paid_unwind).expect("the return with a relay fee must pass the consensus engine");

        let open = sample();
        let buy_script = unfunded_one_stack_redeem(&open).expect("buy redeem");
        let owner = key(4);
        let buy_wit = buy_witness(&open, owner, 10);
        let mut bought = open.clone();
        bought.buy(owner, 100).unwrap();
        let next_script = unfunded_one_stack_redeem(&bought).expect("buy next");
        let buy_in = open.value();
        let buy_out = bought.value();
        let change = 50_000_000u64;
        let buyer_in = 10 * TICKET_SOMPI + change;
        let zero_buy = continuation_spend(
            consensus_p2sh(&buy_script),
            buy_in,
            vec![
                (buy_out, consensus_p2sh(&next_script)),
                (change, consensus_p2pk(&owner)),
            ],
            &buy_wit,
            &buy_script,
            1,
            0,
            Some((buyer_in, consensus_p2pk(&key(9)))),
        );
        let zero_buy_shape = relay_shape(&zero_buy);
        assert_eq!(zero_buy_shape.miner_fee, 0);
        assert!(zero_buy_shape.required_fee > 0);
        assert_block_fit(&zero_buy_shape);
        report_relay("buy-zero", &zero_buy_shape);
        let mut probe = zero_buy;
        stamp_fee_input(&mut probe);
        let required = relay_shape(&probe).required_fee;
        assert!(change > required, "change {change} cannot cover relay fee {required}");
        let paid_change = change - required;
        raffle::execute(
            &buy_script,
            &buy_wit,
            &view(
                buy_in,
                vec![
                    (buy_out, raffle::p2sh_spk(&next_script)),
                    (paid_change, raffle::p2pk_spk(&owner)),
                ],
            ),
        )
        .expect("local buy with the relay fee removed from change");
        let mut paid_buy = continuation_spend(
            consensus_p2sh(&buy_script),
            buy_in,
            vec![
                (buy_out, consensus_p2sh(&next_script)),
                (paid_change, consensus_p2pk(&owner)),
            ],
            &buy_wit,
            &buy_script,
            1,
            0,
            Some((buyer_in, consensus_p2pk(&key(9)))),
        );
        stamp_fee_input(&mut paid_buy);
        let paid_buy_shape = relay_shape(&paid_buy);
        assert_eq!(paid_buy_shape.miner_fee, required);
        assert!(paid_buy_shape.miner_fee >= paid_buy_shape.required_fee);
        assert_block_fit(&paid_buy_shape);
        report_relay("buy-paid", &paid_buy_shape);
        replay(&paid_buy).expect("a ten-ticket buy that leaves the relay fee must pass the consensus engine");
        assert!(!crate::toccata_oracle::preflight_enabled());
    }

    /// Non-empty so the vendored sighash matches the v2 engine. The one-stack
    /// sibling does not read the payload. The published script does. The bytes
    /// are the same marker a singlesig spend carries. Nothing is broadcast.
    const SPEND_MARKER: &[u8] = b"covex-p2sh-spend";

    fn mark_spend(tx: &mut kaspa_consensus_core::tx::SignableTransaction) {
        tx.tx.payload = SPEND_MARKER.to_vec();
        tx.tx.finalize();
    }

    fn fee_keypair() -> secp256k1::Keypair {
        secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &[0x42; 32]).expect("fee secret")
    }

    fn fee_lock() -> kaspa_consensus_core::tx::ScriptPublicKey {
        let pubkey = fee_keypair().x_only_public_key().0.serialize();
        consensus_p2pk(&pubkey)
    }

    /// Replace the second input's placeholder with a Schnorr signature over the
    /// v2 sighash. The key is a test secret. The outpoint is fake.
    fn sign_second_input(tx: &mut kaspa_consensus_core::tx::SignableTransaction) {
        assert_eq!(tx.tx.payload, SPEND_MARKER);
        sign_fee_input(tx);
    }

    /// Sign input 1 for the payload already on the transaction. An empty native
    /// payload hashes differently in the v2 engine, so this refuses that shape.
    fn sign_fee_input(tx: &mut kaspa_consensus_core::tx::SignableTransaction) {
        use kaspa_consensus_core::hashing::sighash::{SigHashReusedValues, calc_schnorr_signature_hash};
        use kaspa_consensus_core::hashing::sighash_type::SIG_HASH_ALL;
        assert!(!tx.tx.payload.is_empty(), "an empty native payload is not the v2 sighash");
        tx.tx.inputs[1].sig_op_count = 1;
        tx.tx.finalize();
        let mut reused = SigHashReusedValues::new();
        let sig_hash = calc_schnorr_signature_hash(&tx.as_verifiable(), 1, SIG_HASH_ALL, &mut reused);
        let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice()).expect("sighash");
        let sig: [u8; 64] = *fee_keypair().sign_schnorr(msg).as_ref();
        let mut script = Vec::with_capacity(66);
        script.push(65);
        script.extend_from_slice(&sig);
        script.push(SIG_HASH_ALL.to_u8());
        assert_eq!(script.len(), 66);
        tx.tx.inputs[1].signature_script = script;
        tx.tx.finalize();
    }

    fn leave_marked_fee(
        name: &str,
        lock: kaspa_consensus_core::tx::ScriptPublicKey,
        covenant_in: u64,
        outputs: Vec<(u64, kaspa_consensus_core::tx::ScriptPublicKey)>,
        witness: &[Vec<u8>],
        redeem: &[u8],
        lock_time: u64,
    ) -> kaspa_consensus_core::tx::SignableTransaction {
        let sponsor = fee_lock();
        let mut probe = continuation_spend(
            lock.clone(),
            covenant_in,
            outputs.clone(),
            witness,
            redeem,
            1,
            lock_time,
            Some((1, sponsor.clone())),
        );
        mark_spend(&mut probe);
        stamp_fee_input(&mut probe);
        let required = relay_shape(&probe).required_fee;
        assert!(required > 1, "relay fee {required}");
        let mut tx = continuation_spend(
            lock,
            covenant_in,
            outputs,
            witness,
            redeem,
            1,
            lock_time,
            Some((required, sponsor)),
        );
        mark_spend(&mut tx);
        sign_second_input(&mut tx);
        let shape = relay_shape(&tx);
        assert_eq!(shape.miner_fee, required);
        assert!(shape.miner_fee >= shape.required_fee);
        assert_eq!(tx.tx.inputs[1].signature_script.len(), 66);
        assert_block_fit(&shape);
        report_relay(name, &shape);
        tx
    }

    fn accept_both_inputs(tx: &kaspa_consensus_core::tx::SignableTransaction, what: &str) {
        replay_at(tx, 0).unwrap_or_else(|err| panic!("{what} covenant input: {err}"));
        replay_at(tx, 1).unwrap_or_else(|err| panic!("{what} fee input: {err}"));
    }

    /// The extra input pays the relay fee and any output value above the covenant
    /// input. The fee signature is real. The outpoint is fake.
    fn pay_extra(
        name: &str,
        lock: kaspa_consensus_core::tx::ScriptPublicKey,
        covenant_in: u64,
        outputs: Vec<(u64, kaspa_consensus_core::tx::ScriptPublicKey)>,
        witness: &[Vec<u8>],
        redeem: &[u8],
        lock_time: u64,
    ) -> kaspa_consensus_core::tx::SignableTransaction {
        let sponsor = fee_lock();
        let output_sum: u64 = outputs.iter().map(|(value, _)| *value).sum();
        assert!(output_sum >= covenant_in, "{name} outputs are under the covenant input");
        let floor = output_sum - covenant_in + 1;
        let mut probe = continuation_spend(
            lock.clone(),
            covenant_in,
            outputs.clone(),
            witness,
            redeem,
            1,
            lock_time,
            Some((floor, sponsor.clone())),
        );
        mark_spend(&mut probe);
        stamp_fee_input(&mut probe);
        let required = relay_shape(&probe).required_fee;
        let extra_in = required + output_sum - covenant_in;
        let mut tx = continuation_spend(
            lock,
            covenant_in,
            outputs,
            witness,
            redeem,
            1,
            lock_time,
            Some((extra_in, sponsor)),
        );
        mark_spend(&mut tx);
        sign_second_input(&mut tx);
        let shape = relay_shape(&tx);
        assert_eq!(shape.miner_fee, required, "{name} fee moved when the extra input grew");
        assert!(shape.miner_fee >= shape.required_fee);
        assert_eq!(tx.tx.outputs.len(), 3, "{name}");
        assert_block_fit(&shape);
        report_relay(name, &shape);
        tx
    }

    fn reject_before_stack(name: &str, tx: &kaspa_consensus_core::tx::SignableTransaction) {
        let err = replay_at(tx, 0).expect_err(&format!("{name} covenant input"));
        assert!(!is_blob_error(&err), "{name} blob: {err}");
        assert!(!is_script_budget(&err), "{name} budget: {err}");
        assert!(!err.contains("CleanStack"), "{name} reached the stack rule: {err}");
        replay_at(tx, 1).unwrap_or_else(|fee_err| panic!("{name} fee signature: {fee_err}"));
    }

    #[test]
    fn the_consensus_engine_accepts_a_signed_relay_fee_input() {
        let _exec = ToccataExecGuard::arm();
        assert!(!crate::toccata_oracle::preflight_enabled(), "COVEX_TOCCATA_PREFLIGHT stays off");
        let funded = redeem(&sample()).expect("funded redeem");
        assert_eq!(
            hex::encode(raffle::blake2b256(&funded)),
            FUNDED_SAMPLE_REDEEM_BLAKE2B,
            "redeem() bytes moved"
        );

        let mut fee_pool = sample();
        fee_pool.buy(key(4), 100).unwrap();
        let fee_script = unfunded_one_stack_redeem(&fee_pool).expect("fee redeem");
        let mut after_fee = fee_pool.clone();
        let fee = after_fee.claim_fee().unwrap();
        let after_fee_script = unfunded_one_stack_redeem(&after_fee).expect("fee next");
        let fee_input = fee_pool.value();
        let fee_outputs = vec![
            (fee_input - fee, consensus_p2sh(&after_fee_script)),
            (fee, consensus_p2pk(&fee_pool.creator)),
        ];
        raffle::execute(
            &fee_script,
            &claim_witness(),
            &view(
                fee_input,
                vec![
                    (fee_input - fee, raffle::p2sh_spk(&after_fee_script)),
                    (fee, raffle::p2pk_spk(&fee_pool.creator)),
                ],
            ),
        )
        .expect("local fee");
        let paid_fee = leave_marked_fee(
            "fee-signed",
            consensus_p2sh(&fee_script),
            fee_input,
            fee_outputs,
            &claim_witness(),
            &fee_script,
            0,
        );
        accept_both_inputs(&paid_fee, "creator fee");
        let mut wrong = paid_fee.clone();
        wrong.tx.inputs[1].signature_script[10] ^= 0xff;
        wrong.tx.finalize();
        let wrong_err = replay_at(&wrong, 1).expect_err("a wrong fee signature must be rejected");
        assert!(!is_blob_error(&wrong_err), "{wrong_err}");
        assert!(!is_script_budget(&wrong_err), "{wrong_err}");
        assert!(!wrong_err.contains("CleanStack"), "{wrong_err}");
        replay_at(&wrong, 0).expect("the covenant does not read the fee signature");
        let stolen = leave_marked_fee(
            "fee-signed-stolen",
            consensus_p2sh(&fee_script),
            fee_input,
            vec![
                (fee_input - fee, consensus_p2sh(&after_fee_script)),
                (fee, consensus_p2pk(&key(4))),
            ],
            &claim_witness(),
            &fee_script,
            0,
        );
        let stolen_err = replay_at(&stolen, 0).expect_err("a stolen fee must still be rejected");
        assert!(!is_blob_error(&stolen_err), "{stolen_err}");
        assert!(!is_script_budget(&stolen_err), "{stolen_err}");
        assert!(!stolen_err.contains("CleanStack"), "{stolen_err}");
        replay_at(&stolen, 1).expect("the fee signature is valid when the covenant rejects the theft");

        let mut draw_pool = sample();
        draw_pool.buy(key(4), 100).unwrap();
        draw_pool.buy(key(5), 9_900).unwrap();
        let draw_script = unfunded_one_stack_redeem(&draw_pool).expect("draw redeem");
        let winner = draw_pool.winner(b"creator-secret").unwrap().clone();
        let draw_wit = draw_witness(&draw_pool, b"creator-secret");
        let paid_draw = leave_marked_fee(
            "draw-signed",
            consensus_p2sh(&draw_script),
            draw_pool.value(),
            vec![
                (draw_pool.prize, consensus_p2pk(&winner.owner)),
                (draw_pool.seed + draw_pool.fee, consensus_p2pk(&draw_pool.creator)),
            ],
            &draw_wit,
            &draw_script,
            0,
        );
        accept_both_inputs(&paid_draw, "full draw");

        let mut unwind_pool = sample();
        unwind_pool.buy(key(4), 100).unwrap();
        unwind_pool.buy(key(5), 50).unwrap();
        let unwind_script = unfunded_one_stack_redeem(&unwind_pool).expect("unwind redeem");
        let last = unwind_pool.entries.last().unwrap().clone();
        let mut after_unwind = unwind_pool.clone();
        after_unwind.unwind_last().unwrap();
        let refund = last.count * PRIZE_PER_TICKET;
        let unwind_input = unwind_pool.value();
        let next_unwind = unfunded_one_stack_redeem(&after_unwind).unwrap();
        let paid_unwind = leave_marked_fee(
            "return-signed",
            consensus_p2sh(&unwind_script),
            unwind_input,
            vec![
                (unwind_input - refund, consensus_p2sh(&next_unwind)),
                (refund, consensus_p2pk(&last.owner)),
            ],
            &unwind_witness(&unwind_pool),
            &unwind_script,
            unwind_pool.refund_after,
        );
        accept_both_inputs(&paid_unwind, "newest return");

        let open = sample();
        let buy_script = unfunded_one_stack_redeem(&open).expect("buy redeem");
        let owner = key(4);
        let buy_wit = buy_witness(&open, owner, 10);
        let mut bought = open.clone();
        bought.buy(owner, 100).unwrap();
        let next_script = unfunded_one_stack_redeem(&bought).expect("buy next");
        let buy_in = open.value();
        let buy_out = bought.value();
        let change = 50_000_000u64;
        let buyer_in = 10 * TICKET_SOMPI + change;
        let mut probe = continuation_spend(
            consensus_p2sh(&buy_script),
            buy_in,
            vec![
                (buy_out, consensus_p2sh(&next_script)),
                (change, consensus_p2pk(&owner)),
            ],
            &buy_wit,
            &buy_script,
            1,
            0,
            Some((buyer_in, fee_lock())),
        );
        mark_spend(&mut probe);
        stamp_fee_input(&mut probe);
        let required = relay_shape(&probe).required_fee;
        assert!(change > required, "change {change} cannot cover relay fee {required}");
        let paid_change = change - required;
        raffle::execute(
            &buy_script,
            &buy_wit,
            &view(
                buy_in,
                vec![
                    (buy_out, raffle::p2sh_spk(&next_script)),
                    (paid_change, raffle::p2pk_spk(&owner)),
                ],
            ),
        )
        .expect("local buy");
        let mut paid_buy = continuation_spend(
            consensus_p2sh(&buy_script),
            buy_in,
            vec![
                (buy_out, consensus_p2sh(&next_script)),
                (paid_change, consensus_p2pk(&owner)),
            ],
            &buy_wit,
            &buy_script,
            1,
            0,
            Some((buyer_in, fee_lock())),
        );
        mark_spend(&mut paid_buy);
        sign_second_input(&mut paid_buy);
        let paid_buy_shape = relay_shape(&paid_buy);
        assert_eq!(paid_buy_shape.miner_fee, required);
        assert!(paid_buy_shape.miner_fee >= paid_buy_shape.required_fee);
        assert_block_fit(&paid_buy_shape);
        report_relay("buy-signed", &paid_buy_shape);
        accept_both_inputs(&paid_buy, "ten-ticket buy");
        assert!(!crate::toccata_oracle::preflight_enabled());
    }

    /// The live redeem still fails the stack rule after the fee input carries a
    /// signature the engine accepts. The failure is the covenant, so the fee
    /// input of the same transaction must pass.
    fn funded_fee_still_dirty(name: &str, tx: &kaspa_consensus_core::tx::SignableTransaction) {
        let err = replay_at(tx, 0).expect_err(&format!("{name} covenant input"));
        assert!(!is_blob_error(&err), "{name} blob: {err}");
        assert!(!is_script_budget(&err), "{name} budget: {err}");
        assert!(
            err.contains("CleanStack(1)"),
            "{name} must fail the stack rule with a valid fee signature, got {err}"
        );
        replay_at(tx, 1).unwrap_or_else(|fee_err| panic!("{name} fee signature: {fee_err}"));
    }

    #[test]
    fn the_funded_draw_still_fails_cleanstack_when_the_fee_signature_is_valid() {
        let _exec = ToccataExecGuard::arm();
        assert!(!crate::toccata_oracle::preflight_enabled(), "COVEX_TOCCATA_PREFLIGHT stays off");
        let open = sample();
        let funded_open = redeem(&open).expect("funded redeem");
        assert_eq!(
            hex::encode(raffle::blake2b256(&funded_open)),
            FUNDED_SAMPLE_REDEEM_BLAKE2B,
            "redeem() bytes moved"
        );
        assert_ne!(
            funded_open,
            unfunded_one_stack_redeem(&open).expect("sibling"),
            "the funded redeem and the unpublished sibling must stay different"
        );

        let mut fee_pool = sample();
        fee_pool.buy(key(4), 100).unwrap();
        let fee_script = redeem(&fee_pool).expect("fee redeem");
        let mut after_fee = fee_pool.clone();
        let fee = after_fee.claim_fee().unwrap();
        let after_fee_script = redeem(&after_fee).expect("fee next");
        let fee_input = fee_pool.value();
        let fee_outputs = vec![
            (fee_input - fee, consensus_p2sh(&after_fee_script)),
            (fee, consensus_p2pk(&fee_pool.creator)),
        ];
        raffle::execute(
            &fee_script,
            &claim_witness(),
            &view(
                fee_input,
                vec![
                    (fee_input - fee, raffle::p2sh_spk(&after_fee_script)),
                    (fee, raffle::p2pk_spk(&fee_pool.creator)),
                ],
            ),
        )
        .expect("local fee");
        let paid_fee = leave_marked_fee(
            "fee-funded-signed",
            consensus_p2sh(&fee_script),
            fee_input,
            fee_outputs,
            &claim_witness(),
            &fee_script,
            0,
        );
        funded_fee_still_dirty("creator fee", &paid_fee);
        let stolen = leave_marked_fee(
            "fee-funded-stolen",
            consensus_p2sh(&fee_script),
            fee_input,
            vec![
                (fee_input - fee, consensus_p2sh(&after_fee_script)),
                (fee, consensus_p2pk(&key(4))),
            ],
            &claim_witness(),
            &fee_script,
            0,
        );
        let stolen_err = replay_at(&stolen, 0).expect_err("a stolen fee must still be rejected");
        assert!(!is_blob_error(&stolen_err), "{stolen_err}");
        assert!(!is_script_budget(&stolen_err), "{stolen_err}");
        assert!(!stolen_err.contains("CleanStack"), "{stolen_err}");
        replay_at(&stolen, 1).expect("the fee signature is valid when the covenant rejects the theft");

        let mut draw_pool = sample();
        draw_pool.buy(key(4), 100).unwrap();
        draw_pool.buy(key(5), 9_900).unwrap();
        let draw_script = redeem(&draw_pool).expect("draw redeem");
        let winner = draw_pool.winner(b"creator-secret").unwrap().clone();
        let draw_wit = draw_witness(&draw_pool, b"creator-secret");
        raffle::execute(
            &draw_script,
            &draw_wit,
            &view(
                draw_pool.value(),
                vec![
                    (draw_pool.prize, raffle::p2pk_spk(&winner.owner)),
                    (draw_pool.seed + draw_pool.fee, raffle::p2pk_spk(&draw_pool.creator)),
                ],
            ),
        )
        .expect("local draw");
        let paid_draw = leave_marked_fee(
            "draw-funded-signed",
            consensus_p2sh(&draw_script),
            draw_pool.value(),
            vec![
                (draw_pool.prize, consensus_p2pk(&winner.owner)),
                (draw_pool.seed + draw_pool.fee, consensus_p2pk(&draw_pool.creator)),
            ],
            &draw_wit,
            &draw_script,
            0,
        );
        funded_fee_still_dirty("full draw", &paid_draw);

        let mut unwind_pool = sample();
        unwind_pool.buy(key(4), 100).unwrap();
        unwind_pool.buy(key(5), 50).unwrap();
        let unwind_script = redeem(&unwind_pool).expect("unwind redeem");
        let last = unwind_pool.entries.last().unwrap().clone();
        let mut after_unwind = unwind_pool.clone();
        after_unwind.unwind_last().unwrap();
        let refund = last.count * PRIZE_PER_TICKET;
        let unwind_input = unwind_pool.value();
        let next_unwind = redeem(&after_unwind).unwrap();
        let mut unwind_view = view(
            unwind_input,
            vec![
                (unwind_input - refund, raffle::p2sh_spk(&next_unwind)),
                (refund, raffle::p2pk_spk(&last.owner)),
            ],
        );
        unwind_view.lock_time = unwind_pool.refund_after;
        raffle::execute(&unwind_script, &unwind_witness(&unwind_pool), &unwind_view).expect("local return");
        let paid_unwind = leave_marked_fee(
            "return-funded-signed",
            consensus_p2sh(&unwind_script),
            unwind_input,
            vec![
                (unwind_input - refund, consensus_p2sh(&next_unwind)),
                (refund, consensus_p2pk(&last.owner)),
            ],
            &unwind_witness(&unwind_pool),
            &unwind_script,
            unwind_pool.refund_after,
        );
        funded_fee_still_dirty("newest return", &paid_unwind);

        let buy_script = redeem(&open).expect("buy redeem");
        let owner = key(4);
        let buy_wit = buy_witness(&open, owner, 10);
        let mut bought = open.clone();
        bought.buy(owner, 100).unwrap();
        let next_script = redeem(&bought).expect("buy next");
        let buy_in = open.value();
        let buy_out = bought.value();
        let change = 50_000_000u64;
        let buyer_in = 10 * TICKET_SOMPI + change;
        let mut probe = continuation_spend(
            consensus_p2sh(&buy_script),
            buy_in,
            vec![
                (buy_out, consensus_p2sh(&next_script)),
                (change, consensus_p2pk(&owner)),
            ],
            &buy_wit,
            &buy_script,
            1,
            0,
            Some((buyer_in, fee_lock())),
        );
        mark_spend(&mut probe);
        stamp_fee_input(&mut probe);
        let required = relay_shape(&probe).required_fee;
        assert!(change > required, "change {change} cannot cover relay fee {required}");
        let paid_change = change - required;
        raffle::execute(
            &buy_script,
            &buy_wit,
            &view(
                buy_in,
                vec![
                    (buy_out, raffle::p2sh_spk(&next_script)),
                    (paid_change, raffle::p2pk_spk(&owner)),
                ],
            ),
        )
        .expect("local buy");
        let mut paid_buy = continuation_spend(
            consensus_p2sh(&buy_script),
            buy_in,
            vec![
                (buy_out, consensus_p2sh(&next_script)),
                (paid_change, consensus_p2pk(&owner)),
            ],
            &buy_wit,
            &buy_script,
            1,
            0,
            Some((buyer_in, fee_lock())),
        );
        mark_spend(&mut paid_buy);
        sign_second_input(&mut paid_buy);
        let paid_buy_shape = relay_shape(&paid_buy);
        assert_eq!(paid_buy_shape.miner_fee, required);
        assert!(paid_buy_shape.miner_fee >= paid_buy_shape.required_fee);
        assert_block_fit(&paid_buy_shape);
        report_relay("buy-funded-signed", &paid_buy_shape);
        funded_fee_still_dirty("ten-ticket buy", &paid_buy);
        assert!(!crate::toccata_oracle::preflight_enabled());
    }

    #[test]
    fn an_extra_output_cannot_take_value_from_the_covenant() {
        let _exec = ToccataExecGuard::arm();
        assert!(!crate::toccata_oracle::preflight_enabled(), "COVEX_TOCCATA_PREFLIGHT stays off");
        let funded = redeem(&sample()).expect("funded redeem");
        assert_eq!(
            hex::encode(raffle::blake2b256(&funded)),
            FUNDED_SAMPLE_REDEEM_BLAKE2B,
            "redeem() bytes moved"
        );
        let extra = 20_000_000u64;
        let outsider = key(7);

        let mut fee_pool = sample();
        fee_pool.buy(key(4), 100).unwrap();
        let fee_script = unfunded_one_stack_redeem(&fee_pool).expect("fee redeem");
        assert_ne!(fee_script, redeem(&fee_pool).unwrap());
        let mut after_fee = fee_pool.clone();
        let fee = after_fee.claim_fee().unwrap();
        let after_fee_script = unfunded_one_stack_redeem(&after_fee).expect("fee next");
        let fee_input = fee_pool.value();
        let continuing = fee_input - fee;
        raffle::execute(
            &fee_script,
            &claim_witness(),
            &view(
                fee_input,
                vec![
                    (continuing, raffle::p2sh_spk(&after_fee_script)),
                    (fee, raffle::p2pk_spk(&fee_pool.creator)),
                    (extra, raffle::p2pk_spk(&outsider)),
                ],
            ),
        )
        .expect("local fee with a third output");
        let paid_fee = pay_extra(
            "fee-extra",
            consensus_p2sh(&fee_script),
            fee_input,
            vec![
                (continuing, consensus_p2sh(&after_fee_script)),
                (fee, consensus_p2pk(&fee_pool.creator)),
                (extra, consensus_p2pk(&outsider)),
            ],
            &claim_witness(),
            &fee_script,
            0,
        );
        accept_both_inputs(&paid_fee, "creator fee with a third output");
        assert!(raffle::execute(
            &fee_script,
            &claim_witness(),
            &view(
                fee_input,
                vec![
                    (continuing - 1, raffle::p2sh_spk(&after_fee_script)),
                    (fee, raffle::p2pk_spk(&fee_pool.creator)),
                    (extra + 1, raffle::p2pk_spk(&outsider)),
                ],
            ),
        )
        .is_err());
        let skim_fee = pay_extra(
            "fee-skim",
            consensus_p2sh(&fee_script),
            fee_input,
            vec![
                (continuing - 1, consensus_p2sh(&after_fee_script)),
                (fee, consensus_p2pk(&fee_pool.creator)),
                (extra + 1, consensus_p2pk(&outsider)),
            ],
            &claim_witness(),
            &fee_script,
            0,
        );
        reject_before_stack("creator fee skim", &skim_fee);

        let mut draw_pool = sample();
        draw_pool.buy(key(4), 100).unwrap();
        draw_pool.buy(key(5), 9_900).unwrap();
        let draw_script = unfunded_one_stack_redeem(&draw_pool).expect("draw redeem");
        assert_ne!(draw_script, redeem(&draw_pool).unwrap());
        let winner = draw_pool.winner(b"creator-secret").unwrap().clone();
        let draw_wit = draw_witness(&draw_pool, b"creator-secret");
        raffle::execute(
            &draw_script,
            &draw_wit,
            &view(
                draw_pool.value(),
                vec![
                    (draw_pool.prize, raffle::p2pk_spk(&winner.owner)),
                    (draw_pool.seed + draw_pool.fee, raffle::p2pk_spk(&draw_pool.creator)),
                    (extra, raffle::p2pk_spk(&outsider)),
                ],
            ),
        )
        .expect("local draw with a third output");
        let paid_draw = pay_extra(
            "draw-extra",
            consensus_p2sh(&draw_script),
            draw_pool.value(),
            vec![
                (draw_pool.prize, consensus_p2pk(&winner.owner)),
                (draw_pool.seed + draw_pool.fee, consensus_p2pk(&draw_pool.creator)),
                (extra, consensus_p2pk(&outsider)),
            ],
            &draw_wit,
            &draw_script,
            0,
        );
        accept_both_inputs(&paid_draw, "full draw with a third output");
        assert!(raffle::execute(
            &draw_script,
            &draw_wit,
            &view(
                draw_pool.value(),
                vec![
                    (draw_pool.prize - 1, raffle::p2pk_spk(&winner.owner)),
                    (draw_pool.seed + draw_pool.fee, raffle::p2pk_spk(&draw_pool.creator)),
                    (extra + 1, raffle::p2pk_spk(&outsider)),
                ],
            ),
        )
        .is_err());
        let skim_draw = pay_extra(
            "draw-skim",
            consensus_p2sh(&draw_script),
            draw_pool.value(),
            vec![
                (draw_pool.prize - 1, consensus_p2pk(&winner.owner)),
                (draw_pool.seed + draw_pool.fee, consensus_p2pk(&draw_pool.creator)),
                (extra + 1, consensus_p2pk(&outsider)),
            ],
            &draw_wit,
            &draw_script,
            0,
        );
        reject_before_stack("full draw skim", &skim_draw);
        assert!(!crate::toccata_oracle::preflight_enabled());
    }

    /// Same fee construction as `pay_extra`, for a spend whose output count is
    /// part of the question. The fee signature is real. The outpoint is fake.
    fn pay_signed(
        name: &str,
        lock: kaspa_consensus_core::tx::ScriptPublicKey,
        covenant_in: u64,
        outputs: Vec<(u64, kaspa_consensus_core::tx::ScriptPublicKey)>,
        witness: &[Vec<u8>],
        redeem: &[u8],
        lock_time: u64,
    ) -> kaspa_consensus_core::tx::SignableTransaction {
        let sponsor = fee_lock();
        let output_sum: u64 = outputs.iter().map(|(value, _)| *value).sum();
        assert!(output_sum >= covenant_in, "{name} outputs are under the covenant input");
        let floor = output_sum - covenant_in + 1;
        let mut probe = continuation_spend(
            lock.clone(),
            covenant_in,
            outputs.clone(),
            witness,
            redeem,
            1,
            lock_time,
            Some((floor, sponsor.clone())),
        );
        mark_spend(&mut probe);
        stamp_fee_input(&mut probe);
        let required = relay_shape(&probe).required_fee;
        let extra_in = required + output_sum - covenant_in;
        let mut tx = continuation_spend(
            lock,
            covenant_in,
            outputs,
            witness,
            redeem,
            1,
            lock_time,
            Some((extra_in, sponsor)),
        );
        mark_spend(&mut tx);
        sign_second_input(&mut tx);
        let shape = relay_shape(&tx);
        assert_eq!(shape.miner_fee, required, "{name} fee moved when the extra input grew");
        assert!(shape.miner_fee >= shape.required_fee);
        assert_block_fit(&shape);
        report_relay(name, &shape);
        tx
    }

    #[test]
    fn the_buy_change_need_not_pay_the_ticket_owner() {
        let _exec = ToccataExecGuard::arm();
        assert!(!crate::toccata_oracle::preflight_enabled(), "COVEX_TOCCATA_PREFLIGHT stays off");
        let open = sample();
        let funded_open = redeem(&open).expect("funded redeem");
        assert_eq!(
            hex::encode(raffle::blake2b256(&funded_open)),
            FUNDED_SAMPLE_REDEEM_BLAKE2B,
            "redeem() bytes moved"
        );
        let buy_script = unfunded_one_stack_redeem(&open).expect("buy redeem");
        assert_ne!(buy_script, funded_open);
        let owner = key(4);
        let outsider = key(7);
        assert_ne!(owner, outsider);
        let buy_wit = buy_witness(&open, owner, 10);
        let mut bought = open.clone();
        bought.buy(owner, 100).unwrap();
        let next_script = unfunded_one_stack_redeem(&bought).expect("buy next");
        let buy_in = open.value();
        let buy_out = bought.value();
        let change = 50_000_000u64;
        raffle::execute(
            &buy_script,
            &buy_wit,
            &view(
                buy_in,
                vec![
                    (buy_out, raffle::p2sh_spk(&next_script)),
                    (change, raffle::p2pk_spk(&outsider)),
                ],
            ),
        )
        .expect("local buy whose change pays another key");
        let paid = pay_signed(
            "buy-change-outsider",
            consensus_p2sh(&buy_script),
            buy_in,
            vec![
                (buy_out, consensus_p2sh(&next_script)),
                (change, consensus_p2pk(&outsider)),
            ],
            &buy_wit,
            &buy_script,
            0,
        );
        assert_eq!(paid.tx.outputs.len(), 2);
        assert_eq!(
            paid.tx.outputs[1].script_public_key.script(),
            consensus_p2pk(&outsider).script()
        );
        assert_ne!(
            paid.tx.outputs[1].script_public_key.script(),
            consensus_p2pk(&owner).script()
        );
        accept_both_inputs(&paid, "ten-ticket buy whose change pays another key");
        assert!(raffle::execute(
            &buy_script,
            &buy_wit,
            &view(
                buy_in,
                vec![
                    (buy_out - 1, raffle::p2sh_spk(&next_script)),
                    (change + 1, raffle::p2pk_spk(&outsider)),
                ],
            ),
        )
        .is_err());
        let skim = pay_signed(
            "buy-change-skim",
            consensus_p2sh(&buy_script),
            buy_in,
            vec![
                (buy_out - 1, consensus_p2sh(&next_script)),
                (change + 1, consensus_p2pk(&outsider)),
            ],
            &buy_wit,
            &buy_script,
            0,
        );
        reject_before_stack("ten-ticket buy change skim", &skim);
        assert!(!crate::toccata_oracle::preflight_enabled());
    }

    #[test]
    fn the_buy_ignores_the_transaction_payload() {
        let _exec = ToccataExecGuard::arm();
        assert!(!crate::toccata_oracle::preflight_enabled(), "COVEX_TOCCATA_PREFLIGHT stays off");
        let open = sample();
        let funded_open = redeem(&open).expect("funded redeem");
        assert_eq!(
            hex::encode(raffle::blake2b256(&funded_open)),
            FUNDED_SAMPLE_REDEEM_BLAKE2B,
            "redeem() bytes moved"
        );
        let buy_script = unfunded_one_stack_redeem(&open).expect("buy redeem");
        assert_ne!(buy_script, funded_open);
        let owner = key(4);
        let outsider = key(7);
        let buy_wit = buy_witness(&open, owner, 10);
        let mut bought = open.clone();
        bought.buy(owner, 100).unwrap();
        let next_script = unfunded_one_stack_redeem(&bought).expect("buy next");
        let buy_in = open.value();
        let buy_out = bought.value();
        let change = 50_000_000u64;
        let paid = pay_signed(
            "buy-payload-marker",
            consensus_p2sh(&buy_script),
            buy_in,
            vec![
                (buy_out, consensus_p2sh(&next_script)),
                (change, consensus_p2pk(&outsider)),
            ],
            &buy_wit,
            &buy_script,
            0,
        );
        accept_both_inputs(&paid, "ten-ticket buy under the spend marker");
        let other = b"covex-payload-ok";
        assert_eq!(other.len(), SPEND_MARKER.len());
        assert_ne!(other.as_slice(), SPEND_MARKER);
        let mut stale = paid.clone();
        stale.tx.payload = other.to_vec();
        stale.tx.finalize();
        replay_at(&stale, 0).expect("the covenant does not read the payload");
        let stale_fee = replay_at(&stale, 1).expect_err("the old fee signature covered the spend marker");
        assert!(!is_blob_error(&stale_fee), "{stale_fee}");
        assert!(!is_script_budget(&stale_fee), "{stale_fee}");
        assert!(!stale_fee.contains("CleanStack"), "{stale_fee}");
        let mut resigned = stale;
        sign_fee_input(&mut resigned);
        assert_eq!(resigned.tx.payload, other);
        let marked = relay_shape(&paid);
        let shape = relay_shape(&resigned);
        assert_eq!(shape.miner_fee, marked.miner_fee);
        assert_eq!(shape.required_fee, marked.required_fee);
        assert!(shape.miner_fee >= shape.required_fee);
        assert_block_fit(&shape);
        report_relay("buy-payload-resigned", &shape);
        accept_both_inputs(&resigned, "ten-ticket buy under a different payload");
        assert!(!crate::toccata_oracle::preflight_enabled());
    }

    fn claim_witness() -> Vec<Vec<u8>> {
        let mut witness = Vec::new();
        push_script_num(&mut witness, 2);
        witness
    }

    #[test]
    fn the_creator_can_take_the_fee_and_nobody_else_can() {
        let mut pool = sample();
        pool.buy(key(4), 100).unwrap();
        let script = redeem(&pool).unwrap();
        let witness = claim_witness();
        let fee = pool.fee;
        let mut next = pool.clone();
        assert_eq!(next.claim_fee().unwrap(), fee);
        let input = pool.value();
        let ok = view(
            input,
            vec![
                (input - fee, raffle::p2sh_spk(&redeem(&next).unwrap())),
                (fee, raffle::p2pk_spk(&pool.creator)),
            ],
        );
        raffle::execute(&script, &witness, &ok).expect("fee");

        let stolen = view(
            input,
            vec![
                (input - fee, raffle::p2sh_spk(&redeem(&next).unwrap())),
                (fee, raffle::p2pk_spk(&key(4))),
            ],
        );
        assert!(raffle::execute(&script, &witness, &stolen).is_err());
        let empty = redeem(&sample()).unwrap();
        assert!(raffle::execute(
            &empty,
            &witness,
            &view(SEED_SOMPI, vec![(SEED_SOMPI, raffle::p2sh_spk(&empty))])
        )
        .is_err());
    }

    fn draw_witness(pool: &Pool, secret: &[u8]) -> Vec<Vec<u8>> {
        let index = draw_index(secret);
        let entry_at = pool
            .entries
            .iter()
            .position(|entry| index >= entry.start && index < entry.start + entry.count)
            .expect("covered");
        let entry = &pool.entries[entry_at];
        let mut witness = Vec::new();
        witness.push(secret.to_vec());
        push_pairs(&mut witness, entry_at, &siblings(pool, entry_at));
        witness.push(entry.owner.to_vec());
        push_script_num(&mut witness, entry.start as i64);
        push_script_num(&mut witness, entry.count as i64);
        push_script_num(&mut witness, 3);
        witness
    }

    #[test]
    fn the_draw_pays_the_named_ticket() {
        let mut pool = sample();
        pool.buy(key(4), 100).unwrap();
        pool.buy(key(5), 9_900).unwrap();
        let script = redeem(&pool).unwrap();
        let secret = b"creator-secret";
        let winner = pool.winner(secret).unwrap().clone();
        let witness = draw_witness(&pool, secret);
        let pay = pool.prize;
        let creator_pay = pool.seed + pool.fee;
        let ok = view(
            pool.value(),
            vec![
                (pay, raffle::p2pk_spk(&winner.owner)),
                (creator_pay, raffle::p2pk_spk(&pool.creator)),
            ],
        );
        raffle::execute(&script, &witness, &ok).expect("draw");

        let early = sample();
        let early_script = redeem(&early).unwrap();
        assert!(raffle::execute(&early_script, &draw_witness(&pool, secret), &ok).is_err());
        let mut lie = witness.clone();
        lie[0] = b"other-secret".to_vec();
        assert!(raffle::execute(&script, &lie, &ok).is_err());
    }

    fn unwind_witness(pool: &Pool) -> Vec<Vec<u8>> {
        let index = pool.entries.len() - 1;
        let entry = &pool.entries[index];
        let mut witness = Vec::new();
        push_pairs(&mut witness, index, &siblings(pool, index));
        push_pairs(&mut witness, index, &siblings(pool, index));
        witness.push(entry.owner.to_vec());
        push_script_num(&mut witness, entry.start as i64);
        push_script_num(&mut witness, entry.count as i64);
        for depth in (0..DEPTH).rev() {
            push_script_num(&mut witness, bits(index)[depth] as i64);
        }
        push_script_num(&mut witness, 4);
        witness
    }

    #[test]
    fn the_last_purchase_can_be_returned_after_the_score() {
        let mut pool = sample();
        pool.buy(key(4), 100).unwrap();
        pool.buy(key(5), 50).unwrap();
        let script = redeem(&pool).unwrap();
        let last = pool.entries.last().unwrap().clone();
        let mut next = pool.clone();
        next.unwind_last().unwrap();
        let refund = last.count * PRIZE_PER_TICKET;
        let input = pool.value();
        let mut ok = view(
            input,
            vec![
                (input - refund, raffle::p2sh_spk(&redeem(&next).unwrap())),
                (refund, raffle::p2pk_spk(&last.owner)),
            ],
        );
        ok.lock_time = pool.refund_after;
        raffle::execute(&script, &unwind_witness(&pool), &ok).expect("return");

        ok.lock_time = pool.refund_after - 1;
        assert!(raffle::execute(&script, &unwind_witness(&pool), &ok).is_err());
        let stolen = view(
            input,
            vec![
                (input - refund, raffle::p2sh_spk(&redeem(&next).unwrap())),
                (refund, raffle::p2pk_spk(&key(9))),
            ],
        );
        let mut late = stolen;
        late.lock_time = pool.refund_after;
        assert!(raffle::execute(&script, &unwind_witness(&pool), &late).is_err());
    }

    fn hex_bytes(hex: &str) -> Vec<u8> {
        (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect()
    }

    fn to_hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn the_open_draw_vectors() {
        let creator = hex_bytes("a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628");
        let commitment =
            hex_bytes("498db33483a45f21ac4758363dedd336295274ca58827a6a61c0239360854be0");
        let mut creator_key = [0u8; 32];
        let mut commitment_key = [0u8; 32];
        creator_key.copy_from_slice(&creator);
        commitment_key.copy_from_slice(&commitment);
        let pool = Pool::open(creator_key, commitment_key, 580_000_000);
        let script = redeem(&pool).unwrap();
        let code = emit_code(&pool.creator, pool.refund_after).unwrap();
        let mut next = pool.clone();
        next.buy(key(4), 100).unwrap();
        let witness = buy_witness(&pool, key(4), 10);
        let items = witness
            .iter()
            .map(|item| format!("\"{}\"", to_hex(item)))
            .collect::<Vec<_>>()
            .join(",");
        let body = format!(
            "{{\"code\":\"{}\",\"state\":\"{}\",\"redeem\":\"{}\",\"root\":\"{}\",\"next\":\"{}\",\"address\":\"{}\",\"witness\":[{}]}}",
            to_hex(&code),
            to_hex(&encode_state(&pool)),
            to_hex(&script),
            to_hex(&merkle_root(&pool)),
            to_hex(&encode_state(&next)),
            raffle::p2sh_address(&script),
            items,
        );
        std::fs::write("/tmp/pool10k-open.json", body).unwrap();
        assert!(code.len() > 255, "code {}", code.len());
        assert!(script.len() < 40_000, "redeem {}", script.len());
    }

    fn assert_count_rejected(err: &str, what: &str) {
        assert!(!is_blob_error(err), "{what} blob: {err}");
        assert!(!is_script_budget(err), "{what} budget: {err}");
        assert!(!err.contains("CleanStack"), "{what} reached the stack rule: {err}");
    }

    fn with_carried(
        mut tx: kaspa_consensus_core::tx::SignableTransaction,
        pool: &Pool,
    ) -> kaspa_consensus_core::tx::SignableTransaction {
        tx.tx.payload = carried_payload(pool);
        tx.tx.finalize();
        tx
    }

    fn view_carried(
        input: u64,
        outputs: Vec<(u64, Vec<u8>)>,
        input_count: i64,
        pool: &Pool,
    ) -> SpendView {
        let mut seen = view_inputs(input, outputs, input_count);
        seen.payload = carried_payload(pool);
        seen
    }

    #[test]
    fn the_published_draw_counts_purchase_inputs_and_leaves_one_stack_value() {
        let _exec = ToccataExecGuard::arm();
        assert!(!crate::toccata_oracle::preflight_enabled(), "COVEX_TOCCATA_PREFLIGHT stays off");
        let open = sample();
        let legacy = redeem(&open).expect("legacy redeem");
        assert_eq!(
            hex::encode(raffle::blake2b256(&legacy)),
            FUNDED_SAMPLE_REDEEM_BLAKE2B,
            "the old two-value script moved"
        );
        let sibling = unfunded_one_stack_redeem(&open).expect("one-stack sibling");
        let script = published_redeem(&open).expect("published redeem");
        let code = published_code(&open).expect("published code");
        assert_ne!(script, legacy, "the published script must not be the two-value script");
        assert_ne!(script, sibling, "the published script must count purchase inputs");
        assert!(
            code.windows(3).any(|word| word == [OP_TX_INPUT_COUNT, 0x52, OP_NUMEQUALVERIFY]),
            "a purchase must require exactly two inputs"
        );
        let legacy_code = emit_code(&open.creator, open.refund_after).unwrap();
        assert!(
            !legacy_code.windows(3).any(|word| word == [OP_TX_INPUT_COUNT, 0x52, OP_NUMEQUALVERIFY]),
            "the funded two-value script still does not count inputs"
        );
        assert!(
            code.contains(&OP_TX_PAYLOAD_LEN) && code.contains(&OP_TX_PAYLOAD_SUBSTR),
            "a published continuation must read the payload"
        );
        assert!(
            !legacy_code.contains(&OP_TX_PAYLOAD_SUBSTR),
            "the funded script must keep its bytes"
        );
        let buy_outputs: [u8; 9] = [OP_TX_OUTPUT_COUNT, OP_DUP, 0x51, OP_NUMEQUAL, OP_SWAP, 0x52, OP_NUMEQUAL, OP_BOOLOR, OP_VERIFY];
        let spend_outputs: [u8; 9] = [OP_TX_OUTPUT_COUNT, OP_DUP, 0x52, OP_NUMEQUAL, OP_SWAP, 0x53, OP_NUMEQUAL, OP_BOOLOR, OP_VERIFY];
        assert_eq!(
            code.windows(9).filter(|word| *word == buy_outputs).count(),
            1,
            "a purchase allows one output, or two"
        );
        assert_eq!(
            code.windows(9).filter(|word| *word == spend_outputs).count(),
            3,
            "the fee, the prize, and the return allow two outputs, or three"
        );
        let sibling_code = emit_code_ending(&open.creator, open.refund_after, false, false, false, false).unwrap();
        assert!(
            !legacy_code.contains(&OP_TX_OUTPUT_COUNT) && !sibling_code.contains(&OP_TX_OUTPUT_COUNT),
            "the funded script and the one-stack sibling do not bind output shape"
        );
        assert!(
            !sibling_code.contains(&OP_TX_PAYLOAD_LEN) && !sibling_code.contains(&OP_TX_PAYLOAD_SUBSTR),
            "the one-stack sibling does not read the payload"
        );
        let live_creator = hex_bytes("a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628");
        let live_commitment = hex_bytes("498db33483a45f21ac4758363dedd336295274ca58827a6a61c0239360854be0");
        let mut live_creator_key = [0u8; 32];
        let mut live_commitment_key = [0u8; 32];
        live_creator_key.copy_from_slice(&live_creator);
        live_commitment_key.copy_from_slice(&live_commitment);
        let live = Pool::open(live_creator_key, live_commitment_key, 580_000_000);
        let live_code = published_code(&live).expect("live code");
        let live_script = published_redeem(&live).expect("live redeem");
        assert_eq!(
            live_code, code,
            "the creator and the commitment sit in the state, so the code bytes match"
        );
        assert_ne!(live_script, script, "the live state must change the redeem and the address");
        let live_address = raffle::p2sh_address(&live_script);
        assert_ne!(live_address, raffle::p2sh_address(&script));
        std::fs::write(
            "/tmp/pool10k-published.json",
            format!(
                "{{\"code\":\"{}\",\"state\":\"{}\",\"redeem\":\"{}\",\"address\":\"{}\",\"redeem_len\":{},\"code_len\":{}}}",
                to_hex(&live_code),
                to_hex(&encode_state(&live)),
                to_hex(&live_script),
                live_address,
                live_script.len(),
                live_code.len(),
            ),
        )
        .unwrap();

        let site_owner = key(4);
        let site_wit = buy_witness(&live, site_owner, 10);
        let mut site_next = live.clone();
        site_next.buy(site_owner, 100).unwrap();
        let site_tx = with_carried(
            continuation_buy(
                consensus_p2sh(&live_script),
                consensus_p2sh(&published_redeem(&site_next).unwrap()),
                live.value(),
                site_next.value(),
                &site_wit,
                &live_script,
                1,
            ),
            &site_next,
        );
        replay(&site_tx).expect("a purchase of the published coin must pass the consensus engine");

        // The draw preimage for the published commitment is not in this test.
        // These four spends use the live creator key and a commitment this test can open.
        // The executable code is the same bytes as the published coin.
        let open = Pool::open(
            live_creator_key,
            raffle::blake2b256(b"creator-secret"),
            580_000_000,
        );
        assert_eq!(published_code(&open).expect("engine code"), code);
        let script = published_redeem(&open).expect("engine redeem");
        let sibling = unfunded_one_stack_redeem(&open).expect("engine sibling");
        assert_ne!(script, live_script, "the openable commitment is not the published commitment");

        let mut fee_pool = open.clone();
        fee_pool.buy(key(4), 100).unwrap();
        let fee_script = published_redeem(&fee_pool).expect("fee redeem");
        let mut after_fee = fee_pool.clone();
        let fee = after_fee.claim_fee().unwrap();
        let after_fee_script = published_redeem(&after_fee).expect("fee next");
        let fee_input = fee_pool.value();
        let fee_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&fee_script),
                fee_input,
                vec![
                    (fee_input - fee, consensus_p2sh(&after_fee_script)),
                    (fee, consensus_p2pk(&fee_pool.creator)),
                ],
                &claim_witness(),
                &fee_script,
                1,
                0,
                None,
            ),
            &after_fee,
        );
        replay(&fee_tx).expect("the creator fee must pass on the published script");

        let mut draw_pool = open.clone();
        draw_pool.buy(key(4), 100).unwrap();
        draw_pool.buy(key(5), 9_900).unwrap();
        let draw_script = published_redeem(&draw_pool).expect("draw redeem");
        assert_eq!(carried_payload(&draw_pool), encode_state(&draw_pool).to_vec());
        assert_eq!(carried_payload(&draw_pool).len(), STATE_LEN);
        assert!(draw_pool.entries.len() > 1, "the payload check must not depend on listing purchases");
        let winner = draw_pool.winner(b"creator-secret").unwrap().clone();
        let prize = draw_pool.prize;
        assert_eq!(prize, TICKETS * PRIZE_PER_TICKET);
        let creator_pay = draw_pool.seed + draw_pool.fee;
        let draw_wit = draw_witness(&draw_pool, b"creator-secret");
        let draw_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&draw_script),
                draw_pool.value(),
                vec![
                    (prize, consensus_p2pk(&winner.owner)),
                    (creator_pay, consensus_p2pk(&draw_pool.creator)),
                ],
                &draw_wit,
                &draw_script,
                1,
                0,
                None,
            ),
            &draw_pool,
        );
        replay(&draw_tx).expect("the 9800 KAS prize must pass on the published script");
        let draw_view = view_carried(
            draw_pool.value(),
            vec![
                (prize, raffle::p2pk_spk(&winner.owner)),
                (creator_pay, raffle::p2pk_spk(&draw_pool.creator)),
            ],
            1,
            &draw_pool,
        );
        raffle::execute(&draw_script, &draw_wit, &draw_view).expect("local prize");
        let mut lied_draw = draw_view;
        lied_draw.payload[0] ^= 0x01;
        assert!(
            raffle::execute(&draw_script, &draw_wit, &lied_draw).is_err(),
            "a changed prize payload must fail locally"
        );
        let mut prize_marker = draw_tx.clone();
        prize_marker.tx.payload = b"covex-p2sh-spend".to_vec();
        prize_marker.tx.finalize();
        let prize_marker_err = replay(&prize_marker).expect_err("the prize rejects the spend marker");
        assert_count_rejected(&prize_marker_err, "prize marker payload");
        let mut prize_flipped = draw_tx.clone();
        prize_flipped.tx.payload[0] ^= 0x01;
        prize_flipped.tx.finalize();
        let prize_flipped_err = replay(&prize_flipped).expect_err("the prize rejects a changed header");
        assert_count_rejected(&prize_flipped_err, "prize flipped payload");

        let mut unwind_pool = open.clone();
        unwind_pool.buy(key(4), 100).unwrap();
        let unwind_script = published_redeem(&unwind_pool).expect("return redeem");
        let last = unwind_pool.entries.last().unwrap().clone();
        let mut after_unwind = unwind_pool.clone();
        after_unwind.unwind_last().unwrap();
        let refund = last.count * PRIZE_PER_TICKET;
        let unwind_input = unwind_pool.value();
        let unwind_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&unwind_script),
                unwind_input,
                vec![
                    (unwind_input - refund, consensus_p2sh(&published_redeem(&after_unwind).unwrap())),
                    (refund, consensus_p2pk(&last.owner)),
                ],
                &unwind_witness(&unwind_pool),
                &unwind_script,
                1,
                unwind_pool.refund_after,
                None,
            ),
            &after_unwind,
        );
        replay(&unwind_tx).expect("the newest return must pass on the published script");

        let owner = key(4);
        let buy_wit = buy_witness(&open, owner, 10);
        let mut bought = open.clone();
        bought.buy(owner, 100).unwrap();
        let next_script = published_redeem(&bought).expect("buy next");
        let buy_in = open.value();
        let buy_out = bought.value();
        assert_eq!(buy_out - buy_in, 10 * TICKET_SOMPI);
        let carried_buy = view_carried(
            buy_in,
            vec![(buy_out, raffle::p2sh_spk(&next_script))],
            PURCHASE_INPUTS,
            &bought,
        );
        raffle::execute(&script, &buy_wit, &carried_buy).expect("local two-input purchase");
        let mut lied_buy = carried_buy;
        lied_buy.payload[0] ^= 0x01;
        assert!(
            raffle::execute(&script, &buy_wit, &lied_buy).is_err(),
            "a changed payload header must fail locally"
        );
        let one_input = view_inputs(buy_in, vec![(buy_out, raffle::p2sh_spk(&next_script))], 1);
        assert!(raffle::execute(&script, &buy_wit, &one_input).is_err(), "one input must fail locally");
        let three_local = view_inputs(buy_in, vec![(buy_out, raffle::p2sh_spk(&next_script))], 3);
        assert!(raffle::execute(&script, &buy_wit, &three_local).is_err(), "three inputs must fail locally");

        let buy_tx = with_carried(
            continuation_buy(
                consensus_p2sh(&script),
                consensus_p2sh(&next_script),
                buy_in,
                buy_out,
                &buy_wit,
                &script,
                1,
            ),
            &bought,
        );
        replay(&buy_tx).expect("the two-input purchase must pass the consensus engine");
        let mut marker = buy_tx.clone();
        marker.tx.payload = b"covex-p2sh-spend".to_vec();
        marker.tx.finalize();
        let marker_err = replay(&marker).expect_err("the spend marker is not the next draw state");
        assert_count_rejected(&marker_err, "marker payload");
        let mut flipped = buy_tx.clone();
        flipped.tx.payload[0] ^= 0x01;
        flipped.tx.finalize();
        let flipped_err = replay(&flipped).expect_err("a changed payload header must be rejected");
        assert_count_rejected(&flipped_err, "flipped payload");

        let short_count = continuation_spend(
            consensus_p2sh(&script),
            buy_in,
            vec![(buy_out, consensus_p2sh(&next_script))],
            &buy_wit,
            &script,
            1,
            0,
            None,
        );
        let short_err = replay(&short_count).expect_err("one input must be rejected");
        assert_count_rejected(&short_err, "one-input purchase");

        let third = continuation_buy_three(
            consensus_p2sh(&script),
            consensus_p2sh(&next_script),
            buy_in,
            buy_out,
            &buy_wit,
            &script,
        );
        let third_err = replay(&third).expect_err("three inputs must be rejected");
        assert_count_rejected(&third_err, "three-input purchase");

        let sibling_third = continuation_buy_three(
            consensus_p2sh(&sibling),
            consensus_p2sh(&unfunded_one_stack_redeem(&bought).unwrap()),
            buy_in,
            buy_out,
            &buy_wit,
            &sibling,
        );
        replay(&sibling_third).expect("the sibling that does not count inputs still accepts three");

        let change = 50_000_000u64;
        let outsider = key(7);
        assert_ne!(owner, outsider);
        let owner_change = view_carried(
            buy_in,
            vec![
                (buy_out, raffle::p2sh_spk(&next_script)),
                (change, raffle::p2pk_spk(&owner)),
            ],
            PURCHASE_INPUTS,
            &bought,
        );
        raffle::execute(&script, &buy_wit, &owner_change)
            .expect("local buy whose change pays the ticket owner");
        let outsider_change = view_carried(
            buy_in,
            vec![
                (buy_out, raffle::p2sh_spk(&next_script)),
                (change, raffle::p2pk_spk(&outsider)),
            ],
            PURCHASE_INPUTS,
            &bought,
        );
        assert!(
            raffle::execute(&script, &buy_wit, &outsider_change).is_err(),
            "a change that pays another key must fail locally"
        );
        let three_outputs = view_carried(
            buy_in,
            vec![
                (buy_out, raffle::p2sh_spk(&next_script)),
                (change / 2, raffle::p2pk_spk(&owner)),
                (change / 2, raffle::p2pk_spk(&owner)),
            ],
            PURCHASE_INPUTS,
            &bought,
        );
        assert!(
            raffle::execute(&script, &buy_wit, &three_outputs).is_err(),
            "a purchase with three outputs must fail locally"
        );
        let payer = consensus_p2pk(&key(9));
        let owner_change_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&script),
                buy_in,
                vec![
                    (buy_out, consensus_p2sh(&next_script)),
                    (change, consensus_p2pk(&owner)),
                ],
                &buy_wit,
                &script,
                1,
                0,
                Some((10 * TICKET_SOMPI + change, payer.clone())),
            ),
            &bought,
        );
        replay(&owner_change_tx).expect("a purchase whose change pays the ticket owner must pass");
        let outsider_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&script),
                buy_in,
                vec![
                    (buy_out, consensus_p2sh(&next_script)),
                    (change, consensus_p2pk(&outsider)),
                ],
                &buy_wit,
                &script,
                1,
                0,
                Some((10 * TICKET_SOMPI + change, payer.clone())),
            ),
            &bought,
        );
        let outsider_err = replay(&outsider_tx).expect_err("a change that pays another key must be rejected");
        assert_count_rejected(&outsider_err, "outsider change");
        let three_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&script),
                buy_in,
                vec![
                    (buy_out, consensus_p2sh(&next_script)),
                    (change / 2, consensus_p2pk(&owner)),
                    (change / 2, consensus_p2pk(&owner)),
                ],
                &buy_wit,
                &script,
                1,
                0,
                Some((10 * TICKET_SOMPI + change, payer.clone())),
            ),
            &bought,
        );
        let three_err = replay(&three_tx).expect_err("three purchase outputs must be rejected");
        assert_count_rejected(&three_err, "three-output purchase");

        let fee_change = view_carried(
            fee_input,
            vec![
                (fee_input - fee, raffle::p2sh_spk(&after_fee_script)),
                (fee, raffle::p2pk_spk(&fee_pool.creator)),
                (change, raffle::p2pk_spk(&key(9))),
            ],
            2,
            &after_fee,
        );
        raffle::execute(&fee_script, &claim_witness(), &fee_change).expect("local fee with change");
        let fee_change_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&fee_script),
                fee_input,
                vec![
                    (fee_input - fee, consensus_p2sh(&after_fee_script)),
                    (fee, consensus_p2pk(&fee_pool.creator)),
                    (change, payer.clone()),
                ],
                &claim_witness(),
                &fee_script,
                1,
                0,
                Some((change, payer.clone())),
            ),
            &after_fee,
        );
        replay(&fee_change_tx).expect("the creator fee may pay the fee payer change");
        let fee_four_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&fee_script),
                fee_input,
                vec![
                    (fee_input - fee, consensus_p2sh(&after_fee_script)),
                    (fee, consensus_p2pk(&fee_pool.creator)),
                    (change / 2, payer.clone()),
                    (change / 2, payer.clone()),
                ],
                &claim_witness(),
                &fee_script,
                1,
                0,
                Some((change, payer.clone())),
            ),
            &after_fee,
        );
        let fee_four_err = replay(&fee_four_tx).expect_err("four fee outputs must be rejected");
        assert_count_rejected(&fee_four_err, "four-output fee");

        let draw_change = view_carried(
            draw_pool.value(),
            vec![
                (prize, raffle::p2pk_spk(&winner.owner)),
                (creator_pay, raffle::p2pk_spk(&draw_pool.creator)),
                (change, raffle::p2pk_spk(&key(9))),
            ],
            2,
            &draw_pool,
        );
        raffle::execute(&draw_script, &draw_wit, &draw_change).expect("local prize with change");
        let draw_change_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&draw_script),
                draw_pool.value(),
                vec![
                    (prize, consensus_p2pk(&winner.owner)),
                    (creator_pay, consensus_p2pk(&draw_pool.creator)),
                    (change, payer.clone()),
                ],
                &draw_wit,
                &draw_script,
                1,
                0,
                Some((change, payer.clone())),
            ),
            &draw_pool,
        );
        replay(&draw_change_tx).expect("the prize may pay the fee payer change");
        let draw_four_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&draw_script),
                draw_pool.value(),
                vec![
                    (prize, consensus_p2pk(&winner.owner)),
                    (creator_pay, consensus_p2pk(&draw_pool.creator)),
                    (change / 2, payer.clone()),
                    (change / 2, payer.clone()),
                ],
                &draw_wit,
                &draw_script,
                1,
                0,
                Some((change, payer.clone())),
            ),
            &draw_pool,
        );
        let draw_four_err = replay(&draw_four_tx).expect_err("four prize outputs must be rejected");
        assert_count_rejected(&draw_four_err, "four-output prize");

        let mut unwind_change = view_carried(
            unwind_input,
            vec![
                (unwind_input - refund, raffle::p2sh_spk(&published_redeem(&after_unwind).unwrap())),
                (refund, raffle::p2pk_spk(&last.owner)),
                (change, raffle::p2pk_spk(&key(9))),
            ],
            2,
            &after_unwind,
        );
        unwind_change.lock_time = unwind_pool.refund_after;
        raffle::execute(&unwind_script, &unwind_witness(&unwind_pool), &unwind_change)
            .expect("local return with change");
        let unwind_change_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&unwind_script),
                unwind_input,
                vec![
                    (unwind_input - refund, consensus_p2sh(&published_redeem(&after_unwind).unwrap())),
                    (refund, consensus_p2pk(&last.owner)),
                    (change, payer.clone()),
                ],
                &unwind_witness(&unwind_pool),
                &unwind_script,
                1,
                unwind_pool.refund_after,
                Some((change, payer.clone())),
            ),
            &after_unwind,
        );
        replay(&unwind_change_tx).expect("the newest return may pay the fee payer change");
        let unwind_four_tx = with_carried(
            continuation_spend(
                consensus_p2sh(&unwind_script),
                unwind_input,
                vec![
                    (unwind_input - refund, consensus_p2sh(&published_redeem(&after_unwind).unwrap())),
                    (refund, consensus_p2pk(&last.owner)),
                    (change / 2, payer.clone()),
                    (change / 2, payer.clone()),
                ],
                &unwind_witness(&unwind_pool),
                &unwind_script,
                1,
                unwind_pool.refund_after,
                Some((change, payer)),
            ),
            &after_unwind,
        );
        let unwind_four_err = replay(&unwind_four_tx).expect_err("four return outputs must be rejected");
        assert_count_rejected(&unwind_four_err, "four-output return");

        // The page's prize button used to send an empty payload. The script rejects it.
        let mut empty_prize = draw_tx.clone();
        empty_prize.tx.payload.clear();
        empty_prize.tx.finalize();
        let empty_err = replay(&empty_prize).expect_err("an empty prize payload must be rejected");
        assert_count_rejected(&empty_err, "empty prize payload");

        // Sigop 0 is over this script's unit budget. The fee, the prize, and the return
        // each need the same committed count the purchase already uses.
        for (name, tx) in [("fee", &fee_tx), ("prize", &draw_tx), ("return", &unwind_tx)] {
            let mut zero = tx.clone();
            zero.tx.inputs[0].sig_op_count = 0;
            zero.tx.finalize();
            let err = replay(&zero).expect_err(&format!("{name} sigop 0 must be rejected"));
            assert!(is_script_budget(&err), "{name} sigop 0 failed for another reason: {err}");
        }
        for (name, tx) in [("purchase", &buy_tx), ("fee", &fee_tx), ("prize", &draw_tx), ("return", &unwind_tx)] {
            assert_eq!(tx.tx.payload.len(), STATE_LEN, "{name} payload is the draw state");
            let mut extra = tx.clone();
            extra.tx.payload.extend_from_slice(&[0u8; LEAF_LEN]);
            extra.tx.finalize();
            let err = replay(&extra).expect_err(&format!("{name} must reject an appended purchase list"));
            assert_count_rejected(&err, &format!("{name} appended purchase list"));
        }
        assert!(!crate::toccata_oracle::preflight_enabled());
    }
}
