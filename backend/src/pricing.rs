//! pricing.rs - the SINGLE place the backend decides what a tier costs.
//!
//! WHY THIS EXISTS
//! Tier prices used to be compile-time constants in three unrelated places: the advertised
//! figures in `covenant_types::get_tiers`, the credit rule `tier_from_amount`, and the fee the
//! server-side signing route put in the treasury output of a transaction it built itself.
//! Changing a price therefore cost a commit, a full gate run and a rebuild on the box, and the
//! three could drift apart in the meantime - which is exactly the defect the money gate exists
//! to catch (a tier once advertised a `price_sompi` 10x too small, so a customer paid and was
//! credited nothing). That third reader no longer exists: the signing route was deleted on
//! 2026-09-07 and this server builds nobody's payment. TWO readers remain, the advertised
//! figures and the credit rule, and both take their numbers from this module.
//!
//! Prices are now operational data, not code. This module reads them from a JSON file and
//! re-reads that file whenever it changes on disk, so an operator edits the file, saves, and
//! the next request already prices the new way. No rebuild, no restart, no deploy.
//!
//! TWO CURRENCIES, ONE MONEY PATH (since 2026-09-06)
//! A tier is PRICED in the file's currency and always PAID in KAS. With `"currency": "EUR"`
//! the file states euro prices, and the KAS figure a customer is told to send is that price
//! converted at an exchange rate the backend fetches every few minutes (`rate.rs`). The
//! conversion is a QUOTE: it is written to the database before it is shown, it carries the
//! rate it was made at and the instant it stops being honoured, and the payment verifier
//! credits against what was quoted rather than against the rate of the moment it looks. With
//! no `currency` key the file is in KAS, exactly as before, and none of the rate machinery
//! runs.
//!
//! THREE TABLES, AND WHICH ONE A CALLER WANTS
//!
//! * [`Pricing`], from [`current`]: what the FILE says. Currency, euro prices, list prices,
//!   and in KAS mode the KAS prices. Nothing here depends on a rate.
//! * [`Quoted`], from [`quoted`]: what a customer is told RIGHT NOW. In KAS mode it is the
//!   file; in EUR mode it is the file's euro prices at the last published rate, or nothing
//!   at all when there is no fresh rate. `/api/tiers`, the signer and the crawler read this.
//! * [`CreditTable`], built by the payment verifier: what a payment is GRADED against. In
//!   KAS mode it is the file; in EUR mode it is the LOWEST figure quoted for each tier
//!   inside the quote window, read back from the database, so a payer who sent what the
//!   page said is credited even if the rate moved before the payment confirmed.
//!
//! ENVIRONMENT
//!
//!   COVEX_TIER_PRICING_FILE   Path to the pricing file.
//! Default: `tier-pricing.json` in the process working directory.
//!                             The box sets this to an absolute path under /etc.
//!
//! FILE FORMAT
//!
//! Euro prices (the live configuration; `list` is optional and is the struck-through figure):
//!
//! ```json
//! { "currency": "EUR",
//! "tiers": { "EXPLORER": 0, "BUILDER": 20, "PRO": 20, "MAX": 20 },
//! "list": { "BUILDER": 50, "PRO": 50, "MAX": 50 } }
//! ```
//!
//! KAS prices (no `currency` key; prices may be fractional; `list` is refused):
//!
//! ```json
//! { "tiers": { "EXPLORER": 1, "BUILDER": 1, "PRO": 1, "MAX": 1 } }
//! ```
//!
//! WHAT THIS MODULE REFUSES TO DO
//! It never invents a tier. The tier VOCABULARY is fixed in code ([`TIER_NAMES`]) because the
//! database, the ranking SQL and the UI all key off those exact four strings; a file that could
//! add "PLATINUM" would write a tier nothing else understands. The file sets prices for the
//! tiers that exist, nothing more, and an unknown key is an error rather than a silent no-op
//! (a typo'd "PRRO" that was quietly ignored would leave PRO priced at whatever it was before,
//! which is precisely the kind of silence that costs money).
//!
//! It never guesses a rate. A euro price with no fresh exchange rate is a tier that is OFF
//! SALE: `/api/tiers` serves null for its KAS figure, the page says the price is unavailable,
//! the signer refuses to build the payment, and the verifier credits nothing it was never
//! quoted. There is no fallback rate anywhere, because a fallback rate is a price nobody set.
//!
//! FAIL-SAFE, NOT FAIL-OPEN
//! A malformed file, an unknown tier, a negative price, or an all-zero table does NOT take
//! effect and does NOT fall back to something cheap. The last known good table stays in force
//! and the error is logged. The dangerous failure here is not "the site is down", it is "every
//! tier silently became free", so validation rejects toward the previous price, never toward 0.
//! And with NO file at all nothing is for sale: until 2026-09-06 the built-in default priced
//! every tier at 1 KAS, which is a price nobody chose, on a money path.

use serde::Deserialize;
use serde_json::value::RawValue;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, RwLock};
use std::time::SystemTime;
use tracing::{error, info};

/// Sompi in one KAS. The canonical unit everywhere below is sompi (an integer), because money
/// comparisons must be exact; KAS is only ever the human-facing figure at the edges.
pub const SOMPI_PER_KAS: u64 = 100_000_000;

/// The fixed tier vocabulary, in ascending order of value. The ORDER is load-bearing: it is how
/// a payment that clears several tiers' prices picks the best one, and how ties are broken when
/// two tiers cost the same (a flat price table credits the top tier, so a payer is never given
/// less than the tier whose advertised price they paid).
pub const TIER_NAMES: [&str; 4] = ["EXPLORER", "BUILDER", "PRO", "MAX"];

/// Largest price the file may set, in KAS. Not a business rule, a typo guard: a fat-fingered
/// price above the entire coin supply can only be a mistake, and accepting it would take the
/// tier off sale with no error anywhere.
const MAX_PRICE_KAS: u64 = 1_000_000_000;

/// Largest euro price the file may set. The same typo guard, and also the bound that keeps the
/// quote arithmetic in `rate.rs` inside 128-bit integers with room to spare.
pub const MAX_PRICE_EUR: f64 = 1_000_000.0;

/// The currency a pricing file states its prices in. Payment is always in KAS.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Currency {
    Kas,
    Eur,
}

impl Currency {
    pub fn as_str(self) -> &'static str {
        match self {
            Currency::Kas => "KAS",
            Currency::Eur => "EUR",
        }
    }
}

/// "The most valuable tier whose price this payment covers", over any sompi table.
///
/// It generalises every table shape without special cases: with distinct ascending prices it
/// is the classic ladder; with one flat price every paid tier ties and the top one wins; with
/// a free tier priced at 0 that tier is skipped entirely.
///
/// A zero-priced tier is NEVER credited. Otherwise any dust transfer, or a payment of nothing
/// at all, would look like a purchase. A tier with no figure (off sale, never quoted) is a
/// zero here, so it cannot be bought either.
fn most_valuable_tier_covered(sompi: &[u64; 4], amount: u64) -> Option<&'static str> {
    TIER_NAMES
        .iter()
        .enumerate()
        .rev()
        .find(|(i, _)| sompi[*i] > 0 && amount >= sompi[*i])
        .map(|(_, name)| *name)
}

fn tier_index(tier: &str) -> Option<usize> {
    TIER_NAMES.iter().position(|n| *n == tier)
}

/// One immutable snapshot of what the pricing FILE says. Handed out behind an `Arc` so a
/// reload swaps the pointer and in-flight readers keep the table they started with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pricing {
    currency: Currency,
    /// True when this table came from a file. False only for [`Pricing::defaults`], which
    /// sells nothing: every price below is then meaningless and every tier is off sale.
    configured: bool,
    /// KAS mode: the price in sompi for each name in [`TIER_NAMES`], same order. EUR mode:
    /// all zero, because the file states no KAS figure (the quote does).
    sompi: [u64; 4],
    /// EUR mode: the price in euro cents, same order. KAS mode: all zero.
    eur_cents: [u64; 4],
    /// EUR mode: the struck-through list price in cents, 0 when there is none. KAS mode: zero.
    list_eur_cents: [u64; 4],
}

impl Pricing {
    /// The table in force when there is no file: NOTHING IS FOR SALE. Every tier is off sale,
    /// `/api/tiers` serves null prices, and no payment credits anything. An operator puts
    /// tiers on sale by writing the file, never by leaving it out.
    pub fn defaults() -> Self {
        Pricing {
            currency: Currency::Eur,
            configured: false,
            sompi: [0; 4],
            eur_cents: [0; 4],
            list_eur_cents: [0; 4],
        }
    }

    pub fn currency(&self) -> Currency {
        self.currency
    }

    /// False only for the no-file table, where nothing is for sale.
    pub fn is_configured(&self) -> bool {
        self.configured
    }

    /// Price of one tier in sompi, KAS mode only. In EUR mode this is 0 for every tier: the
    /// file states no KAS figure, the quote does (see [`Quoted`]). An unknown name is 0, which
    /// the credit rule treats as "never sold", so a caller cannot accidentally buy a tier that
    /// does not exist.
    pub fn price_sompi(&self, tier: &str) -> u64 {
        tier_index(tier).map(|i| self.sompi[i]).unwrap_or(0)
    }

    /// Price of one tier in euro cents, EUR mode only. 0 in KAS mode and for a free tier.
    pub fn price_eur_cents(&self, tier: &str) -> u64 {
        tier_index(tier).map(|i| self.eur_cents[i]).unwrap_or(0)
    }

    /// The struck-through list price of one tier in euro cents; 0 when the file states none.
    /// The shipped binary reads the whole array through [`quote_for`]; this per-tier read is
    /// for the tests that pin the file's parsing.
    #[cfg(test)]
    pub fn list_eur_cents(&self, tier: &str) -> u64 {
        tier_index(tier)
            .map(|i| self.list_eur_cents[i])
            .unwrap_or(0)
    }

    /// Every tier's euro price in cents, vocabulary order. The quote issuer keys on this whole
    /// array so a file edit that changes any price is a new quote.
    pub fn eur_cents_all(&self) -> [u64; 4] {
        self.eur_cents
    }

    /// Whether the file prices this tier above zero, in whichever currency it uses. This is
    /// "is it a paid tier", not "can it be bought right now" (that is [`unavailable_reason`]).
    pub fn is_paid(&self, tier: &str) -> bool {
        self.price_sompi(tier) > 0 || self.price_eur_cents(tier) > 0
    }

    /// True when this table needs an exchange rate to put a price on anything: a euro file
    /// with at least one paid tier. The rate refresher does nothing at all otherwise, so a KAS
    /// file, and a box with no file, never contact the rate source.
    pub fn needs_rate(&self) -> bool {
        self.currency == Currency::Eur && self.eur_cents.iter().any(|c| *c > 0)
    }

    /// Which tier a treasury payment of `sompi` credits under THIS table's KAS figures. Only
    /// meaningful in KAS mode; in EUR mode every figure is 0 and this answers `None`. The
    /// shipped binary never grades against the file directly: it grades against a
    /// [`CreditTable`], which in KAS mode is built from these same figures. The rule itself
    /// (`most_valuable_tier_covered`) is pinned here, on the file, by the tests below.
    #[cfg(test)]
    pub fn tier_for_amount(&self, sompi: u64) -> Option<&'static str> {
        most_valuable_tier_covered(&self.sompi, sompi)
    }

    /// The cheapest KAS price that buys anything, in sompi. `None` when nothing is for sale
    /// in KAS terms (EUR mode, or no file). Anything strictly below this credits no tier.
    pub fn min_paid_sompi(&self) -> Option<u64> {
        self.sompi.iter().copied().filter(|s| *s > 0).min()
    }

    /// Every tier and its KAS price in sompi, in vocabulary order (KAS mode).
    pub fn all(&self) -> Vec<(&'static str, u64)> {
        TIER_NAMES
            .iter()
            .enumerate()
            .map(|(i, n)| (*n, self.sompi[i]))
            .collect()
    }

    /// A one-line description for the boot log and the journal.
    pub fn describe(&self) -> String {
        if !self.configured {
            return "no pricing file: nothing is for sale".to_string();
        }
        match self.currency {
            Currency::Kas => format!("KAS {:?}", self.all()),
            Currency::Eur => format!(
                "EUR cents {:?}, list {:?}",
                TIER_NAMES
                    .iter()
                    .enumerate()
                    .map(|(i, n)| (*n, self.eur_cents[i]))
                    .collect::<Vec<_>>(),
                TIER_NAMES
                    .iter()
                    .enumerate()
                    .map(|(i, n)| (*n, self.list_eur_cents[i]))
                    .collect::<Vec<_>>()
            ),
        }
    }
}

/// The file's on-disk shape. `deny_unknown_fields` so a stray top-level key is an error rather
/// than a setting the operator believes they changed.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct PricingFile {
    /// Absent means KAS, which is the pre-2026-09-06 file unchanged.
    #[serde(default)]
    currency: Option<String>,
    tiers: BTreeMap<String, Box<RawValue>>,
    /// EUR only: the struck-through list price per tier. Partial is fine (a tier without an
    /// entry simply shows no list price); an entry must be at or above the tier's price.
    #[serde(default)]
    list: Option<BTreeMap<String, Box<RawValue>>>,
}

fn reject_unknown_tier<'a>(
    keys: impl Iterator<Item = &'a String>,
    map: &str,
) -> Result<(), String> {
    for key in keys {
        if !TIER_NAMES.contains(&key.as_str()) {
            return Err(format!(
                "unknown tier {key:?} in {map}; the vocabulary is fixed at {TIER_NAMES:?}"
            ));
        }
    }
    Ok(())
}

/// Read the original decimal token, including trailing zeros. Going through
/// f64 first can change a whole sompi or hide a ninth decimal or exponent.
/// Accept the original numeric format and plain decimal strings.
fn price_units(name: &str, raw: &RawValue, currency: Currency) -> Result<u64, String> {
    let literal = raw.get();
    let text = literal
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(literal);
    let (precision, ceiling) = match currency {
        Currency::Kas => (8, MAX_PRICE_KAS),
        // The existing euro file permits half cents, rounded up to cents.
        Currency::Eur => (3, MAX_PRICE_EUR as u64),
    };
    let invalid = || {
        format!(
            "tier {name:?} needs a nonnegative decimal {} price with at most {precision} places",
            currency.as_str()
        )
    };
    let (whole, fraction) = text.split_once('.').unwrap_or((text, ""));
    if whole.is_empty()
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || text.ends_with('.')
        || fraction.len() > precision
        || !fraction.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(invalid());
    }
    let whole = whole.parse::<u64>().map_err(|_| invalid())?;
    if whole > ceiling || (whole == ceiling && fraction.bytes().any(|b| b != b'0')) {
        return Err(format!(
            "tier {name:?} exceeds the {ceiling} {} sanity ceiling",
            currency.as_str()
        ));
    }
    // The ceilings and fixed precision bound both products below 10^18.
    let units = fraction
        .bytes()
        .fold(whole, |n, b| n * 10 + u64::from(b - b'0'))
        * 10u64.pow((precision - fraction.len()) as u32);
    Ok(match currency {
        Currency::Kas => units,
        Currency::Eur => (units + 5) / 10,
    })
}

/// Turn a parsed file into a validated table, or say exactly what is wrong with it.
///
/// Every rejection here is a case where taking the file at face value would misprice the money
/// path, so each one returns the error and leaves the previous table in force.
fn validate(file: PricingFile) -> Result<Pricing, String> {
    let currency = match file.currency.as_deref().map(str::trim) {
        None => Currency::Kas,
        Some(c) if c.eq_ignore_ascii_case("EUR") => Currency::Eur,
        Some(c) if c.eq_ignore_ascii_case("KAS") => Currency::Kas,
        Some(other) => {
            return Err(format!(
                "currency {other:?} is not supported; use \"EUR\", or omit the key for KAS"
            ))
        }
    };
    reject_unknown_tier(file.tiers.keys(), "tiers")?;
    let mut sompi = [0u64; 4];
    let mut eur_cents = [0u64; 4];
    let mut list_eur_cents = [0u64; 4];
    for (i, name) in TIER_NAMES.iter().enumerate() {
        let value = file
            .tiers
            .get(*name)
            .ok_or_else(|| format!("tier {name:?} is missing; list every tier explicitly"))?;
        let units = price_units(name, value, currency)?;
        match currency {
            Currency::Kas => sompi[i] = units,
            Currency::Eur => eur_cents[i] = units,
        }
    }
    if let Some(list) = file.list {
        if currency != Currency::Eur {
            return Err(
                "\"list\" prices are only meaningful with \"currency\": \"EUR\"; a KAS file \
                 has no list price"
                    .into(),
            );
        }
        reject_unknown_tier(list.keys(), "list")?;
        for (name, value) in &list {
            let cents = price_units(name, value, Currency::Eur)?;
            if cents == 0 {
                continue;
            }
            let i = tier_index(name).expect("checked above");
            if eur_cents[i] == 0 {
                return Err(format!(
                    "tier {name:?} is free but has a list price of {value} EUR; a free tier \
                     has nothing to discount"
                ));
            }
            if cents < eur_cents[i] {
                return Err(format!(
                    "tier {name:?} has a list price of {value} EUR below its price of {}.{:02} EUR; \
                     a list price is the figure the price is a discount FROM",
                    eur_cents[i] / 100, eur_cents[i] % 100
                ));
            }
            list_eur_cents[i] = cents;
        }
    }
    let nothing_for_sale = match currency {
        Currency::Kas => sompi.iter().all(|s| *s == 0),
        Currency::Eur => eur_cents.iter().all(|c| *c == 0),
    };
    if nothing_for_sale {
        return Err("every tier is priced at 0, which takes the whole money path off sale".into());
    }
    Ok(Pricing {
        currency,
        configured: true,
        sompi,
        eur_cents,
        list_eur_cents,
    })
}

/// Parse and validate a pricing file's TEXT. The file loader and the tests share this so a
/// test can build any table shape without touching the filesystem or the process cache.
pub fn parse(raw: &str) -> Result<Pricing, Refusal> {
    let parsed: PricingFile =
        serde_json::from_str(raw).map_err(|e| Refusal::invalid(format!("not valid JSON: {e}")))?;
    validate(parsed).map_err(Refusal::invalid)
}

/// Path the box uses when nothing is configured. `/etc/covex` already holds this service's other
/// operational files, and `ProtectSystem=strict` leaves /etc readable, so the sandboxed unit can
/// read this without any unit change.
pub const BOX_PRICING_PATH: &str = "/etc/covex/tier-pricing.json";

/// The flat 1 KAS table the test suite prices against when nothing else is configured.
///
/// Until 2026-09-06 the built-in default WAS a flat 1 KAS table and every money-path test
/// assumed it. The default is now "nothing is for sale", which is the right answer for a box
/// with no file and the wrong answer for a test that is grading the credit rule. So a TEST
/// build with `COVEX_TIER_PRICING_FILE` unset reads this committed fixture instead, which is
/// the old default written down where it can be seen. A shipped binary never reads it: this
/// constant does not exist outside `cargo test`.
#[cfg(test)]
pub const TEST_FIXTURE_PRICING_PATH: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/tier-pricing-kas.json"
);

/// Where the pricing file lives, in precedence order:
///
///   1. `COVEX_TIER_PRICING_FILE`, for anyone who wants it somewhere specific;
///   2. [`BOX_PRICING_PATH`], **if it exists** - so an operator can create that file on a running
///      box and have it take effect with no environment change and no restart;
///   3. `tier-pricing.json` beside the process, which is what a developer gets.
///
/// Under `cargo test` steps 2 and 3 are replaced by the committed KAS fixture (see
/// [`TEST_FIXTURE_PRICING_PATH`]), so the suite never depends on a file under /etc.
///
/// Resolved per call rather than cached, because "the file did not exist and now does" is the
/// exact transition an operator makes the first time they set a price.
pub fn pricing_path() -> PathBuf {
    if let Ok(p) = std::env::var("COVEX_TIER_PRICING_FILE") {
        if !p.trim().is_empty() {
            return PathBuf::from(p.trim());
        }
    }
    #[cfg(test)]
    {
        PathBuf::from(TEST_FIXTURE_PRICING_PATH)
    }
    #[cfg(not(test))]
    {
        let box_path = PathBuf::from(BOX_PRICING_PATH);
        if box_path.is_file() {
            return box_path;
        }
        PathBuf::from("tier-pricing.json")
    }
}

/// Why a pricing file did not take effect. The two kinds are kept apart deliberately, because
/// they need different fixes and one of them is nearly invisible without saying so out loud:
///
/// * `Unreadable` - the file EXISTS but this process cannot open it, almost always ownership.
///   The service reads it as its own user, so a file written by root as `root:root` is silently
///   unreadable. That case then falls back to the built-in defaults, and if those defaults
///   happen to match what the operator typed, the file looks like it is working while doing
///   nothing at all. This bit an operator on 2026-08-10, which is why it is its own variant.
/// * `Invalid` - the file was read and rejected on its contents.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RefusalKind {
    Unreadable,
    Invalid,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub kind: RefusalKind,
    /// Operator-facing explanation. Never contains the file path, so it is safe to serve on a
    /// public status endpoint; the path is in the log line instead.
    pub detail: String,
}

impl Refusal {
    fn unreadable(e: &std::io::Error) -> Self {
        Refusal {
            kind: RefusalKind::Unreadable,
            detail: format!(
                "the pricing file exists but the service cannot read it ({e}); check that it is \
                 owned so the service user can read it, then re-save it"
            ),
        }
    }
    fn invalid(detail: String) -> Self {
        Refusal {
            kind: RefusalKind::Invalid,
            detail,
        }
    }
}

/// Read and validate the file at `path`. `Ok(None)` means "no file there", which is not an
/// error: an unconfigured process runs on [`Pricing::defaults`], which sells nothing.
pub fn load_from(path: &std::path::Path) -> Result<Option<Pricing>, Refusal> {
    let raw = match std::fs::read_to_string(path) {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(Refusal::unreadable(&e)),
    };
    parse(&raw).map(Some)
}

/// Where the prices in force actually came from. Served on `/status` so that "my edit did
/// nothing" is answerable without shell access to the box: `defaults` when there is no file at
/// all (nothing is for sale), `file` when the file is being honoured, and `refused` when a file
/// exists but is not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PricingSource {
    Defaults,
    File,
    Refused,
}

impl PricingSource {
    pub fn as_str(self) -> &'static str {
        match self {
            PricingSource::Defaults => "defaults",
            PricingSource::File => "file",
            PricingSource::Refused => "refused",
        }
    }
}

/// What the prices in force are, and why.
#[derive(Debug, Clone)]
pub struct Health {
    pub source: PricingSource,
    pub currency: Currency,
    /// Present only when `source` is `Refused`. Safe to serve publicly (carries no path).
    pub detail: Option<String>,
}

struct Cache {
    snapshot: Arc<Pricing>,
    /// mtime of the file behind `snapshot`. `None` when the snapshot came from defaults, so the
    /// appearance of a file is itself a change worth reloading on.
    stamp: Option<SystemTime>,
    source: PricingSource,
    detail: Option<String>,
}

fn cache() -> &'static RwLock<Cache> {
    static CACHE: OnceLock<RwLock<Cache>> = OnceLock::new();
    CACHE.get_or_init(|| {
        RwLock::new(Cache {
            snapshot: Arc::new(Pricing::defaults()),
            stamp: None,
            source: PricingSource::Defaults,
            detail: None,
        })
    })
}

/// Whether the pricing file is being honoured, for `/status`.
///
/// This exists because of a real incident: a file written as `root:root` was unreadable by the
/// service, which fell back to defaults that happened to equal what the operator had typed. The
/// API looked perfectly correct while the file did nothing, and the only evidence was one line
/// in the journal. A refused file is now visible from outside the box.
pub fn health() -> Health {
    // Refresh first, so the answer describes the file as it is now rather than as it was at the
    // last request that happened to price something.
    let snapshot = current();
    let c = cache().read().expect("pricing cache poisoned");
    Health {
        source: c.source,
        currency: snapshot.currency(),
        detail: c.detail.clone(),
    }
}

/// The prices in force right now, as the FILE states them.
///
/// Cheap enough to call per request: it stats the file and only re-parses when the mtime moved.
/// That stat is what makes an edit on the box take effect immediately instead of at the next
/// restart, and it is the whole point of this module.
pub fn current() -> Arc<Pricing> {
    let path = pricing_path();
    let disk_stamp = std::fs::metadata(&path).and_then(|m| m.modified()).ok();

    {
        let c = cache().read().expect("pricing cache poisoned");
        if c.stamp == disk_stamp {
            return Arc::clone(&c.snapshot);
        }
    }

    // The file changed (or appeared, or vanished). Re-read it. Any failure keeps the table we
    // already have: a broken edit must not reprice anything.
    let mut c = cache().write().expect("pricing cache poisoned");
    match load_from(&path) {
        Ok(Some(fresh)) => {
            if *c.snapshot != fresh {
                info!(
                    path = %path.display(),
                    table = %fresh.describe(),
                    "tier pricing reloaded"
                );
            }
            c.snapshot = Arc::new(fresh);
            c.stamp = disk_stamp;
            c.source = PricingSource::File;
            c.detail = None;
        }
        Ok(None) => {
            let defaults = Pricing::defaults();
            if *c.snapshot != defaults {
                info!(
                    path = %path.display(),
                    "pricing file is gone; nothing is for sale until one exists"
                );
            }
            c.snapshot = Arc::new(defaults);
            c.stamp = None;
            c.source = PricingSource::Defaults;
            c.detail = None;
        }
        Err(refusal) => {
            // An UNREADABLE file gets its own message, because it is the failure that hides: the
            // prices fall back to whatever was in force, and if that matches what the operator
            // typed the file looks like it is working while being ignored entirely.
            match refusal.kind {
                RefusalKind::Unreadable => error!(
                    path = %path.display(),
                    error = %refusal.detail,
                    "PRICING FILE PRESENT BUT UNREADABLE; the prices being served are NOT from this file"
                ),
                RefusalKind::Invalid => error!(
                    path = %path.display(),
                    error = %refusal.detail,
                    "REFUSING the pricing file; keeping the prices already in force"
                ),
            }
            // Adopt the stamp anyway, so one broken file is logged once rather than on every
            // single request until someone fixes it. `/status` keeps reporting it in the
            // meantime, so the condition stays visible after the log line scrolls away.
            c.stamp = disk_stamp;
            c.source = PricingSource::Refused;
            c.detail = Some(refusal.detail);
        }
    }
    Arc::clone(&c.snapshot)
}

// -- What a customer is told right now ----------------------------------------------------------

/// The state of the exchange rate behind a quote, for `/api/tiers` and `/api/status`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RateStatus {
    /// KAS mode: no rate is involved.
    NotApplicable,
    /// A rate fetched inside the freshness window backs every figure served.
    Fresh,
    /// The last rate is older than `rate::STALE_AFTER_SECS`; nothing is quoted from it.
    Stale,
    /// No rate has been fetched at all, or the euro prices have no file to come from.
    Unavailable,
}

impl RateStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            RateStatus::NotApplicable => "not_applicable",
            RateStatus::Fresh => "fresh",
            RateStatus::Stale => "stale",
            RateStatus::Unavailable => "unavailable",
        }
    }
}

/// What a customer is told a tier costs RIGHT NOW, in KAS, and where that figure came from.
///
/// In KAS mode this is the file. In EUR mode it is the last quote the rate refresher published
/// (`rate.rs`), which exists only after its rows were written to the database, and only while
/// the rate behind it is fresh and the file still states the euro prices it was made from. A
/// tier with no figure here has `price_sompi == 0` and cannot be bought, built, or credited.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Quoted {
    pub currency: Currency,
    /// False when there is no pricing file: every tier is off sale whatever the rate says.
    pub configured: bool,
    sompi: [u64; 4],
    eur_cents: [u64; 4],
    list_eur_cents: [u64; 4],
    /// The rate the KAS figures were made at (EUR mode, when one has been fetched at all).
    pub rate: Option<crate::rate::RateSnapshot>,
    pub rate_status: RateStatus,
    /// Unix seconds until which the verifier honours these figures (EUR mode, fresh only).
    pub valid_until: Option<i64>,
}

impl Quoted {
    /// Price of one tier in sompi right now; 0 when it is free, off sale, or unknown.
    pub fn price_sompi(&self, tier: &str) -> u64 {
        tier_index(tier).map(|i| self.sompi[i]).unwrap_or(0)
    }

    pub fn price_eur_cents(&self, tier: &str) -> u64 {
        tier_index(tier).map(|i| self.eur_cents[i]).unwrap_or(0)
    }

    pub fn list_eur_cents(&self, tier: &str) -> u64 {
        tier_index(tier)
            .map(|i| self.list_eur_cents[i])
            .unwrap_or(0)
    }

    /// Whether this tier is free of charge under the file (as opposed to off sale). Never true
    /// when there is no file: "nothing is for sale" is not "everything is free".
    pub fn is_free(&self, tier: &str) -> bool {
        self.configured
            && tier_index(tier).is_some()
            && match self.currency {
                Currency::Kas => self.price_sompi(tier) == 0,
                Currency::Eur => self.price_eur_cents(tier) == 0,
            }
    }

    /// Whether a KAS figure can be stated for this tier right now: a paid tier with a live
    /// figure, or a free one. False for a paid tier with no quote and for everything when
    /// there is no file.
    pub fn has_kas_figure(&self, tier: &str) -> bool {
        self.is_free(tier) || self.price_sompi(tier) > 0
    }

    /// Which tier a payment of `sompi` would buy at today's figures.
    pub fn tier_for_amount(&self, sompi: u64) -> Option<&'static str> {
        most_valuable_tier_covered(&self.sompi, sompi)
    }

    /// The cheapest figure that buys anything right now; `None` when nothing is on sale.
    #[cfg(test)]
    pub fn min_paid_sompi(&self) -> Option<u64> {
        self.sompi.iter().copied().filter(|s| *s > 0).min()
    }
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Join a file table to a published quote, at `now`. Pure, so every branch is a unit test.
pub fn quote_for(
    file: &Pricing,
    published: Option<&crate::rate::PublishedQuote>,
    now: i64,
) -> Quoted {
    let base = Quoted {
        currency: file.currency,
        configured: file.configured,
        sompi: [0; 4],
        eur_cents: file.eur_cents,
        list_eur_cents: file.list_eur_cents,
        rate: None,
        rate_status: RateStatus::Unavailable,
        valid_until: None,
    };
    if !file.configured {
        return base;
    }
    match file.currency {
        Currency::Kas => Quoted {
            sompi: file.sompi,
            rate_status: RateStatus::NotApplicable,
            ..base
        },
        Currency::Eur => match published {
            // A quote made from euro prices the file no longer states is a figure the file
            // never showed at these prices; it waits for the refresher to reissue.
            Some(q) if q.eur_cents == file.eur_cents => {
                if crate::rate::is_stale(q.rate.fetched_at, now) {
                    Quoted {
                        rate: Some(q.rate),
                        rate_status: RateStatus::Stale,
                        ..base
                    }
                } else {
                    Quoted {
                        sompi: q.sompi,
                        rate: Some(q.rate),
                        rate_status: RateStatus::Fresh,
                        valid_until: Some(q.valid_until),
                        ..base
                    }
                }
            }
            _ => base,
        },
    }
}

/// What a customer is told right now. Reads the file (re-read on change) and the last
/// published quote; cheap enough to call per request.
pub fn quoted() -> Quoted {
    let file = current();
    let published = crate::rate::published();
    quote_for(&file, published.as_ref(), now_unix())
}

/// Why a named tier cannot be bought right now, or `None` when it can (or when the name is
/// not a tier at all, which callers already treat as "no tier fee"). The signer refuses to
/// build a payment for a tier that answers `Some` here: a request to buy a tier that has no
/// figure would otherwise become a transaction that pays nothing and credits nothing.
pub fn unavailable_reason(tier: &str) -> Option<&'static str> {
    let name = tier.to_uppercase();
    tier_index(&name)?;
    let file = current();
    if !file.is_configured() {
        return Some("no tier is for sale: the service has no pricing file");
    }
    if file.is_paid(&name) && quoted().price_sompi(&name) == 0 {
        return Some(
            "this tier has no KAS figure right now: the exchange rate behind its euro price is \
             unavailable; try again in a few minutes",
        );
    }
    None
}

// -- What a payment is graded against -----------------------------------------------------------

/// The KAS figures the payment verifier credits against.
///
/// KAS mode: the file, unchanged from before quotes existed. EUR mode: for each tier the LOWEST
/// sompi quoted inside the quote window, read from `tier_quotes` in the database, so a payer
/// who sent exactly what the page said is credited even if the rate moved before the six
/// confirmations landed, and nobody is credited below a figure the storefront actually showed.
/// A tier never quoted in the window is 0 here and buys nothing: fail closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CreditTable {
    sompi: [u64; 4],
}

impl CreditTable {
    /// The table that credits nothing. What the verifier uses when it cannot read the quotes.
    pub fn nothing() -> Self {
        CreditTable { sompi: [0; 4] }
    }

    /// KAS mode: today's figures ARE the file, so they are also what a payment is graded by.
    pub fn from_quoted(q: &Quoted) -> Self {
        CreditTable { sompi: q.sompi }
    }

    /// EUR mode: the per-tier minimums the database answered, `None` meaning "never quoted in
    /// the window", which is a 0 and never credits.
    pub fn from_minimums(mins: [Option<u64>; 4]) -> Self {
        CreditTable {
            sompi: mins.map(|m| m.unwrap_or(0)),
        }
    }

    pub fn tier_for_amount(&self, sompi: u64) -> Option<&'static str> {
        most_valuable_tier_covered(&self.sompi, sompi)
    }

    /// The cheapest figure this table credits; `None` when it credits nothing.
    #[cfg(test)]
    pub fn min_paid_sompi(&self) -> Option<u64> {
        self.sompi.iter().copied().filter(|s| *s > 0).min()
    }

    #[cfg(test)]
    pub fn price_sompi(&self, tier: &str) -> u64 {
        tier_index(tier).map(|i| self.sompi[i]).unwrap_or(0)
    }

    /// Every tier and the figure it is graded by, vocabulary order; what the verifier logs at
    /// the top of a tick.
    pub fn all(&self) -> Vec<(&'static str, u64)> {
        TIER_NAMES
            .iter()
            .enumerate()
            .map(|(i, n)| (*n, self.sompi[i]))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn write_file(name: &str, body: &str) -> PathBuf {
        let mut p = std::env::temp_dir();
        p.push(format!("covex-pricing-{name}-{}.json", std::process::id()));
        let mut f = std::fs::File::create(&p).expect("create temp pricing file");
        f.write_all(body.as_bytes())
            .expect("write temp pricing file");
        p
    }

    fn kas_map(explorer: f64, builder: f64, pro: f64, max: f64) -> BTreeMap<String, f64> {
        BTreeMap::from([
            ("EXPLORER".to_string(), explorer),
            ("BUILDER".to_string(), builder),
            ("PRO".to_string(), pro),
            ("MAX".to_string(), max),
        ])
    }

    fn table(explorer: f64, builder: f64, pro: f64, max: f64) -> Pricing {
        validate(kas_file(kas_map(explorer, builder, pro, max))).expect("valid table")
    }

    fn kas_file(tiers: BTreeMap<String, f64>) -> PricingFile {
        let json = serde_json::to_string(&serde_json::json!({ "tiers": tiers })).unwrap();
        serde_json::from_str(&json).unwrap()
    }

    /// The live configuration: three equal euro tiers with a struck list price.
    const EUR_FILE: &str = r#"{ "currency": "EUR",
        "tiers": { "EXPLORER": 0, "BUILDER": 20, "PRO": 20, "MAX": 20 },
        "list":  { "BUILDER": 50, "PRO": 50, "MAX": 50 } }"#;

    fn published(
        eur_cents: [u64; 4],
        sompi: [u64; 4],
        fetched_at: i64,
    ) -> crate::rate::PublishedQuote {
        crate::rate::PublishedQuote {
            rate: crate::rate::RateSnapshot {
                rate_microeur: 28_450,
                fetched_at,
            },
            eur_cents,
            sompi,
            issued_at: fetched_at,
            valid_until: fetched_at + crate::rate::QUOTE_VALIDITY_SECS,
        }
    }

    // -- the credit rule, across every table shape an operator can write --------------------

    #[test]
    fn a_classic_ascending_ladder_credits_the_tier_that_was_paid_for() {
        let p = table(0.0, 100.0, 500.0, 1000.0);
        assert_eq!(p.tier_for_amount(100 * SOMPI_PER_KAS), Some("BUILDER"));
        assert_eq!(p.tier_for_amount(500 * SOMPI_PER_KAS), Some("PRO"));
        assert_eq!(p.tier_for_amount(1000 * SOMPI_PER_KAS), Some("MAX"));
        // Between two rungs you keep the rung you cleared, never the one above it.
        assert_eq!(p.tier_for_amount(499 * SOMPI_PER_KAS), Some("BUILDER"));
    }

    #[test]
    fn a_flat_table_credits_the_top_tier_so_nobody_is_shortchanged() {
        let p = table(1.0, 1.0, 1.0, 1.0);
        assert_eq!(p.tier_for_amount(SOMPI_PER_KAS), Some("MAX"));
        assert_eq!(p.tier_for_amount(50 * SOMPI_PER_KAS), Some("MAX"));
    }

    #[test]
    fn underpay_and_dust_credit_nothing_whatever_the_table_says() {
        for p in [table(0.0, 100.0, 500.0, 1000.0), table(1.0, 1.0, 1.0, 1.0)] {
            let floor = p.min_paid_sompi().expect("something is for sale");
            assert_eq!(p.tier_for_amount(floor - 1), None);
            assert_eq!(p.tier_for_amount(1), None);
            assert_eq!(p.tier_for_amount(0), None);
        }
    }

    #[test]
    fn a_zero_priced_tier_can_never_be_bought() {
        // EXPLORER is free here. Paying exactly nothing, or dust, must not credit it: otherwise
        // every stray transfer to the treasury would read as a purchase.
        let p = table(0.0, 100.0, 500.0, 1000.0);
        assert_eq!(p.price_sompi("EXPLORER"), 0);
        assert_eq!(p.tier_for_amount(0), None);
        for amount in [1u64, 99 * SOMPI_PER_KAS] {
            assert_ne!(p.tier_for_amount(amount), Some("EXPLORER"));
        }
    }

    #[test]
    fn fractional_prices_survive_the_round_trip_to_sompi() {
        let p = table(0.5, 0.1, 2.5, 12.34);
        assert_eq!(p.price_sompi("EXPLORER"), 50_000_000);
        assert_eq!(p.price_sompi("BUILDER"), 10_000_000);
        assert_eq!(p.price_sompi("PRO"), 250_000_000);
        assert_eq!(p.price_sompi("MAX"), 1_234_000_000);
        // The advertised KAS figure a payer is told to send must buy the tier it advertises.
        for (name, sompi) in p.all() {
            if sompi > 0 {
                assert!(
                    p.tier_for_amount(sompi).is_some(),
                    "{name} cannot be bought"
                );
            }
        }
    }

    // -- validation: every rejection leaves prices alone rather than cheapening them --------

    #[test]
    fn an_unknown_tier_name_is_rejected_rather_than_ignored() {
        let mut tiers = kas_map(1.0, 1.0, 1.0, 1.0);
        tiers.insert("PRRO".to_string(), 1.0);
        let err =
            validate(kas_file(tiers)).expect_err("a typo'd tier must not be silently dropped");
        assert!(
            err.contains("PRRO"),
            "error should name the bad key, got: {err}"
        );
    }

    #[test]
    fn a_missing_tier_is_rejected() {
        let err = validate(kas_file(BTreeMap::from([
            ("EXPLORER".to_string(), 1.0),
            ("BUILDER".to_string(), 1.0),
        ])))
        .expect_err("a partial table must not be accepted");
        assert!(
            err.contains("PRO"),
            "error should name the missing tier, got: {err}"
        );
    }

    #[test]
    fn negative_and_nonsense_prices_are_rejected() {
        assert!(validate(kas_file(kas_map(-1.0, 1.0, 1.0, 1.0))).is_err());
        assert!(validate(kas_file(kas_map(f64::NAN, 1.0, 1.0, 1.0))).is_err());
        assert!(
            validate(kas_file(kas_map(1.0, 1.0, 1.0, MAX_PRICE_KAS as f64 * 2.0))).is_err(),
            "an absurd price is a typo, and accepting it takes the tier off sale silently"
        );
    }

    #[test]
    fn an_all_zero_table_is_rejected_because_it_disables_the_money_path() {
        assert!(validate(kas_file(kas_map(0.0, 0.0, 0.0, 0.0))).is_err());
        assert!(
            parse(
                r#"{ "currency": "EUR", "tiers": { "EXPLORER": 0, "BUILDER": 0, "PRO": 0, "MAX": 0 } }"#
            )
            .is_err(),
            "the same refusal in euros"
        );
    }

    // -- the euro file ----------------------------------------------------------------------

    #[test]
    fn a_euro_file_states_cents_and_list_prices_and_no_kas_figure() {
        let p = parse(EUR_FILE).expect("the live configuration parses");
        assert_eq!(p.currency(), Currency::Eur);
        assert!(p.is_configured());
        assert!(p.needs_rate());
        assert_eq!(p.price_eur_cents("EXPLORER"), 0);
        for t in ["BUILDER", "PRO", "MAX"] {
            assert_eq!(p.price_eur_cents(t), 2000, "{t} is EUR 20");
            assert_eq!(p.list_eur_cents(t), 5000, "{t} lists at EUR 50");
            assert!(p.is_paid(t));
            // The FILE states no KAS figure: that is the quote's job.
            assert_eq!(p.price_sompi(t), 0);
        }
        assert!(!p.is_paid("EXPLORER"));
        assert_eq!(p.list_eur_cents("EXPLORER"), 0);
        assert_eq!(
            p.min_paid_sompi(),
            None,
            "a euro file has no KAS floor of its own"
        );
        assert_eq!(
            p.tier_for_amount(u64::MAX),
            None,
            "the file itself credits nothing"
        );
    }

    #[test]
    fn fractional_euro_prices_round_to_cents() {
        let p = parse(
            r#"{ "currency": "EUR", "tiers": { "EXPLORER": 0, "BUILDER": 19.99, "PRO": 20.005, "MAX": 20 } }"#,
        )
        .expect("parses");
        assert_eq!(p.price_eur_cents("BUILDER"), 1999);
        // Half a cent rounds, it does not truncate to a price one cent light.
        assert_eq!(p.price_eur_cents("PRO"), 2001);
        assert_eq!(p.price_eur_cents("MAX"), 2000);
    }

    #[test]
    fn a_kas_file_is_unchanged_by_the_euro_work() {
        let p = parse(r#"{ "tiers": { "EXPLORER": 1, "BUILDER": 1, "PRO": 1, "MAX": 1 } }"#)
            .expect("parses");
        assert_eq!(p.currency(), Currency::Kas);
        assert!(!p.needs_rate(), "a KAS file never contacts the rate source");
        assert_eq!(p.price_sompi("MAX"), SOMPI_PER_KAS);
        assert_eq!(p.price_eur_cents("MAX"), 0);
        assert_eq!(p.tier_for_amount(SOMPI_PER_KAS), Some("MAX"));
        // An explicit "KAS" is accepted as the same thing, so an operator can be explicit.
        let explicit = parse(
            r#"{ "currency": "KAS", "tiers": { "EXPLORER": 1, "BUILDER": 1, "PRO": 1, "MAX": 1 } }"#,
        )
        .expect("parses");
        assert_eq!(explicit, p);
    }

    #[test]
    fn an_unknown_currency_is_refused() {
        let err = parse(
            r#"{ "currency": "USD", "tiers": { "EXPLORER": 0, "BUILDER": 20, "PRO": 20, "MAX": 20 } }"#,
        )
        .expect_err("only EUR and KAS exist here");
        assert!(
            err.detail.contains("USD"),
            "names the currency: {}",
            err.detail
        );
    }

    #[test]
    fn list_prices_are_refused_on_a_kas_file() {
        let err = parse(
            r#"{ "tiers": { "EXPLORER": 1, "BUILDER": 1, "PRO": 1, "MAX": 1 }, "list": { "PRO": 2 } }"#,
        )
        .expect_err("a KAS file has no list price");
        assert!(err.detail.contains("list"), "{}", err.detail);
    }

    #[test]
    fn a_list_price_below_the_price_is_a_typo_and_is_refused() {
        let err = parse(
            r#"{ "currency": "EUR", "tiers": { "EXPLORER": 0, "BUILDER": 20, "PRO": 20, "MAX": 20 }, "list": { "PRO": 10 } }"#,
        )
        .expect_err("a discount FROM 10 TO 20 is not a discount");
        assert!(err.detail.contains("PRO"), "{}", err.detail);
    }

    #[test]
    fn a_list_price_on_a_free_tier_is_refused() {
        assert!(parse(
            r#"{ "currency": "EUR", "tiers": { "EXPLORER": 0, "BUILDER": 20, "PRO": 20, "MAX": 20 }, "list": { "EXPLORER": 50 } }"#
        )
        .is_err());
    }

    #[test]
    fn a_list_price_may_be_partial_and_unknown_list_keys_are_refused() {
        let p = parse(
            r#"{ "currency": "EUR", "tiers": { "EXPLORER": 0, "BUILDER": 20, "PRO": 20, "MAX": 20 }, "list": { "MAX": 50 } }"#,
        )
        .expect("partial list is fine");
        assert_eq!(p.list_eur_cents("MAX"), 5000);
        assert_eq!(
            p.list_eur_cents("PRO"),
            0,
            "no list price stated, none shown"
        );
        assert!(parse(
            r#"{ "currency": "EUR", "tiers": { "EXPLORER": 0, "BUILDER": 20, "PRO": 20, "MAX": 20 }, "list": { "PRRO": 50 } }"#
        )
        .is_err());
    }

    // -- the no-file default sells nothing --------------------------------------------------

    #[test]
    fn defaults_sell_nothing_at_all() {
        let d = Pricing::defaults();
        assert!(!d.is_configured());
        assert!(!d.needs_rate(), "no file means no rate fetch either");
        assert_eq!(d.min_paid_sompi(), None);
        for t in TIER_NAMES {
            assert_eq!(d.price_sompi(t), 0);
            assert!(!d.is_paid(t));
        }
        assert_eq!(
            d.tier_for_amount(u64::MAX),
            None,
            "with no file, no amount of money buys a tier"
        );
        let q = quote_for(&d, None, 1_700_000_000);
        assert!(!q.configured);
        assert_eq!(q.rate_status, RateStatus::Unavailable);
        for t in TIER_NAMES {
            assert!(!q.is_free(t), "off sale is not free: {t}");
            assert!(!q.has_kas_figure(t));
        }
        assert_eq!(q.tier_for_amount(u64::MAX), None);
    }

    // -- the quote: file joined to the published rate ---------------------------------------

    #[test]
    fn a_kas_file_quotes_itself_with_no_rate_involved() {
        let p = table(0.0, 100.0, 500.0, 1000.0);
        let q = quote_for(&p, None, 1_700_000_000);
        assert_eq!(q.currency, Currency::Kas);
        assert_eq!(q.rate_status, RateStatus::NotApplicable);
        assert_eq!(q.price_sompi("PRO"), 500 * SOMPI_PER_KAS);
        assert!(q.is_free("EXPLORER"));
        assert!(q.has_kas_figure("EXPLORER"));
        assert!(q.has_kas_figure("MAX"));
        assert_eq!(q.valid_until, None);
        assert_eq!(q.tier_for_amount(500 * SOMPI_PER_KAS), Some("PRO"));
        // And a published euro quote lying around changes nothing for a KAS file.
        let stray = published([0, 2000, 2000, 2000], [0, 1, 1, 1], 1_700_000_000);
        assert_eq!(quote_for(&p, Some(&stray), 1_700_000_000), q);
    }

    #[test]
    fn a_euro_file_with_a_fresh_published_quote_serves_that_quote() {
        let p = parse(EUR_FILE).expect("parses");
        let now = 1_700_000_000;
        let q = published(
            p.eur_cents_all(),
            [0, 70_300_000_000, 70_300_000_000, 70_300_000_000],
            now - 60,
        );
        let quoted = quote_for(&p, Some(&q), now);
        assert_eq!(quoted.rate_status, RateStatus::Fresh);
        assert_eq!(quoted.price_sompi("PRO"), 70_300_000_000);
        assert_eq!(quoted.price_eur_cents("PRO"), 2000);
        assert_eq!(quoted.list_eur_cents("PRO"), 5000);
        assert_eq!(quoted.valid_until, Some(q.valid_until));
        assert!(quoted.is_free("EXPLORER"));
        assert!(quoted.has_kas_figure("MAX"));
        assert_eq!(quoted.tier_for_amount(70_300_000_000), Some("MAX"));
        assert_eq!(quoted.tier_for_amount(70_300_000_000 - 1), None);
    }

    #[test]
    fn a_euro_file_with_no_published_quote_is_off_sale_not_free() {
        let p = parse(EUR_FILE).expect("parses");
        let quoted = quote_for(&p, None, 1_700_000_000);
        assert_eq!(quoted.rate_status, RateStatus::Unavailable);
        assert_eq!(quoted.price_sompi("PRO"), 0);
        assert!(
            !quoted.has_kas_figure("PRO"),
            "a paid tier with no rate has no figure"
        );
        assert!(quoted.is_free("EXPLORER"), "the free tier is still free");
        assert_eq!(
            quoted.tier_for_amount(u64::MAX),
            None,
            "nothing is credited on no rate"
        );
        // The euro prices are still served: the page can say EUR 20 while saying the KAS
        // figure is unavailable.
        assert_eq!(quoted.price_eur_cents("PRO"), 2000);
    }

    #[test]
    fn a_stale_rate_quotes_nothing_and_says_so() {
        let p = parse(EUR_FILE).expect("parses");
        let now = 1_700_000_000;
        let q = published(
            p.eur_cents_all(),
            [0, 1, 1, 1],
            now - crate::rate::STALE_AFTER_SECS - 1,
        );
        let quoted = quote_for(&p, Some(&q), now);
        assert_eq!(quoted.rate_status, RateStatus::Stale);
        assert_eq!(quoted.price_sompi("PRO"), 0);
        assert_eq!(quoted.valid_until, None);
        assert!(
            quoted.rate.is_some(),
            "the stale rate is still reported, never used"
        );
        // Exactly at the window's edge is still fresh.
        let q = published(
            p.eur_cents_all(),
            [0, 1, 1, 1],
            now - crate::rate::STALE_AFTER_SECS,
        );
        assert_eq!(quote_for(&p, Some(&q), now).rate_status, RateStatus::Fresh);
    }

    #[test]
    fn a_quote_made_from_prices_the_file_no_longer_states_is_not_served() {
        // The operator edited EUR 20 to EUR 25. The published quote says 20. Until the
        // refresher reissues, no figure is shown: a figure for a price the file no longer
        // states would be honoured by nobody.
        let p = parse(
            r#"{ "currency": "EUR", "tiers": { "EXPLORER": 0, "BUILDER": 25, "PRO": 25, "MAX": 25 } }"#,
        )
        .expect("parses");
        let now = 1_700_000_000;
        let q = published([0, 2000, 2000, 2000], [0, 1, 1, 1], now);
        let quoted = quote_for(&p, Some(&q), now);
        assert_eq!(quoted.rate_status, RateStatus::Unavailable);
        assert_eq!(quoted.price_sompi("PRO"), 0);
    }

    // -- the credit table -------------------------------------------------------------------

    #[test]
    fn the_credit_table_from_minimums_treats_never_quoted_as_unbuyable() {
        let t = CreditTable::from_minimums([None, Some(700), None, Some(700)]);
        assert_eq!(t.price_sompi("PRO"), 0);
        assert_eq!(t.tier_for_amount(700), Some("MAX"));
        assert_eq!(t.tier_for_amount(699), None);
        assert_eq!(t.min_paid_sompi(), Some(700));
        assert_eq!(CreditTable::nothing().tier_for_amount(u64::MAX), None);
        assert_eq!(CreditTable::nothing().min_paid_sompi(), None);
    }

    #[test]
    fn the_credit_table_from_a_kas_quote_is_the_file() {
        let p = table(0.0, 100.0, 500.0, 1000.0);
        let t = CreditTable::from_quoted(&quote_for(&p, None, 0));
        assert_eq!(t.all(), p.all());
        assert_eq!(t.tier_for_amount(999 * SOMPI_PER_KAS), Some("PRO"));
    }

    // -- the file path: parsing, absence, and malformed content -----------------------------

    #[test]
    fn a_well_formed_file_loads() {
        let p = write_file(
            "good",
            r#"{ "tiers": { "EXPLORER": 0, "BUILDER": 2, "PRO": 3, "MAX": 4 } }"#,
        );
        let loaded = load_from(&p).expect("loads").expect("file exists");
        assert_eq!(loaded.price_sompi("BUILDER"), 2 * SOMPI_PER_KAS);
        assert_eq!(loaded.tier_for_amount(4 * SOMPI_PER_KAS), Some("MAX"));
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn a_missing_file_is_not_an_error_and_yields_defaults_upstream() {
        let mut p = std::env::temp_dir();
        p.push("covex-pricing-definitely-not-here.json");
        let _ = std::fs::remove_file(&p);
        assert_eq!(load_from(&p), Ok(None));
    }

    #[test]
    fn malformed_json_is_an_error_so_the_caller_can_keep_the_old_prices() {
        let p = write_file("broken", "{ this is not json");
        assert!(load_from(&p).is_err());
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn an_unknown_top_level_key_is_an_error() {
        // A file with `tier` instead of `tiers` would otherwise parse as "no tiers at all".
        let p = write_file(
            "stray",
            r#"{ "tiers": { "EXPLORER": 1, "BUILDER": 1, "PRO": 1, "MAX": 1 }, "tierz": {} }"#,
        );
        assert!(load_from(&p).is_err());
        let _ = std::fs::remove_file(&p);
    }

    /// The failure that hid on 2026-08-10: a file the service cannot open must be reported as
    /// its OWN kind, not lumped in with a bad edit and not mistaken for "no file".
    ///
    /// The real case is a root:root file under a service running as `covex`, which no unit
    /// test can create portably (and a directory is not a stand-in: on Windows opening one
    /// reports NotFound, which correctly means "no pricing file"). What is testable, and what
    /// actually matters, is the classification and the wording an operator will act on.
    #[test]
    fn a_file_that_cannot_be_opened_is_unreadable_not_invalid() {
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        let refusal = Refusal::unreadable(&denied);
        assert_eq!(
            refusal.kind,
            RefusalKind::Unreadable,
            "an open failure must not be reported as a content problem, got: {}",
            refusal.detail
        );
        assert!(
            refusal.detail.contains("cannot read"),
            "the message must say the service cannot read it, got: {}",
            refusal.detail
        );
        assert!(
            refusal.detail.contains("owned"),
            "the message must point at ownership, which is the actual cause, got: {}",
            refusal.detail
        );
    }

    #[test]
    fn a_missing_file_is_the_no_file_case_and_never_a_refusal() {
        // The one IO error that must NOT become a refusal: absence is a legitimate state that
        // means "nothing is for sale", and turning it into a refusal would report every
        // unconfigured box as broken rather than as unconfigured.
        let mut p = std::env::temp_dir();
        p.push("covex-pricing-absent-on-purpose.json");
        let _ = std::fs::remove_file(&p);
        assert!(matches!(load_from(&p), Ok(None)));
    }

    #[test]
    fn a_bad_edit_is_invalid_not_unreadable() {
        let p = write_file("kindcheck", "{ not json");
        assert_eq!(
            load_from(&p).expect_err("malformed").kind,
            RefusalKind::Invalid
        );
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn a_refusal_detail_never_leaks_the_file_path() {
        // `/status` serves this string publicly, so it must not describe the filesystem.
        let refusal =
            Refusal::unreadable(&std::io::Error::from(std::io::ErrorKind::PermissionDenied));
        assert!(
            !refusal.detail.contains(std::path::MAIN_SEPARATOR),
            "detail leaked a path: {}",
            refusal.detail
        );
        let p = write_file("leakcheck", "{ not json");
        let invalid = load_from(&p).expect_err("invalid");
        assert!(
            !invalid.detail.contains(&p.display().to_string()),
            "detail leaked the path: {}",
            invalid.detail
        );
        let _ = std::fs::remove_file(&p);
    }

    /// The path the shipped binary looks at on the box is the path the operator runbook and
    /// the environment example tell the operator to write. A runbook naming a different path
    /// is the 2026-08-10 failure again: a file that is edited, saved, and never read.
    #[test]
    fn the_runbook_and_the_env_example_name_the_box_path_the_binary_reads() {
        let runbook = include_str!("../../deploy/TIER-PRICING.md");
        assert!(
            runbook.contains(BOX_PRICING_PATH),
            "deploy/TIER-PRICING.md must name {BOX_PRICING_PATH}"
        );
        let env_example = include_str!("../../.env.example");
        assert!(
            env_example.contains(BOX_PRICING_PATH),
            ".env.example must name {BOX_PRICING_PATH}"
        );
    }

    /// The suite prices against the committed KAS fixture, and that fixture is the flat 1 KAS
    /// table the old default was. Pinned, because every money-path test that reads
    /// `pricing::current()` assumes it, and a fixture that drifted would move all of them.
    #[test]
    fn the_test_fixture_is_the_flat_one_kas_table_the_suite_assumes() {
        let path = PathBuf::from(TEST_FIXTURE_PRICING_PATH);
        let fixture = load_from(&path)
            .expect("the fixture parses")
            .expect("the fixture exists");
        assert_eq!(fixture.currency(), Currency::Kas);
        for t in TIER_NAMES {
            assert_eq!(
                fixture.price_sompi(t),
                SOMPI_PER_KAS,
                "{t} is 1 KAS in the fixture"
            );
        }
        if std::env::var("COVEX_TIER_PRICING_FILE").is_err() {
            assert_eq!(
                pricing_path(),
                path,
                "a test build with no override reads the fixture"
            );
            let live = current();
            assert_eq!(*live, fixture);
            assert_eq!(live.tier_for_amount(SOMPI_PER_KAS), Some("MAX"));
        }
    }
}

#[cfg(test)]
mod exact_price_tests {
    use super::*;

    fn kas(value: &str) -> Result<Pricing, Refusal> {
        parse(&format!(
            r#"{{"tiers":{{"EXPLORER":0,"BUILDER":{value},"PRO":2,"MAX":3}}}}"#
        ))
    }

    #[test]
    fn exact_kas_survives_the_file_boundary() {
        for (price, expected) in [
            ("0.00000001", 1),
            ("1.25000001", 125_000_001),
            ("90071992.54740993", 9_007_199_254_740_993),
            ("999999999.99999999", 99_999_999_999_999_999),
            ("1000000000", 100_000_000_000_000_000),
            (r#""0.00000001""#, 1),
        ] {
            assert_eq!(
                kas(price).unwrap().price_sompi("BUILDER"),
                expected,
                "{price}"
            );
        }
    }

    #[test]
    fn malformed_price_cannot_be_rounded_into_a_valid_quote() {
        for value in [
            "0.000000001",
            "0.000000010",
            "1.000000005",
            "1e-8",
            "1E+1",
            "-0",
            "-1",
            "1000000000.00000001",
            "18446744073709551616",
            "true",
            "null",
            r#""1e1""#,
            r#""1.""#,
            r#"" 1""#,
            r#""+1""#,
            r#""1.000000001""#,
        ] {
            assert!(kas(value).is_err(), "accepted {value}");
        }
    }

    #[test]
    fn euro_half_cents_round_up_in_decimal() {
        let p = parse(
            r#"{"currency":"EUR","tiers":{"EXPLORER":0,"BUILDER":1.005,"PRO":2.675,"MAX":3},
                "list":{"BUILDER":2.005}}"#,
        )
        .unwrap();
        assert_eq!(p.price_eur_cents("BUILDER"), 101);
        assert_eq!(p.price_eur_cents("PRO"), 268);
        assert_eq!(p.list_eur_cents("BUILDER"), 201);
    }
}
