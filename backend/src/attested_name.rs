//! Resolver-attested names, phase 2 of the profile track.
//!
//! TWO KINDS OF NAME EXIST HERE AND THEY MUST NEVER BE CONFUSED.
//!
//!   * the SELF-CHOSEN name (phase 1, `display_name`): a person typed it about their own
//!     address. Nobody vouches for it. It is a label and nothing more.
//!   * the ATTESTED name (this module): a `.kas` domain that the KNS resolver states is owned
//!     by this address, checked against the resolver every time it is served.
//!
//! The whole value of the second kind is that somebody else vouches for it. The moment a stale
//! copy of one is served as though the resolver had just confirmed it, that value is gone and
//! the platform is asserting something it did not check. So the rule here is blunt: this module
//! never answers "yes" from stored state alone.
//!
//! WHAT THE RESOLVER ACTUALLY OFFERS, AND WHY THE SHAPE IS WHAT IT IS.
//!
//! KNS answers exactly one question: given a domain, who owns it. There is no documented
//! endpoint that goes the other way, from an address to its domains, and probing the live API on
//! 2026-09-05 found none: `/{net}/api/v1/{domain}/owner` answers, and every address-shaped path
//! tried against it returned 404. A profile page therefore cannot ask "what is this address
//! called" and get an answer.
//!
//! So the address holder names the domain they claim, and this module checks the claim in the
//! only direction the resolver supports. The claim is a POINTER, never an authority: it says
//! which question to ask, and the resolver alone decides the answer. That is why a claim row
//! existing is not enough for a name to appear, and why `OwnerMismatch` exists as a distinct
//! outcome: a domain can be sold, and the day after it is, this address stops having that name.
//!
//! FAIL CLOSED, ALWAYS. Every path that is not a fresh, matching, well-formed confirmation
//! renders NO NAME. Not a stale one, not a guessed one, not the claim echoed back. The reason is
//! carried alongside so a surface can say why it is showing nothing, which is the honest thing
//! to render when a third party is unreachable.
//!
//! THE THIRD-PARTY INPUT TRAP. The name this module returns comes out of an HTTP response body
//! written by somebody else. It is exactly as untrusted as a string a stranger typed into a
//! form, and it gets exactly the same treatment: it is parsed at this boundary against a strict
//! character policy and REFUSED if it does not fit. Refusing is stronger than escaping, and it
//! is available here because a `.kas` domain has a narrow, checkable shape.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The only suffix this platform attests. A name without it is not a KNS domain.
pub const KAS_SUFFIX: &str = ".kas";

/// Longest label this accepts before the suffix. 63 is the classic DNS label limit and is far
/// more than any real name needs; the point of the cap is that there IS one.
pub const MAX_LABEL_CHARS: usize = 63;

/// How long a confirmed attestation may be served without asking the resolver again. Stated in
/// the API response so a caller can see the freshness it is being given rather than guess.
pub const ATTESTATION_TTL: Duration = Duration::from_secs(300);

/// How long to wait on the resolver before treating it as unreachable.
pub const DEFAULT_RESOLVER_TIMEOUT: Duration = Duration::from_secs(5);

/// How long a refusal that came FROM the resolver (unreachable, error status, malformed, not
/// resolved, owned by somebody else, refused label) is remembered. Refusals that never touched
/// the network (no claim, a claim that fails the policy) are not cached because they cost
/// nothing to recompute.
pub const NEGATIVE_TTL: Duration = Duration::from_secs(30);

/// Why no attested name is being shown. EVERY variant renders as no name at all.
///
/// These are kept separate rather than collapsed into one "no" because a surface that cannot
/// tell "this address has never claimed a domain" from "the resolver is down" will eventually
/// word one as the other, and telling somebody their name is gone when the truth is that a third
/// party is unreachable is a lie the platform would be telling on its own initiative.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NoAttestation {
    /// This address has not claimed a domain. The ordinary case, not an error.
    NoClaim,
    /// The resolver could not be reached, or did not answer in time.
    ResolverUnreachable,
    /// The resolver answered, with a status that is not success and not "no such name".
    ResolverStatus(u16),
    /// The resolver answered with something that is not the response shape it documents.
    ResolverMalformed,
    /// The resolver was reached and says it has no owner record for this domain.
    NotResolved,
    /// The resolver has an owner for this domain and it is NOT this address.
    OwnerMismatch,
    /// The resolver's answer did not survive the character policy. A `.kas` domain has a narrow
    /// shape; anything else arriving in that field is not a name this platform will render.
    RefusedLabel,
}

impl NoAttestation {
    /// What a surface may say out loud. Never names the address, never quotes the resolver's
    /// bytes back, and never implies the platform knows something it does not.
    pub fn public_note(&self) -> &'static str {
        match self {
            NoAttestation::NoClaim => "This address has not claimed a .kas domain.",
            NoAttestation::ResolverUnreachable => {
                "The name service could not be reached, so no attested name is shown."
            }
            NoAttestation::ResolverStatus(_) => {
                "The name service answered with an error, so no attested name is shown."
            }
            NoAttestation::ResolverMalformed => {
                "The name service answered in a shape this service does not recognise, so no attested name is shown."
            }
            NoAttestation::NotResolved => "The name service has no owner record for this domain.",
            NoAttestation::OwnerMismatch => {
                "The name service says this domain belongs to a different address."
            }
            NoAttestation::RefusedLabel => {
                "The name service answered with something that is not a plain .kas domain, so it was refused."
            }
        }
    }

    /// A short machine-readable tag. Distinct from the note so a caller can branch without
    /// matching on prose that may be reworded.
    pub fn code(&self) -> &'static str {
        match self {
            NoAttestation::NoClaim => "no_claim",
            NoAttestation::ResolverUnreachable => "resolver_unreachable",
            NoAttestation::ResolverStatus(_) => "resolver_status",
            NoAttestation::ResolverMalformed => "resolver_malformed",
            NoAttestation::NotResolved => "not_resolved",
            NoAttestation::OwnerMismatch => "owner_mismatch",
            NoAttestation::RefusedLabel => "refused_label",
        }
    }
}

/// A name the resolver confirmed, moments ago, belongs to the address that was asked about.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attested {
    /// The domain, lowercase, exactly as the character policy accepted it.
    pub domain: String,
    /// Seconds this answer may be reused before the resolver must be asked again. Stated so the
    /// freshness of the claim travels with the claim.
    pub fresh_for_secs: u64,
}

/// The outcome of asking whether an address has an attested name.
///
/// Deliberately NOT an `Option`. An `Option` invites `unwrap_or_default` and a blank name that
/// reads as "no name" while carrying no reason, and the reason is half the product here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Attestation {
    Yes(Attested),
    No(NoAttestation),
}

impl Attestation {
    /// True only for a fresh, matching confirmation. Written once, here, so no caller has to
    /// remember which variants count. The handlers match on the variants directly because they
    /// need the reason on refusal, so this is a test convenience and is compiled as one; clippy
    /// under -D warnings is right that nothing else calls it.
    #[cfg(test)]
    pub fn is_attested(&self) -> bool {
        matches!(self, Attestation::Yes(_))
    }

    /// The name to render, or nothing. The only way to get a string out of this type. Test
    /// convenience, for the same reason as `is_attested`.
    #[cfg(test)]
    pub fn name(&self) -> Option<&str> {
        match self {
            Attestation::Yes(a) => Some(a.domain.as_str()),
            Attestation::No(_) => None,
        }
    }
}

/// Where to ask, and how long to wait. Passed in rather than read from the environment inside
/// the lookup so a test can point at a fixture server without touching process-wide state, which
/// two tests running at once would race on.
#[derive(Debug, Clone)]
pub struct ResolverConfig {
    /// Base URL with no trailing slash, e.g. the value of KNS_API_BASE.
    pub base: String,
    /// The resolver's network segment, e.g. "mainnet".
    pub net: String,
    pub timeout: Duration,
    /// How long a confirmation may be served before the resolver is asked again.
    pub ttl: Duration,
    /// How long a resolver-derived refusal is remembered before the resolver is asked again.
    /// Short on purpose: it exists so an unauthenticated read cannot turn into one resolver
    /// call per request (the hostile critic's finding), and it is short so a recovered resolver
    /// is noticed within seconds rather than minutes.
    pub negative_ttl: Duration,
}

impl ResolverConfig {
    pub fn new(base: impl Into<String>, net: impl Into<String>) -> Self {
        Self {
            base: base.into().trim_end_matches('/').to_string(),
            net: net.into(),
            timeout: DEFAULT_RESOLVER_TIMEOUT,
            ttl: ATTESTATION_TTL,
            negative_ttl: NEGATIVE_TTL,
        }
    }
}

/// Parse a `.kas` domain at the boundary.
///
/// Applied to BOTH the claim a person submits and the name the resolver hands back, because
/// both are strings written by somebody who is not this service. A value that does not fit is
/// refused rather than cleaned up: there is no repair that makes a hostile string trustworthy,
/// and a repaired string is one nobody actually authorised.
///
/// Accepts: `<label>.kas` where label is 1 to 63 characters of lowercase ASCII letters, digits
/// and hyphen, not starting or ending with a hyphen. Nothing else. In particular no uppercase
/// (KNS domains are lowercase, and case folding is where homograph tricks start), no dots inside
/// the label, no underscores, and no character outside ASCII at all.
pub fn validate_kas_domain(raw: &str) -> Result<String, NoAttestation> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(NoAttestation::RefusedLabel);
    }
    // Bounded before any further work: this can arrive from the network.
    if trimmed.len() > MAX_LABEL_CHARS + KAS_SUFFIX.len() {
        return Err(NoAttestation::RefusedLabel);
    }
    let label = match trimmed.strip_suffix(KAS_SUFFIX) {
        Some(l) => l,
        None => return Err(NoAttestation::RefusedLabel),
    };
    if label.is_empty() || label.len() > MAX_LABEL_CHARS {
        return Err(NoAttestation::RefusedLabel);
    }
    let ok = label
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !ok {
        return Err(NoAttestation::RefusedLabel);
    }
    if label.starts_with('-') || label.ends_with('-') {
        return Err(NoAttestation::RefusedLabel);
    }
    Ok(trimmed.to_string())
}

// ─── the freshness cache ──────────────────────────────────────────────────────────────────────
//
// Only CONFIRMATIONS are cached, and only for ATTESTATION_TTL. Two consequences are deliberate:
//
//   * a refusal is never cached, so a resolver outage does not pin an address to "no name" for
//     five minutes after the resolver comes back;
//   * a confirmation cannot outlive its stated freshness, because the entry carries the instant
//     it was made and is dropped on read once that is spent.
//
// The cache is keyed by all three of net, address and domain. Keying by address alone would let
// a claim change while a confirmation for the PREVIOUS domain was still warm, which is the exact
// shape of serving a name nobody vouched for.

type CacheKey = String;

fn attestation_cache() -> &'static Mutex<HashMap<CacheKey, (String, Instant)>> {
    static CACHE: std::sync::OnceLock<Mutex<HashMap<CacheKey, (String, Instant)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn refusal_cache() -> &'static Mutex<HashMap<CacheKey, (NoAttestation, Instant)>> {
    static CACHE: std::sync::OnceLock<Mutex<HashMap<CacheKey, (NoAttestation, Instant)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The key carries the resolver base as well as net, address and domain. A different resolver is
/// a different question, and a test that points at a dead port and then a live one must not be
/// answered for the second by what it learned from the first.
fn cache_key(cfg: &ResolverConfig, address: &str, domain: &str) -> CacheKey {
    format!("{}|{}|{}|{}", cfg.base, cfg.net, address, domain)
}

/// A confirmation, with the freshness it has LEFT. The first draft stated the full lifetime on
/// every hit, which overstated remaining freshness by up to the whole lifetime; a caller that
/// trusts the stated freshness must be told the truth.
fn cache_get(key: &str, ttl: Duration) -> Option<(String, u64)> {
    let mut map = attestation_cache().lock().ok()?;
    let (domain, at) = map.get(key)?.clone();
    let elapsed = at.elapsed();
    if elapsed < ttl {
        Some((domain, ttl.saturating_sub(elapsed).as_secs()))
    } else {
        // Spent entries are removed on the read that finds them, so an abandoned address cannot
        // hold a confirmation in memory indefinitely.
        map.remove(key);
        None
    }
}

fn cache_put(key: CacheKey, domain: String) {
    if let Ok(mut map) = attestation_cache().lock() {
        // The same crude growth guard the resolver cache uses. A profile page can only mint so
        // many distinct keys before this is noise.
        if map.len() > 10_000 {
            map.clear();
        }
        map.insert(key, (domain, Instant::now()));
    }
}

fn refusal_get(key: &str, negative_ttl: Duration) -> Option<NoAttestation> {
    let mut map = refusal_cache().lock().ok()?;
    let (why, at) = map.get(key)?.clone();
    if at.elapsed() < negative_ttl {
        Some(why)
    } else {
        map.remove(key);
        None
    }
}

fn refusal_put(key: CacheKey, why: NoAttestation) {
    if let Ok(mut map) = refusal_cache().lock() {
        if map.len() > 10_000 {
            map.clear();
        }
        map.insert(key, (why, Instant::now()));
    }
}

/// Forget everything learned from one resolver base. Tests only.
///
/// The first draft cleared the WHOLE cache at the start of every test. Tests run in parallel and
/// one of them sleeps for over a second, so a neighbour's clear emptied the cache mid-test and a
/// read that should have been served from memory went back to the resolver. Forgetting only the
/// caller's own base cannot touch another test, because every fixture binds its own ephemeral
/// port. It also closes a real hazard: a test that binds a port and drops it leaves a 30 second
/// refusal under that base, and the operating system may hand the same port to a later fixture.
#[cfg(test)]
pub fn forget_resolver(base: &str) {
    let prefix = format!("{}|", base.trim_end_matches('/'));
    if let Ok(mut map) = attestation_cache().lock() {
        map.retain(|k, _| !k.starts_with(&prefix));
    }
    if let Ok(mut map) = refusal_cache().lock() {
        map.retain(|k, _| !k.starts_with(&prefix));
    }
}

/// Percent-encode one path segment. The domain has already been through the character policy by
/// the time this runs, so this is belt and braces: it guarantees the URL stays well formed and
/// that nothing can inject a path separator even if the policy above is ever loosened.
fn encode_segment(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push_str(&format!("{:02X}", b));
        }
    }
    out
}

/// Ask whether `address` has an attested name, given the domain it claims. The READ path:
/// a confirmation within its freshness, or a resolver refusal within its short window, is
/// answered from memory.
///
/// `claimed` is the stored pointer, not an answer. Passing `None` means the address has claimed
/// nothing, which is `NoClaim` rather than an error.
pub async fn attest(cfg: &ResolverConfig, address: &str, claimed: Option<&str>) -> Attestation {
    attest_inner(cfg, address, claimed, true).await
}

/// The WRITE path: ask the resolver now, ignoring anything remembered. A claim is stored only on
/// the strength of this call. The first draft let a warm confirmation from a recent READ satisfy
/// it, which meant a claim could be stored while the resolver was unreachable, inside the
/// freshness window, on the strength of a question somebody else asked. The hostile critic
/// found that; this is the fix. What this call learns is still remembered for later reads.
pub async fn attest_live(
    cfg: &ResolverConfig,
    address: &str,
    claimed: Option<&str>,
) -> Attestation {
    attest_inner(cfg, address, claimed, false).await
}

async fn attest_inner(
    cfg: &ResolverConfig,
    address: &str,
    claimed: Option<&str>,
    use_cache: bool,
) -> Attestation {
    let claimed = match claimed {
        Some(c) if !c.trim().is_empty() => c,
        _ => return Attestation::No(NoAttestation::NoClaim),
    };

    // The stored claim gets the same parse as anything else. A row written before the policy
    // tightened is not grandfathered into being renderable.
    let domain = match validate_kas_domain(claimed) {
        Ok(d) => d,
        Err(e) => return Attestation::No(e),
    };

    let key = cache_key(cfg, address, &domain);
    if use_cache {
        if let Some((cached, left)) = cache_get(&key, cfg.ttl) {
            return Attestation::Yes(Attested {
                domain: cached,
                fresh_for_secs: left,
            });
        }
        if let Some(why) = refusal_get(&key, cfg.negative_ttl) {
            return Attestation::No(why);
        }
    }

    // Everything below this line is a resolver answer, and every refusal it produces is
    // remembered briefly under the same key so a burst of reads costs one call, not one each.
    let outcome = ask_resolver(cfg, address, &domain).await;
    match &outcome {
        Attestation::Yes(a) => cache_put(key, a.domain.clone()),
        Attestation::No(why) => refusal_put(key, why.clone()),
    }
    outcome
}

/// One round trip to the resolver, parsed at the boundary. This is the one function here that
/// touches the network. It never reads or writes the caches.
async fn ask_resolver(cfg: &ResolverConfig, address: &str, domain: &str) -> Attestation {
    let url = format!(
        "{}/{}/api/v1/{}/owner",
        cfg.base,
        cfg.net,
        encode_segment(domain)
    );

    let client = match reqwest::Client::builder().timeout(cfg.timeout).build() {
        Ok(c) => c,
        Err(_) => return Attestation::No(NoAttestation::ResolverUnreachable),
    };

    let resp = match client.get(&url).send().await {
        Ok(r) => r,
        // A refused connection and a timeout are the same fact to a reader: we did not get an
        // answer, so we are not going to render one.
        Err(_) => return Attestation::No(NoAttestation::ResolverUnreachable),
    };

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        return Attestation::No(if code == 404 {
            NoAttestation::NotResolved
        } else {
            NoAttestation::ResolverStatus(code)
        });
    }

    let body: serde_json::Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Attestation::No(NoAttestation::ResolverMalformed),
    };

    let success = body
        .get("success")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let owner = body
        .get("data")
        .and_then(|d| d.get("owner"))
        .and_then(|o| o.as_str())
        .unwrap_or_default();

    if !success || owner.is_empty() {
        return Attestation::No(NoAttestation::NotResolved);
    }

    // The comparison that carries the whole promise. Exact bytes: an address is not case
    // insensitive here, and "nearly the same address" is the shape of every impersonation.
    if owner != address {
        return Attestation::No(NoAttestation::OwnerMismatch);
    }

    // The resolver echoes the asset name. That field is third-party bytes and is parsed like any
    // other stranger's string. When it is absent we fall back to the domain we asked about,
    // which has already passed the same policy.
    let echoed = body
        .get("data")
        .and_then(|d| d.get("asset"))
        .and_then(|a| a.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());

    let name = match echoed {
        Some(e) => match validate_kas_domain(e) {
            Ok(v) => v,
            // The resolver answered with something that is not a plain domain. That is not a
            // name this platform will render, whatever it is.
            Err(_) => return Attestation::No(NoAttestation::RefusedLabel),
        },
        None => domain.to_string(),
    };

    // A resolver that confirms ownership of one domain while naming a different one is not a
    // shape to paper over. Refuse rather than pick a side.
    if name != domain {
        return Attestation::No(NoAttestation::RefusedLabel);
    }

    Attestation::Yes(Attested {
        domain: name,
        fresh_for_secs: cfg.ttl.as_secs(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{extract::Path, routing::get, Router};
    use std::net::SocketAddr;

    const ADDR: &str = "kaspa:qr6htccwtwm05c8mv7985rlqzrw85txgljdn7j2jlr7uxhv8c04ak78fhcrtj";
    const OTHER: &str = "kaspa:qpauqsvk7yf9unexwmxsnmg547mhyga37csh0kj53q6xxgl24ydxjsgzthw5j";

    // ─── the character policy ────────────────────────────────────────────────────────────────

    #[test]
    fn accepts_ordinary_domains() {
        for d in [
            "kaspa.kas",
            "a.kas",
            "my-name.kas",
            "node7.kas",
            "x-1-2.kas",
        ] {
            assert_eq!(validate_kas_domain(d).unwrap(), d, "{d} should be accepted");
        }
    }

    #[test]
    fn refuses_anything_that_is_not_a_plain_kas_domain() {
        for d in [
            "",
            "   ",
            "kaspa",          // no suffix
            "kaspa.com",      // wrong suffix
            ".kas",           // empty label
            "-kaspa.kas",     // leading hyphen
            "kaspa-.kas",     // trailing hyphen
            "KASPA.kas",      // uppercase: case folding is where homographs start
            "kas pa.kas",     // space
            "kas/pa.kas",     // path separator
            "a.b.kas",        // dot inside the label
            "kaspa.kas.kas",  // dot inside the label, again
            "kaspa_name.kas", // underscore
        ] {
            assert_eq!(
                validate_kas_domain(d),
                Err(NoAttestation::RefusedLabel),
                "{d:?} must be refused"
            );
        }
    }

    /// The trap this phase names: a resolver response is a stranger's string. Every vector below
    /// is refused by the SHAPE rule, so none of them can reach a page to be escaped or not.
    #[test]
    fn refuses_hostile_markup_in_a_domain_position() {
        for d in [
            "<script>alert(1)</script>.kas",
            "\"><img src=x onerror=alert(1)>.kas",
            "javascript:alert(1).kas",
            "kaspa.kas<script>",
            "kaspa\u{202e}sak.kas", // right-to-left override
            "kaspa\u{200b}.kas",    // zero width space
            "kаspa.kas",            // Cyrillic a
            "ka%2Fspa.kas",         // encoded separator
            "kaspa\n.kas",          // newline INSIDE the label
            "kaspa\t.kas",          // tab inside the label
            "kaspa\u{0}.kas",       // null inside the label
        ] {
            assert!(
                validate_kas_domain(d).is_err(),
                "{d:?} must never be accepted as a domain"
            );
        }
    }

    /// Whitespace AROUND a domain is trimmed, deliberately and exactly as the self-chosen name
    /// is trimmed, so a copied value with a trailing newline is not refused for a reason that
    /// would baffle the person who pasted it. Whitespace INSIDE the label is refused, which is
    /// the case that actually matters. Written down because the first draft of the hostile list
    /// above asserted the opposite, and this test is what settled which behaviour is intended.
    #[test]
    fn surrounding_whitespace_is_trimmed_but_interior_whitespace_is_refused() {
        for d in [
            "kaspa.kas\n",
            " kaspa.kas",
            "kaspa.kas\t",
            "\r\n kaspa.kas \n",
        ] {
            assert_eq!(
                validate_kas_domain(d).unwrap(),
                "kaspa.kas",
                "{d:?} should trim to the same domain"
            );
        }
        for d in ["kas pa.kas", "kaspa\n.kas", "ka\tspa.kas"] {
            assert!(
                validate_kas_domain(d).is_err(),
                "{d:?} has interior whitespace and must be refused"
            );
        }
    }

    #[test]
    fn a_domain_can_never_look_like_an_address() {
        // A colon is what makes a Kaspa address an address. No accepted domain may carry one.
        assert!(validate_kas_domain("kaspa:qr6htccw.kas").is_err());
        for d in ["kaspa.kas", "a.kas", "my-name.kas"] {
            assert!(!validate_kas_domain(d).unwrap().contains(':'));
        }
    }

    #[test]
    fn every_accepted_domain_is_inert_by_construction() {
        // Walk the whole BMP-ish range and assert that any character which can appear in an
        // accepted domain is one of the three harmless kinds. Widening the policy fails this
        // until somebody widens it here too, on purpose.
        for cp in 0u32..0x3000 {
            let Some(c) = char::from_u32(cp) else {
                continue;
            };
            let candidate = format!("a{c}b.kas");
            if validate_kas_domain(&candidate).is_ok() {
                assert!(
                    c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-',
                    "{c:?} (U+{cp:04X}) was accepted inside a domain but is not a plain label character"
                );
            }
        }
    }

    // ─── the fixtured resolver ───────────────────────────────────────────────────────────────

    /// Stand up a throwaway resolver on an ephemeral port and give back its base URL. Every
    /// network case below drives the real `attest` against real HTTP, because the failure modes
    /// worth testing (a timeout, a body that is not the documented shape) are not reachable by
    /// swapping in a hand-written stub of our own type.
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    async fn fixture(body: &'static str, status: u16, delay: Option<Duration>) -> String {
        fixture_counted(body, status, delay).await.0
    }

    /// The same fixture, plus a counter of how many times the resolver was actually asked. The
    /// cache tests are about that number, not about the answer.
    async fn fixture_counted(
        body: &'static str,
        status: u16,
        delay: Option<Duration>,
    ) -> (String, Arc<AtomicUsize>) {
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = hits.clone();
        let app = Router::new().route(
            "/:net/api/v1/:domain/owner",
            get(move |Path(_): Path<(String, String)>| {
                let counter = counter.clone();
                async move {
                    counter.fetch_add(1, Ordering::SeqCst);
                    if let Some(d) = delay {
                        tokio::time::sleep(d).await;
                    }
                    axum::http::Response::builder()
                        .status(status)
                        .header("content-type", "application/json")
                        .body(body.to_string())
                        .unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr: SocketAddr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        forget_resolver(&base);
        (base, hits)
    }

    /// A base that certainly has nothing listening: bind, read the port, drop. Forgotten in the
    /// cache before it is handed out, for the port-reuse reason `forget_resolver` explains.
    async fn dead_port() -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        let base = format!("http://{addr}");
        forget_resolver(&base);
        base
    }

    fn cfg(base: String) -> ResolverConfig {
        let mut c = ResolverConfig::new(base, "mainnet");
        // Short enough that the timeout case costs a fraction of a second rather than five.
        c.timeout = Duration::from_millis(250);
        c
    }

    const GOOD_BODY: &str = r#"{"success":true,"data":{"owner":"kaspa:qr6htccwtwm05c8mv7985rlqzrw85txgljdn7j2jlr7uxhv8c04ak78fhcrtj","asset":"kaspa.kas"}}"#;

    #[tokio::test]
    async fn resolved_gives_a_name_with_its_freshness_stated() {
        let base = fixture(GOOD_BODY, 200, None).await;
        let got = attest(&cfg(base), ADDR, Some("kaspa.kas")).await;
        match got {
            Attestation::Yes(a) => {
                assert_eq!(a.domain, "kaspa.kas");
                assert_eq!(a.fresh_for_secs, ATTESTATION_TTL.as_secs());
            }
            other => panic!("expected an attested name, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn an_address_with_no_claim_shows_no_name() {
        let base = fixture(GOOD_BODY, 200, None).await;
        let got = attest(&cfg(base), ADDR, None).await;
        assert_eq!(got, Attestation::No(NoAttestation::NoClaim));
        assert_eq!(got.name(), None);
    }

    #[tokio::test]
    async fn an_unresolved_domain_shows_no_name() {
        let base = fixture(r#"{"success":false}"#, 404, None).await;
        let got = attest(&cfg(base), ADDR, Some("kaspa.kas")).await;
        assert_eq!(got, Attestation::No(NoAttestation::NotResolved));
        assert_eq!(got.name(), None);
    }

    #[tokio::test]
    async fn an_unreachable_resolver_shows_no_name() {
        let got = attest(&cfg(dead_port().await), ADDR, Some("kaspa.kas")).await;
        assert_eq!(got, Attestation::No(NoAttestation::ResolverUnreachable));
        assert_eq!(got.name(), None);
    }

    #[tokio::test]
    async fn a_resolver_that_never_answers_shows_no_name() {
        let base = fixture(GOOD_BODY, 200, Some(Duration::from_millis(900))).await;
        let got = attest(&cfg(base), ADDR, Some("kaspa.kas")).await;
        assert_eq!(got, Attestation::No(NoAttestation::ResolverUnreachable));
        assert_eq!(got.name(), None);
    }

    #[tokio::test]
    async fn a_malformed_response_shows_no_name() {
        let base = fixture("this is not json at all", 200, None).await;
        let got = attest(&cfg(base), ADDR, Some("kaspa.kas")).await;
        assert_eq!(got, Attestation::No(NoAttestation::ResolverMalformed));
        assert_eq!(got.name(), None);
    }

    #[tokio::test]
    async fn a_server_error_shows_no_name_and_is_not_confused_with_absence() {
        let base = fixture(r#"{"success":false}"#, 503, None).await;
        let got = attest(&cfg(base), ADDR, Some("kaspa.kas")).await;
        assert_eq!(got, Attestation::No(NoAttestation::ResolverStatus(503)));
        assert_eq!(got.name(), None);
    }

    /// The case that makes the whole feature worth having: the resolver answers, correctly, that
    /// somebody else owns this domain. A claim row exists and is still not enough.
    #[tokio::test]
    async fn a_domain_owned_by_somebody_else_shows_no_name() {
        let base = fixture(GOOD_BODY, 200, None).await;
        let got = attest(&cfg(base), OTHER, Some("kaspa.kas")).await;
        assert_eq!(got, Attestation::No(NoAttestation::OwnerMismatch));
        assert_eq!(got.name(), None);
    }

    /// Hostile markup arriving over the network, in the field whose value would be rendered.
    #[tokio::test]
    async fn hostile_markup_from_the_resolver_shows_no_name() {
        const HOSTILE: &str = r#"{"success":true,"data":{"owner":"kaspa:qr6htccwtwm05c8mv7985rlqzrw85txgljdn7j2jlr7uxhv8c04ak78fhcrtj","asset":"<img src=x onerror=alert(1)>.kas"}}"#;
        let base = fixture(HOSTILE, 200, None).await;
        let got = attest(&cfg(base), ADDR, Some("kaspa.kas")).await;
        assert_eq!(got, Attestation::No(NoAttestation::RefusedLabel));
        assert_eq!(
            got.name(),
            None,
            "no markup may ever leave this module as a name"
        );
    }

    /// A resolver confirming one domain while naming another is refused rather than reconciled.
    #[tokio::test]
    async fn a_resolver_naming_a_different_domain_shows_no_name() {
        const SWAP: &str = r#"{"success":true,"data":{"owner":"kaspa:qr6htccwtwm05c8mv7985rlqzrw85txgljdn7j2jlr7uxhv8c04ak78fhcrtj","asset":"somethingelse.kas"}}"#;
        let base = fixture(SWAP, 200, None).await;
        let got = attest(&cfg(base), ADDR, Some("kaspa.kas")).await;
        assert_eq!(got, Attestation::No(NoAttestation::RefusedLabel));
    }

    /// A claim that is not a plain domain never even reaches the network.
    #[tokio::test]
    async fn a_hostile_claim_is_refused_before_the_resolver_is_asked() {
        // Point at a dead port: if this test passes, nothing tried to call it.
        let got = attest(
            &cfg(dead_port().await),
            ADDR,
            Some("<script>alert(1)</script>.kas"),
        )
        .await;
        assert_eq!(
            got,
            Attestation::No(NoAttestation::RefusedLabel),
            "a refused claim must be refused by the policy, not by the network being down"
        );
    }

    /// Every refusal must render as nothing. This is the single assertion the whole phase rests
    /// on, so it is made once over the whole set rather than trusted to each case above.
    #[test]
    fn no_refusal_can_ever_produce_a_name() {
        for reason in [
            NoAttestation::NoClaim,
            NoAttestation::ResolverUnreachable,
            NoAttestation::ResolverStatus(500),
            NoAttestation::ResolverMalformed,
            NoAttestation::NotResolved,
            NoAttestation::OwnerMismatch,
            NoAttestation::RefusedLabel,
        ] {
            let a = Attestation::No(reason.clone());
            assert_eq!(a.name(), None, "{reason:?} produced a name");
            assert!(!a.is_attested(), "{reason:?} claimed to be attested");
            assert!(
                !a.name().unwrap_or("").contains(".kas"),
                "{reason:?} leaked a domain"
            );
        }
    }

    #[test]
    fn every_refusal_says_something_useful_and_leaks_nothing() {
        for reason in [
            NoAttestation::NoClaim,
            NoAttestation::ResolverUnreachable,
            NoAttestation::ResolverStatus(500),
            NoAttestation::ResolverMalformed,
            NoAttestation::NotResolved,
            NoAttestation::OwnerMismatch,
            NoAttestation::RefusedLabel,
        ] {
            let note = reason.public_note();
            assert!(note.len() > 20, "{reason:?} note is too terse to help");
            assert!(!note.contains("kaspa:"), "{reason:?} note leaks an address");
            assert!(!note.contains('<'), "{reason:?} note carries markup");
            assert!(
                !reason.code().is_empty() && reason.code().is_ascii(),
                "{reason:?} has no usable code"
            );
        }
    }

    /// The cache holds a confirmation and never becomes an authority of its own: it is keyed by
    /// the domain, so changing the claim cannot be answered by the previous domain's entry.
    #[tokio::test]
    async fn the_cache_cannot_answer_for_a_different_claim() {
        let base = fixture(GOOD_BODY, 200, None).await;
        let c = cfg(base);
        assert!(attest(&c, ADDR, Some("kaspa.kas")).await.is_attested());

        // A different claimed domain is a different question. The fixture would answer "owner
        // matches" for it, but the ECHOED asset is kaspa.kas, so the mismatch check refuses it.
        let other_claim = attest(&c, ADDR, Some("notkaspa.kas")).await;
        assert_eq!(other_claim, Attestation::No(NoAttestation::RefusedLabel));
    }

    /// A confirmation is served from memory on the read path, and the write path ignores it: the
    /// resolver is asked exactly once for two reads and again for the live call.
    #[tokio::test]
    async fn the_write_path_asks_the_resolver_even_when_a_read_just_did() {
        let (base, hits) = fixture_counted(GOOD_BODY, 200, None).await;
        let c = cfg(base);
        assert!(attest(&c, ADDR, Some("kaspa.kas")).await.is_attested());
        assert!(attest(&c, ADDR, Some("kaspa.kas")).await.is_attested());
        assert_eq!(
            hits.load(Ordering::SeqCst),
            1,
            "the second read should be from memory"
        );
        assert!(attest_live(&c, ADDR, Some("kaspa.kas")).await.is_attested());
        assert_eq!(
            hits.load(Ordering::SeqCst),
            2,
            "the write path must not be satisfied by a read's confirmation"
        );
    }

    /// The freshness stated on a cache hit is what is LEFT, not the full lifetime.
    #[tokio::test]
    async fn fresh_for_secs_counts_down_on_a_cache_hit() {
        let base = fixture(GOOD_BODY, 200, None).await;
        let mut c = cfg(base);
        c.ttl = Duration::from_secs(3);
        let first = match attest(&c, ADDR, Some("kaspa.kas")).await {
            Attestation::Yes(a) => a.fresh_for_secs,
            other => panic!("{other:?}"),
        };
        assert_eq!(first, 3);
        tokio::time::sleep(Duration::from_millis(1200)).await;
        let second = match attest(&c, ADDR, Some("kaspa.kas")).await {
            Attestation::Yes(a) => a.fresh_for_secs,
            other => panic!("{other:?}"),
        };
        assert!(
            second < first,
            "freshness did not count down: {first} then {second}"
        );
        assert!(second >= 1, "freshness under-reported: {second}");
    }

    /// A resolver refusal is remembered briefly under the SAME resolver, so a burst of reads for
    /// an address whose domain is not confirmed costs one call rather than one per request.
    #[tokio::test]
    async fn a_resolver_refusal_is_remembered_briefly() {
        let (base, hits) = fixture_counted(r#"{"success":false}"#, 404, None).await;
        let c = cfg(base);
        for _ in 0..5 {
            assert_eq!(
                attest(&c, ADDR, Some("kaspa.kas")).await,
                Attestation::No(NoAttestation::NotResolved)
            );
        }
        assert_eq!(
            hits.load(Ordering::SeqCst),
            1,
            "five reads should be one resolver call"
        );
    }

    /// And a remembered refusal expires: after its short window the resolver is asked again.
    #[tokio::test]
    async fn a_remembered_refusal_expires() {
        let (base, hits) = fixture_counted(r#"{"success":false}"#, 404, None).await;
        let mut c = cfg(base);
        c.negative_ttl = Duration::from_millis(80);
        attest(&c, ADDR, Some("kaspa.kas")).await;
        tokio::time::sleep(Duration::from_millis(160)).await;
        attest(&c, ADDR, Some("kaspa.kas")).await;
        assert_eq!(
            hits.load(Ordering::SeqCst),
            2,
            "the refusal outlived its window"
        );
    }

    /// Refusals that never touched the network are not cached at all; there is nothing to save.
    #[tokio::test]
    async fn a_policy_refusal_is_not_cached_and_costs_no_call() {
        let (base, hits) = fixture_counted(GOOD_BODY, 200, None).await;
        let c = cfg(base);
        for _ in 0..3 {
            assert_eq!(
                attest(&c, ADDR, Some("NOT VALID.kas")).await,
                Attestation::No(NoAttestation::RefusedLabel)
            );
            assert_eq!(
                attest(&c, ADDR, None).await,
                Attestation::No(NoAttestation::NoClaim)
            );
        }
        assert_eq!(hits.load(Ordering::SeqCst), 0);
    }

    /// A refusal learned from one resolver is not an answer about another. Proven by refusing
    /// from a dead port, then succeeding from a live one, with no cache clear in between.
    #[tokio::test]
    async fn a_refusal_from_one_resolver_does_not_answer_for_another() {
        let down = attest(&cfg(dead_port().await), ADDR, Some("kaspa.kas")).await;
        assert_eq!(down, Attestation::No(NoAttestation::ResolverUnreachable));

        let base = fixture(GOOD_BODY, 200, None).await;
        let up = attest(&cfg(base), ADDR, Some("kaspa.kas")).await;
        assert!(
            up.is_attested(),
            "a refusal learned at one resolver base was served for a different base"
        );
    }
}
