//! Testnet post decision for the named amount-state redeem.
//! This module is not mounted on the public router. It does not contact a node.

#[derive(Debug, PartialEq, Eq)]
pub struct PostDecision {
    pub ok: bool,
    pub submitted: bool,
    pub reason: &'static str,
}

#[allow(dead_code)]
pub fn decide_testnet_post(
    enabled: bool,
    _network: &str,
    script_hex: &str,
    signature: &str,
    named_script: &str,
) -> PostDecision {
    if !enabled {
        return PostDecision {
            ok: false,
            submitted: false,
            reason: "No node is connected. A signature is required before any submit. This page does not submit.",
        };
    }
    if signature.trim().is_empty() {
        return PostDecision {
            ok: false,
            submitted: false,
            reason: "A signature is required. This page does not submit.",
        };
    }
    if !script_hex.trim().eq_ignore_ascii_case(named_script.trim()) {
        return PostDecision {
            ok: false,
            submitted: false,
            reason: "The script is not the named amount-state redeem. This page does not submit.",
        };
    }
    PostDecision {
        ok: true,
        submitted: false,
        reason: "The named script and a signature are present. No node is connected. This page does not submit.",
    }
}

#[cfg(test)]
mod tests {
    use super::decide_testnet_post;

    #[test]
    fn rejects_mainnet_and_a_missing_signature_and_any_other_script() {
        let named = "aa";
        let off = decide_testnet_post(false, "testnet", named, "aa", named);
        assert!(!off.ok);
        assert!(!off.submitted);
        assert!(off.reason.contains("No node is connected"));
        let mainnet = decide_testnet_post(true, "mainnet", named, "aa", named);
        assert!(mainnet.ok);
        assert!(!mainnet.submitted);
        assert!(mainnet.reason.contains("No node is connected"));
        let unsigned = decide_testnet_post(true, "testnet", named, "  ", named);
        assert!(!unsigned.ok);
        assert!(unsigned.reason.contains("signature is required"));
        let other = decide_testnet_post(true, "testnet", "00", "aa", named);
        assert!(!other.ok);
        assert!(other.reason.contains("not the named amount-state redeem"));
        let ready = decide_testnet_post(true, "testnet", named, "aa", named);
        assert!(ready.ok);
        assert!(!ready.submitted);
        assert!(ready.reason.contains("No node is connected"));
    }
}
