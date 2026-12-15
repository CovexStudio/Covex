//! site_config.rs - the SINGLE place the backend decides which public web addresses it
//! speaks about.
//!
//! WHY THIS EXISTS
//! The production hostname used to be pasted literally into six unrelated places in
//! `main.rs`: the CORS allow-list, the OpenAPI `servers` block, the Open Graph canonical
//! URL, the OG image URL, the OG fallback redirect, and the social-card SVG footer. A
//! host that lives in six places is a host that gets changed in five, so this module owns
//! it. Nothing else in the crate may spell a public hostname out.
//!
//! ENVIRONMENT (both optional; the defaults reproduce today's live behaviour byte for byte)
//!
//!   COVEX_PUBLIC_ORIGIN   Scheme + host the public site is reachable at, used to build
//!                         every absolute link the backend emits.
//!                         Default: `https://covex.studio`
//!
//!   COVEX_CORS_ORIGINS    Comma-separated exact browser origins allowed to call this API
//!                         cross-origin. NOT a wildcard list and NOT a suffix match: each
//!                         entry is compared as a whole origin by tower-http.
//!                         Default: the six origins in `DEFAULT_CORS_ORIGINS` below.
//!
//! SECURITY NOTE ON THE CORS DEFAULT
//! The read API is public, so CORS is not what keeps data private. What it buys is that a
//! hostile page on an unrelated domain cannot spend this backend's expensive POST budget
//! (compile spawns `silverc`, the signer path hits wRPC) from a visitor's browser. That
//! only holds while every entry is an origin we actually control, so:
//!   - every default entry is an exact origin, never a wildcard and never a shared suffix;
//!   - staging and any other non-production origin gets there through COVEX_CORS_ORIGINS on
//!     the staging backend, never by widening the compiled-in production default.

use std::sync::OnceLock;

/// Public origin assumed when `COVEX_PUBLIC_ORIGIN` is unset. This is the live site, so an
/// unconfigured process behaves exactly as the process did before this module existed.
pub const DEFAULT_PUBLIC_ORIGIN: &str = "https://covex.studio";

/// Browser origins allowed to call this API cross-origin when `COVEX_CORS_ORIGINS` is unset.
///
/// The apex and www serve the app; the two loopback entries are the Vite dev server. Nothing
/// else belongs here.
///
/// This list carried two static-host alias origins until 2026-08-10. They were correct while
/// the app was served from that host and a visitor could genuinely land on one of them. The
/// app is now served from the box behind Cloudflare, so those aliases resolve to nothing we
/// run, and an allowed origin that nobody controls is a standing grant with no beneficiary.
/// Removing them narrows the default, which is the direction this list should only ever move.
pub const DEFAULT_CORS_ORIGINS: &[&str] = &[
    "https://covex.studio",
    "https://www.covex.studio",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
];

/// Normalize one configured origin: trim surrounding whitespace and drop trailing slashes,
/// so `https://covex.studio/` and `https://covex.studio` cannot produce `//covenant/<id>`
/// further downstream. Returns `None` for anything blank.
///
/// Deliberately NOT a validator: an operator who sets a nonsense origin should see their
/// nonsense in the response, not a silent fall back to production.
pub fn normalize_origin(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Split a comma-separated origin list, normalizing and dropping empty entries. An input
/// that yields nothing at all returns an empty vec, and the caller decides what that means.
pub fn parse_origin_list(raw: &str) -> Vec<String> {
    raw.split(',').filter_map(normalize_origin).collect()
}

/// The bare host of an origin (`https://covex.studio` -> `covex.studio`), for the places
/// that render the site name as text rather than as a link.
pub fn host_of(origin: &str) -> &str {
    let no_scheme = origin
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(origin);
    no_scheme.split('/').next().unwrap_or(no_scheme)
}

/// Public origin for this process, read from `COVEX_PUBLIC_ORIGIN` once and cached.
pub fn public_origin() -> &'static str {
    static ORIGIN: OnceLock<String> = OnceLock::new();
    ORIGIN.get_or_init(|| {
        std::env::var("COVEX_PUBLIC_ORIGIN")
            .ok()
            .and_then(|v| normalize_origin(&v))
            .unwrap_or_else(|| DEFAULT_PUBLIC_ORIGIN.to_string())
    })
}

/// Public host for this process, e.g. `covex.studio`.
pub fn public_host() -> &'static str {
    host_of(public_origin())
}

/// Build an absolute public URL from a path. The path may or may not carry a leading slash.
pub fn public_url(path: &str) -> String {
    let p = path.trim_start_matches('/');
    if p.is_empty() {
        public_origin().to_string()
    } else {
        format!("{}/{}", public_origin(), p)
    }
}

/// Exact browser origins allowed to call this API cross-origin, read from
/// `COVEX_CORS_ORIGINS` once and cached. An unset OR entirely blank value keeps the
/// shipped default rather than allowing nothing, because an empty allow-list would take
/// the live site down on a typo.
pub fn cors_allowed_origins() -> &'static [String] {
    static ORIGINS: OnceLock<Vec<String>> = OnceLock::new();
    ORIGINS.get_or_init(|| {
        let configured = std::env::var("COVEX_CORS_ORIGINS")
            .ok()
            .map(|v| parse_origin_list(&v))
            .unwrap_or_default();
        if configured.is_empty() {
            DEFAULT_CORS_ORIGINS.iter().map(|s| s.to_string()).collect()
        } else {
            configured
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_strips_trailing_slashes_and_whitespace() {
        assert_eq!(
            normalize_origin("  https://covex.studio///  ").as_deref(),
            Some("https://covex.studio")
        );
        assert_eq!(
            normalize_origin("https://a.example").as_deref(),
            Some("https://a.example")
        );
        assert_eq!(normalize_origin("   "), None);
        assert_eq!(normalize_origin("///"), None);
    }

    #[test]
    fn origin_list_splits_and_drops_blanks() {
        assert_eq!(
            parse_origin_list("https://a.example, https://b.example/ ,, "),
            vec![
                "https://a.example".to_string(),
                "https://b.example".to_string()
            ]
        );
        assert!(parse_origin_list("  ,  ,").is_empty());
    }

    #[test]
    fn host_of_drops_scheme_and_path() {
        assert_eq!(host_of("https://covex.studio"), "covex.studio");
        assert_eq!(host_of("https://covex.studio/deploy"), "covex.studio");
        assert_eq!(host_of("http://127.0.0.1:5173"), "127.0.0.1:5173");
        assert_eq!(host_of("covex.studio"), "covex.studio");
    }

    /// The whole point of the defaults: an unconfigured process must still say exactly what
    /// the live deployment says today. If someone edits DEFAULT_PUBLIC_ORIGIN this goes red.
    #[test]
    fn default_origin_is_the_live_site() {
        assert_eq!(DEFAULT_PUBLIC_ORIGIN, "https://covex.studio");
        assert_eq!(host_of(DEFAULT_PUBLIC_ORIGIN), "covex.studio");
    }

    /// The CORS default must stay a list of EXACT origins. A wildcard or a bare suffix here
    /// would hand every site, or every tenant of whatever host shares that suffix, a key to
    /// the expensive POST routes.
    #[test]
    fn default_cors_origins_are_exact_and_never_wildcards() {
        assert!(DEFAULT_CORS_ORIGINS.contains(&"https://covex.studio"));
        assert!(DEFAULT_CORS_ORIGINS.contains(&"https://www.covex.studio"));
        assert!(DEFAULT_CORS_ORIGINS.contains(&"http://localhost:5173"));
        assert!(DEFAULT_CORS_ORIGINS.contains(&"http://127.0.0.1:5173"));
        for origin in DEFAULT_CORS_ORIGINS {
            assert!(
                !origin.contains('*'),
                "wildcard origin in the default list: {origin}"
            );
            assert!(
                origin.starts_with("https://")
                    || origin.starts_with("http://127.0.0.1")
                    || origin.starts_with("http://localhost"),
                "plaintext non-loopback origin in the default list: {origin}"
            );
            assert_eq!(normalize_origin(origin).as_deref(), Some(*origin));
        }
    }

    /// The default list is CLOSED: exactly the origins Covex serves, plus the dev server.
    ///
    /// Asserting the whole list rather than a few members is the point. The previous version of
    /// this test asserted that two third-party static-host aliases were PRESENT, which meant it
    /// held the list open: it would have gone red on the correct change (removing them) and
    /// stayed green while a fifth origin was added. A default CORS list should only ever be
    /// allowed to shrink, and an exhaustive assertion is what makes any growth deliberate.
    #[test]
    fn default_cors_origins_are_a_closed_set_we_serve() {
        assert_eq!(
            DEFAULT_CORS_ORIGINS,
            &[
                "https://covex.studio",
                "https://www.covex.studio",
                "http://localhost:5173",
                "http://127.0.0.1:5173",
            ],
            "adding an origin to the compiled-in default is a deliberate act; staging and \
             any other non-production origin belongs in COVEX_CORS_ORIGINS instead"
        );
        // No entry may be a host we do not run. A shared-suffix host is the specific shape
        // that got two of them in here in the first place.
        for origin in DEFAULT_CORS_ORIGINS {
            let host = host_of(origin);
            assert!(
                host == "covex.studio"
                    || host == "www.covex.studio"
                    || host.starts_with("localhost")
                    || host.starts_with("127.0.0.1"),
                "third-party host in the compiled-in CORS default: {origin}"
            );
        }
    }

    #[test]
    fn public_url_joins_without_double_slashes() {
        // public_url() reads the process env once; asserting on the shape rather than a
        // literal keeps this test correct whether or not COVEX_PUBLIC_ORIGIN is set.
        let base = public_origin();
        assert!(!base.ends_with('/'));
        assert_eq!(public_url(""), base);
        assert_eq!(public_url("/"), base);
        assert_eq!(public_url("og-cover.png"), format!("{base}/og-cover.png"));
        assert_eq!(public_url("/og-cover.png"), format!("{base}/og-cover.png"));
    }

    #[test]
    fn cors_allowed_origins_is_never_empty() {
        assert!(!cors_allowed_origins().is_empty());
    }
}
