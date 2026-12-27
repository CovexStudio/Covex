//! Run one script on the v2.0.1 engine with covenants enabled.
//!
//! `toccata-exec standalone <script-hex>`
//! `toccata-exec p2sh <redeem-hex> <satisfier-hex>`
//! `toccata-exec singlesig <redeem-hex> <secret-hex>`
//! `toccata-exec hashlock <redeem-hex> <secret-hex> <preimage-hex>`
//! `toccata-exec timelock <redeem-hex> <secret-hex> <lock-time-le64-hex>`
//! `toccata-exec csv <redeem-hex> <secret-hex> <sequence-le64-hex>`
//! `toccata-exec htlc <redeem-hex> <secret-hex> <lock-time-le64-hex> <branch-byte> <preimage-hex>`
//! `toccata-exec channel <redeem-hex> <p1-secret-hex> <p2-secret-hex> <lock-time-le64-hex> <branch-byte>`
//! `toccata-exec deadman <redeem-hex> <secret-hex> <lock-time-le64-hex> <branch-byte>`
//! `toccata-exec binary <redeem-hex> <secret-hex> <sequence-le64-hex> <branch-byte> <preimage-hex>`
//! `toccata-exec witness <redeem-hex> <lock-le64-hex> <seq-le64-hex> <sigop-byte-hex> (sig:<32-byte-secret-hex>|push:<data-hex>)...`
//! `toccata-exec keep <redeem-hex> <secret-hex> <fee-le64-hex> <shape-byte>`
//! `toccata-exec whitelist <redeem-hex> <secret-hex> <fee-le64-hex> <recipient-32-hex> <shape-byte>`
//!
//! `keep` spends a refreshing lock. Input is 1 KAS. Shape 0 continues to the
//! same script at input minus fee. Shape 1 redirects. Shape 2 lowers the output
//! by one sompi. Shape 3 adds a second output. Phase 1 modes are unchanged.
//! `whitelist` spends a pay list. Shape 0 pays the recipient the input minus
//! the fee. Shape 1 lowers that output by one sompi. Shape 2 adds a second output.
//! `pari-settle` spends one ticket of a parimutuel redeem. Stakes are concatenated
//! little-endian amounts. Each output is an amount then a 32-byte key.
//! `pari-refund` spends the relative-lock arm.
//! `winner` spends a winner-bound redeem. An empty secret is the unsigned form.
//! Shape 0 pays the recipient. Shape 1 lowers that output by one sompi. Shape 2
//! adds a second output. Shape 3 adds a second input.
//! `escrow` spends an escrow-bound redeem. Branch 0 pays party A, branch 1 pays
//! party B, and branch 2 is the relative-lock refund. Shape 0 pays the recipient.
//! Shape 1 lowers that output by one sompi. Shape 2 adds a second output. Shape 3
//! adds a second input. The refund arm does not bind its output.
//! `replay` executes one input of a caller-supplied transaction. The blob layout
//! is documented on `execute_replay`. Outputs carry no covenant.
//! `witness` pushes each item in order on the version-0 template shape.
//! `sig:` signs that secret for the lock time, sequence, and sigop in this
//! command. `push:` is a direct data push (a preimage or a dispatch tag).
//! The Phase 1 modes keep their own witness layouts.
//!
//! Exit 0 when the engine accepts the script. Exit 1 and print the engine
//! error otherwise. Nothing is broadcast.
//!
//! `sim-satisfier <redeem-hex> <32-byte-secret-hex>` prints the witness prefix
//! `execute_p2sh` checks for that pair. It does not spend and it is not an API mode.

#[path = "toccata-exec/genesis.rs"]
mod genesis;
#[path = "toccata-exec/joined.rs"]
mod joined;

fn estimate_compute(script: &[u8], args: &mut impl Iterator<Item = String>) -> Result<(), String> {
    let witness = decode_hex(&args.next().unwrap_or_default())?;
    if args.next().is_some() || script.is_empty() {
        return Err("estimate-compute expects a redeem and an optional synthetic satisfier".into());
    }
    let estimate = covex_toccata_engine::estimate_simulation(script, &witness)?;
    let warning = estimate.used_sig_ops > 15 || estimate.scanned_sig_ops > 15;
    println!(
        r#"{{"script_units":{},"compute_budget":{},"used_sig_ops":{},"scanned_sig_ops":{},"sig_ops_warning":{},"compute_budget_max":{}}}"#,
        estimate.script_units, estimate.compute_budget, estimate.used_sig_ops,
        estimate.scanned_sig_ops, warning, u16::MAX,
    );
    Ok(())
}

fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0xf) as usize] as char);
    }
    out
}

fn covenant_shape(
    script: &[u8],
    args: &mut impl Iterator<Item = String>,
    spend: bool,
) -> Result<(), String> {
    let witness = if spend {
        decode_hex(&args.next().unwrap_or_default())?
    } else {
        Vec::new()
    };
    let id_hex = args.next().unwrap_or_default();
    let input_hex = args.next().unwrap_or_default();
    let lock_hex = args.next().unwrap_or_default();
    let version_hex = args.next().unwrap_or_default();
    let mut outputs = Vec::new();
    while let Some(value_hex) = args.next() {
        let redeem_hex = args.next().unwrap_or_default();
        match (decode_hex(&value_hex)?, decode_hex(&redeem_hex)?) {
            (value, redeem) if value.len() == 8 => {
                let mut raw = [0u8; 8];
                raw.copy_from_slice(&value);
                outputs.push(covex_toccata_engine::CovenantOutput {
                    redeem,
                    value: u64::from_le_bytes(raw),
                });
            }
            _ => return Err("each output amount is 8 little-endian bytes".to_string()),
        }
    }
    let (id, input, lock, version_raw) = (
        decode_hex(&id_hex)?,
        decode_hex(&input_hex)?,
        decode_hex(&lock_hex)?,
        decode_hex(&version_hex)?,
    );
    if id.len() != 32 || input.len() != 8 || lock.len() != 8 || version_raw.len() != 2 {
        return Err("covenant id must be 32 bytes, the input amount and lock time 8 little-endian bytes, and the version 2 little-endian bytes".to_string());
    }
    let mut covenant_id = [0u8; 32];
    covenant_id.copy_from_slice(&id);
    let mut raw = [0u8; 8];
    raw.copy_from_slice(&input);
    let input_value = u64::from_le_bytes(raw);
    raw.copy_from_slice(&lock);
    let lock_time = u64::from_le_bytes(raw);
    let version = u16::from_le_bytes([version_raw[0], version_raw[1]]);
    if version > 1 {
        return Err("transaction version must be 0 or 1".to_string());
    }
    if spend {
        return covex_toccata_engine::execute_covenant_tx(
            covenant_id,
            covex_toccata_engine::CovenantLeg {
                redeem: script.to_vec(),
                witness,
                value: input_value,
            },
            lock_time,
            version,
            &outputs,
        );
    }
    let hash = covex_toccata_engine::covenant_sighash(covenant_id, script, input_value, lock_time, version, &outputs)?;
    println!("{}", encode_hex(&hash));
    Ok(())
}

fn decode_hex(s: &str) -> Result<Vec<u8>, String> {
    if !s.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("expected hexadecimal bytes".to_string());
    }
    if s.len() % 2 != 0 {
        return Err("hex length must be even".to_string());
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|e| e.to_string()))
        .collect()
}

fn parse_le64_list(raw: &[u8], what: &str) -> Result<Vec<u64>, String> {
    if raw.is_empty() || raw.len() % 8 != 0 {
        return Err(format!("{what} must be a non-empty list of 8-byte values"));
    }
    Ok(raw
        .chunks(8)
        .map(|chunk| {
            let mut bytes = [0u8; 8];
            bytes.copy_from_slice(chunk);
            u64::from_le_bytes(bytes)
        })
        .collect())
}

fn parse_pari_outputs(raw: &[u8]) -> Result<Vec<covex_toccata_engine::PariOutput>, String> {
    if raw.is_empty() || raw.len() % 40 != 0 {
        return Err("each output is 8 amount bytes then a 32-byte key".to_string());
    }
    Ok(raw
        .chunks(40)
        .map(|chunk| {
            let mut amount = [0u8; 8];
            let mut key = [0u8; 32];
            amount.copy_from_slice(&chunk[..8]);
            key.copy_from_slice(&chunk[8..]);
            covex_toccata_engine::PariOutput {
                value: u64::from_le_bytes(amount),
                xonly: key,
            }
        })
        .collect())
}

fn parse_le64(hex: &str, what: &str) -> Result<u64, String> {
    let raw = decode_hex(hex)?;
    if raw.len() != 8 {
        return Err(format!("{what} must be 8 little-endian bytes"));
    }
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&raw);
    Ok(u64::from_le_bytes(bytes))
}

fn parse_witness(redeem: &[u8], args: &mut impl Iterator<Item = String>) -> Result<(), String> {
    let lock_hex = args.next().unwrap_or_default();
    let seq_hex = args.next().unwrap_or_default();
    let sigop_hex = args.next().unwrap_or_default();
    let lock_time = parse_le64(&lock_hex, "lock time")?;
    let sequence = parse_le64(&seq_hex, "sequence")?;
    let sigop_raw = decode_hex(&sigop_hex)?;
    if sigop_raw.len() != 1 {
        return Err("sigop must be one byte".to_string());
    }
    let mut items = Vec::new();
    for raw in args {
        if let Some(hex) = raw.strip_prefix("sig:") {
            let secret = decode_hex(hex)?;
            if secret.len() != 32 {
                return Err("sig item must be 32 bytes".to_string());
            }
            let mut key = [0u8; 32];
            key.copy_from_slice(&secret);
            items.push(covex_toccata_engine::WitnessItem::Sig(key));
        } else if let Some(hex) = raw.strip_prefix("push:") {
            let data = decode_hex(hex)?;
            items.push(covex_toccata_engine::WitnessItem::Data(data));
        } else {
            return Err("witness item must start with sig: or push:".to_string());
        }
    }
    covex_toccata_engine::execute_ordered_witness(redeem, lock_time, sequence, sigop_raw[0], &items)
}

// A zero-fee shape can be inspected for historical comparisons. It is
// never eligible for a network operation.
fn reviewed_fee(input: u64, outputs: &[covex_toccata_engine::CovenantOutput]) -> Result<u64, String> {
    use kaspa_consensus_core::constants::MAX_SOMPI;
    if !(1..=MAX_SOMPI).contains(&input) || !(1..=8).contains(&outputs.len()) {
        return Err("invalid covenant input or output count".into());
    }
    outputs.iter().try_fold(input, |remaining, output| {
        if output.value == 0 || output.redeem.is_empty() {
            return Err("each output needs a positive amount and a redeem".into());
        }
        remaining.checked_sub(output.value).ok_or_else(|| "outputs exceed the input".to_string())
    })
}

fn continuation_approval(reader: impl std::io::Read) -> Result<([u8; 32], [u8; 64]), String> {
    use std::io::Read;
    // Read exactly one fixed-size approval. Never accept a secret key, invent
    // an identity, or place the external signature in the command line.
    let mut bytes = Vec::new();
    reader.take(97).read_to_end(&mut bytes).map_err(|_| "could not read approval")?;
    if bytes.len() != 96 {
        return Err("continuation requires the 32-byte public key and 64-byte signature on stdin".into());
    }
    let mut pubkey = [0; 32];
    let mut signature = [0; 64];
    pubkey.copy_from_slice(&bytes[..32]);
    signature.copy_from_slice(&bytes[32..]);
    secp256k1::XOnlyPublicKey::from_slice(&pubkey).map_err(|_| "invalid approval public key")?;
    Ok((pubkey, signature))
}

fn covenant_submit(redeem: &[u8], args: &mut impl Iterator<Item = String>, open_socket: bool) -> Result<(), String> {
    let url = args.next().unwrap_or_default();
    let version_hex = args.next().unwrap_or_default();
    let pubkey_hex = args.next().unwrap_or_default();
    let signature_hex = args.next().unwrap_or_default();
    let outpoint_hex = args.next().unwrap_or_default();
    let input_hex = args.next().unwrap_or_default();
    let lock_hex = args.next().unwrap_or_default();
    let covenant_hex = args.next().unwrap_or_default();
    let version_raw = decode_hex(&version_hex)?;
    let pubkey_raw = decode_hex(&pubkey_hex)?;
    let signature_raw = decode_hex(&signature_hex)?;
    let outpoint_raw = decode_hex(&outpoint_hex)?;
    let input_raw = decode_hex(&input_hex)?;
    let lock_raw = decode_hex(&lock_hex)?;
    let covenant_raw = decode_hex(&covenant_hex)?;
    if version_raw.len() != 2 || pubkey_raw.len() != 32 || signature_raw.len() != 64 || outpoint_raw.len() != 32 || input_raw.len() != 8 || lock_raw.len() != 8 || covenant_raw.len() != 32 {
        return Err("covenant-submit wants a websocket url, version, 32-byte pubkey, 64-byte signature, 32-byte outpoint, input amount, lock time, and 32-byte covenant id".to_string());
    }
    let version = u16::from_le_bytes([version_raw[0], version_raw[1]]);
    let mut pubkey = [0u8; 32];
    pubkey.copy_from_slice(&pubkey_raw);
    let mut signature = [0u8; 64];
    signature.copy_from_slice(&signature_raw);
    let mut outpoint = [0u8; 32];
    outpoint.copy_from_slice(&outpoint_raw);
    let mut wide = [0u8; 8];
    wide.copy_from_slice(&input_raw);
    let input_value = u64::from_le_bytes(wide);
    wide.copy_from_slice(&lock_raw);
    let lock_time = u64::from_le_bytes(wide);
    let mut covenant_id = [0u8; 32];
    covenant_id.copy_from_slice(&covenant_raw);
    let rest: Vec<String> = args.collect();
    let mut witness = Vec::new();
    let mut cursor = 0;
    if rest.first().is_some_and(|item| item.starts_with("wit:")) {
        witness = decode_hex(rest[0].trim_start_matches("wit:"))?;
        cursor = 1;
    }
    let mut outputs = Vec::new();
    while cursor < rest.len() {
        let value_hex = &rest[cursor];
        let redeem_hex = rest.get(cursor + 1).map(String::as_str).unwrap_or("");
        cursor += 2;
        let (value, out_redeem) = match (decode_hex(value_hex), decode_hex(redeem_hex)) {
            (Ok(value), Ok(out_redeem)) if value.len() == 8 => (value, out_redeem),
            _ => return Err("each output amount is 8 little-endian bytes".to_string()),
        };
        let mut raw = [0u8; 8];
        raw.copy_from_slice(&value);
        outputs.push(covex_toccata_engine::CovenantOutput {
            redeem: out_redeem,
            value: u64::from_le_bytes(raw),
        });
    }
    let fee = reviewed_fee(input_value, &outputs)?;
    if open_socket && fee == 0 {
        return Err("a covenant transaction must leave a fee".into());
    }
    let seen = covex_toccata_engine::inspect_covenant_output(
        covenant_id,
        redeem,
        input_value,
        lock_time,
        version,
        outpoint,
        &outputs,
        Some(&pubkey),
        Some(&signature),
    )?;
    if !open_socket {
        println!("sighash={}", hex_of(&seen.sighash));
        println!("covenant_id={}", hex_of(&seen.covenant_id));
        println!("signature_matches={}", seen.signature_matches);
        println!("may_submit={}", seen.may_submit && fee > 0 && seen.covenant_id == covenant_id);
        println!("simulation_outpoint={}", seen.simulation_outpoint);
        return Ok(());
    }
    if seen.covenant_id != covenant_id {
        return Err("the reviewed covenant id differs from the derived id".into());
    }
    covex_toccata_engine::submit_guard(seen.version, seen.signature_matches, &seen.outpoint, &url)?;
    let rpc = covex_toccata_engine::prepare_covenant_rpc_with_witness(
        covenant_id,
        redeem,
        input_value,
        lock_time,
        version,
        outpoint,
        &outputs,
        &pubkey,
        &signature,
        &url,
        &witness,
    )?;
    // prepare_covenant_rpc already ran the guard. A socket opens only here.
    let id = submit_prepared(&url, rpc)?;
    println!("{id}");
    Ok(())
}

fn hex_of(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0xf) as usize] as char);
    }
    out
}

fn covenant_continue(redeem: &[u8], args: &mut impl Iterator<Item = String>, open_socket: bool) -> Result<(), String> {
    let url = args.next().unwrap_or_default();
    let outpoint_hex = args.next().unwrap_or_default();
    let input_hex = args.next().unwrap_or_default();
    let lock_hex = args.next().unwrap_or_default();
    let covenant_hex = args.next().unwrap_or_default();
    let witness_hex = args.next().unwrap_or_default();
    let value_hex = args.next().unwrap_or_default();
    let output_hex = args.next().unwrap_or_default();
    let outpoint_raw = decode_hex(&outpoint_hex)?;
    let input_raw = decode_hex(&input_hex)?;
    let lock_raw = decode_hex(&lock_hex)?;
    let covenant_raw = decode_hex(&covenant_hex)?;
    let witness = decode_hex(witness_hex.trim_start_matches("wit:"))?;
    let value_raw = decode_hex(&value_hex)?;
    let output_redeem = decode_hex(&output_hex)?;
    if outpoint_raw.len() != 32 || input_raw.len() != 8 || lock_raw.len() != 8 || covenant_raw.len() != 32 || value_raw.len() != 8 || output_redeem.is_empty() || witness.is_empty() {
        return Err("covenant-continue wants a url, 32-byte outpoint, input amount, lock time, 32-byte covenant id, witness, output amount, and output redeem".to_string());
    }
    let mut outpoint = [0u8; 32];
    outpoint.copy_from_slice(&outpoint_raw);
    let mut covenant_id = [0u8; 32];
    covenant_id.copy_from_slice(&covenant_raw);
    let mut wide = [0u8; 8];
    wide.copy_from_slice(&input_raw);
    let input_value = u64::from_le_bytes(wide);
    wide.copy_from_slice(&lock_raw);
    let lock_time = u64::from_le_bytes(wide);
    wide.copy_from_slice(&value_raw);
    let output_value = u64::from_le_bytes(wide);
    let outputs = vec![covex_toccata_engine::CovenantOutput { redeem: output_redeem, value: output_value }];
    let fee = reviewed_fee(input_value, &outputs)?;
    if open_socket && fee == 0 {
        return Err("a continuation must leave a fee".into());
    }
    if args.next().is_some() {
        return Err("unexpected continuation argument".into());
    }
    let seen = covex_toccata_engine::inspect_continuation_output(
        covenant_id, redeem, input_value, lock_time, 1, outpoint, &outputs, None, None,
    )?;
    if !open_socket {
        println!("sighash={}", hex_of(&seen.sighash));
        println!("covenant_id={}", hex_of(&seen.covenant_id));
        println!("continuation=true");
        println!("may_submit=false");
        return Ok(());
    }
    let trimmed = url.trim();
    if !(trimmed.starts_with("ws://") || trimmed.starts_with("wss://")) {
        return Err("the node url must be an explicit websocket url".to_string());
    }
    let (pubkey, signature) = continuation_approval(std::io::stdin().lock())?;
    let rpc = covex_toccata_engine::prepare_continuation_rpc(
        covenant_id, redeem, input_value, lock_time, 1, outpoint, &outputs, &pubkey, &signature, trimmed, &witness,
    )?;
    let id = submit_prepared(trimmed, rpc)?;
    println!("{id}");
    Ok(())
}

fn covenant_exit(redeem: &[u8], args: &mut impl Iterator<Item = String>) -> Result<(), String> {
    let url = args.next().unwrap_or_default();
    let outpoint_hex = args.next().unwrap_or_default();
    let value_hex = args.next().unwrap_or_default();
    let script_hex = args.next().unwrap_or_default();
    let witness_hex = args.next().unwrap_or_default();
    let trimmed = url.trim();
    if !(trimmed.starts_with("ws://") || trimmed.starts_with("wss://")) {
        return Err("the node url must be an explicit websocket url".to_string());
    }
    let outpoint_raw = decode_hex(&outpoint_hex)?;
    let value_raw = decode_hex(&value_hex)?;
    let plain = decode_hex(&script_hex)?;
    let witness = decode_hex(witness_hex.trim_start_matches("wit:"))?;
    if outpoint_raw.len() != 32 || value_raw.len() != 8 || plain.is_empty() || witness.is_empty() {
        return Err("covenant-exit wants a websocket url, 32-byte outpoint, output amount, plain script, and witness".to_string());
    }
    let mut outpoint = [0u8; 32];
    outpoint.copy_from_slice(&outpoint_raw);
    let mut wide = [0u8; 8];
    wide.copy_from_slice(&value_raw);
    let rpc = covex_toccata_engine::prepare_plain_exit_rpc(
        redeem,
        &witness,
        outpoint,
        &plain,
        u64::from_le_bytes(wide),
    )?;
    let id = submit_prepared(trimmed, rpc)?;
    println!("{id}");
    Ok(())
}

fn submit_prepared(url: &str, tx: kaspa_rpc_core::RpcTransaction) -> Result<String, String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|err| err.to_string())?;
    runtime.block_on(async move {
        use kaspa_rpc_core::api::rpc::RpcApi;
        use kaspa_wrpc_client::client::{ConnectOptions, ConnectStrategy};
        use kaspa_wrpc_client::{KaspaRpcClient, WrpcEncoding};
        use std::time::Duration;
        let client = KaspaRpcClient::new(WrpcEncoding::Borsh, Some(url), None, None, None)
            .map_err(|err| err.to_string())?;
        let options = ConnectOptions {
            block_async_connect: true,
            connect_timeout: Some(Duration::from_secs(5)),
            strategy: ConnectStrategy::Fallback,
            ..Default::default()
        };
        client.connect(Some(options)).await.map_err(|err| err.to_string())?;
        let id = client.submit_transaction(tx, false).await.map_err(|err| err.to_string())?;
        Ok(id.to_string())
    })
}

fn output_authorizing_input(tx: &kaspa_rpc_core::RpcTransaction, index: u32) -> Option<u16> {
    tx.outputs.get(index as usize)?.covenant.as_ref().map(|binding| binding.0.authorizing_input)
}

fn optional_authorizing_input(tx: &kaspa_rpc_core::RpcOptionalTransaction, index: u32) -> Option<u16> {
    let output = tx.outputs.get(index as usize)?;
    let binding = output.covenant.as_ref()?.0.as_ref()?;
    Some(binding.0.authorizing_input)
}

async fn find_authorizing_input(
    client: &kaspa_wrpc_client::KaspaRpcClient,
    txid: &str,
    index: u32,
    daa_score: u64,
) -> Option<u16> {
    use kaspa_rpc_core::api::rpc::RpcApi;
    let want = txid.to_ascii_lowercase();
    let hash = want.parse::<kaspa_rpc_core::RpcHash>().ok()?;
    if let Ok(entry) = client.get_mempool_entry(hash, false, false).await {
        if let Some(input) = output_authorizing_input(&entry.transaction, index) {
            return Some(input);
        }
    }
    let sink = client.get_sink().await.ok()?;
    let mut cursor = sink.sink;
    let mut start = cursor;
    let floor = daa_score.saturating_sub(128);
    for _ in 0..200 {
        let block = client.get_block(cursor, false).await.ok()?;
        start = cursor;
        if block.header.daa_score <= floor {
            break;
        }
        let parent = block.verbose_data.as_ref()?.selected_parent_hash;
        if parent == cursor {
            break;
        }
        cursor = parent;
    }
    let chain = client
        .get_virtual_chain_from_block_v2(start, Some(kaspa_rpc_core::RpcDataVerbosityLevel::Low), None)
        .await
        .ok()?;
    for group in chain.chain_block_accepted_transactions.iter() {
        for tx in &group.accepted_transactions {
            let id = tx
                .verbose_data
                .as_ref()
                .and_then(|verbose| verbose.transaction_id)
                .map(|id| id.to_string());
            if id.as_deref() == Some(want.as_str()) {
                return optional_authorizing_input(tx, index);
            }
        }
    }
    None
}

fn utxo_record(url: &str, address: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("ws://") || trimmed.starts_with("wss://")) {
        return Err("the node url must be an explicit websocket url".to_string());
    }
    let addr = kaspa_rpc_core::RpcAddress::try_from(address.trim().to_string()).map_err(|err| err.to_string())?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|err| err.to_string())?;
    let lines = runtime.block_on(async move {
        use kaspa_rpc_core::api::rpc::RpcApi;
        use kaspa_wrpc_client::client::{ConnectOptions, ConnectStrategy};
        use kaspa_wrpc_client::{KaspaRpcClient, WrpcEncoding};
        use std::time::Duration;
        let client = KaspaRpcClient::new(WrpcEncoding::Borsh, Some(trimmed), None, None, None)
            .map_err(|err| err.to_string())?;
        let options = ConnectOptions {
            block_async_connect: true,
            connect_timeout: Some(Duration::from_secs(5)),
            strategy: ConnectStrategy::Fallback,
            ..Default::default()
        };
        client.connect(Some(options)).await.map_err(|err| err.to_string())?;
        let rows = client.get_utxos_by_addresses(vec![addr]).await.map_err(|err| err.to_string())?;
        let mut out = String::new();
        for row in rows {
            let txid = row.outpoint.transaction_id.to_string();
            let id = row.utxo_entry.covenant_id.map(|hash| hash.to_string());
            let authorizing = if id.is_some() {
                find_authorizing_input(&client, &txid, row.outpoint.index, row.utxo_entry.block_daa_score).await
            } else {
                None
            };
            out.push_str(&covex_toccata_engine::format_utxo_covenant_line(
                &txid,
                row.outpoint.index,
                id.as_deref(),
                authorizing,
            ));
            out.push('\n');
        }
        Ok::<String, String>(out)
    })?;
    print!("{lines}");
    Ok(())
}

fn main() {
    let mut args = std::env::args().skip(1);
    let mode = args.next().unwrap_or_else(|| {
        eprintln!("usage: toccata-exec standalone <script-hex> | p2sh <redeem-hex> <satisfier-hex> | singlesig <redeem-hex> <secret-hex> | hashlock <redeem-hex> <secret-hex> <preimage-hex> | timelock <redeem-hex> <secret-hex> <lock-time-le64-hex> | csv <redeem-hex> <secret-hex> <sequence-le64-hex> | htlc <redeem-hex> <secret-hex> <lock-time-le64-hex> <branch-byte> <preimage-hex> | channel <redeem-hex> <p1-secret-hex> <p2-secret-hex> <lock-time-le64-hex> <branch-byte> | deadman <redeem-hex> <secret-hex> <lock-time-le64-hex> <branch-byte> | binary <redeem-hex> <secret-hex> <sequence-le64-hex> <branch-byte> <preimage-hex> | witness <redeem-hex> <lock-le64-hex> <seq-le64-hex> <sigop-byte-hex> (sig:<32-byte-secret-hex>|push:<data-hex>)... | keep <redeem-hex> <secret-hex> <fee-le64-hex> <shape-byte> | whitelist <redeem-hex> <secret-hex> <fee-le64-hex> <recipient-32-hex> <shape-byte>");
        std::process::exit(2);
    });
    if mode == "genesis-deploy" {
        if args.next().is_some() {
            std::process::exit(2);
        }
        match genesis::read(std::io::stdin().lock()) {
            Ok(body) => println!("{body}"),
            Err(reason) => {
                eprintln!("{reason}");
                std::process::exit(1);
            }
        }
        return;
    }
    if mode == "utxo-record" {
        let url = args.next().unwrap_or_default();
        let address = args.next().unwrap_or_default();
        if let Err(err) = utxo_record(&url, &address) {
            eprintln!("{err}");
            std::process::exit(1);
        }
        return;
    }
    let script_hex = args.next().unwrap_or_else(|| {
        eprintln!("missing script hex");
        std::process::exit(2);
    });
    let script = match decode_hex(&script_hex) {
        Ok(b) => b,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(2);
        }
    };
    let flags = covex_toccata_engine::post_toccata_flags();
    let result = match mode.as_str() {
        "equal-inputs" => joined::equal_inputs(&script, &mut args),
        "joined-inputs" => joined::joined_inputs(&script, &mut args),
        "estimate-compute" => estimate_compute(&script, &mut args),
        "standalone" => covex_toccata_engine::execute_standalone(&script, flags),
        "covenant" => {
            let witness_hex = args.next().unwrap_or_default();
            let output_hex = args.next().unwrap_or_default();
            let id_hex = args.next().unwrap_or_default();
            match (decode_hex(&witness_hex), decode_hex(&output_hex), decode_hex(&id_hex)) {
                (Ok(witness), Ok(output_redeem), Ok(id)) if id.len() == 32 => {
                    let mut covenant_id = [0u8; 32];
                    covenant_id.copy_from_slice(&id);
                    covex_toccata_engine::execute_covenant(
                        covenant_id,
                        covex_toccata_engine::CovenantLeg {
                            redeem: script.clone(),
                            witness,
                            value: 1_000,
                        },
                        output_redeem,
                        1_000,
                    )
                }
                (Ok(_), Ok(_), Ok(_)) => Err("covenant id must be 32 bytes".to_string()),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => Err(e),
            }
        }
        "covenant-plan" => covenant_submit(&script, &mut args, false),
        "covenant-submit" => covenant_submit(&script, &mut args, true),
        "covenant-exit" => covenant_exit(&script, &mut args),
        "covenant-continue-plan" => covenant_continue(&script, &mut args, false),
        "covenant-continue" => covenant_continue(&script, &mut args, true),
        "covenant-sighash" => covenant_shape(&script, &mut args, false),
        "covenant-spend" => covenant_shape(&script, &mut args, true),
        "amount-pair" => {
            let witness_hex = args.next().unwrap_or_default();
            let amount_hex = args.next().unwrap_or_default();
            match (decode_hex(&witness_hex), decode_hex(&amount_hex)) {
                (Ok(witness), Ok(amount)) if !amount.is_empty() => {
                    covex_toccata_engine::execute_amount_pair(&script, &witness, &amount)
                }
                (Ok(_), Ok(_)) => Err("the amount-state redeem is missing".to_string()),
                (Err(err), _) | (_, Err(err)) => Err(err),
            }
        }
        "p2sh" => {
            let sat_hex = args.next().unwrap_or_default();
            match decode_hex(&sat_hex) {
                Ok(sat) => covex_toccata_engine::execute_p2sh(&script, &sat, flags),
                Err(e) => Err(e),
            }
        }
        "sim-satisfier" => {
            let secret_hex = args.next().unwrap_or_default();
            match decode_hex(&secret_hex) {
                Ok(raw) if raw.len() == 32 => {
                    let mut secret = [0u8; 32];
                    secret.copy_from_slice(&raw);
                    match covex_toccata_engine::sim_schnorr_satisfier(&script, &secret) {
                        Ok(sat) => {
                            println!("{}", encode_hex(&sat));
                            Ok(())
                        }
                        Err(e) => Err(e),
                    }
                }
                Ok(_) => Err("secret must be 32 bytes".to_string()),
                Err(e) => Err(e),
            }
        }
        "singlesig" => {
            let secret_hex = args.next().unwrap_or_default();
            match decode_hex(&secret_hex) {
                Ok(raw) if raw.len() == 32 => {
                    let mut secret = [0u8; 32];
                    secret.copy_from_slice(&raw);
                    covex_toccata_engine::execute_template_singlesig(&script, &secret)
                }
                Ok(_) => Err("secret must be 32 bytes".to_string()),
                Err(e) => Err(e),
            }
        }
        "hashlock" => {
            let secret_hex = args.next().unwrap_or_default();
            let preimage_hex = args.next().unwrap_or_default();
            match (decode_hex(&secret_hex), decode_hex(&preimage_hex)) {
                (Ok(raw), Ok(preimage)) if raw.len() == 32 => {
                    let mut secret = [0u8; 32];
                    secret.copy_from_slice(&raw);
                    covex_toccata_engine::execute_template_hashlock(&script, &secret, &preimage)
                }
                (Ok(_), Ok(_)) => Err("secret must be 32 bytes".to_string()),
                (Err(e), _) | (_, Err(e)) => Err(e),
            }
        }
        "timelock" => {
            let secret_hex = args.next().unwrap_or_default();
            let lock_hex = args.next().unwrap_or_default();
            match (decode_hex(&secret_hex), decode_hex(&lock_hex)) {
                (Ok(raw), Ok(lock)) if raw.len() == 32 && lock.len() == 8 => {
                    let mut secret = [0u8; 32];
                    secret.copy_from_slice(&raw);
                    let mut bytes = [0u8; 8];
                    bytes.copy_from_slice(&lock);
                    covex_toccata_engine::execute_template_timelock(
                        &script,
                        &secret,
                        u64::from_le_bytes(bytes),
                    )
                }
                (Ok(_), Ok(_)) => Err("secret must be 32 bytes and lock time 8 little-endian bytes".to_string()),
                (Err(e), _) | (_, Err(e)) => Err(e),
            }
        }
        "csv" => {
            let secret_hex = args.next().unwrap_or_default();
            let seq_hex = args.next().unwrap_or_default();
            match (decode_hex(&secret_hex), decode_hex(&seq_hex)) {
                (Ok(raw), Ok(seq)) if raw.len() == 32 && seq.len() == 8 => {
                    let mut secret = [0u8; 32];
                    secret.copy_from_slice(&raw);
                    let mut bytes = [0u8; 8];
                    bytes.copy_from_slice(&seq);
                    covex_toccata_engine::execute_template_relative_timelock(
                        &script,
                        &secret,
                        u64::from_le_bytes(bytes),
                    )
                }
                (Ok(_), Ok(_)) => Err("secret must be 32 bytes and sequence 8 little-endian bytes".to_string()),
                (Err(e), _) | (_, Err(e)) => Err(e),
            }
        }
        "htlc" => {
            let secret_hex = args.next().unwrap_or_default();
            let lock_hex = args.next().unwrap_or_default();
            let branch_hex = args.next().unwrap_or_default();
            let preimage_hex = args.next().unwrap_or_default();
            match (
                decode_hex(&secret_hex),
                decode_hex(&lock_hex),
                decode_hex(&branch_hex),
                decode_hex(&preimage_hex),
            ) {
                (Ok(raw), Ok(lock), Ok(branch), Ok(preimage))
                    if raw.len() == 32 && lock.len() == 8 && branch.len() == 1 && branch[0] <= 1 =>
                {
                    let mut secret = [0u8; 32];
                    secret.copy_from_slice(&raw);
                    let mut bytes = [0u8; 8];
                    bytes.copy_from_slice(&lock);
                    covex_toccata_engine::execute_template_htlc(
                        &script,
                        &secret,
                        u64::from_le_bytes(bytes),
                        branch[0] == 1,
                        &preimage,
                    )
                }
                (Ok(_), Ok(_), Ok(_), Ok(_)) => {
                    Err("secret must be 32 bytes, lock time 8 little-endian bytes, and branch one byte 0 or 1".to_string())
                }
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => Err(e),
            }
        }
        "channel" => {
            let p1_hex = args.next().unwrap_or_default();
            let p2_hex = args.next().unwrap_or_default();
            let lock_hex = args.next().unwrap_or_default();
            let branch_hex = args.next().unwrap_or_default();
            match (
                decode_hex(&p1_hex),
                decode_hex(&p2_hex),
                decode_hex(&lock_hex),
                decode_hex(&branch_hex),
            ) {
                (Ok(p1), Ok(p2), Ok(lock), Ok(branch))
                    if p1.len() == 32 && p2.len() == 32 && lock.len() == 8 && branch.len() == 1 && branch[0] <= 1 =>
                {
                    let mut a = [0u8; 32];
                    let mut b = [0u8; 32];
                    a.copy_from_slice(&p1);
                    b.copy_from_slice(&p2);
                    let mut bytes = [0u8; 8];
                    bytes.copy_from_slice(&lock);
                    covex_toccata_engine::execute_template_channel(
                        &script,
                        &a,
                        &b,
                        u64::from_le_bytes(bytes),
                        branch[0] == 1,
                    )
                }
                (Ok(_), Ok(_), Ok(_), Ok(_)) => Err(
                    "each player secret must be 32 bytes, lock time 8 little-endian bytes, and branch one byte 0 or 1"
                        .to_string(),
                ),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => Err(e),
            }
        }
        "deadman" => {
            let secret_hex = args.next().unwrap_or_default();
            let lock_hex = args.next().unwrap_or_default();
            let branch_hex = args.next().unwrap_or_default();
            match (decode_hex(&secret_hex), decode_hex(&lock_hex), decode_hex(&branch_hex)) {
                (Ok(raw), Ok(lock), Ok(branch))
                    if raw.len() == 32 && lock.len() == 8 && branch.len() == 1 && branch[0] <= 1 =>
                {
                    let mut secret = [0u8; 32];
                    secret.copy_from_slice(&raw);
                    let mut bytes = [0u8; 8];
                    bytes.copy_from_slice(&lock);
                    covex_toccata_engine::execute_template_deadman(
                        &script,
                        &secret,
                        u64::from_le_bytes(bytes),
                        branch[0] == 1,
                    )
                }
                (Ok(_), Ok(_), Ok(_)) => {
                    Err("secret must be 32 bytes, lock time 8 little-endian bytes, and branch one byte 0 or 1".to_string())
                }
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => Err(e),
            }
        }
        "binary" => {
            let secret_hex = args.next().unwrap_or_default();
            let seq_hex = args.next().unwrap_or_default();
            let branch_hex = args.next().unwrap_or_default();
            let preimage_hex = args.next().unwrap_or_default();
            match (
                decode_hex(&secret_hex),
                decode_hex(&seq_hex),
                decode_hex(&branch_hex),
                decode_hex(&preimage_hex),
            ) {
                (Ok(raw), Ok(seq), Ok(branch), Ok(preimage))
                    if raw.len() == 32 && seq.len() == 8 && branch.len() == 1 && branch[0] <= 2 =>
                {
                    let mut secret = [0u8; 32];
                    secret.copy_from_slice(&raw);
                    let mut bytes = [0u8; 8];
                    bytes.copy_from_slice(&seq);
                    covex_toccata_engine::execute_template_binary_oracle(
                        &script,
                        &secret,
                        u64::from_le_bytes(bytes),
                        branch[0],
                        &preimage,
                    )
                }
                (Ok(_), Ok(_), Ok(_), Ok(_)) => Err(
                    "secret must be 32 bytes, sequence 8 little-endian bytes, and branch one byte 0, 1, or 2"
                        .to_string(),
                ),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => Err(e),
            }
        }
        "witness" => parse_witness(&script, &mut args),
        "keep" => {
            let secret_hex = args.next().unwrap_or_default();
            let fee_hex = args.next().unwrap_or_default();
            let shape_hex = args.next().unwrap_or_default();
            match (decode_hex(&secret_hex), decode_hex(&fee_hex), decode_hex(&shape_hex)) {
                (Ok(raw), Ok(fee), Ok(shape))
                    if raw.len() == 32 && fee.len() == 8 && shape.len() == 1 && shape[0] <= 3 =>
                {
                    let mut secret = [0u8; 32];
                    secret.copy_from_slice(&raw);
                    let mut fee_bytes = [0u8; 8];
                    fee_bytes.copy_from_slice(&fee);
                    let kind = match shape[0] {
                        0 => covex_toccata_engine::KeepShape::Continuation,
                        1 => covex_toccata_engine::KeepShape::Redirect,
                        2 => covex_toccata_engine::KeepShape::FeeSkim,
                        _ => covex_toccata_engine::KeepShape::ExtraOutput,
                    };
                    covex_toccata_engine::execute_keep(
                        &script,
                        &secret,
                        u64::from_le_bytes(fee_bytes),
                        kind,
                    )
                }
                (Ok(_), Ok(_), Ok(_)) => Err(
                    "secret must be 32 bytes, fee 8 little-endian bytes, and shape one byte 0, 1, 2, or 3"
                        .to_string(),
                ),
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => Err(e),
            }
        }
        "whitelist" => {
            let secret_hex = args.next().unwrap_or_default();
            let fee_hex = args.next().unwrap_or_default();
            let recipient_hex = args.next().unwrap_or_default();
            let shape_hex = args.next().unwrap_or_default();
            match (
                decode_hex(&secret_hex),
                decode_hex(&fee_hex),
                decode_hex(&recipient_hex),
                decode_hex(&shape_hex),
            ) {
                (Ok(raw), Ok(fee), Ok(recipient), Ok(shape))
                    if raw.len() == 32
                        && fee.len() == 8
                        && recipient.len() == 32
                        && shape.len() == 1
                        && shape[0] <= 2 =>
                {
                    let mut secret = [0u8; 32];
                    let mut key = [0u8; 32];
                    let mut fee_bytes = [0u8; 8];
                    secret.copy_from_slice(&raw);
                    key.copy_from_slice(&recipient);
                    fee_bytes.copy_from_slice(&fee);
                    let kind = match shape[0] {
                        0 => covex_toccata_engine::WhitelistShape::Pay(key),
                        1 => covex_toccata_engine::WhitelistShape::FeeSkim(key),
                        _ => covex_toccata_engine::WhitelistShape::ExtraOutput(key),
                    };
                    covex_toccata_engine::execute_whitelist(
                        &script,
                        &secret,
                        u64::from_le_bytes(fee_bytes),
                        kind,
                    )
                }
                (Ok(_), Ok(_), Ok(_), Ok(_)) => Err(
                    "secret and recipient must be 32 bytes, fee 8 little-endian bytes, and shape one byte 0, 1, or 2"
                        .to_string(),
                ),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => Err(e),
            }
        }
        "pari-settle" => {
            let index_hex = args.next().unwrap_or_default();
            let preimage_hex = args.next().unwrap_or_default();
            let stakes_hex = args.next().unwrap_or_default();
            let outputs_hex = args.next().unwrap_or_default();
            match (
                decode_hex(&index_hex),
                decode_hex(&preimage_hex),
                decode_hex(&stakes_hex),
                decode_hex(&outputs_hex),
            ) {
                (Ok(index), Ok(preimage), Ok(stakes), Ok(outputs)) if index.len() == 1 => {
                    match (parse_le64_list(&stakes, "stakes"), parse_pari_outputs(&outputs)) {
                        (Ok(amounts), Ok(paid)) => covex_toccata_engine::execute_parimutuel_settle(
                            &script,
                            index[0] as usize,
                            &preimage,
                            &amounts,
                            &paid,
                        ),
                        (Err(e), _) | (_, Err(e)) => Err(e),
                    }
                }
                (Ok(_), Ok(_), Ok(_), Ok(_)) => Err("input index must be one byte".to_string()),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => Err(e),
            }
        }
        "pari-refund" => {
            let secret_hex = args.next().unwrap_or_default();
            let seq_hex = args.next().unwrap_or_default();
            let input_hex = args.next().unwrap_or_default();
            let output_hex = args.next().unwrap_or_default();
            let recipient_hex = args.next().unwrap_or_default();
            match (
                decode_hex(&secret_hex),
                decode_hex(&seq_hex),
                decode_hex(&input_hex),
                decode_hex(&output_hex),
                decode_hex(&recipient_hex),
            ) {
                (Ok(raw), Ok(seq), Ok(input_amt), Ok(output_amt), Ok(recipient))
                    if raw.len() == 32
                        && seq.len() == 8
                        && input_amt.len() == 8
                        && output_amt.len() == 8
                        && recipient.len() == 32 =>
                {
                    let mut secret = [0u8; 32];
                    let mut key = [0u8; 32];
                    secret.copy_from_slice(&raw);
                    key.copy_from_slice(&recipient);
                    let sequence = {
                        let mut bytes = [0u8; 8];
                        bytes.copy_from_slice(&seq);
                        u64::from_le_bytes(bytes)
                    };
                    let input_sompi = {
                        let mut bytes = [0u8; 8];
                        bytes.copy_from_slice(&input_amt);
                        u64::from_le_bytes(bytes)
                    };
                    let output_value = {
                        let mut bytes = [0u8; 8];
                        bytes.copy_from_slice(&output_amt);
                        u64::from_le_bytes(bytes)
                    };
                    covex_toccata_engine::execute_parimutuel_refund(
                        &script,
                        &secret,
                        sequence,
                        input_sompi,
                        output_value,
                        &key,
                    )
                }
                (Ok(_), Ok(_), Ok(_), Ok(_), Ok(_)) => Err(
                    "secret and recipient must be 32 bytes, and sequence, input, and output must be 8 little-endian bytes"
                        .to_string(),
                ),
                (Err(e), _, _, _, _)
                | (_, Err(e), _, _, _)
                | (_, _, Err(e), _, _)
                | (_, _, _, Err(e), _)
                | (_, _, _, _, Err(e)) => Err(e),
            }
        }
        "winner" => {
            let secret_hex = args.next().unwrap_or_default();
            let fee_hex = args.next().unwrap_or_default();
            let recipient_hex = args.next().unwrap_or_default();
            let shape_hex = args.next().unwrap_or_default();
            match (
                decode_hex(&secret_hex),
                decode_hex(&fee_hex),
                decode_hex(&recipient_hex),
                decode_hex(&shape_hex),
            ) {
                (Ok(raw), Ok(fee), Ok(recipient), Ok(shape))
                    if (raw.is_empty() || raw.len() == 32)
                        && fee.len() == 8
                        && recipient.len() == 32
                        && shape.len() == 1
                        && shape[0] <= 3 =>
                {
                    let secret = if raw.is_empty() {
                        None
                    } else {
                        let mut key = [0u8; 32];
                        key.copy_from_slice(&raw);
                        Some(key)
                    };
                    let mut fee_bytes = [0u8; 8];
                    let mut who = [0u8; 32];
                    fee_bytes.copy_from_slice(&fee);
                    who.copy_from_slice(&recipient);
                    covex_toccata_engine::execute_winner_bound(
                        &script,
                        secret,
                        u64::from_le_bytes(fee_bytes),
                        who,
                        shape[0],
                    )
                }
                (Ok(_), Ok(_), Ok(_), Ok(_)) => Err(
                    "secret must be empty or 32 bytes, fee 8 little-endian bytes, recipient 32 bytes, and shape one byte 0 to 3"
                        .to_string(),
                ),
                (Err(e), _, _, _) | (_, Err(e), _, _) | (_, _, Err(e), _) | (_, _, _, Err(e)) => Err(e),
            }
        }
        "escrow" => {
            let secret_hex = args.next().unwrap_or_default();
            let fee_hex = args.next().unwrap_or_default();
            let sequence_hex = args.next().unwrap_or_default();
            let recipient_hex = args.next().unwrap_or_default();
            let branch_hex = args.next().unwrap_or_default();
            let shape_hex = args.next().unwrap_or_default();
            match (
                decode_hex(&secret_hex),
                decode_hex(&fee_hex),
                decode_hex(&sequence_hex),
                decode_hex(&recipient_hex),
                decode_hex(&branch_hex),
                decode_hex(&shape_hex),
            ) {
                (Ok(raw), Ok(fee), Ok(sequence), Ok(recipient), Ok(branch), Ok(shape))
                    if raw.len() == 32
                        && fee.len() == 8
                        && sequence.len() == 8
                        && recipient.len() == 32
                        && branch.len() == 1
                        && branch[0] <= 2
                        && shape.len() == 1
                        && shape[0] <= 3 =>
                {
                    let mut secret = [0u8; 32];
                    let mut fee_bytes = [0u8; 8];
                    let mut sequence_bytes = [0u8; 8];
                    let mut who = [0u8; 32];
                    secret.copy_from_slice(&raw);
                    fee_bytes.copy_from_slice(&fee);
                    sequence_bytes.copy_from_slice(&sequence);
                    who.copy_from_slice(&recipient);
                    covex_toccata_engine::execute_escrow_bound(
                        &script,
                        &secret,
                        u64::from_le_bytes(fee_bytes),
                        u64::from_le_bytes(sequence_bytes),
                        who,
                        branch[0],
                        shape[0],
                    )
                }
                (Ok(_), Ok(_), Ok(_), Ok(_), Ok(_), Ok(_)) => Err(
                    "secret and recipient must be 32 bytes, fee and sequence 8 little-endian bytes, branch one byte 0 to 2, and shape one byte 0 to 3"
                        .to_string(),
                ),
                (Err(e), _, _, _, _, _)
                | (_, Err(e), _, _, _, _)
                | (_, _, Err(e), _, _, _)
                | (_, _, _, Err(e), _, _)
                | (_, _, _, _, Err(e), _)
                | (_, _, _, _, _, Err(e)) => Err(e),
            }
        }
        "replay" => covex_toccata_engine::execute_replay(&script),
        other => Err(format!("unknown mode {other}")),
    };
    if let Err(e) = result {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod command_tests {
    use super::*;

    #[test]
    fn continuation_has_no_fallback_identity() {
        for size in [0, 1, 32, 64, 95, 96, 97, 4096] {
            assert!(continuation_approval(vec![0xff; size].as_slice()).is_err());
        }
    }

    #[test]
    fn external_amounts_are_bounded_and_exact() {
        let out = |value| covex_toccata_engine::CovenantOutput { redeem: vec![0x51], value };
        assert_eq!(reviewed_fee(12_345_678, &[out(2_341_678), out(10_000_000)]).unwrap(), 4_000);
        assert!(reviewed_fee(12_345_678, &[out(0)]).is_err());
        assert!(reviewed_fee(12_345_678, &[out(12_345_678), out(1)]).is_err());
        assert!(reviewed_fee(12_345_678, &[out(1), out(u64::MAX)]).is_err());
        assert!(reviewed_fee(u64::MAX, &[out(1)]).is_err());
    }
}
