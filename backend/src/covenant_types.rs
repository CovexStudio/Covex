use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum CovenantCategory {
    #[serde(rename = "skill")]
    Skill,
    #[serde(rename = "verifiable-skill")]
    VerifiableSkill, // Skill contests with oracle resolution (chess, poker etc.)
    #[serde(rename = "predictive")]
    Predictive,
    #[serde(rename = "escrow")]
    Escrow,
    #[serde(rename = "tournament")]
    Tournament,
    #[serde(rename = "community-pool")]
    CommunityPool,
    #[serde(rename = "flash")]
    Flash,
    #[serde(rename = "structured")]
    Structured,
    #[serde(rename = "governance")]
    Governance,
    #[serde(rename = "membership-claim")]
    MembershipClaim, // Merkle / range / eligibility claims
    #[serde(rename = "defi")]
    DeFi, // Yield, compounding, lending, pot splits
    #[serde(rename = "oracle")]
    Oracle, // Oracle-attested, VRF, external data
    #[serde(rename = "p2sh")]
    P2sh,
    #[serde(rename = "vesting")]
    Vesting,
    #[serde(rename = "atomic-swap")]
    AtomicSwap,
    #[serde(rename = "multisig")]
    Multisig,
    #[serde(rename = "general")]
    General,
}

/// The single canonical label for the prediction-market category. The frontend Explorer filters
/// key on this EXACT string, so every write path must use it. `CovenantCategory::Predictive.label()`
/// returns this const; the market deploy path in covenant_builder.rs still hardcodes the divergent
/// "Prediction Markets" (24 stray rows) and should be switched to this const in its reserved wave
/// so both writers single-source one string.
pub const PREDICTIVE_MARKETS_LABEL: &str = "Predictive Markets";

impl CovenantCategory {
    /// Classify a covenant by its script hex payload into rich categories.
    ///
    /// This is used by both the historic crawler and live indexer.
    /// Paid users (BUILDER+) can later override with custom_category via Terminal.
    ///
    /// Detection is deliberately minimal: only the exact P2SH wrapper is provable (see below).
    pub fn from_script_ops(script_hex: &str) -> Self {
        if script_hex.is_empty() {
            return CovenantCategory::General;
        }

        let raw_len = script_hex.len() / 2;
        let has_opcodes = script_hex.contains("aa20")
            || script_hex.contains("aa21")
            || script_hex.contains("aa22")
            || script_hex.contains("aa23");

        // The ONLY structure provable from a raw on-chain script is the exact Kaspa P2SH wrapper
        // (OpBlake2b <32-byte hash> OpEqual). Its redeem logic is cryptographically OPAQUE until
        // spend, so the bytes inside the hash prove NOTHING about whether the covenant is a
        // multisig / htlc / vesting / governance / community-pool. Guessing those enforcement types
        // from incidental substring bytes (0xae / 0xa8 / 0xb1 / 0x51 / 0x52, aa21 / aa22 / aa23) was
        // fabrication and is removed. A covenant deployed THROUGH Covex carries its genuine category
        // from the deploy record, not from this byte-sniffing helper.
        if script_hex.starts_with("aa20")
            && script_hex.ends_with("87")
            && (34..=36).contains(&raw_len)
        {
            return CovenantCategory::P2sh;
        }

        // A covenant opcode is present but the script is not the exact P2SH structure. Label it as
        // an opaque commitment rather than inventing an enforcement-implying category.
        if has_opcodes {
            return CovenantCategory::P2sh;
        }

        CovenantCategory::General
    }

    /// Quick check if this looks like a raw covenant (any aa2x but no strong category match).
    pub fn is_raw_covenant(script_hex: &str) -> bool {
        let has_op = script_hex.contains("aa20")
            || script_hex.contains("aa21")
            || script_hex.contains("aa22")
            || script_hex.contains("aa23");
        has_op
            && matches!(
                Self::from_script_ops(script_hex),
                CovenantCategory::General | CovenantCategory::Flash
            )
    }

    /// More granular covenant_type used for indexing and API (beyond broad category).
    ///
    /// HONEST BY DESIGN: only the exact Kaspa P2SH wrapper is structurally provable from a raw
    /// script; its redeem logic is opaque until spend. Guessing htlc / vesting / governance /
    /// multisig / community-pool from incidental substring bytes was fabrication and is removed.
    /// Covenants deployed THROUGH Covex carry their real type from the deploy record, not here.
    pub fn covenant_type(script_hex: &str) -> String {
        if script_hex.is_empty() {
            return "unknown".into();
        }
        if script_hex.starts_with("aa20") && script_hex.ends_with("87") {
            return "p2sh-commitment".into();
        }
        // A covenant opcode is present but the script is not the exact P2SH structure: label it as
        // an opaque raw covenant rather than inventing an enforcement-implying type.
        if script_hex.contains("aa20")
            || script_hex.contains("aa21")
            || script_hex.contains("aa22")
            || script_hex.contains("aa23")
        {
            return "raw-covenant".into();
        }
        "generic-covenant".into()
    }

    pub fn label(&self) -> &'static str {
        match self {
            CovenantCategory::Skill => "Skill Contests",
            CovenantCategory::VerifiableSkill => "Verifiable Games (Oracle)",
            CovenantCategory::Predictive => PREDICTIVE_MARKETS_LABEL,
            CovenantCategory::Escrow => "Escrow & Custody",
            CovenantCategory::Tournament => "Tournaments",
            CovenantCategory::CommunityPool => "Community Pools",
            CovenantCategory::Flash => "Flash Covenants",
            CovenantCategory::Structured => "Structured Settlement",
            CovenantCategory::Governance => "Governance",
            CovenantCategory::MembershipClaim => "Membership & Claims",
            CovenantCategory::DeFi => "DeFi & Yield",
            CovenantCategory::Oracle => "Oracle & Attestation",
            CovenantCategory::P2sh => "P2SH Commitments",
            CovenantCategory::Vesting => "Vesting & Timelocks",
            CovenantCategory::AtomicSwap => "Atomic Swaps & HTLC",
            CovenantCategory::Multisig => "Multi-sig",
            CovenantCategory::General => "General",
        }
    }

    pub fn raw_label() -> &'static str {
        "Raw / On-chain Covenant (unverified)"
    }
}

/// Disclosure level for covenant transparency
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum DisclosureLevel {
    #[serde(rename = "limited")]
    Limited, // FREE/EXPLORER: basic fields only + danger banner
    #[serde(rename = "full")]
    Full, // BUILDER+: full transparency, all fields, verified badge
}

impl DisclosureLevel {
    pub fn from_tier(tier: &str) -> Self {
        match tier {
            "FREE" | "EXPLORER" => DisclosureLevel::Limited,
            _ => DisclosureLevel::Full,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CovenantRecord {
    pub tx_id: String,
    pub address: String,
    pub amount_kaspa: f64,
    pub amount_sompi: u64,
    pub script_hash: String,
    pub script_hex: String,
    pub covenant_type: String,
    pub category: String,
    pub creator_addr: String,
    pub description: String,
    pub verified_tier: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verified_payment_tx: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub verified_at: Option<i64>,
    pub custom_ui_enabled: bool,
    pub full_logic_summary: String,
    pub receiving_addresses: String,
    pub is_active: bool,
    pub block_daa_score: u64,
    pub timestamp: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tier: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disclosure_level: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TierInfo {
    pub name: String,
    pub label: String,
    /// The currency the tier is PRICED in, "EUR" or "KAS". It is always PAID in KAS.
    pub currency: String,
    /// EUR mode: the euro price per month, as the pricing file states it. Null in KAS mode and
    /// when there is no pricing file at all.
    pub price_eur: Option<f64>,
    /// EUR mode: the struck-through list price, when the file states one. Null otherwise.
    pub list_eur: Option<f64>,
    /// The KAS figure a payer sends: the file's price in KAS mode, today's quote in EUR mode.
    /// Fractional because a quote is a whole number of 0.01 KAS; the exact figure the chain sees
    /// is always `price_sompi`. NULL when the tier is off sale: no pricing file, or a euro price
    /// with no fresh exchange rate behind it. A client renders null as "price unavailable" and
    /// never as a number.
    pub price_kas: Option<f64>,
    pub price_sompi: Option<u64>,
    /// Canonical decimal wire values. Numeric fields below the safe integer
    /// limit are retained only for old clients.
    pub price_kas_exact: Option<String>,
    pub price_sompi_exact: Option<String>,
    /// Why this tier cannot be bought right now, in words a page can show, or null when it can.
    /// The page already refuses to open a payment sheet for a tier with no figure; this says
    /// WHY, so "unavailable" does not have to mean "we will not tell you".
    pub unavailable_reason: Option<&'static str>,
    pub features: Vec<String>,
    pub color: String,
    pub featured: bool,
    /// Reusable hosted storage per wallet in exact decimal bytes (1 MB = 1,000,000 bytes).
    pub storage_bytes: u64,
}

/// The tier catalogue: names, labels and features from code, PRICES from the runtime pricing
/// file (see `pricing.rs`). What a tier is stays in the binary; what it costs is operational
/// data an operator can change on the box without a rebuild, and this function is the only
/// place the two are joined.
pub fn get_tiers() -> Vec<TierInfo> {
    tiers_for(&crate::pricing::quoted())
}

/// Fill one tier's price fields from what is quoted right now. A tier with no KAS figure (off
/// sale) gets NULLs, never zeros: a zero would read as "free" on the page, and "we cannot
/// price this" is the opposite of free.
fn price_tier(t: &mut TierInfo, q: &crate::pricing::Quoted) {
    t.currency = q.currency.as_str().to_string();
    t.unavailable_reason = crate::pricing::unavailable_reason(&t.name);
    let has_figure = q.has_kas_figure(&t.name);
    let amount = has_figure.then(|| q.price_sompi(&t.name));
    t.price_sompi_exact = amount.map(|s| s.to_string());
    t.price_kas_exact = amount.map(crate::tier_intent::sompi_to_kas);
    // Keep older clients off sale if a numeric representation could change
    // the price. The intent service and new clients read the exact pair.
    t.price_sompi = amount.filter(|s| *s <= 9_007_199_254_740_991);
    t.price_kas = t.price_sompi.and_then(|_| {
        let exact = t.price_kas_exact.as_deref()?;
        let legacy = exact.parse::<f64>().ok()?;
        (legacy.to_string() == exact).then_some(legacy)
    });
    match q.currency {
        crate::pricing::Currency::Eur if q.configured => {
            t.price_eur = Some(q.price_eur_cents(&t.name) as f64 / 100.0);
            let list = q.list_eur_cents(&t.name);
            t.list_eur = (list > 0).then(|| list as f64 / 100.0);
        }
        _ => {
            t.price_eur = None;
            t.list_eur = None;
        }
    }
}

/// The whole `/api/tiers` body: the tiers, plus the currency, the rate the KAS figures were
/// made at, and how long the quote is honoured. Pure over a `Quoted` so every shape (KAS file,
/// euro file with and without a rate, no file) is a unit test.
pub fn payload_for(q: &crate::pricing::Quoted) -> serde_json::Value {
    use crate::pricing::{Currency, RateStatus};
    let rate = match (q.currency, q.rate) {
        (Currency::Kas, _) => serde_json::json!({
            "status": q.rate_status.as_str(),
        }),
        (Currency::Eur, Some(r)) => serde_json::json!({
            "status": q.rate_status.as_str(),
            "eur_per_kas": r.eur_per_kas(),
            "source": crate::rate::SOURCE_LABEL,
            "fetched_at": r.fetched_at,
            "stale": q.rate_status == RateStatus::Stale,
        }),
        (Currency::Eur, None) => serde_json::json!({
            "status": q.rate_status.as_str(),
            "eur_per_kas": null,
            "source": crate::rate::SOURCE_LABEL,
            "fetched_at": null,
            "stale": null,
        }),
    };
    serde_json::json!({
        "tiers": tiers_for(q),
        "currency": q.currency.as_str(),
        // False when there is no pricing file: every KAS figure above is null and nothing can
        // be bought. Distinct from a euro file waiting on a rate, where price_eur is served.
        "on_sale": q.configured,
        "rate": rate,
        "quote_valid_until": q.valid_until,
    })
}

/// The `/api/tiers` body for what is quoted right now.
pub fn tiers_payload() -> serde_json::Value {
    payload_for(&crate::pricing::quoted())
}

/// The catalogue priced from one quote. See [`get_tiers`].
pub fn tiers_for(q: &crate::pricing::Quoted) -> Vec<TierInfo> {
    let priced = |t: &mut TierInfo| price_tier(t, q);
    let mut tiers = vec![
        TierInfo {
            name: "EXPLORER".into(),
            label: "Explorer".into(),
            currency: String::new(),
            price_eur: None,
            list_eur: None,
            price_kas: None,
            price_sompi: None,
            price_kas_exact: None,
            price_sompi_exact: None,
            unavailable_reason: None,
            features: vec![
                "5 MB reusable storage per wallet".into(),
                "Unlimited live events".into(),
                "Every Studio tool included on every tier".into(),
                "No expiry or reset".into(),
            ],
            color: "gray".into(),
            featured: false,
            storage_bytes: crate::wallet_storage::STORAGE_BYTES_FREE,
        },
        TierInfo {
            name: "BUILDER".into(),
            label: "Builder".into(),
            currency: String::new(),
            price_eur: None,
            list_eur: None,
            price_kas: None,
            price_sompi: None,
            price_kas_exact: None,
            price_sompi_exact: None,
            unavailable_reason: None,
            features: vec![
                "25 MB reusable storage per wallet".into(),
                "Unlimited live events".into(),
                "Lists above Free on Explore".into(),
                "Every Studio tool included on every tier".into(),
                "30 days, manual renewal".into(),
            ],
            color: "blue".into(),
            featured: false,
            storage_bytes: crate::wallet_storage::STORAGE_BYTES_BUILDER,
        },
        TierInfo {
            name: "PRO".into(),
            label: "PRO".into(),
            currency: String::new(),
            price_eur: None,
            list_eur: None,
            price_kas: None,
            price_sompi: None,
            price_kas_exact: None,
            price_sompi_exact: None,
            unavailable_reason: None,
            features: vec![
                "125 MB reusable storage per wallet".into(),
                "Unlimited live events".into(),
                "Lists above Builder and Free on Explore".into(),
                "Every Studio tool included on every tier".into(),
                "30 days, manual renewal".into(),
            ],
            color: "gold".into(),
            featured: true,
            storage_bytes: crate::wallet_storage::STORAGE_BYTES_PRO,
        },
        TierInfo {
            name: "MAX".into(),
            label: "MAX".into(),
            currency: String::new(),
            price_eur: None,
            list_eur: None,
            price_kas: None,
            price_sompi: None,
            price_kas_exact: None,
            price_sompi_exact: None,
            unavailable_reason: None,
            features: vec![
                "500 MB reusable storage per wallet".into(),
                "Unlimited live events".into(),
                "Highest Explore placement above PRO, Builder and Free".into(),
                "Every Studio tool included on every tier".into(),
                "30 days, manual renewal".into(),
            ],
            color: "purple".into(),
            featured: false,
            storage_bytes: crate::wallet_storage::STORAGE_BYTES_MAX,
        },
    ];
    tiers.iter_mut().for_each(priced);
    tiers
}

/// Sompi in one KAS, re-exported so callers that already speak this module keep working.
pub const SOMPI_PER_KAS: u64 = crate::pricing::SOMPI_PER_KAS;

/// Which tier a treasury payment of `sompi` buys at the figures quoted RIGHT NOW.
///
/// The decision itself lives in `pricing::Quoted::tier_for_amount` so that this rule and the
/// advertised figures in [`get_tiers`] cannot disagree: both read the same quote, and an
/// operator who edits the pricing file moves both at once. Underpay stays FAIL-CLOSED (`None`),
/// and a zero-priced tier is never credited, so dust can never buy anything.
///
/// This is "today's figures": what the signer builds and what the crawler labels a treasury
/// output with. The payment VERIFIER grades against the quote WINDOW instead
/// (`payment_verifier::credit_table`), so a payer whose payment confirmed after the rate moved
/// is still credited what the page told them. In KAS mode the two are the same table.
pub fn tier_from_amount(sompi: u64) -> Option<&'static str> {
    crate::pricing::quoted().tier_for_amount(sompi)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UiGenerationConfig {
    pub covenant_id: String,
    pub covenant_name: String,
    pub category: String,
    pub script_hash: String,
    pub parameters: Vec<UiParameter>,
    #[serde(default)]
    pub is_enhanced: bool,
    #[serde(default)]
    pub disclosure_level: String,
    #[serde(default)]
    pub creator_addr: String,
    /// Honest on-chain enforcement label (covenant_catalog::reality_for_script):
    /// "on-chain" | "hybrid" | "oracle-attested" | "decorative" (empty = unknown).
    /// Drives the basic-UI trust banner: a consensus-enforced (on-chain) covenant is
    /// the STRONGEST guarantee and must NOT be labeled "dangerous/unverified".
    #[serde(default)]
    pub enforcement_reality: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UiParameter {
    pub name: String,
    pub label: String,
    pub param_type: String,
    pub required: bool,
    pub placeholder: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_value: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Sompi per KAS. One conversion constant, so the assertion cannot drift with the
    /// values it grades.
    const SOMPI_PER_KAS: u64 = 100_000_000;

    /// The advertised price must be a price that actually buys a tier.
    ///
    /// Prices are operational data now (see `pricing.rs`), so this test can no longer assert a
    /// NUMBER. It asserts the invariants that must hold for EVERY price table an operator can
    /// write, which is strictly stronger than pinning today's figures:
    ///
    /// 1. one table: what `get_tiers` advertises is what the credit rule charges, and the
    ///      KAS figure and the sompi figure describe the same amount;
    /// 2. money in -> tier out: paying a tier's advertised price credits SOME tier, never
    ///      nothing;
    /// 3. nobody is credited less than they paid for: the tier credited ranks at or above the
    ///      tier whose advertised price was paid;
    /// 4. underpay stays fail-closed: one sompi below the cheapest paid price, and zero,
    ///      credit nothing at all.
    ///
    /// (2) is the half that caught the defect this test exists for: the paid tiers once shipped
    /// a `price_sompi` exactly 10x too small, so a client that paid the advertised sompi figure
    /// moved real KAS to the treasury and `tier_from_amount` answered `None` - money in, no tier
    /// out. (1) alone is unit arithmetic a matching pair of wrong constants would satisfy.
    /// (4) is the anti-vacuity guard: without it a credit rule that handed the top tier to EVERY
    /// amount, zero and dust included, would satisfy (2) and (3) and prove nothing.
    ///
    /// The census at the end is deliberate: without it a `get_tiers` that lost its tiers, or a
    /// loop body that graded nothing, would still pass green.
    #[test]
    fn advertised_price_sompi_buys_the_tier_it_advertises() {
        let tiers = get_tiers();
        assert!(
            !tiers.is_empty(),
            "get_tiers handed back no tiers at all, so this test graded nothing"
        );
        let prices = crate::pricing::quoted();
        let rank = |name: &str| {
            crate::pricing::TIER_NAMES
                .iter()
                .position(|n| *n == name)
                .unwrap_or_else(|| panic!("tier {name} is outside the fixed vocabulary"))
        };

        let mut graded = 0usize;
        let mut paid_seen = 0usize;

        for tier in &tiers {
            // Under the suite's KAS fixture every tier has a figure. A null here would mean
            // the catalogue is off sale, and then nothing below would be graded.
            let sompi = tier.price_sompi.unwrap_or_else(|| {
                panic!(
                    "tier {} has no KAS figure under the test pricing, so this test graded nothing",
                    tier.name
                )
            });
            let kas = tier
                .price_kas
                .expect("a tier with a sompi figure has a KAS figure");
            assert_eq!(tier.currency, prices.currency.as_str());
            // (1) The advertised figures and the credit rule read the same table, and the two
            // units agree with each other.
            assert_eq!(
                sompi,
                prices.price_sompi(&tier.name),
                "tier {} advertises {} sompi but the pricing table charges {}",
                tier.name,
                sompi,
                prices.price_sompi(&tier.name)
            );
            let kas_of_sompi = sompi as f64 / SOMPI_PER_KAS as f64;
            assert!(
                (kas - kas_of_sompi).abs() < 1e-9,
                "tier {}: advertises {} KAS but {} sompi, which is {} KAS",
                tier.name,
                kas,
                sompi,
                kas_of_sompi
            );

            if sompi > 0 {
                paid_seen += 1;
                // (2) The advertised amount buys something.
                let credited = tier_from_amount(sompi).unwrap_or_else(|| {
                    panic!(
                        "paying the advertised {} sompi ({} KAS) for tier {} credits NOTHING: \
                         money in, no tier out",
                        sompi, kas, tier.name
                    )
                });
                // (3) And it is never worth less than what was paid for.
                assert!(
                    rank(credited) >= rank(&tier.name),
                    "paying {}'s advertised price credits {}, which ranks BELOW it",
                    tier.name,
                    credited
                );
            }

            graded += 1;
        }

        // (4) Fail-closed below the cheapest thing on sale, and for a payment of nothing. A tier
        // that could be bought for nothing would make any stray dust transfer look like a
        // purchase.
        let floor = prices
            .min_paid_sompi()
            .expect("no tier is for sale at all, so the money path is graded by nothing");
        assert_eq!(
            tier_from_amount(floor - 1),
            None,
            "one sompi below the cheapest price still credits a tier"
        );
        assert_eq!(
            tier_from_amount(0),
            None,
            "a 0 sompi payment must credit no tier at all"
        );

        assert!(
            paid_seen >= 1,
            "no priced tier was graded, so assertions 2 and 3 never ran"
        );
        assert_eq!(
            graded, 4,
            "expected all 4 tiers in get_tiers to be graded, graded {graded}"
        );
    }

    // -- the /api/tiers body, for every shape the pricing file and the rate can take -----------

    const EUR_FILE: &str = r#"{ "currency": "EUR",
        "tiers": { "EXPLORER": 0, "BUILDER": 20, "PRO": 20, "MAX": 20 },
        "list":  { "BUILDER": 50, "PRO": 50, "MAX": 50 } }"#;

    fn tier<'a>(body: &'a serde_json::Value, name: &str) -> &'a serde_json::Value {
        body["tiers"]
            .as_array()
            .expect("tiers array")
            .iter()
            .find(|t| t["name"] == name)
            .unwrap_or_else(|| panic!("no tier {name} in the body"))
    }

    #[test]
    fn a_euro_file_with_a_fresh_rate_serves_euro_prices_kas_figures_and_the_rate() {
        let file = crate::pricing::parse(EUR_FILE).expect("parses");
        let now = 1_700_000_000;
        let rate = crate::rate::RateSnapshot {
            rate_microeur: 28_450,
            fetched_at: now - 30,
        };
        let (published, _) = crate::rate::issue_quote(&file, rate, now - 30);
        let q = crate::pricing::quote_for(&file, Some(&published), now);
        let body = payload_for(&q);

        assert_eq!(body["currency"], "EUR");
        assert_eq!(body["on_sale"], true);
        assert_eq!(body["rate"]["status"], "fresh");
        assert_eq!(body["rate"]["eur_per_kas"], 0.02845);
        assert_eq!(body["rate"]["source"], crate::rate::SOURCE_LABEL);
        assert_eq!(body["rate"]["fetched_at"], now - 30);
        assert_eq!(body["rate"]["stale"], false);
        assert_eq!(body["quote_valid_until"], published.valid_until);

        let pro = tier(&body, "PRO");
        assert_eq!(pro["currency"], "EUR");
        assert_eq!(pro["price_eur"], 20.0);
        assert_eq!(pro["list_eur"], 50.0);
        assert_eq!(pro["price_sompi"], 70_299_000_000u64);
        assert_eq!(pro["price_kas"], 702.99);
        let explorer = tier(&body, "EXPLORER");
        assert_eq!(explorer["price_eur"], 0.0);
        assert!(
            explorer["list_eur"].is_null(),
            "no list price on a free tier"
        );
        assert_eq!(explorer["price_sompi"], 0);
        assert_eq!(explorer["price_kas"], 0.0);
    }

    #[test]
    fn a_euro_file_with_no_rate_serves_euro_prices_and_null_kas_figures() {
        let file = crate::pricing::parse(EUR_FILE).expect("parses");
        let body = payload_for(&crate::pricing::quote_for(&file, None, 1_700_000_000));
        assert_eq!(body["currency"], "EUR");
        assert_eq!(body["on_sale"], true);
        assert_eq!(body["rate"]["status"], "unavailable");
        assert!(body["rate"]["eur_per_kas"].is_null());
        assert!(body["quote_valid_until"].is_null());
        let pro = tier(&body, "PRO");
        assert_eq!(
            pro["price_eur"], 20.0,
            "the euro price is known without a rate"
        );
        assert!(
            pro["price_sompi"].is_null(),
            "the KAS figure is NOT a zero, it is unknown"
        );
        assert!(pro["price_kas"].is_null());
        // The free tier needs no rate to be free.
        assert_eq!(tier(&body, "EXPLORER")["price_kas"], 0.0);
    }

    #[test]
    fn a_stale_rate_serves_null_kas_figures_and_says_stale() {
        let file = crate::pricing::parse(EUR_FILE).expect("parses");
        let now = 1_700_000_000;
        let rate = crate::rate::RateSnapshot {
            rate_microeur: 28_450,
            fetched_at: now - crate::rate::STALE_AFTER_SECS - 1,
        };
        let (published, _) = crate::rate::issue_quote(&file, rate, rate.fetched_at);
        let body = payload_for(&crate::pricing::quote_for(&file, Some(&published), now));
        assert_eq!(body["rate"]["status"], "stale");
        assert_eq!(body["rate"]["stale"], true);
        assert!(
            body["rate"]["eur_per_kas"].is_number(),
            "the stale rate is reported"
        );
        assert!(tier(&body, "MAX")["price_kas"].is_null(), "and not used");
        assert!(body["quote_valid_until"].is_null());
    }

    #[test]
    fn no_pricing_file_means_nothing_is_for_sale_and_nothing_is_free() {
        let body = payload_for(&crate::pricing::quote_for(
            &crate::pricing::Pricing::defaults(),
            None,
            1_700_000_000,
        ));
        assert_eq!(body["on_sale"], false);
        assert_eq!(body["rate"]["status"], "unavailable");
        for name in crate::pricing::TIER_NAMES {
            let t = tier(&body, name);
            assert!(t["price_kas"].is_null(), "{name} has no KAS figure");
            assert!(t["price_sompi"].is_null());
            assert!(t["price_eur"].is_null(), "{name} has no euro price either");
            assert!(t["list_eur"].is_null());
        }
    }

    #[test]
    fn exact_tier_wire_prices_survive_above_the_js_integer_limit() {
        let file = crate::pricing::parse(
            r#"{"tiers":{"EXPLORER":0,"BUILDER":0.00000001,"PRO":90071992.54740993,"MAX":1000000000}}"#,
        )
        .unwrap();
        let body = payload_for(&crate::pricing::quote_for(&file, None, 1_700_000_000));
        let pro = tier(&body, "PRO");
        assert_eq!(pro["price_kas_exact"], "90071992.54740993");
        assert_eq!(pro["price_sompi_exact"], "9007199254740993");
        assert!(pro["price_kas"].is_null());
        assert!(pro["price_sompi"].is_null());
        assert_eq!(tier(&body, "BUILDER")["price_kas_exact"], "0.00000001");
        assert_eq!(tier(&body, "BUILDER")["price_sompi"], 1);
    }

    #[test]
    fn a_kas_file_serves_kas_figures_and_no_euro_fields() {
        let file = crate::pricing::parse(
            r#"{ "tiers": { "EXPLORER": 0, "BUILDER": 100, "PRO": 500, "MAX": 1000 } }"#,
        )
        .expect("parses");
        let body = payload_for(&crate::pricing::quote_for(&file, None, 1_700_000_000));
        assert_eq!(body["currency"], "KAS");
        assert_eq!(body["on_sale"], true);
        assert_eq!(body["rate"]["status"], "not_applicable");
        assert!(
            body["rate"].get("eur_per_kas").is_none(),
            "no rate block fields in KAS mode"
        );
        assert!(body["quote_valid_until"].is_null());
        let pro = tier(&body, "PRO");
        assert_eq!(pro["currency"], "KAS");
        assert!(pro["price_eur"].is_null());
        assert!(pro["list_eur"].is_null());
        assert_eq!(pro["price_kas"], 500.0);
        assert_eq!(pro["price_sompi"], 500 * SOMPI_PER_KAS);
    }
}
