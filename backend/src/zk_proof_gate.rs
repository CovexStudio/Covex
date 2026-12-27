//! Phase 2.5 refusal. No constructed OpZkPrecompile artifact is on file.
//! A comment, an empty buffer, a known dummy, or opcode 0xa6 in the redeem
//! must not become compile success or exec-verified.

pub const ZK_COMMENT_REFUSAL: &str = "A verifying-key comment is not a constructed proof. This page does not build a proof, so Compile and Run stay closed while that comment is in the source.";
pub const ZK_DUMMY_REFUSAL: &str = "An empty proof and a dummy proof are refused. Neither one is a constructed proof, and this page has no proof artifact.";
pub const ZK_SUBMITTED_REFUSAL: &str = "A submitted proof is refused. No constructed proof is on file for this page. The Atlas mark that OpZkPrecompile is executable is not a verified proof.";
pub const ZK_OPCODE_REFUSAL: &str = "Opcode 0xa6 would execute. OpZkPrecompile is executable on Kaspa and needs a constructed proof in the witness. This page does not build one.";

pub fn source_has_proof_check(source: &str) -> bool {
    source.lines().any(|line| {
        let trimmed = line.trim();
        let rest = if let Some(rest) = trimmed.strip_prefix(";;") {
            rest.trim_start()
        } else if let Some(rest) = trimmed.strip_prefix("//") {
            rest.trim_start()
        } else {
            return false;
        };
        let head = rest
            .split(|c: char| c.is_whitespace() || c == ':')
            .next()
            .unwrap_or("");
        head.eq_ignore_ascii_case("ZkKey") || head.eq_ignore_ascii_case("Verifier")
    })
}

pub fn is_empty_or_dummy_proof(value: &str) -> bool {
    let raw = value.trim();
    if raw.is_empty() {
        return true;
    }
    let lower = raw.to_ascii_lowercase();
    const WORDS: &[&str] = &[
        "0",
        "00",
        "0x",
        "0x00",
        "dummy",
        "proof",
        "test",
        "placeholder",
        "dead",
        "deadbeef",
        "aa",
        "ff",
        "true",
        "false",
    ];
    if WORDS.contains(&lower.as_str()) {
        return true;
    }
    let hex = lower.trim_start_matches("0x");
    if hex.is_empty() || !hex.len().is_multiple_of(2) || !hex.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return true;
    }
    if hex.chars().all(|c| c == '0') {
        return true;
    }
    if hex.len() < 64 {
        return true;
    }
    if hex.as_bytes().chunks(2).all(|c| c == b"aa" || c == b"ff") {
        return true;
    }
    if hex.len().is_multiple_of(8) && hex.as_bytes().chunks(8).all(|c| c == b"deadbeef") {
        return true;
    }
    false
}

enum Walk {
    Hit,
    Clean,
    Truncated,
}

fn walk(script: &[u8]) -> Walk {
    let mut i = 0;
    while i < script.len() {
        let op = script[i];
        i += 1;
        if op == 0xa6 {
            return Walk::Hit;
        }
        let data_len = if (0x01..=0x4b).contains(&op) {
            Some(op as usize)
        } else if op == 0x4c {
            if i >= script.len() {
                return Walk::Truncated;
            }
            let n = script[i] as usize;
            i += 1;
            Some(n)
        } else if op == 0x4d {
            if i + 1 >= script.len() {
                return Walk::Truncated;
            }
            let n = u16::from_le_bytes([script[i], script[i + 1]]) as usize;
            i += 2;
            Some(n)
        } else if op == 0x4e {
            if i + 3 >= script.len() {
                return Walk::Truncated;
            }
            let n = u32::from_le_bytes([script[i], script[i + 1], script[i + 2], script[i + 3]])
                as usize;
            i += 4;
            Some(n)
        } else {
            None
        };
        if let Some(n) = data_len {
            if i.saturating_add(n) > script.len() {
                return Walk::Truncated;
            }
            i += n;
        }
    }
    Walk::Clean
}

/// True when opcode 0xa6 executes. A byte inside a push is not the opcode.
/// A truncated script that still contains 0xa6 fails closed.
pub fn script_executes_op_zk(script: &[u8]) -> bool {
    match walk(script) {
        Walk::Hit => true,
        Walk::Clean => false,
        Walk::Truncated => script.contains(&0xa6),
    }
}

pub fn script_hex_executes_op_zk(script_hex: &str) -> bool {
    let trimmed = script_hex
        .trim()
        .trim_start_matches("0x")
        .trim_start_matches("0X");
    if !trimmed.len().is_multiple_of(2) || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    match hex::decode(trimmed) {
        Ok(bytes) => script_executes_op_zk(&bytes),
        Err(_) => false,
    }
}

pub fn refusal_for_source(source: &str) -> Option<&'static str> {
    if source_has_proof_check(source) {
        Some(ZK_COMMENT_REFUSAL)
    } else {
        None
    }
}

/// Any submitted proof field is a ZK claim. None are accepted this cycle.
pub fn refusal_for_submitted_proof(proof: &str) -> &'static str {
    if is_empty_or_dummy_proof(proof) {
        ZK_DUMMY_REFUSAL
    } else {
        ZK_SUBMITTED_REFUSAL
    }
}

pub fn refusal_for_opcode() -> &'static str {
    ZK_OPCODE_REFUSAL
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_and_dummy_proofs_are_classified() {
        let zeros = "00".repeat(40);
        let aas = "aa".repeat(40);
        for sample in [
            "",
            "  ",
            "00",
            "0x00",
            "dummy",
            "aa",
            "deadbeef",
            zeros.as_str(),
            aas.as_str(),
        ] {
            assert!(is_empty_or_dummy_proof(sample), "{sample}");
        }
        let long = "ab".repeat(40);
        assert!(!is_empty_or_dummy_proof(&long));
        assert_eq!(refusal_for_submitted_proof(""), ZK_DUMMY_REFUSAL);
        assert_eq!(refusal_for_submitted_proof(&long), ZK_SUBMITTED_REFUSAL);
        assert_ne!(ZK_SUBMITTED_REFUSAL, ZK_DUMMY_REFUSAL);
        assert!(!ZK_SUBMITTED_REFUSAL.contains("empty proof"));
    }

    #[test]
    fn a_comment_only_proof_check_is_a_claim() {
        assert!(source_has_proof_check(
            "pragma silverscript ^0.1.0;\n// ZkKey: abcd\ncontract P() {}\n"
        ));
        assert!(source_has_proof_check("Covenant P {\n  ;; ZkKey: ab\n}\n"));
        assert!(source_has_proof_check(";; Verifier: cafe\n"));
        assert!(!source_has_proof_check(
            "pragma silverscript ^0.1.0;\ncontract P() { entry spend() {} }\n"
        ));
        assert_eq!(
            refusal_for_source("// ZkKey: 00\n"),
            Some(ZK_COMMENT_REFUSAL)
        );
        assert_eq!(refusal_for_opcode(), ZK_OPCODE_REFUSAL);
        assert!(refusal_for_source("contract P() {}\n").is_none());
    }

    #[test]
    fn opcode_0xa6_is_the_precompile_and_a_pushed_byte_is_not() {
        assert!(script_executes_op_zk(&[0xa6]));
        assert!(!script_executes_op_zk(&[0x01, 0xa6]));
        assert!(!script_executes_op_zk(&[0x04, 0xa6, 0xa6, 0xa6, 0xa6]));
        assert!(script_executes_op_zk(&[0x01, 0xa6, 0xa6]));
        assert!(!script_executes_op_zk(&[0x4c, 0x01, 0xa6]));
        assert!(!script_hex_executes_op_zk("51"));
        assert!(script_hex_executes_op_zk("a6"));
        assert!(!script_hex_executes_op_zk("01a6"));
        // Truncated push that still contains the byte fails closed.
        assert!(script_executes_op_zk(&[0x4c, 0x05, 0xa6]));
        assert!(!script_executes_op_zk(&[0x4c, 0x05, 0x01]));
    }
}
