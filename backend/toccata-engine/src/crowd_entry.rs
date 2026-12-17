//! Crowd entry: each person pays their own entry coin, anyone merges up to 8 into the pot in one
//! step, and an entry that is not merged goes back to its owner after the reclaim height.
//! Engine checks with the pinned compiler. Nothing is broadcast.

use kaspa_consensus_core::hashing::sighash::{calc_schnorr_signature_hash, SigHashReusedValuesUnsync};
use kaspa_consensus_core::hashing::sighash_type::SIG_HASH_ALL;
use kaspa_consensus_core::tx::{
    CovenantBinding, PopulatedTransaction, ScriptPublicKey, Transaction, TransactionId, TransactionInput,
    TransactionOutpoint, TransactionOutput, UtxoEntry,
};
use kaspa_consensus_core::Hash;
use kaspa_txscript::caches::Cache;
use kaspa_txscript::covenants::CovenantsContext;
use kaspa_txscript::engine_context::EngineCtx;
use kaspa_txscript::script_builder::ScriptBuilder;
use kaspa_txscript::{pay_to_script_hash_script, pay_to_script_hash_signature_script_with_flags, TxScriptEngine};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;

const TICKET_SOURCE: &str = include_str!("../samples/crowd/CrowdTicket.sil");
const POT_SOURCE: &str = include_str!("../samples/crowd/CrowdPot.sil");
const RECEIPT_SOURCE: &str = include_str!("../samples/crowd/CrowdReceipt.sil");
const LOOSE_SOURCE: &str = include_str!("../samples/crowd/LoosePot.sil");
const SILVERC_SHA256: &str = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f";
const ENTRY_FEE: i64 = 100_000_000;
const RECEIPT: u64 = 100_000_000;
const MERGE_FEE: u64 = 2_000_000;
const RECLAIM_DAA: i64 = 5_000;
const CLOSE_DAA: i64 = 7_000;
const POT_ID: [u8; 32] = [0x55; 32];
const TICKET_VALUE: u64 = ENTRY_FEE as u64 + RECEIPT + MERGE_FEE;

struct Compiled {
    bytecode: Vec<u8>,
    template_hash: [u8; 32],
    prefix: Vec<u8>,
    suffix: Vec<u8>,
    tags: Vec<(String, [u8; 4])>,
}

#[derive(Clone)]
struct Leg {
    spk: ScriptPublicKey,
    value: u64,
    sigop: u8,
    covenant: Option<[u8; 32]>,
    script: Vec<u8>,
    outpoint: u8,
}

#[derive(Clone)]
struct Paid {
    value: u64,
    spk: ScriptPublicKey,
    covenant: bool,
}

fn silverc_bin() -> PathBuf {
    match std::env::var("SILVERC_PATH") {
        Ok(path) if !path.is_empty() => PathBuf::from(path),
        _ => PathBuf::from("/usr/local/bin/silverc"),
    }
}

fn json_bytes(value: &serde_json::Value) -> Vec<u8> {
    value.as_array().expect("bytes").iter().map(|b| b.as_u64().expect("byte") as u8).collect()
}

fn hex_bytes(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("hex")).collect()
}

fn bytes_arg(bytes: &[u8]) -> serde_json::Value {
    serde_json::json!({"kind":"bytes","value":bytes,"data":bytes})
}

fn int_arg(value: i64) -> serde_json::Value {
    serde_json::json!({"kind":"int","value":value,"data":value})
}

fn compile(silverc: &Path, name: &str, source: &str, args: serde_json::Value) -> Compiled {
    let dir = std::env::temp_dir().join(format!(
        "covex-crowd-{}-{}-{}",
        std::process::id(),
        name,
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let (src, ctor, out) = (dir.join("s.sil"), dir.join("c.json"), dir.join("o.json"));
    std::fs::write(&src, source).unwrap();
    std::fs::write(&ctor, args.to_string()).unwrap();
    let run = Command::new(silverc).arg(&src).arg("--constructor-args").arg(&ctor).arg("-o").arg(&out).output().expect("silverc");
    assert!(run.status.success(), "silverc failed for {name}: {}", String::from_utf8_lossy(&run.stderr));
    let doc: serde_json::Value = serde_json::from_slice(&std::fs::read(&out).unwrap()).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
    let contract = &doc["contracts"][name];
    let c = &contract["compiled"];
    let bytecode = json_bytes(&c["bytecode"]);
    let mut template_hash = [0u8; 32];
    template_hash.copy_from_slice(&json_bytes(&c["template_hash"]));
    let offset = c["state_span"]["offset"].as_u64().unwrap() as usize;
    let len = c["state_span"]["len"].as_u64().unwrap() as usize;
    let mut tags = Vec::new();
    for (entry, value) in contract["entries"].as_object().unwrap() {
        let raw = hex_bytes(value["dispatch_tag"].as_str().unwrap());
        let mut tag = [0u8; 4];
        tag.copy_from_slice(&raw);
        tags.push((entry.clone(), tag));
    }
    Compiled { prefix: bytecode[..offset].to_vec(), suffix: bytecode[offset + len..].to_vec(), bytecode, template_hash, tags }
}

fn tag(c: &Compiled, name: &str) -> [u8; 4] {
    c.tags.iter().find(|(e, _)| e == name).unwrap_or_else(|| panic!("missing {name}")).1
}

fn xonly(secret: &[u8; 32]) -> [u8; 32] {
    let key = secp256k1::Keypair::from_secret_key(secp256k1::SECP256K1, &secp256k1::SecretKey::from_slice(secret).unwrap());
    key.x_only_public_key().0.serialize()
}

fn sign(secret: &[u8; 32], sighash: &[u8; 32]) -> Vec<u8> {
    let key = secp256k1::Keypair::from_secret_key(secp256k1::SECP256K1, &secp256k1::SecretKey::from_slice(secret).unwrap());
    let sig = key.sign_schnorr(secp256k1::Message::from_digest_slice(sighash).unwrap());
    let mut out = sig.as_ref().to_vec();
    out.push(SIG_HASH_ALL.to_u8());
    out
}

fn push_data(b: &mut ScriptBuilder, data: &[u8]) {
    b.add_data_with_push_opcode(data).expect("push");
}

fn p2sh_script(redeem: &[u8], satisfier: Vec<u8>) -> Vec<u8> {
    pay_to_script_hash_signature_script_with_flags(redeem.to_vec(), satisfier, super::post_toccata_flags()).expect("p2sh")
}

struct Bench {
    silverc: PathBuf,
    ticket_probe: Compiled,
    receipt_probe: Compiled,
}

impl Bench {
    fn new() -> Self {
        let silverc = silverc_bin();
        assert_eq!(super::sha256_hex(&silverc), SILVERC_SHA256, "silverc is not the pinned compiler");
        let ticket_probe = compile(&silverc, "CrowdTicket", TICKET_SOURCE, serde_json::json!([bytes_arg(&[0; 32]), bytes_arg(&[0; 32]), int_arg(0), bytes_arg(&[0; 32])]));
        let receipt_probe = compile(&silverc, "CrowdReceipt", RECEIPT_SOURCE, serde_json::json!([bytes_arg(&[0; 32])]));
        Self { silverc, ticket_probe, receipt_probe }
    }
    fn ticket(&self, pot: [u8; 32], owner: &[u8; 32]) -> Compiled {
        let t = compile(&self.silverc, "CrowdTicket", TICKET_SOURCE, serde_json::json!([bytes_arg(&pot), bytes_arg(owner), int_arg(RECLAIM_DAA), bytes_arg(&self.receipt_probe.template_hash)]));
        assert_eq!(t.template_hash, self.ticket_probe.template_hash, "ticket template does not depend on state");
        t
    }
    fn receipt(&self, owner: &[u8; 32]) -> Compiled {
        let r = compile(&self.silverc, "CrowdReceipt", RECEIPT_SOURCE, serde_json::json!([bytes_arg(owner)]));
        assert_eq!(r.template_hash, self.receipt_probe.template_hash);
        r
    }
    fn pot(&self, phase: i64, entries: i64) -> Compiled {
        compile(
            &self.silverc,
            "CrowdPot",
            POT_SOURCE,
            serde_json::json!([
                int_arg(ENTRY_FEE),
                int_arg(CLOSE_DAA),
                bytes_arg(&self.ticket_probe.template_hash),
                bytes_arg(&self.receipt_probe.template_hash),
                int_arg(phase),
                int_arg(entries)
            ]),
        )
    }
}

fn build(lock_time: u64, legs: &[Leg], outputs: &[Paid]) -> (Transaction, Vec<UtxoEntry>) {
    let inputs = legs
        .iter()
        .map(|leg| {
            let mut txid = [9u8; 32];
            txid[0] = leg.outpoint;
            TransactionInput::new(TransactionOutpoint { transaction_id: TransactionId::from_bytes(txid), index: 0 }, leg.script.clone(), 0, leg.sigop)
        })
        .collect();
    let entries = legs.iter().map(|leg| UtxoEntry::new(leg.value, leg.spk.clone(), 0, false, leg.covenant.map(Hash::from_bytes))).collect();
    let outs = outputs
        .iter()
        .map(|o| TransactionOutput {
            value: o.value,
            script_public_key: o.spk.clone(),
            covenant: o.covenant.then_some(CovenantBinding { authorizing_input: 0, covenant_id: Hash::from_bytes(POT_ID) }),
        })
        .collect();
    (Transaction::new(0, inputs, outs, lock_time, Default::default(), 0, vec![]), entries)
}

fn sighash_at(lock_time: u64, legs: &[Leg], outputs: &[Paid], index: usize) -> [u8; 32] {
    let blank: Vec<Leg> = legs.iter().map(|l| Leg { script: Vec::new(), ..l.clone() }).collect();
    let (tx, entries) = build(lock_time, &blank, outputs);
    let populated = PopulatedTransaction::new(&tx, entries);
    let reused = SigHashReusedValuesUnsync::new();
    let hash = calc_schnorr_signature_hash(&populated, index, SIG_HASH_ALL, &reused);
    let mut out = [0u8; 32];
    out.copy_from_slice(hash.as_bytes().as_slice());
    out
}

fn execute(lock_time: u64, legs: &[Leg], outputs: &[Paid]) -> Result<(), String> {
    let (tx, entries) = build(lock_time, legs, outputs);
    let populated = PopulatedTransaction::new(&tx, entries);
    let cache = Cache::new(16);
    let reused = SigHashReusedValuesUnsync::new();
    let cov = CovenantsContext::from_tx(&populated).map_err(|e| format!("{e:?}"))?;
    for index in 0..populated.tx.inputs.len() {
        let ctx = EngineCtx::new(&cache).with_reused(&reused).with_covenants_ctx(&cov);
        let mut vm = TxScriptEngine::from_transaction_input(&populated, &populated.tx.inputs[index], index, &populated.entries[index], ctx, super::post_toccata_flags());
        vm.execute().map_err(|e| format!("input {index}: {e:?}"))?;
    }
    Ok(())
}

struct Entrant {
    secret: [u8; 32],
    owner: [u8; 32],
    ticket: Compiled,
    outpoint: u8,
}

fn entrants(bench: &Bench, count: usize, pot: [u8; 32], first_outpoint: u8) -> Vec<Entrant> {
    (0..count)
        .map(|i| {
            let mut secret = [0u8; 32];
            secret[0] = 0x31 + i as u8;
            secret[31] = 1;
            let owner = xonly(&secret);
            Entrant { ticket: bench.ticket(pot, &owner), secret, owner, outpoint: first_outpoint + i as u8 }
        })
        .collect()
}

fn refused(res: Result<(), String>, what: &str) {
    let err = res.expect_err(what);
    eprintln!("REFUSED {what}: {}", &err[..err.len().min(160)]);
}

struct Merge {
    legs: Vec<Leg>,
    outputs: Vec<Paid>,
}

/// A merge as anyone would build it. Overrides change one thing to prove a refusal.
fn merge_tx(bench: &Bench, pot: &Compiled, pot_value: u64, pot_outpoint: u8, used: &[&Entrant], entries_before: i64, n_claim: Option<i64>) -> Merge {
    let n = used.len() as i64;
    let next = bench.pot(0, entries_before + n);
    let mut sat = ScriptBuilder::with_flags(super::post_toccata_flags());
    sat.add_i64(n_claim.unwrap_or(n)).unwrap();
    sat.add_i64(bench.ticket_probe.prefix.len() as i64).unwrap();
    sat.add_i64(bench.ticket_probe.suffix.len() as i64).unwrap();
    push_data(&mut sat, &bench.receipt_probe.prefix);
    push_data(&mut sat, &bench.receipt_probe.suffix);
    push_data(&mut sat, &tag(pot, "merge"));
    let mut legs = vec![Leg {
        spk: pay_to_script_hash_script(&pot.bytecode),
        value: pot_value,
        sigop: super::COVENANT_SIGOP,
        covenant: Some(POT_ID),
        script: p2sh_script(&pot.bytecode, sat.drain()),
        outpoint: pot_outpoint,
    }];
    let mut outputs = vec![Paid { value: pot_value + n as u64 * ENTRY_FEE as u64, spk: pay_to_script_hash_script(&next.bytecode), covenant: true }];
    for e in used {
        let mut ts = ScriptBuilder::with_flags(super::post_toccata_flags());
        push_data(&mut ts, &bench.receipt_probe.prefix);
        push_data(&mut ts, &bench.receipt_probe.suffix);
        push_data(&mut ts, &tag(&e.ticket, "merge"));
        legs.push(Leg { spk: pay_to_script_hash_script(&e.ticket.bytecode), value: TICKET_VALUE, sigop: 1, covenant: None, script: p2sh_script(&e.ticket.bytecode, ts.drain()), outpoint: e.outpoint });
        outputs.push(Paid { value: RECEIPT, spk: pay_to_script_hash_script(&bench.receipt(&e.owner).bytecode), covenant: true });
    }
    Merge { legs, outputs }
}

fn reclaim_tx(e: &Entrant, lock_time: u64, signer: &[u8; 32]) -> (Vec<Leg>, Vec<Paid>) {
    let back = vec![Paid { value: TICKET_VALUE - 10_000, spk: ScriptPublicKey::from_vec(0, [vec![0x20], e.owner.to_vec(), vec![0xac]].concat()), covenant: false }];
    let unsigned = Leg { spk: pay_to_script_hash_script(&e.ticket.bytecode), value: TICKET_VALUE, sigop: 1, covenant: None, script: Vec::new(), outpoint: e.outpoint };
    let hash = sighash_at(lock_time, &[unsigned.clone()], &back, 0);
    let mut s = ScriptBuilder::with_flags(super::post_toccata_flags());
    push_data(&mut s, &sign(signer, &hash));
    push_data(&mut s, &tag(&e.ticket, "reclaim"));
    (vec![Leg { script: p2sh_script(&e.ticket.bytecode, s.drain()), ..unsigned }], back)
}

/// The node keeps one spend per coin: the first accepted transaction takes its inputs, a later one
/// that names a spent input is refused and nothing of it applies.
struct Ledger(HashSet<u8>);
impl Ledger {
    fn apply(&mut self, legs: &[Leg], made: &[u8]) -> Result<(), &'static str> {
        if legs.iter().any(|l| !self.0.contains(&l.outpoint)) {
            return Err("already spent");
        }
        for l in legs {
            self.0.remove(&l.outpoint);
        }
        self.0.extend(made.iter().copied());
        Ok(())
    }
}

#[test]
fn crowd_entry_merges_up_to_twelve_and_refuses_the_rest() {
    let bench = Bench::new();
    let pot0 = bench.pot(0, 0);
    let pot_value = 1_000_000u64;
    let people = entrants(&bench, 9, POT_ID, 10);
    let twelve: Vec<&Entrant> = people.iter().take(8).collect();

    // One entry, then twelve at once.
    let m = merge_tx(&bench, &pot0, pot_value, 1, &twelve[..1], 0, None);
    execute(0, &m.legs, &m.outputs).expect("one entry merges");
    let m = merge_tx(&bench, &pot0, pot_value, 1, &twelve, 0, None);
    execute(0, &m.legs, &m.outputs).expect("eight entries merge in one step");

    // Nine is over the limit, also when the count claims eight.
    let all: Vec<&Entrant> = people.iter().collect();
    let m = merge_tx(&bench, &pot0, pot_value, 1, &all, 0, None);
    refused(execute(0, &m.legs, &m.outputs), "n over 8 is refused");
    let m = merge_tx(&bench, &pot0, pot_value, 1, &all, 0, Some(8));
    refused(execute(0, &m.legs, &m.outputs), "inputs must equal n plus the pot");

    // The pot must grow by exactly n entry amounts.
    let mut m = merge_tx(&bench, &pot0, pot_value, 1, &twelve[..2], 0, None);
    m.outputs[0].value -= 1;
    refused(execute(0, &m.legs, &m.outputs), "pot short by one sompi is refused");

    // Entry coin with less, or more, than the exact entry amount.
    for delta in [-1i64, 1] {
        let mut m = merge_tx(&bench, &pot0, pot_value, 1, &twelve[..2], 0, None);
        m.legs[2].value = (TICKET_VALUE as i64 + delta) as u64;
        refused(execute(0, &m.legs, &m.outputs), "entry value off by {delta} is refused");
    }

    // An entry made for another pot.
    let stranger = entrants(&bench, 1, [0x66; 32], 40);
    let mixed = vec![twelve[0], &stranger[0]];
    let m = merge_tx(&bench, &pot0, pot_value, 1, &mixed, 0, None);
    refused(execute(0, &m.legs, &m.outputs), "entry for another pot is refused");

    // The receipt must name the entry's owner.
    let mut m = merge_tx(&bench, &pot0, pot_value, 1, &twelve[..2], 0, None);
    m.outputs[1].spk = pay_to_script_hash_script(&bench.receipt(&twelve[1].owner).bytecode);
    refused(execute(0, &m.legs, &m.outputs), "receipt for someone else is refused");

    // A closed pot takes no entries.
    let closed = bench.pot(1, 0);
    let m = merge_tx(&bench, &closed, pot_value, 1, &twelve[..2], 0, None);
    refused(execute(0, &m.legs, &m.outputs), "phase other than open is refused");

    // An entry coin cannot be spent on its own through merge.
    let e = twelve[0];
    let mut ts = ScriptBuilder::with_flags(super::post_toccata_flags());
    push_data(&mut ts, &bench.receipt_probe.prefix);
    push_data(&mut ts, &bench.receipt_probe.suffix);
    push_data(&mut ts, &tag(&e.ticket, "merge"));
    let alone = vec![Leg { spk: pay_to_script_hash_script(&e.ticket.bytecode), value: TICKET_VALUE, sigop: 1, covenant: None, script: p2sh_script(&e.ticket.bytecode, ts.drain()), outpoint: e.outpoint }];
    let out = vec![Paid { value: TICKET_VALUE - 10_000, spk: ScriptPublicKey::from_vec(0, vec![0x51]), covenant: false }];
    refused(execute(0, &alone, &out), "entry alone cannot use merge");

    // A pot entry that checks nothing cannot take an entry coin without paying the owner's receipt:
    // the entry coin refuses by itself. With the receipt in place it goes through.
    let loose = compile(&bench.silverc, "LoosePot", LOOSE_SOURCE, serde_json::json!([int_arg(0)]));
    let mut swept = merge_tx(&bench, &pot0, pot_value, 1, &twelve[..1], 0, None);
    let mut ls = ScriptBuilder::with_flags(super::post_toccata_flags());
    push_data(&mut ls, &tag(&loose, "sweep"));
    swept.legs[0].spk = pay_to_script_hash_script(&loose.bytecode);
    swept.legs[0].script = p2sh_script(&loose.bytecode, ls.drain());
    let thief = Paid { value: TICKET_VALUE, spk: ScriptPublicKey::from_vec(0, vec![0x51]), covenant: false };
    let robbed = vec![swept.outputs[0].clone(), thief];
    refused(execute(0, &swept.legs, &robbed), "another pot entry taking an entry coin without its receipt is refused");
    execute(0, &swept.legs, &swept.outputs).expect("with the owner's receipt the entry coin allows it");

    // Reclaim: owner only, and only from the reclaim height.
    let (legs, back) = reclaim_tx(e, RECLAIM_DAA as u64 - 1, &e.secret);
    refused(execute(RECLAIM_DAA as u64 - 1, &legs, &back), "reclaim before the height is refused");
    let (legs, back) = reclaim_tx(e, RECLAIM_DAA as u64, &twelve[1].secret);
    refused(execute(RECLAIM_DAA as u64, &legs, &back), "reclaim with another key is refused");
    let (legs, back) = reclaim_tx(e, RECLAIM_DAA as u64, &e.secret);
    execute(RECLAIM_DAA as u64, &legs, &back).expect("owner takes an unmerged entry back");
}

#[test]
fn crowd_entry_concurrent_entries_and_races() {
    let bench = Bench::new();
    let pot0 = bench.pot(0, 0);
    let pot_value = 1_000_000u64;
    let people = entrants(&bench, 12, POT_ID, 10);

    // Twelve people enter at the same moment: each pays their own entry coin, no shared input, so
    // every entry lands. The ledger holds the pot coin (1) and the twelve entry coins.
    let mut ledger = Ledger([1u8].into_iter().chain(people.iter().map(|p| p.outpoint)).collect());
    assert_eq!(ledger.0.len(), 13, "all twelve concurrent entries land");

    // Two people run a merge at the same moment on the same pot coin, with different entries.
    let first: Vec<&Entrant> = people[..6].iter().collect();
    let second: Vec<&Entrant> = people[6..].iter().collect();
    let a = merge_tx(&bench, &pot0, pot_value, 1, &first, 0, None);
    let b = merge_tx(&bench, &pot0, pot_value, 1, &second, 0, None);
    execute(0, &a.legs, &a.outputs).expect("merge A is valid");
    execute(0, &b.legs, &b.outputs).expect("merge B is valid on its own");
    ledger.apply(&a.legs, &[2]).expect("A lands first");
    assert_eq!(ledger.apply(&b.legs, &[3]), Err("already spent"), "B collides on the pot coin");
    for p in &second {
        assert!(ledger.0.contains(&p.outpoint), "entries of the refused merge stay with their owners");
    }
    // B again on the new pot coin (outpoint 2, six entries in): it lands, twelve entries in total.
    let pot6 = bench.pot(0, 6);
    let b2 = merge_tx(&bench, &pot6, pot_value + 6 * ENTRY_FEE as u64, 2, &second, 6, None);
    execute(0, &b2.legs, &b2.outputs).expect("merge B again on the new pot coin");
    ledger.apply(&b2.legs, &[4]).expect("B lands");
    assert_eq!(b2.outputs[0].value, pot_value + 12 * ENTRY_FEE as u64, "pot holds all twelve entries");

    // A merge racing a reclaim of the same entry, after the reclaim height: both are valid alone,
    // the first to land wins and the other is refused whole.
    let late = entrants(&bench, 2, POT_ID, 60);
    let pot12 = bench.pot(0, 12);
    let pot_now = pot_value + 12 * ENTRY_FEE as u64;
    let both: Vec<&Entrant> = late.iter().collect();
    let lt = RECLAIM_DAA as u64;
    let m = merge_tx(&bench, &pot12, pot_now, 4, &both, 12, None);
    execute(lt, &m.legs, &m.outputs).expect("late merge is valid");
    let (rl, rb) = reclaim_tx(&late[0], lt, &late[0].secret);
    execute(lt, &rl, &rb).expect("reclaim is valid");

    // Reclaim first: the merge is refused, the other late entry is untouched, the pot unchanged.
    let mut l1 = Ledger([4u8, 60, 61].into_iter().collect());
    l1.apply(&rl, &[70]).expect("reclaim lands");
    assert_eq!(l1.apply(&m.legs, &[5]), Err("already spent"), "merge after the reclaim is refused");
    assert!(l1.0.contains(&4) && l1.0.contains(&61), "pot and the other entry are untouched");

    // Merge first: the reclaim is refused, the owner holds a receipt instead.
    let mut l2 = Ledger([4u8, 60, 61].into_iter().collect());
    l2.apply(&m.legs, &[5, 80, 81]).expect("merge lands");
    assert_eq!(l2.apply(&rl, &[70]), Err("already spent"), "reclaim after the merge is refused");
}


fn masses(lock_time: u64, legs: &[Leg], outputs: &[Paid]) -> (u64, u64) {
    use kaspa_consensus_core::mass::MassCalculator;
    let (tx, entries) = build(lock_time, legs, outputs);
    let calc = MassCalculator::new(1, 10, kaspa_consensus_core::constants::STORAGE_MASS_PARAMETER);
    let compute = calc.calc_non_contextual_masses(&tx).compute_mass;
    let populated = PopulatedTransaction::new(&tx, entries);
    let storage = calc.calc_contextual_masses(&populated).expect("storage mass").storage_mass;
    (storage, compute)
}

#[test]
fn crowd_entry_merge_mass_stays_under_the_limit() {
    let bench = Bench::new();
    let people = entrants(&bench, 8, POT_ID, 10);
    let all: Vec<&Entrant> = people.iter().collect();
    // The smallest pot is the worst case for storage mass.
    for pot_value in [100_000_000u64, 1_000_000_000, 100_000_000_000] {
        for n in [1usize, 4, 8] {
            let pot = bench.pot(0, 0);
            let m = merge_tx(&bench, &pot, pot_value, 1, &all[..n], 0, None);
            execute(0, &m.legs, &m.outputs).expect("merge accepted");
            let (storage, compute) = masses(0, &m.legs, &m.outputs);
            eprintln!("MASS pot {} KAS, merge of {}: storage {}, compute {}", pot_value / 100_000_000, n, storage, compute);
            assert!(storage <= 400_000, "storage mass {storage} over the 400,000 margin");
        }
    }
}


#[test]
fn crowd_entry_budgets_and_compute_mass() {
    let bench = Bench::new();
    let people = entrants(&bench, 8, POT_ID, 10);
    let all: Vec<&Entrant> = people.iter().collect();
    let pot = bench.pot(0, 0);
    for n in [1usize, 4, 8] {
        let base = merge_tx(&bench, &pot, 1_000_000_000, 1, &all[..n], 0, None);
        let try_with = |pot_b: u8, t_b: u8| {
            let mut legs = base.legs.clone();
            legs[0].sigop = pot_b;
            for l in legs.iter_mut().skip(1) { l.sigop = t_b; }
            (execute(0, &legs, &base.outputs).is_ok(), legs)
        };
        let t_b = (1u8..=40).find(|b| try_with(160, *b).0).expect("ticket budget");
        let pot_b = (1u8..=160).find(|b| try_with(*b, t_b).0).expect("pot budget");
        let (_, legs) = try_with(pot_b, t_b);
        let (storage, compute) = masses(0, &legs, &base.outputs);
        eprintln!("BUDGET merge of {n}: pot {pot_b}, each entry {t_b}; storage {storage}, compute {compute}");
        assert!(compute <= 100_000, "compute mass {compute} over 100,000");
    }
}
