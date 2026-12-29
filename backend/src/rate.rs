//! rate.rs - the EUR/KAS exchange rate behind a euro-priced tier, and the quotes made from it.
//!
//! WHY THIS EXISTS
//! Since 2026-09-06 a paid tier is PRICED IN EUR and PAID IN KAS (`pricing.rs`). Somebody has
//! to turn "EUR 20" into "N KAS", and that somebody must be honest about three things: where
//! the rate came from, how old it is, and exactly which KAS figure was shown to a payer so the
//! payment verifier can honour it later. This module is that somebody.
//!
//! WHAT IT DOES
//!   * One bounded GET per [`REFRESH`] to the public Kaspa REST index's market-data document,
//!     reading `current_price.eur`. 20 s timeout, at most [`MAX_ATTEMPTS`] attempts with a
//!     2/4/8 s backoff, no credential and no identity (the backend sets no User-Agent). Every
//!     answer is validated: finite, above zero, inside a sanity band. The destination and its
//!     caps are enumerated in deploy/EGRESS.md.
//!   * A rate older than [`STALE_AFTER_SECS`] is STALE and quotes nothing. There is no fallback
//!     rate, no "last known good", no constant. A stale rate takes the paid tiers off sale
//!     until a fresh one arrives, and `/api/tiers` says so.
//!   * Whenever a fresh rate arrives, or the pricing file changes its euro prices, a QUOTE is
//!     issued: every paid tier's KAS figure at that rate, in exact integer arithmetic
//!     ([`quote_sompi`]), rounded UP to a whole 0.01 KAS. The quote's rows are written to
//!     `tier_quotes` in ONE transaction and only THEN published for `/api/tiers` to serve. A
//!     quote that could not be recorded is never shown, because the verifier would never
//!     honour it.
//!   * The verifier (payment_verifier.rs) credits a payment against the LOWEST figure quoted
//!     for each tier inside [`QUOTE_VALIDITY_SECS`], read back from the database. So a payer
//!     who sent exactly what the page said is credited even if the rate moved before the six
//!     confirmations landed, and nobody is credited below a figure the storefront actually
//!     showed in that window.
//!
//! WHAT IT NEVER DOES
//! It never runs unless the pricing file needs it (`Pricing::needs_rate`): a KAS file, and a
//! box with no file, never contact the rate source at all. It never writes anything but
//! `tier_quotes`. It never decides whether a payment exists, its amount, or its finality (all
//! still our own node); it decides only what a euro price is in KAS today.
//!
//! ENVIRONMENT
//!
//!   COVEX_RATE_SOURCE_BASE   Base URL of the rate source. Exists ONLY so tests can point at a
//!                            fixture server; production never sets it.

use std::sync::{OnceLock, RwLock};
use std::time::{Duration, SystemTime};
use tracing::{debug, info, warn};

/// Printed with every rate this module publishes, so the log and the API name their source.
pub const SOURCE_LABEL: &str = "api.kaspa.org (public Kaspa REST index, market data)";

/// Default base URL. Overridable ONLY so tests can point at a fixture; production never sets it.
const DEFAULT_BASE: &str = "https://api.kaspa.org";

/// The market-data document, relative to the base.
const MARKET_DATA_PATH: &str = "/info/market-data";

/// How often the rate is fetched. One bounded GET per interval, whether or not the last one
/// succeeded: a failing source is retried at the next interval, never hammered.
pub const REFRESH: Duration = Duration::from_secs(300);

/// A rate older than this quotes nothing. Six refresh intervals: a source outage of half an
/// hour takes the paid tiers off sale rather than pricing them from a figure nobody has
/// checked, and that state is visible on `/api/tiers` and `/api/status`.
pub const STALE_AFTER_SECS: i64 = 1800;

/// How long the verifier honours a quoted figure after it was issued. A payer who saw a
/// figure has this long to have their payment confirm before it is graded only against newer
/// quotes. Stored on every row at issuance, so changing this constant later never shortens a
/// window a payer was already told about.
pub const QUOTE_VALIDITY_SECS: i64 = 3600;

/// Per-request timeout. Short enough that a hung source costs one attempt, never the loop.
pub const HTTP_TIMEOUT: Duration = Duration::from_secs(20);

/// How many times one refresh asks before recording a failure and waiting for the next one.
pub const MAX_ATTEMPTS: u32 = 4;

/// Base delay for the exponential backoff between attempts within one refresh: 0, 2, 4, 8 s.
pub const BACKOFF_BASE: Duration = Duration::from_secs(2);

/// How often the loop wakes to check whether a refresh is due or the pricing file changed.
/// Not a network cadence: a wake-up that has nothing to do costs one `stat` of the file.
const POLL: Duration = Duration::from_secs(5);

/// The rate is kept as an INTEGER number of micro-euro per KAS so every quote is exact.
pub const MICROEUR_PER_EUR: u64 = 1_000_000;

/// Sanity band for the rate, in micro-euro per KAS: 0.0001 EUR to 100 EUR per KAS. A figure
/// outside it is not a market rate, it is a broken document, and it is refused rather than
/// turned into a price.
pub const MIN_RATE_MICROEUR: u64 = 100;
pub const MAX_RATE_MICROEUR: u64 = 100 * MICROEUR_PER_EUR;

/// One hundredth of a KAS, in sompi. Every quoted figure is a whole number of these, so a
/// payer is never asked to type a figure with eight decimals.
pub const SOMPI_PER_CENTI_KAS: u64 = 1_000_000;

/// How long to wait before attempt number `attempt` (1-based). Attempt 1 waits not at all; after
/// that it doubles: 2s, 4s, 8s. Pure so the schedule is asserted rather than assumed, and capped
/// well inside one [`REFRESH`] interval so a refresh can never overrun into the next.
pub fn backoff_delay(attempt: u32) -> Duration {
    if attempt <= 1 {
        return Duration::ZERO;
    }
    let shift = (attempt - 2).min(16);
    BACKOFF_BASE * 2u32.pow(shift)
}

/// Total time one refresh can spend retrying. Asserted in the tests against [`REFRESH`].
pub fn max_fetch_backoff() -> Duration {
    (1..=MAX_ATTEMPTS).map(backoff_delay).sum()
}

/// The base URL in force: the env override when set (tests only), the public index otherwise.
pub fn base_url() -> String {
    std::env::var("COVEX_RATE_SOURCE_BASE").unwrap_or_else(|_| DEFAULT_BASE.to_string())
}

/// Whether a rate fetched at `fetched_at` is too old to quote from, at `now`. Exactly
/// [`STALE_AFTER_SECS`] old is still fresh; one second more is not.
pub fn is_stale(fetched_at: i64, now: i64) -> bool {
    now.saturating_sub(fetched_at) > STALE_AFTER_SECS
}

/// Turn a floating EUR-per-KAS figure into whole micro-euro, or say why it is not a rate.
pub fn rate_to_microeur(eur_per_kas: f64) -> Result<u64, String> {
    if !eur_per_kas.is_finite() || eur_per_kas <= 0.0 {
        return Err(format!("{eur_per_kas} is not a rate"));
    }
    let micro = (eur_per_kas * MICROEUR_PER_EUR as f64).round();
    if micro < MIN_RATE_MICROEUR as f64 || micro > MAX_RATE_MICROEUR as f64 {
        return Err(format!(
            "{eur_per_kas} EUR per KAS is outside the {}..{} EUR sanity band",
            MIN_RATE_MICROEUR as f64 / MICROEUR_PER_EUR as f64,
            MAX_RATE_MICROEUR / MICROEUR_PER_EUR
        ));
    }
    Ok(micro as u64)
}

/// Read `current_price.eur` out of the market-data document. Pure and strict: any shape
/// surprise is an `Err` naming what was wrong, never a number.
pub fn parse_market_data(body: &str) -> Result<u64, String> {
    let doc: serde_json::Value =
        serde_json::from_str(body).map_err(|e| format!("not valid JSON: {e}"))?;
    let eur = doc
        .get("current_price")
        .ok_or("no current_price field")?
        .get("eur")
        .ok_or("no current_price.eur field")?;
    let eur = eur
        .as_f64()
        .ok_or_else(|| format!("current_price.eur is not a number: {eur}"))?;
    rate_to_microeur(eur)
}

/// The KAS figure, in sompi, that a euro price of `eur_cents` costs at `rate_microeur`.
///
/// Exact integer arithmetic. The euro amount is `cents / 100`, the rate is
/// `rate_microeur / 10^6` EUR per KAS, so the KAS amount is `cents * 10^4 / rate_microeur` and
/// the sompi amount is `cents * 10^12 / rate_microeur`. That division is CEILED, so the payer
/// is never a fraction of a sompi short of the euro price, and the result is then rounded UP to
/// the next whole 0.01 KAS so the figure a person types is short. Both roundings go up: a quote
/// is a promise that this many KAS buys the tier, and rounding down would make it a promise
/// the treasury did not receive.
///
/// `None` only for a zero rate, which the validation upstream never lets through.
pub fn quote_sompi(eur_cents: u64, rate_microeur: u64) -> Option<u64> {
    if rate_microeur == 0 {
        return None;
    }
    let numerator: u128 = eur_cents as u128 * 1_000_000_000_000u128;
    let rate = rate_microeur as u128;
    let exact_ceil = numerator.div_ceil(rate);
    let step = SOMPI_PER_CENTI_KAS as u128;
    let rounded_up = exact_ceil.div_ceil(step) * step;
    u64::try_from(rounded_up).ok()
}

/// One fetched rate: the figure and when it was fetched.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct RateSnapshot {
    pub rate_microeur: u64,
    pub fetched_at: i64,
}

impl RateSnapshot {
    pub fn eur_per_kas(&self) -> f64 {
        self.rate_microeur as f64 / MICROEUR_PER_EUR as f64
    }
}

/// A quote as published: the KAS figure per tier, the rate and euro prices it was made from,
/// and its validity window. Exists only after its rows were written to the database.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublishedQuote {
    pub rate: RateSnapshot,
    /// The euro prices this was made from, vocabulary order. A file edit changes these and
    /// therefore forces a reissue; until then the old quote is not served for the new prices.
    pub eur_cents: [u64; 4],
    /// The KAS figures, vocabulary order; 0 for a free tier.
    pub sompi: [u64; 4],
    pub issued_at: i64,
    pub valid_until: i64,
}

/// Make a quote from a file table and a rate, at `now`. Pure. Returns the quote to publish
/// and the rows to record first; free tiers get no row because there is nothing to credit.
pub fn issue_quote(
    file: &crate::pricing::Pricing,
    rate: RateSnapshot,
    now: i64,
) -> (PublishedQuote, Vec<crate::db::TierQuoteRow>) {
    let eur_cents = file.eur_cents_all();
    let mut sompi = [0u64; 4];
    let mut rows = Vec::new();
    for (i, name) in crate::pricing::TIER_NAMES.iter().enumerate() {
        if eur_cents[i] == 0 {
            continue;
        }
        let figure = quote_sompi(eur_cents[i], rate.rate_microeur).unwrap_or(0);
        sompi[i] = figure;
        rows.push(crate::db::TierQuoteRow {
            tier: name,
            eur_cents: eur_cents[i] as i64,
            sompi: figure as i64,
            rate_microeur: rate.rate_microeur as i64,
            issued_at: now,
            valid_until: now + QUOTE_VALIDITY_SECS,
        });
    }
    (
        PublishedQuote {
            rate,
            eur_cents,
            sompi,
            issued_at: now,
            valid_until: now + QUOTE_VALIDITY_SECS,
        },
        rows,
    )
}

#[derive(Default)]
struct State {
    rate: Option<RateSnapshot>,
    last_attempt: Option<i64>,
    last_error: Option<String>,
    published: Option<PublishedQuote>,
}

fn state() -> &'static RwLock<State> {
    static STATE: OnceLock<RwLock<State>> = OnceLock::new();
    STATE.get_or_init(|| RwLock::new(State::default()))
}

fn read_state() -> std::sync::RwLockReadGuard<'static, State> {
    match state().read() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    }
}

fn write_state() -> std::sync::RwLockWriteGuard<'static, State> {
    match state().write() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    }
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// The last quote whose rows are on record, if any. `pricing::quoted` joins it to the file.
pub fn published() -> Option<PublishedQuote> {
    read_state().published.clone()
}

/// The rate machinery's own view, for `/api/status`. Never a price: `/api/tiers` is the
/// price surface, and it derives its rate block from the same state via `pricing::quoted`.
pub fn status_json() -> serde_json::Value {
    let s = read_state();
    let now = now_unix();
    let file = crate::pricing::current();
    let status = if !file.needs_rate() {
        if file.currency() == crate::pricing::Currency::Kas {
            "not_applicable"
        } else {
            "not_needed"
        }
    } else {
        match s.rate {
            None => "unavailable",
            Some(r) if is_stale(r.fetched_at, now) => "stale",
            Some(_) => "fresh",
        }
    };
    serde_json::json!({
        "status": status,
        "source": SOURCE_LABEL,
        "eur_per_kas": s.rate.map(|r| r.eur_per_kas()),
        "fetched_at": s.rate.map(|r| r.fetched_at),
        "stale": s.rate.map(|r| is_stale(r.fetched_at, now)),
        "last_attempt": s.last_attempt,
        "last_error": s.last_error,
        "quote_issued_at": s.published.as_ref().map(|p| p.issued_at),
        "quote_valid_until": s.published.as_ref().map(|p| p.valid_until),
        "refresh_secs": REFRESH.as_secs(),
        "stale_after_secs": STALE_AFTER_SECS,
        "quote_validity_secs": QUOTE_VALIDITY_SECS,
    })
}

/// Fetch the market-data document once and read the euro rate out of it.
pub async fn fetch_rate(client: &reqwest::Client, base: &str) -> Result<u64, String> {
    let url = format!("{}{}", base.trim_end_matches('/'), MARKET_DATA_PATH);
    let resp = client
        .get(&url)
        .timeout(HTTP_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("request failed: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("HTTP {status}"));
    }
    let body = resp
        .text()
        .await
        .map_err(|e| format!("could not read body: {e}"))?;
    parse_market_data(&body)
}

/// Fetch with the bounded retry schedule. Returns the LAST error when every attempt fails.
async fn fetch_rate_retrying(client: &reqwest::Client, base: &str) -> Result<u64, String> {
    let mut last = String::from("no attempt was made");
    for attempt in 1..=MAX_ATTEMPTS {
        let wait = backoff_delay(attempt);
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        match fetch_rate(client, base).await {
            Ok(rate) => return Ok(rate),
            Err(e) => {
                debug!("Rate refresh attempt {attempt}/{MAX_ATTEMPTS} failed: {e}");
                last = e;
            }
        }
    }
    Err(format!("{MAX_ATTEMPTS} attempts failed, last: {last}"))
}

/// One wake-up of the refresher: fetch if due, then issue a quote if the rate is fresh and no
/// quote for exactly this rate and these prices is on record yet.
async fn tick(client: &reqwest::Client, base: &str, db: &crate::db::Db) {
    let file = crate::pricing::current();
    if !file.needs_rate() {
        return;
    }
    let now = now_unix();
    let due = match read_state().last_attempt {
        None => true,
        Some(t) => now.saturating_sub(t) >= REFRESH.as_secs() as i64,
    };
    if due {
        write_state().last_attempt = Some(now);
        match fetch_rate_retrying(client, base).await {
            Ok(rate_microeur) => {
                let snap = RateSnapshot {
                    rate_microeur,
                    fetched_at: now_unix(),
                };
                let mut s = write_state();
                s.rate = Some(snap);
                s.last_error = None;
                info!(
                    "Rate refresh: {} EUR per KAS from {}",
                    snap.eur_per_kas(),
                    SOURCE_LABEL
                );
            }
            Err(e) => {
                warn!(
                    "Rate refresh FAILED ({e}); the last rate stays until it goes stale at {}s, \
                     after which the paid tiers are off sale until a fetch succeeds",
                    STALE_AFTER_SECS
                );
                write_state().last_error = Some(e);
            }
        }
    }

    let now = now_unix();
    let rate = match read_state().rate {
        Some(r) if !is_stale(r.fetched_at, now) => r,
        _ => return,
    };
    let already = match &read_state().published {
        None => false,
        Some(p) => p.rate == rate && p.eur_cents == file.eur_cents_all(),
    };
    if already {
        return;
    }
    let (quote, rows) = issue_quote(&file, rate, now);
    match crate::db::record_tier_quotes(db, &rows).await {
        Ok(()) => {
            info!(
                "Tier quote issued at {} EUR per KAS: {:?} sompi, valid until {}",
                rate.eur_per_kas(),
                quote.sompi,
                quote.valid_until
            );
            write_state().published = Some(quote);
        }
        Err(e) => {
            warn!(
                "Tier quote NOT issued: its rows could not be recorded ({e}); nothing is quoted \
                 until they can be, because the verifier would not honour an unrecorded figure"
            );
        }
    }
}

/// Spawn the refresher. It runs for the life of the process and does nothing at all while
/// the pricing file does not need a rate, so a KAS-priced box never contacts the source.
pub fn spawn(db: crate::db::Db) -> Option<tokio::task::JoinHandle<()>> {
    let base = base_url();
    let client = match reqwest::Client::builder().timeout(HTTP_TIMEOUT).build() {
        Ok(c) => c,
        Err(e) => {
            warn!(
                "Rate refresher: could not build an HTTP client ({e}); euro-priced tiers will \
                 stay off sale"
            );
            return None;
        }
    };
    info!(
        "Rate refresher: one GET per {}s to {} while the pricing file is in EUR, up to {} \
         attempts with {}s of total backoff; a rate older than {}s quotes nothing; quotes are \
         honoured for {}s after issue.",
        REFRESH.as_secs(),
        SOURCE_LABEL,
        MAX_ATTEMPTS,
        max_fetch_backoff().as_secs(),
        STALE_AFTER_SECS,
        QUOTE_VALIDITY_SECS
    );
    Some(tokio::spawn(async move {
        loop {
            tick(&client, &base, &db).await;
            tokio::time::sleep(POLL).await;
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE_EUR_IN_SOMPI_TERMS: u128 = 1_000_000_000_000; // cents * this / rate = sompi

    // -- the quote arithmetic ----------------------------------------------------------------

    #[test]
    fn the_live_price_at_a_realistic_rate_is_a_whole_number_of_centi_kas_that_covers_it() {
        // EUR 20 at 0.028450 EUR per KAS is 702.987... KAS, so the quote is 702.99 KAS.
        let s = quote_sompi(2000, 28_450).expect("in range");
        assert_eq!(s, 70_299_000_000);
        assert_eq!(s % SOMPI_PER_CENTI_KAS, 0);
        // An exact division stays exact: EUR 20 at 0.05 EUR per KAS is 400 KAS on the nose.
        assert_eq!(quote_sompi(2000, 50_000), Some(40_000_000_000));
    }

    /// The case a floor would get wrong by a whole 0.01 KAS. At 2.999999 EUR per KAS, EUR 0.03
    /// is 1_000_000.33 sompi: the quote must be the NEXT centi-KAS (2_000_000), because
    /// 1_000_000 sompi at that rate is 0.02999999 EUR, which is not the price. A floor on the
    /// exact division lands on 1_000_000, a multiple already, and rounds nowhere.
    #[test]
    fn a_fraction_of_a_sompi_over_a_centi_kas_boundary_rounds_up_never_down() {
        assert_eq!(quote_sompi(3, 2_999_999), Some(2_000_000));
        // And the same shape at the top of the rate band.
        assert_eq!(quote_sompi(1, 99_999_999), Some(1_000_000));
        let s = quote_sompi(1, 99_999_999).unwrap();
        assert!(s as u128 * 99_999_999 >= ONE_EUR_IN_SOMPI_TERMS);
    }

    #[test]
    fn a_zero_rate_quotes_nothing_and_a_zero_price_quotes_zero() {
        assert_eq!(quote_sompi(2000, 0), None);
        assert_eq!(quote_sompi(0, 28_450), Some(0));
    }

    #[test]
    fn the_largest_allowed_price_at_the_smallest_allowed_rate_fits() {
        // EUR 1,000,000 at 0.0001 EUR per KAS is ten billion KAS, which is a u64 of sompi.
        let cents = (crate::pricing::MAX_PRICE_EUR * 100.0) as u64;
        let s = quote_sompi(cents, MIN_RATE_MICROEUR).expect("fits in u64");
        assert_eq!(s, 10_000_000_000 * crate::pricing::SOMPI_PER_KAS);
    }

    /// A property test in the plain sense: many random inputs, four invariants, and the
    /// invariants are the CONTRACT rather than a restatement of the code. It was watched go
    /// red with the ceiling division flipped to a floor (invariant b fails on the boundary
    /// cases the generator plants) before it was trusted.
    #[test]
    fn quote_math_holds_its_invariants_over_random_inputs() {
        let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut next = move || {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x
        };
        let max_cents = (crate::pricing::MAX_PRICE_EUR * 100.0) as u64;
        let mut cases = 0usize;
        for _ in 0..20_000 {
            let cents = 1 + next() % max_cents;
            let rate = MIN_RATE_MICROEUR + next() % (MAX_RATE_MICROEUR - MIN_RATE_MICROEUR + 1);
            check_invariants(cents, rate);
            cases += 1;
        }
        // Planted boundary cases: the exact figure sits a FRACTION of a sompi above a whole
        // centi-KAS, which is where a floor and a ceiling disagree. For a rate above one
        // micro-euro per sompi-fraction there are such inputs; find one by search so the
        // test does not depend on a hand-picked pair.
        let mut planted = 0usize;
        for _ in 0..40 {
            let rate = 1_000_001 + next() % (MAX_RATE_MICROEUR - 1_000_001);
            let mut m = 1 + next() % 1_000_000;
            for _ in 0..2_000_000 {
                let mr = m as u128 * rate as u128;
                let d = (1_000_000 - (mr % 1_000_000)) % 1_000_000;
                if d > 0 && d as u128 * 1_000_000 < rate as u128 {
                    let cents = ((mr + d) / 1_000_000) as u64;
                    if cents <= max_cents {
                        // The exact figure is m centi-KAS plus d*10^6/rate sompi, below one
                        // sompi: the only honest quote is the NEXT centi-KAS.
                        assert_eq!(
                            quote_sompi(cents, rate),
                            Some((m + 1) * SOMPI_PER_CENTI_KAS),
                            "cents {cents} at rate {rate}: a fraction over {m} centi-KAS must \
                             quote {}",
                            m + 1
                        );
                        check_invariants(cents, rate);
                        planted += 1;
                        break;
                    }
                }
                m += 1;
            }
        }
        assert!(cases == 20_000, "the random loop ran {cases} cases");
        assert!(planted >= 30, "only {planted} boundary cases were planted");
    }

    fn check_invariants(cents: u64, rate: u64) {
        let s = quote_sompi(cents, rate).expect("in range");
        let product = s as u128 * rate as u128;
        let price = cents as u128 * ONE_EUR_IN_SOMPI_TERMS;
        // (a) a whole number of 0.01 KAS
        assert_eq!(
            s % SOMPI_PER_CENTI_KAS,
            0,
            "cents {cents} rate {rate}: not centi-KAS"
        );
        // (b) covers the euro price: the payer is never short
        assert!(
            product >= price,
            "cents {cents} rate {rate}: {s} sompi does not cover the price"
        );
        // (c) minimal: one 0.01 KAS less would not cover it (cents >= 1 so s >= one step)
        assert!(
            (s - SOMPI_PER_CENTI_KAS) as u128 * (rate as u128) < price,
            "cents {cents} rate {rate}: {s} sompi is not the smallest covering figure"
        );
        // (d) monotone: more euros never costs fewer KAS; a higher rate never costs more
        assert!(quote_sompi(cents + 1, rate).unwrap() >= s);
        if rate < MAX_RATE_MICROEUR {
            assert!(quote_sompi(cents, rate + 1).unwrap() <= s);
        }
    }

    // -- the rate document -------------------------------------------------------------------

    #[test]
    fn parses_the_real_market_data_document_shape() {
        // The shape the live source answered on 2026-09-07, trimmed to the field read.
        let body = r#"{"current_price":{"usd":0.03303102,"eur":0.02845041,"gbp":0.02444943}}"#;
        assert_eq!(parse_market_data(body), Ok(28_450));
    }

    #[test]
    fn a_missing_or_non_numeric_rate_is_an_error_not_a_number() {
        assert!(parse_market_data("{}").is_err());
        assert!(parse_market_data(r#"{"current_price":{}}"#).is_err());
        assert!(parse_market_data(r#"{"current_price":{"eur":"0.028"}}"#).is_err());
        assert!(parse_market_data(r#"{"current_price":{"eur":null}}"#).is_err());
        assert!(parse_market_data("not json").is_err());
        assert!(parse_market_data("").is_err());
    }

    #[test]
    fn a_rate_outside_the_sanity_band_is_refused() {
        assert!(rate_to_microeur(0.0).is_err());
        assert!(rate_to_microeur(-0.02).is_err());
        assert!(rate_to_microeur(f64::NAN).is_err());
        assert!(rate_to_microeur(f64::INFINITY).is_err());
        assert!(rate_to_microeur(0.00009).is_err(), "below 0.0001");
        assert!(rate_to_microeur(100.01).is_err(), "above 100");
        assert_eq!(rate_to_microeur(0.0001), Ok(MIN_RATE_MICROEUR));
        assert_eq!(rate_to_microeur(100.0), Ok(MAX_RATE_MICROEUR));
        assert_eq!(rate_to_microeur(0.02845041), Ok(28_450));
    }

    // -- staleness and the schedule ----------------------------------------------------------

    #[test]
    fn staleness_is_exactly_the_window() {
        let now = 1_700_000_000;
        assert!(!is_stale(now, now));
        assert!(!is_stale(now - STALE_AFTER_SECS, now));
        assert!(is_stale(now - STALE_AFTER_SECS - 1, now));
        assert!(!is_stale(now + 60, now), "a clock hiccup is not staleness");
    }

    #[test]
    fn the_retry_schedule_fits_inside_one_refresh_interval() {
        assert_eq!(backoff_delay(1), Duration::ZERO);
        assert_eq!(backoff_delay(2), Duration::from_secs(2));
        assert_eq!(backoff_delay(3), Duration::from_secs(4));
        assert_eq!(backoff_delay(4), Duration::from_secs(8));
        assert!(max_fetch_backoff() + HTTP_TIMEOUT * MAX_ATTEMPTS < REFRESH);
        assert!(
            REFRESH.as_secs() as i64 * 6 == STALE_AFTER_SECS,
            "stale is six missed refreshes"
        );
        assert!(
            QUOTE_VALIDITY_SECS > STALE_AFTER_SECS,
            "a quote outlives the rate it was made from"
        );
    }

    // -- issuing a quote ---------------------------------------------------------------------

    #[test]
    fn a_quote_covers_every_paid_tier_and_no_free_one() {
        let file = crate::pricing::parse(
            r#"{ "currency": "EUR", "tiers": { "EXPLORER": 0, "BUILDER": 20, "PRO": 20, "MAX": 20 }, "list": { "BUILDER": 50, "PRO": 50, "MAX": 50 } }"#,
        )
        .expect("parses");
        let rate = RateSnapshot {
            rate_microeur: 28_450,
            fetched_at: 1_700_000_000,
        };
        let (quote, rows) = issue_quote(&file, rate, 1_700_000_010);
        assert_eq!(quote.rate, rate);
        assert_eq!(quote.eur_cents, [0, 2000, 2000, 2000]);
        assert_eq!(
            quote.sompi,
            [0, 70_299_000_000, 70_299_000_000, 70_299_000_000]
        );
        assert_eq!(quote.issued_at, 1_700_000_010);
        assert_eq!(quote.valid_until, 1_700_000_010 + QUOTE_VALIDITY_SECS);
        assert_eq!(
            rows.len(),
            3,
            "one row per paid tier, none for the free one"
        );
        for r in &rows {
            assert_ne!(r.tier, "EXPLORER");
            assert_eq!(r.eur_cents, 2000);
            assert_eq!(r.sompi, 70_299_000_000);
            assert_eq!(r.rate_microeur, 28_450);
            assert_eq!(r.issued_at, 1_700_000_010);
            assert_eq!(r.valid_until, quote.valid_until);
        }
    }

    #[test]
    fn nothing_is_published_until_the_refresher_publishes() {
        // The suite runs in KAS mode with no refresher, so this is the state every other test
        // sees: no quote on record, and a status that says the rate is not applicable.
        assert_eq!(published(), None);
        let status = status_json();
        assert_eq!(status["status"], "not_applicable");
        assert_eq!(status["source"], SOURCE_LABEL);
        assert!(status["eur_per_kas"].is_null());
    }

    // -- the wire, against a local fixture server ---------------------------------------------

    /// The one network path, driven against a server on loopback: the document is fetched
    /// from `<base>/info/market-data`, parsed, and validated; a non-2xx is an error; and a
    /// base nothing listens on is an error, never a number.
    #[tokio::test]
    async fn fetches_and_validates_from_a_fixture_base() {
        use axum::{routing::get, Router};
        let app = Router::new()
            .route(
                "/info/market-data",
                get(|| async { r#"{"current_price":{"eur":0.02845041,"usd":0.033}}"# }),
            )
            .route(
                "/broken/info/market-data",
                get(|| async { (axum::http::StatusCode::BAD_GATEWAY, "upstream down") }),
            )
            .route(
                "/garbage/info/market-data",
                get(|| async { r#"{"current_price":{"eur":-1}}"# }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind loopback");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            axum::serve(listener, app).await.expect("serve");
        });
        let client = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .expect("client");
        let base = format!("http://{addr}");
        assert_eq!(fetch_rate(&client, &base).await, Ok(28_450));
        assert_eq!(
            fetch_rate(&client, &format!("{base}/")).await,
            Ok(28_450),
            "a trailing slash is fine"
        );
        let broken = fetch_rate(&client, &format!("{base}/broken"))
            .await
            .expect_err("502 is an error");
        assert!(broken.contains("502"), "{broken}");
        assert!(
            fetch_rate(&client, &format!("{base}/garbage"))
                .await
                .is_err(),
            "a negative rate is refused"
        );
        // Nothing listens on the port after the listener is dropped by binding elsewhere.
        let dead = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let dead_addr = dead.local_addr().expect("addr");
        drop(dead);
        assert!(fetch_rate(&client, &format!("http://{dead_addr}"))
            .await
            .is_err());
    }

    #[test]
    fn the_default_base_is_the_public_index_and_the_override_is_read_by_name() {
        // Not asserting the env override by setting it: set_var races the rest of the suite.
        // The override is a one-line read; what matters is the default it falls back to.
        if std::env::var("COVEX_RATE_SOURCE_BASE").is_err() {
            assert_eq!(base_url(), DEFAULT_BASE);
        }
        assert!(DEFAULT_BASE.starts_with("https://"));
    }
}
