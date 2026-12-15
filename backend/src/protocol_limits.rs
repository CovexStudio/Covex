//! Numbers a page can warn from. These are the limits already in the product.
//! They are not a consensus document, and they do not raise a cap.

use serde_json::{json, Value};

/// The spend plan this service builds accepts 2 to 8 covenant inputs, the
/// same bound the local engine already tests. `product_inputs_max` is that
/// product rule. It is not a Kaspa maximum.
pub fn protocol_limits() -> Value {
    json!({
        "block_mass": 500_000,
        "storage_mass_limit": 500_000,
        "storage_mass_parameter": "1000000000000",
        "script_element_bytes": 520,
        "script_state_budget_bytes": 307_200,
        "redeem_bytes_max": 19_966,
        "compile_source_bytes_max": 65_536,
        "compile_slots_default": 4,
        "compile_slots_max": 16,
        "sigop_grams": 1000,
        "compute_budget_grams": 100,
        "compute_budget_per_sigop": 10,
        "compute_budget_max": 65535,
        "product_inputs_max": 8,
        "product_outputs_max": 8,
        "extra_inputs": true
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_numbers_match_the_rails_already_shipped() {
        let body = protocol_limits();
        assert_eq!(body["block_mass"], 500_000);
        assert_eq!(body["storage_mass_limit"], 500_000);
        assert_eq!(body["storage_mass_parameter"], "1000000000000");
        assert_eq!(body["script_element_bytes"], 520);
        assert_eq!(body["script_state_budget_bytes"], 307_200);
        assert_eq!(body["redeem_bytes_max"], 19_966);
        assert_eq!(body["compile_source_bytes_max"], 65_536);
        assert_eq!(body["compile_slots_default"], 4);
        assert_eq!(body["compile_slots_max"], 16);
        assert_eq!(body["sigop_grams"], 1000);
        assert_eq!(body["compute_budget_per_sigop"], 10);
        assert_eq!(body["compute_budget_max"], 65535);
        assert_eq!(body["product_inputs_max"], 8);
        assert_eq!(body["product_outputs_max"], 8);
        assert_eq!(body["extra_inputs"], true);
    }
}
