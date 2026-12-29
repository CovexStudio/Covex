//! Stable contract object for one compile.
//!
//! The silverc document stays on the response as `abi`. This object is the
//! shape a page can read without learning either silverc schema. A compile is
//! not an engine run: this module does not set `exec_verified`.

use serde_json::{json, Value};

use crate::disassembler;

/// Covenant id for a p2sh row stored by bare transaction id.
/// A 64-hex id becomes `{txid}:{index}`. Anything else is empty, so a caller
/// cannot invent an id from a label.
pub fn recorded_covenant_id(tx_id: &str, index: u32) -> String {
    let id = tx_id.trim().to_ascii_lowercase();
    if id.len() == 64 && id.chars().all(|c| c.is_ascii_hexdigit()) {
        return format!("{id}:{index}");
    }
    if id.contains(':') {
        let (left, right) = id.split_once(':').unwrap_or(("", ""));
        if left.len() == 64
            && left.chars().all(|c| c.is_ascii_hexdigit())
            && right.chars().all(|c| c.is_ascii_digit())
            && !right.is_empty()
        {
            return id;
        }
    }
    String::new()
}

/// One contract a Studio page can bind buttons to.
///
/// `language` `silverscript` carries a redeem script and its P2SH lock.
/// `covex-dsl` carries the emitted bytecode and no lock: those bytes are not
/// a redeem script. Opcodes are the whole redeem. They are copied onto the
/// single entry when the contract has one entry and the walk completed.
/// Several entries keep that full list on the contract. Each entry also
/// receives its own branch when the redeem is a chain of `OP_DUP`, a 4-byte
/// dispatch tag, `OP_EQUAL`, `OP_IF`, and the tag matches that entry once.
/// Any other shape leaves each entry's `opcodes` null.
///
/// `next_output` is a description of the state prefix, and, when the
/// successor can be named from the source and the current prefix, a built
/// plan. It is present only for a SilverScript redeem whose first byte is
/// `0x6b`, whose state is direct pushes of 1 to 75 bytes, and whose prefix
/// closes on `0x6c`. When the artifact carries a state span, that span must
/// start at offset 1 and stop on the closer. When the entry writes a new
/// state that can be computed, `built` is true, `state_hex` holds those new
/// bytes, and `amount` is a decimal string when the input amount is known.
/// Otherwise `built` stays false, `state_hex` is the current prefix, and
/// there is no amount. The transaction id stays empty. A script without that
/// prefix leaves `next_output` null. `unlock` is a template for the
/// signature-script tail when the dispatch tag is in that tail and every
/// argument is `int`, `bytes`, `pubkey`, or `sig`. A `sig` argument stays
/// off the template. Argument values stay empty. It is not a signature script.
#[derive(Clone, Copy, Default)]
pub struct StableContractOpts<'a> {
    pub source: Option<&'a str>,
    pub input_amount: Option<u64>,
}

pub fn stable_contract(
    language: &str,
    name: &str,
    bytecode: &[u8],
    abi: &Value,
    p2sh_script_hex: Option<&str>,
) -> Value {
    stable_contract_with(
        language,
        name,
        bytecode,
        abi,
        p2sh_script_hex,
        StableContractOpts::default(),
    )
}

pub fn stable_contract_with(
    language: &str,
    name: &str,
    bytecode: &[u8],
    abi: &Value,
    p2sh_script_hex: Option<&str>,
    opts: StableContractOpts<'_>,
) -> Value {
    let (entries, state_layout, refused) = read_abi(abi);
    let script_hex: String = bytecode.iter().map(|b| format!("{b:02x}")).collect();
    let silverscript = language == crate::compiler::LANGUAGE_SILVERSCRIPT && !bytecode.is_empty();
    let walked = if refused.is_some() || bytecode.is_empty() {
        None
    } else {
        let walked = disassembler::disassemble(bytecode, true);
        if walked.error.is_some() {
            None
        } else {
            Some(walked)
        }
    };
    let (opcodes, opcodes_scope) = match &walked {
        Some(walked) => {
            let scope = if entries.len() == 1 {
                "entry"
            } else {
                "contract"
            };
            (Value::Array(opcode_rows(&walked.tokens)), scope)
        }
        None => (Value::Null, "unavailable"),
    };
    let splits = if opcodes_scope == "contract" {
        walked
            .as_ref()
            .and_then(|walked| entry_splits(&entries, &walked.tokens))
    } else {
        None
    };
    let prefix = if silverscript && walked.is_some() {
        state_prefix(bytecode).filter(|item| span_allows(&state_layout, item.closer))
    } else {
        None
    };
    let redeem_hex = if silverscript {
        Value::String(script_hex.clone())
    } else {
        Value::Null
    };
    let script_hash = if silverscript {
        let hash = crate::compiler::blake2b256_hex(bytecode);
        Value::String(hash)
    } else {
        Value::Null
    };
    let lock = if silverscript {
        match p2sh_script_hex.map(str::trim).filter(|hex| !hex.is_empty()) {
            Some(hex) => Value::String(hex.to_string()),
            None => Value::Null,
        }
    } else {
        Value::Null
    };
    let mut shaped = Vec::with_capacity(entries.len());
    for (index, mut entry) in entries.into_iter().enumerate() {
        if opcodes_scope == "entry" {
            entry["opcodes"] = opcodes.clone();
        } else if let Some(rows) = splits.as_ref().and_then(|rows| rows.get(index)) {
            entry["opcodes"] = Value::Array(rows.clone());
        } else {
            entry["opcodes"] = Value::Null;
        }
        entry["next_output"] = entry_next_output(
            &entry,
            prefix.as_ref(),
            &lock,
            &script_hex,
            &state_layout,
            opts,
        );
        shaped.push(entry);
    }
    let mut body = json!({
        "language": language,
        "name": name,
        "redeem_hex": redeem_hex,
        "bytecode_hex": script_hex,
        "script_hash": script_hash,
        "p2sh_script_hex": lock,
        "entries": shaped,
        "opcodes": opcodes,
        "opcodes_scope": opcodes_scope,
        "state_layout": state_layout,
    });
    if let Some(reason) = refused {
        body["refused"] = json!(reason);
    }
    body
}

fn opcode_rows(tokens: &[disassembler::Token]) -> Vec<Value> {
    tokens
        .iter()
        .map(|token| {
            let mut row = json!({
                "offset": token.offset,
                "opcode": format!("{:02x}", token.opcode),
                "name": token.name,
            });
            if let Some(data) = token.data_hex.as_deref() {
                if data.len() <= 16 {
                    row["data_hex"] = json!(data);
                }
            }
            row
        })
        .collect()
}

/// One branch per entry. `None` means the redeem is not a clean dispatcher,
/// so the caller leaves every entry's opcode list empty.
fn entry_splits(entries: &[Value], tokens: &[disassembler::Token]) -> Option<Vec<Vec<Value>>> {
    if entries.len() < 2 {
        return None;
    }
    let mut used = vec![false; tokens.len()];
    let mut rows = Vec::with_capacity(entries.len());
    for entry in entries {
        let tag = entry
            .get("dispatch_tag")
            .and_then(|value| value.as_str())
            .unwrap_or("");
        if tag.len() != 8 {
            return None;
        }
        let (start, end) = find_branch(tokens, tag)?;
        if start >= end || end > tokens.len() {
            return None;
        }
        for taken in &mut used[start..end] {
            if *taken {
                return None;
            }
            *taken = true;
        }
        rows.push(opcode_rows(&tokens[start..end]));
    }
    Some(rows)
}

fn find_branch(tokens: &[disassembler::Token], tag: &str) -> Option<(usize, usize)> {
    let mut found = None;
    for index in 0..tokens.len() {
        if !is_dispatch(tokens, index, tag) {
            continue;
        }
        if found.is_some() {
            return None;
        }
        let end = branch_end(tokens, index + 3)?;
        found = Some((index, end));
    }
    found
}

fn is_dispatch(tokens: &[disassembler::Token], index: usize, tag: &str) -> bool {
    let Some(dup) = tokens.get(index) else {
        return false;
    };
    let Some(push) = tokens.get(index + 1) else {
        return false;
    };
    let Some(equal) = tokens.get(index + 2) else {
        return false;
    };
    let Some(open) = tokens.get(index + 3) else {
        return false;
    };
    dup.opcode == 0x76
        && push.opcode == 0x04
        && push.data_hex.as_deref() == Some(tag)
        && equal.opcode == 0x87
        && open.opcode == 0x63
}

fn branch_end(tokens: &[disassembler::Token], if_index: usize) -> Option<usize> {
    let mut depth = 0i32;
    for (index, token) in tokens.iter().enumerate().skip(if_index) {
        match token.opcode {
            0x63 | 0x64 => depth += 1,
            0x67 if depth == 1 => return Some(index),
            0x68 if depth == 1 => return Some(index),
            0x68 => depth -= 1,
            _ => {}
        }
        if depth < 0 {
            return None;
        }
    }
    None
}

struct StatePrefix {
    state_hex: String,
    tail_hex: String,
    prefix_lengths: Vec<u64>,
    closer: usize,
}

/// The page's state prefix: `0x6b`, direct pushes of 1 to 75 bytes, then `0x6c`.
/// The closer index is the byte the compiler span must stop on.
fn state_prefix(bytecode: &[u8]) -> Option<StatePrefix> {
    if bytecode.first().copied() != Some(0x6b) {
        return None;
    }
    let mut at = 1usize;
    let mut prefix_lengths = Vec::new();
    while at < bytecode.len() && bytecode[at] != 0x6c {
        let size = bytecode[at] as usize;
        if !(1..=75).contains(&size) || at + 1 + size >= bytecode.len() {
            return None;
        }
        prefix_lengths.push(size as u64);
        at += 1 + size;
    }
    if at >= bytecode.len() || bytecode[at] != 0x6c {
        return None;
    }
    Some(StatePrefix {
        state_hex: hex_of(&bytecode[1..at]),
        tail_hex: hex_of(&bytecode[at + 1..]),
        prefix_lengths,
        closer: at,
    })
}

/// No span means the prefix itself is the description. A span that is present
/// must be offset 1 and must end on the closer, which is the check the page uses.
fn span_allows(layout: &Value, closer: usize) -> bool {
    if layout.is_null() {
        return true;
    }
    let Some(span) = layout.get("state_span") else {
        return false;
    };
    let offset = span.get("offset").and_then(|value| value.as_u64());
    let len = span.get("len").and_then(|value| value.as_u64());
    match (offset, len) {
        (Some(offset), Some(len)) => offset == 1 && offset.saturating_add(len) == closer as u64,
        _ => false,
    }
}

fn entry_next_output(
    entry: &Value,
    prefix: Option<&StatePrefix>,
    lock_hex: &Value,
    redeem_hex: &str,
    layout: &Value,
    opts: StableContractOpts<'_>,
) -> Value {
    let Some(prefix) = prefix else {
        return Value::Null;
    };
    let tag = entry
        .get("dispatch_tag")
        .and_then(|value| value.as_str())
        .filter(|tag| tag.len() == 8 && tag.chars().all(|c| c.is_ascii_hexdigit()));
    let tag_in_tail = match tag {
        Some(tag) => Value::Bool(tag_in_hex(&prefix.tail_hex, tag)),
        None => Value::Null,
    };
    let mut plan = json!({
        "built": false,
        "transaction_id": "",
        "inputs": 1,
        "outputs": 1,
        "version": 1,
        "sig_op_count": 0,
        "extra_inputs": false,
        "tail_hex": prefix.tail_hex,
        "state_hex": prefix.state_hex,
        "current_state_hex": prefix.state_hex,
        "prefix_lengths": prefix.prefix_lengths,
        "lock_hex": lock_hex,
        "amount_sompi": Value::Null,
        "amount": Value::Null,
        "dispatch_tag": tag,
        "tag_in_tail": tag_in_tail,
        "unlock": unlock_template(entry, tag, &tag_in_tail, redeem_hex),
    });
    let entry_name = entry
        .get("name")
        .and_then(|value| value.as_str())
        .unwrap_or("");
    if let (Some(source), true) = (opts.source, !entry_name.is_empty()) {
        if let Some(next) =
            successor_from_source(source, entry_name, prefix, layout, opts.input_amount)
        {
            plan["built"] = json!(true);
            plan["state_hex"] = json!(next.state_hex);
            plan["redeem_hex"] = json!(next.redeem_hex);
            if let Some(amount) = next.amount {
                plan["amount_sompi"] = json!(amount);
                plan["amount"] = json!(amount.to_string());
            }
        }
    }
    plan
}

/// The tail template a page can put on `plan.unlock`. Values stay empty.
/// A signature argument is the wallet's slot, so it is left out of `args`.
fn unlock_template(
    entry: &Value,
    tag: Option<&str>,
    tag_in_tail: &Value,
    redeem_hex: &str,
) -> Value {
    let Some(tag) = tag else {
        return Value::Null;
    };
    if tag_in_tail != &Value::Bool(true)
        || redeem_hex.is_empty()
        || !redeem_hex.len().is_multiple_of(2)
    {
        return Value::Null;
    }
    let mut args = Vec::new();
    if let Some(list) = entry.get("args").and_then(|value| value.as_array()) {
        for arg in list {
            let type_name = arg
                .get("type")
                .and_then(|value| value.as_str())
                .unwrap_or("");
            if type_name == "sig" {
                continue;
            }
            if !matches!(type_name, "int" | "bytes" | "pubkey" | "datasig") {
                return Value::Null;
            }
            args.push(json!({
                "name": arg.get("name").and_then(|value| value.as_str()).unwrap_or(""),
                "type": type_name,
                "value": "",
            }));
        }
    }
    json!({
        "signature": true,
        "dispatch_tag": tag,
        "redeem_hex": redeem_hex,
        "args": args,
    })
}

struct SuccessorPlan {
    state_hex: String,
    redeem_hex: String,
    amount: Option<u64>,
}

/// Name the successor when the entry writes a new state that can be computed
/// from the current prefix. A change that needs an entry argument, or a
/// template successor, stays unbuilt.
fn successor_from_source(
    source: &str,
    entry_name: &str,
    prefix: &StatePrefix,
    layout: &Value,
    input_amount: Option<u64>,
) -> Option<SuccessorPlan> {
    let body = entry_source_body(source, entry_name)?;
    let lit = validate_output_state_literal(&body)?;
    let binds = read_input_state_binds(&body);
    let fields = layout
        .get("fields")
        .and_then(|value| value.as_array())
        .cloned()
        .unwrap_or_default();
    let current = decode_prefix_fields(&prefix.state_hex, &prefix.prefix_lengths, &fields)?;
    if current.is_empty() {
        return None;
    }
    let updates = parse_state_literal(&lit)?;
    let mut next = Vec::with_capacity(current.len());
    let mut changed = false;
    for field in &current {
        let expr = updates
            .get(&field.name)
            .map(String::as_str)
            .unwrap_or(field.name.as_str());
        let value = eval_state_expr(expr, field, &current, &binds)?;
        if value != field.bytes {
            changed = true;
        }
        if value.len() != field.bytes.len() {
            return None;
        }
        next.push((field.length_byte, value));
    }
    if !changed {
        return None;
    }
    let mut state = Vec::new();
    let mut lengths = Vec::new();
    for (length, bytes) in &next {
        if *length as usize != bytes.len() || !(1..=75).contains(length) {
            return None;
        }
        state.push(*length);
        state.extend_from_slice(bytes);
        lengths.push(*length as u64);
    }
    if lengths != prefix.prefix_lengths {
        return None;
    }
    let tail = hex::decode(&prefix.tail_hex).ok()?;
    let mut redeem = Vec::with_capacity(2 + state.len() + tail.len());
    redeem.push(0x6b);
    redeem.extend_from_slice(&state);
    redeem.push(0x6c);
    redeem.extend_from_slice(&tail);
    let amount = successor_amount(&body, input_amount);
    Some(SuccessorPlan {
        state_hex: hex_of(&state),
        redeem_hex: hex_of(&redeem),
        amount,
    })
}

struct DecodedField {
    name: String,
    length_byte: u8,
    bytes: Vec<u8>,
}

fn decode_prefix_fields(
    state_hex: &str,
    prefix_lengths: &[u64],
    fields: &[Value],
) -> Option<Vec<DecodedField>> {
    let raw = hex::decode(state_hex).ok()?;
    let mut at = 0usize;
    let mut out = Vec::new();
    for (index, length) in prefix_lengths.iter().enumerate() {
        let size = *length as usize;
        if !(1..=75).contains(&size) || at + 1 + size > raw.len() {
            return None;
        }
        if raw[at] as usize != size {
            return None;
        }
        let bytes = raw[at + 1..at + 1 + size].to_vec();
        at += 1 + size;
        let name = fields
            .get(index)
            .and_then(|field| field.get("name"))
            .and_then(|value| value.as_str())
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| format!("field{index}"));
        out.push(DecodedField {
            name,
            length_byte: size as u8,
            bytes,
        });
    }
    if at != raw.len() {
        return None;
    }
    Some(out)
}

fn entry_source_body(source: &str, entry_name: &str) -> Option<String> {
    let needle = format!("entry {entry_name}");
    let start = source.find(&needle)?;
    let after = &source[start + needle.len()..];
    let open = after.find('{')?;
    let mut depth = 0i32;
    for (index, ch) in after[open..].char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(after[open + 1..open + index].to_string());
                }
            }
            _ => {}
        }
    }
    None
}

fn validate_output_state_literal(body: &str) -> Option<String> {
    let key = "validateOutputState";
    let mut from = 0usize;
    while let Some(found) = body[from..].find(key) {
        let at = from + found;
        let after = body[at + key.len()..].trim_start();
        if after.starts_with("With") {
            from = at + key.len();
            continue;
        }
        if !after.starts_with('(') {
            from = at + key.len();
            continue;
        }
        let rest = &after[1..];
        let state_at = rest.find("State")?;
        let after_state = rest[state_at + 5..].trim_start();
        if !after_state.starts_with('{') {
            return None;
        }
        let mut depth = 0i32;
        for (index, ch) in after_state.char_indices() {
            match ch {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        return Some(after_state[1..index].to_string());
                    }
                }
                _ => {}
            }
        }
        return None;
    }
    None
}

fn read_input_state_binds(body: &str) -> std::collections::HashMap<String, String> {
    let mut binds = std::collections::HashMap::new();
    let key = "readInputState";
    let mut from = 0usize;
    while let Some(found) = body[from..].find(key) {
        let at = from + found;
        if let Some(lit) = state_literal_before(body, at) {
            for (field, alias) in parse_bind_fields(&lit) {
                binds.insert(alias, field);
            }
        }
        from = at + key.len();
    }
    binds
}

fn state_literal_before(body: &str, at: usize) -> Option<String> {
    let ahead = body[..at].rfind("State")?;
    let after = body[ahead + 5..at].trim_start();
    if !after.starts_with('{') {
        return None;
    }
    let mut depth = 0i32;
    for (index, ch) in after.char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(after[1..index].to_string());
                }
            }
            _ => {}
        }
    }
    None
}

fn parse_bind_fields(lit: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for part in split_top_commas(lit) {
        let (name, rhs) = match part.split_once(':') {
            Some((name, rhs)) => (name.trim(), rhs.trim()),
            None => continue,
        };
        if name.is_empty() {
            continue;
        }
        let alias = rhs
            .split_whitespace()
            .last()
            .unwrap_or(name)
            .trim()
            .to_string();
        if alias.is_empty() {
            continue;
        }
        out.push((name.to_string(), alias));
    }
    out
}

fn parse_state_literal(lit: &str) -> Option<std::collections::HashMap<String, String>> {
    let mut out = std::collections::HashMap::new();
    for part in split_top_commas(lit) {
        let (name, rhs) = part.split_once(':')?;
        let name = name.trim();
        let rhs = rhs.trim();
        if name.is_empty() || rhs.is_empty() {
            return None;
        }
        out.insert(name.to_string(), rhs.to_string());
    }
    if out.is_empty() {
        return None;
    }
    Some(out)
}

fn split_top_commas(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut depth = 0i32;
    for (index, ch) in text.char_indices() {
        match ch {
            '(' | '{' | '[' => depth += 1,
            ')' | '}' | ']' => depth -= 1,
            ',' if depth == 0 => {
                out.push(text[start..index].trim().to_string());
                start = index + 1;
            }
            _ => {}
        }
    }
    let last = text[start..].trim();
    if !last.is_empty() {
        out.push(last.to_string());
    }
    out
}

fn eval_state_expr(
    expr: &str,
    field: &DecodedField,
    current: &[DecodedField],
    binds: &std::collections::HashMap<String, String>,
) -> Option<Vec<u8>> {
    let expr = expr.trim();
    if let Some(value) = parse_int_literal(expr) {
        return encode_int(value, field.bytes.len());
    }
    if let Some(value) = parse_int_add(expr, current, binds) {
        return encode_int(value, field.bytes.len());
    }
    let source = binds.get(expr).map(String::as_str).unwrap_or(expr);
    current
        .iter()
        .find(|item| item.name == source)
        .map(|item| item.bytes.clone())
}

fn parse_int_add(
    expr: &str,
    current: &[DecodedField],
    binds: &std::collections::HashMap<String, String>,
) -> Option<i64> {
    let (left, right, minus) = if let Some((left, right)) = expr.split_once('+') {
        (left, right, false)
    } else {
        let idx = expr.find('-')?;
        if idx == 0 {
            return None;
        }
        (&expr[..idx], &expr[idx + 1..], true)
    };
    let left = left.trim();
    let right = right.trim();
    let (name, delta) = if let Some(delta) = parse_int_literal(right) {
        (left, delta)
    } else {
        let delta = parse_int_literal(left)?;
        (right, delta)
    };
    let source = binds.get(name).map(String::as_str).unwrap_or(name);
    let field = current.iter().find(|item| item.name == source)?;
    let base = decode_int(&field.bytes)?;
    Some(if minus { base - delta } else { base + delta })
}

fn parse_int_literal(text: &str) -> Option<i64> {
    let text = text.trim().trim_end_matches('u').trim();
    if text.is_empty() || !text.chars().all(|ch| ch.is_ascii_digit() || ch == '-') {
        return None;
    }
    if text == "-" {
        return None;
    }
    text.parse::<i64>().ok()
}

fn decode_int(bytes: &[u8]) -> Option<i64> {
    if bytes.len() == 8 {
        return Some(i64::from_le_bytes(bytes.try_into().ok()?));
    }
    if bytes.is_empty() || bytes.len() > 8 {
        return None;
    }
    let mut raw = [0u8; 8];
    raw[..bytes.len()].copy_from_slice(bytes);
    Some(i64::from_le_bytes(raw))
}

fn encode_int(value: i64, length: usize) -> Option<Vec<u8>> {
    if length == 0 || length > 8 {
        return None;
    }
    let raw = value.to_le_bytes();
    if length < 8 && raw[length..].iter().any(|byte| *byte != 0 && *byte != 0xff) {
        return None;
    }
    Some(raw[..length].to_vec())
}

fn successor_amount(body: &str, input_amount: Option<u64>) -> Option<u64> {
    let input = input_amount?;
    let key = "tx.outputs[0].value";
    let at = body.find(key)?;
    let after = body[at + key.len()..]
        .trim_start()
        .strip_prefix("==")?
        .trim_start();
    let end = after.find([';', '\n']).unwrap_or(after.len());
    let rhs = after[..end].trim();
    if let Some(value) = parse_int_literal(rhs) {
        return u64::try_from(value).ok();
    }
    let dash = rhs.rfind('-').filter(|index| *index > 0)?;
    let fee_text = rhs[dash + 1..]
        .trim()
        .trim_end_matches(|ch: char| !ch.is_ascii_digit());
    let fee = parse_int_literal(fee_text)?;
    if fee < 0 {
        return None;
    }
    let fee = fee as u64;
    if input <= fee {
        return None;
    }
    Some(input - fee)
}

fn tag_in_hex(tail_hex: &str, tag: &str) -> bool {
    let mut start = 0usize;
    while let Some(found) = tail_hex[start..].find(tag) {
        let index = start + found;
        if index.is_multiple_of(2) {
            return true;
        }
        start = index + 1;
    }
    false
}

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn read_abi(abi: &Value) -> (Vec<Value>, Value, Option<&'static str>) {
    if let Some(list) = abi.get("abi").and_then(|v| v.as_array()) {
        let entries = list.iter().filter_map(flat_entry).collect::<Vec<_>>();
        let state = abi
            .get("state_layout")
            .filter(|v| v.as_object().is_some_and(|o| !o.is_empty()))
            .cloned()
            .unwrap_or(Value::Null);
        return (entries, state, None);
    }
    let Some(contracts) = abi.get("contracts").and_then(|v| v.as_object()) else {
        return (Vec::new(), Value::Null, None);
    };
    if contracts.len() > 1 {
        return (Vec::new(), Value::Null, Some("more than one contract"));
    }
    if contracts.is_empty() {
        return (Vec::new(), Value::Null, None);
    }
    let (_, node) = contracts.iter().next().unwrap();
    let entries = node
        .get("entries")
        .and_then(|v| v.as_object())
        .map(|map| {
            map.iter()
                .map(|(name, entry)| portable_entry(name, entry))
                .collect()
        })
        .unwrap_or_default();
    (entries, state_layout(node), None)
}

fn flat_entry(entry: &Value) -> Option<Value> {
    let name = entry.get("name").and_then(|v| v.as_str())?.trim();
    if name.is_empty() {
        return None;
    }
    let args = entry
        .get("inputs")
        .and_then(|v| v.as_array())
        .map(|inputs| inputs.iter().filter_map(flat_arg).collect::<Vec<_>>())
        .unwrap_or_default();
    Some(json!({
        "name": name,
        "dispatch_tag": Value::Null,
        "args": args,
    }))
}

fn flat_arg(arg: &Value) -> Option<Value> {
    let name = arg
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let type_name = arg
        .get("type_name")
        .and_then(|v| v.as_str())
        .or_else(|| arg.get("type").and_then(|v| v.as_str()))
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() && type_name.is_empty() {
        return None;
    }
    Some(json!({"name": name, "type": type_name}))
}

fn portable_entry(name: &str, entry: &Value) -> Value {
    let tag = entry
        .get("dispatch_tag")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s.len() == 8 && s.chars().all(|c| c.is_ascii_hexdigit()));
    let args = entry
        .get("params")
        .and_then(|v| v.as_array())
        .map(|params| params.iter().map(portable_arg).collect::<Vec<_>>())
        .unwrap_or_default();
    json!({
        "name": name,
        "dispatch_tag": tag,
        "args": args,
    })
}

fn portable_arg(arg: &Value) -> Value {
    let name = arg
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let type_name = match arg.get("type") {
        Some(Value::String(text)) => text.trim().to_string(),
        Some(node) => node
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string(),
        None => String::new(),
    };
    json!({"name": name, "type": type_name})
}

fn state_layout(node: &Value) -> Value {
    let fields = node
        .pointer("/runtime_state/fields")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let offset = node
        .pointer("/compiled/state_span/offset")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let len = node
        .pointer("/compiled/state_span/len")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    if fields.is_empty() && len == 0 {
        return Value::Null;
    }
    json!({
        "fields": fields,
        "state_span": {"offset": offset, "len": len},
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture_bytes() -> Vec<u8> {
        vec![
            118, 4, 240, 199, 98, 111, 135, 99, 117, 118, 130, 89, 159, 105, 117, 118, 1, 100, 159,
            105, 117, 81, 103, 106, 104,
        ]
    }

    fn portable(entries: Value) -> Value {
        json!({
            "schema_version": 1,
            "compiler_version": "0.1.0",
            "contracts": {
                "Limit": {
                    "runtime_state": {"source": "", "fields": []},
                    "entries": entries,
                    "compiled": {
                        "bytecode": [],
                        "state_span": {"offset": 0, "len": 0}
                    }
                }
            }
        })
    }

    #[test]
    fn one_entry_carries_the_redeem_opcodes_and_no_engine_flag() {
        let abi = portable(json!({
            "spend": {
                "dispatch_tag": "F0C7626F",
                "params": [{"name": "amount", "type": {"kind": "int"}}]
            }
        }));
        let bytes = fixture_bytes();
        let lock = format!("aa20{}87", crate::compiler::blake2b256_hex(&bytes));
        let body = stable_contract("silverscript", "Limit", &bytes, &abi, Some(&lock));
        assert!(body.get("exec_verified").is_none());
        assert_eq!(body["name"], "Limit");
        assert_eq!(body["redeem_hex"], body["bytecode_hex"]);
        assert_eq!(body["script_hash"].as_str().unwrap().len(), 64);
        assert_eq!(body["p2sh_script_hex"], lock);
        assert_eq!(body["opcodes_scope"], "entry");
        assert!(body["state_layout"].is_null());
        assert_eq!(body["entries"][0]["name"], "spend");
        assert_eq!(body["entries"][0]["dispatch_tag"], "f0c7626f");
        assert_eq!(body["entries"][0]["args"][0]["type"], "int");
        assert!(body["entries"][0]["opcodes"].as_array().unwrap().len() > 1);
        assert!(body["entries"][0]["next_output"].is_null());
        let tagged = body["opcodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["data_hex"] == "f0c7626f");
        assert!(
            tagged,
            "the dispatch tag is a push in the redeem: {}",
            body["opcodes"]
        );
    }

    #[test]
    fn a_clean_dispatcher_copies_each_branch_and_keeps_the_full_list() {
        let abi = portable(json!({
            "pay": {"dispatch_tag": "aaaa1111", "params": []},
            "refund": {"dispatch_tag": "bbbb2222", "params": []}
        }));
        let script = [
            0x76, 0x04, 0xaa, 0xaa, 0x11, 0x11, 0x87, 0x63, 0x51, 0x67, 0x76, 0x04, 0xbb, 0xbb,
            0x22, 0x22, 0x87, 0x63, 0x52, 0x67, 0x6a, 0x68, 0x68,
        ];
        let body = stable_contract("silverscript", "Limit", &script, &abi, Some("aa20"));
        assert!(body.get("exec_verified").is_none());
        assert_eq!(body["opcodes_scope"], "contract");
        let full = body["opcodes"].as_array().unwrap();
        assert!(full.iter().any(|row| row["data_hex"] == "aaaa1111"));
        assert!(full.iter().any(|row| row["data_hex"] == "bbbb2222"));
        let entries = body["entries"].as_array().unwrap();
        let pay = entries.iter().find(|row| row["name"] == "pay").unwrap();
        let refund = entries.iter().find(|row| row["name"] == "refund").unwrap();
        let pay_ops = pay["opcodes"].as_array().unwrap();
        let refund_ops = refund["opcodes"].as_array().unwrap();
        assert!(pay_ops.iter().any(|row| row["data_hex"] == "aaaa1111"));
        assert!(!pay_ops.iter().any(|row| row["data_hex"] == "bbbb2222"));
        assert!(refund_ops.iter().any(|row| row["data_hex"] == "bbbb2222"));
        assert!(!refund_ops.iter().any(|row| row["data_hex"] == "aaaa1111"));
        assert!(pay_ops.iter().any(|row| row["opcode"] == "51"));
        assert!(refund_ops.iter().any(|row| row["opcode"] == "52"));
        assert!(pay["next_output"].is_null());
        assert!(refund["next_output"].is_null());
    }

    #[test]
    fn several_entries_keep_opcodes_on_the_contract() {
        let abi = portable(json!({
            "pay": {"dispatch_tag": "aaaa1111", "params": []},
            "refund": {"dispatch_tag": "bbbb2222", "params": [{"name": "to", "type": {"kind": "bytes"}}]}
        }));
        let body = stable_contract(
            "silverscript",
            "Limit",
            &fixture_bytes(),
            &abi,
            Some("aa20"),
        );
        assert_eq!(body["opcodes_scope"], "contract");
        assert!(body["entries"].as_array().unwrap().len() == 2);
        for entry in body["entries"].as_array().unwrap() {
            assert!(entry["opcodes"].is_null());
            assert!(entry["next_output"].is_null());
        }
    }

    #[test]
    fn a_state_span_is_the_layout_and_a_dsl_compile_has_no_lock() {
        let mut abi = portable(json!({
            "step": {"dispatch_tag": "01020304", "params": []}
        }));
        abi["contracts"]["Limit"]["runtime_state"]["fields"] =
            json!([{"name": "n", "type": "int"}]);
        abi["contracts"]["Limit"]["compiled"]["state_span"] = json!({"offset": 2, "len": 8});
        let body = stable_contract("covex-dsl", "Limit", &fixture_bytes(), &abi, Some("aa20ff"));
        assert!(body["redeem_hex"].is_null());
        assert!(body["script_hash"].is_null());
        assert!(body["p2sh_script_hex"].is_null());
        assert_eq!(body["state_layout"]["state_span"]["len"], 8);
        assert_eq!(body["state_layout"]["fields"][0]["name"], "n");
        assert!(body["entries"][0]["next_output"].is_null());
    }

    #[test]
    fn two_contracts_are_refused() {
        let abi = json!({"contracts": {"A": {"entries": {}}, "B": {"entries": {}}}});
        let body = stable_contract("silverscript", "A", &fixture_bytes(), &abi, None);
        assert_eq!(body["refused"], "more than one contract");
        assert_eq!(body["opcodes_scope"], "unavailable");
        assert!(body["entries"].as_array().unwrap().is_empty());
    }

    #[test]
    fn a_flat_abi_entry_keeps_its_argument_type() {
        let abi = json!({
            "contract_name": "Flat",
            "abi": [{"name": "unlock", "inputs": [{"name": "stakeAmount", "type_name": "int"}]}]
        });
        let body = stable_contract("silverscript", "Flat", &[0x51], &abi, Some("aa"));
        assert_eq!(body["entries"][0]["name"], "unlock");
        assert_eq!(body["entries"][0]["args"][0]["name"], "stakeAmount");
        assert_eq!(body["entries"][0]["args"][0]["type"], "int");
        assert!(body["entries"][0]["dispatch_tag"].is_null());
        assert!(body["entries"][0]["next_output"].is_null());
    }

    fn prefixed(state: &[u8], tail: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(2 + state.len() + tail.len());
        out.push(0x6b);
        out.extend_from_slice(state);
        out.push(0x6c);
        out.extend_from_slice(tail);
        out
    }

    fn assert_unbuilt(plan: &Value) {
        assert_eq!(plan["built"], false);
        assert_eq!(plan["transaction_id"], "");
        assert_eq!(plan["inputs"], 1);
        assert_eq!(plan["outputs"], 1);
        assert_eq!(plan["version"], 1);
        assert_eq!(plan["sig_op_count"], 0);
        assert_eq!(plan["extra_inputs"], false);
        assert!(plan["amount_sompi"].is_null());
        assert!(plan.get("exec_verified").is_none());
        assert!(plan.get("transaction").is_none());
        assert!(plan.get("sighash_hex").is_none());
    }

    #[test]
    fn a_closed_prefix_describes_each_entry_without_building_a_transaction() {
        let tail = [
            0x76, 0x04, 0xaa, 0xaa, 0x11, 0x11, 0x87, 0x63, 0x51, 0x67, 0x76, 0x04, 0xbb, 0xbb,
            0x22, 0x22, 0x87, 0x63, 0x52, 0x67, 0x6a, 0x68, 0x68,
        ];
        let state = [0x08, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
        let script = prefixed(&state, &tail);
        let abi = portable(json!({
            "pay": {"dispatch_tag": "aaaa1111", "params": []},
            "refund": {"dispatch_tag": "bbbb2222", "params": []}
        }));
        let body = stable_contract("silverscript", "Limit", &script, &abi, Some("aa20"));
        assert!(body.get("exec_verified").is_none());
        let pay = body["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["name"] == "pay")
            .unwrap();
        let refund = body["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["name"] == "refund")
            .unwrap();
        assert_unbuilt(&pay["next_output"]);
        assert_unbuilt(&refund["next_output"]);
        assert_eq!(pay["next_output"]["tail_hex"], hex_of(&tail));
        assert_eq!(
            refund["next_output"]["tail_hex"],
            pay["next_output"]["tail_hex"]
        );
        assert_eq!(pay["next_output"]["state_hex"], hex_of(&state));
        assert_eq!(pay["next_output"]["prefix_lengths"], json!([8]));
        assert_eq!(pay["next_output"]["lock_hex"], "aa20");
        assert_eq!(pay["next_output"]["dispatch_tag"], "aaaa1111");
        assert_eq!(refund["next_output"]["dispatch_tag"], "bbbb2222");
        assert_eq!(pay["next_output"]["tag_in_tail"], true);
        assert_eq!(refund["next_output"]["tag_in_tail"], true);
        assert_ne!(
            pay["next_output"]["dispatch_tag"],
            refund["next_output"]["dispatch_tag"]
        );
    }

    #[test]
    fn a_span_that_misses_the_closer_leaves_the_next_output_empty() {
        let script = prefixed(
            &[0x08, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
            &[0x51],
        );
        let mut abi = portable(json!({
            "spend": {"dispatch_tag": "f0c7626f", "params": []}
        }));
        abi["contracts"]["Limit"]["compiled"]["state_span"] = json!({"offset": 2, "len": 8});
        let body = stable_contract("silverscript", "Limit", &script, &abi, Some("aa20"));
        assert_eq!(body["state_layout"]["state_span"]["offset"], 2);
        assert!(body["entries"][0]["next_output"].is_null());
        assert!(body.get("exec_verified").is_none());
    }

    #[test]
    fn a_matching_span_keeps_the_description_and_a_state_tag_is_not_in_the_tail() {
        let state = [0x04, 0xaa, 0xaa, 0x11, 0x11];
        let tail = [
            0x76, 0x04, 0xbb, 0xbb, 0x22, 0x22, 0x87, 0x63, 0x52, 0x67, 0x6a, 0x68,
        ];
        let script = prefixed(&state, &tail);
        let mut abi = portable(json!({
            "pay": {"dispatch_tag": "aaaa1111", "params": []},
            "refund": {"dispatch_tag": "bbbb2222", "params": []}
        }));
        abi["contracts"]["Limit"]["compiled"]["state_span"] = json!({"offset": 1, "len": 5});
        let body = stable_contract("silverscript", "Limit", &script, &abi, None);
        let pay = body["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["name"] == "pay")
            .unwrap();
        let refund = body["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["name"] == "refund")
            .unwrap();
        assert_unbuilt(&pay["next_output"]);
        assert_unbuilt(&refund["next_output"]);
        assert!(pay["next_output"]["lock_hex"].is_null());
        assert_eq!(pay["next_output"]["tag_in_tail"], false);
        assert_eq!(refund["next_output"]["tag_in_tail"], true);
        assert_eq!(pay["next_output"]["prefix_lengths"], json!([4]));
        assert_eq!(
            pay["next_output"]["tail_hex"],
            refund["next_output"]["tail_hex"]
        );
    }

    #[test]
    fn a_dsl_prefix_and_an_unclosed_prefix_are_not_a_next_output() {
        let script = prefixed(
            &[0x08, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
            &[0x51],
        );
        let abi = portable(json!({
            "spend": {"dispatch_tag": "f0c7626f", "params": []}
        }));
        let dsl = stable_contract("covex-dsl", "Limit", &script, &abi, Some("aa20"));
        assert!(dsl["redeem_hex"].is_null());
        assert!(dsl["entries"][0]["next_output"].is_null());
        let mut open = script.clone();
        open.pop();
        open.pop();
        let broken = stable_contract("silverscript", "Limit", &open, &abi, Some("aa20"));
        assert!(broken["entries"][0]["next_output"].is_null());
        assert!(broken.get("exec_verified").is_none());
    }

    #[test]
    fn an_unlock_template_keeps_a_typed_argument_empty_and_leaves_a_signature_out() {
        let state = [0x08, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
        let tail = [
            0x76, 0x04, 0xaa, 0xaa, 0x11, 0x11, 0x87, 0x63, 0x51, 0x67, 0x6a, 0x68,
        ];
        let script = prefixed(&state, &tail);
        let abi = portable(json!({
            "pay": {"dispatch_tag": "aaaa1111", "params": [
                {"name": "n", "type": {"kind": "int"}},
                {"name": "s", "type": {"kind": "sig"}}
            ]}
        }));
        let body = stable_contract("silverscript", "Limit", &script, &abi, Some("aa20"));
        let unlock = &body["entries"][0]["next_output"]["unlock"];
        assert_eq!(unlock["signature"], true);
        assert_eq!(unlock["args"].as_array().unwrap().len(), 1);
        assert_eq!(unlock["args"][0]["name"], "n");
        assert_eq!(unlock["args"][0]["type"], "int");
        assert_eq!(unlock["args"][0]["value"], "");
        assert!(body["entries"][0]["next_output"]
            .get("signature_script")
            .is_none());
        let refused = portable(json!({
            "pay": {"dispatch_tag": "aaaa1111", "params": [
                {"name": "flag", "type": {"kind": "bool"}}
            ]}
        }));
        let hidden = stable_contract("silverscript", "Limit", &script, &refused, Some("aa20"));
        assert!(hidden["entries"][0]["next_output"]["unlock"].is_null());
        assert_eq!(hidden["entries"][0]["next_output"]["built"], false);
    }

    #[test]
    fn a_sourced_step_entry_builds_the_next_state_and_amount() {
        let state = [0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
        let tail = [0x51];
        let script = prefixed(&state, &tail);
        let mut abi = portable(json!({
            "advance": {"dispatch_tag": "aaaaaaaa", "params": []},
            "finish": {"dispatch_tag": "bbbbbbbb", "params": []}
        }));
        abi["contracts"]["Limit"]["runtime_state"]["fields"] =
            json!([{"name": "n", "type": {"kind": "int"}}]);
        abi["contracts"]["Limit"]["compiled"]["state_span"] = json!({"offset": 1, "len": 9});
        let source = r#"pragma silverscript ^0.1.0;
contract Limit(int step) {
    int n = step;
    entry advance() {
        State { n: int cur } = readInputState(this.activeInputIndex);
        validateOutputState(0, State { n: cur + 1 });
        require(tx.outputs[0].value == tx.inputs[this.activeInputIndex].value - 1000);
    }
    entry finish() {
        State { n: int cur } = readInputState(this.activeInputIndex);
        require(n >= 1);
        require(tx.outputs[0].value == tx.inputs[this.activeInputIndex].value - 1000);
    }
}
"#;
        let body = stable_contract_with(
            "silverscript",
            "Limit",
            &script,
            &abi,
            Some("aa20"),
            StableContractOpts {
                source: Some(source),
                input_amount: Some(2_000),
            },
        );
        let advance = body["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["name"] == "advance")
            .unwrap();
        let finish = body["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["name"] == "finish")
            .unwrap();
        let plan = &advance["next_output"];
        assert_eq!(plan["built"], true);
        assert_eq!(plan["amount"], "1000");
        assert_eq!(plan["amount_sompi"], 1000);
        assert_eq!(
            plan["state_hex"],
            hex_of(&[0x08, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
        );
        assert_eq!(plan["current_state_hex"], hex_of(&state));
        assert_eq!(plan["transaction_id"], "");
        assert_eq!(
            plan["redeem_hex"],
            hex_of(&prefixed(
                &[0x08, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
                &tail
            ))
        );
        assert!(plan.get("exec_verified").is_none());
        assert!(plan.get("transaction").is_none());
        assert_eq!(finish["next_output"]["built"], false);
        assert_eq!(finish["next_output"]["state_hex"], hex_of(&state));
        assert!(finish["next_output"]["amount_sompi"].is_null());
    }

    #[test]
    fn a_recorded_id_is_the_txid_and_index() {
        let tx = "ab".repeat(32);
        assert_eq!(recorded_covenant_id(&tx, 0), format!("{tx}:0"));
        assert_eq!(
            recorded_covenant_id(&format!("{tx}:2"), 9),
            format!("{tx}:2")
        );
        assert_eq!(recorded_covenant_id("not-an-id", 0), "");
        assert_eq!(recorded_covenant_id("", 1), "");
    }
}
