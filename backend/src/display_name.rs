//! display_name.rs - the parse boundary for the first string a stranger types about themselves.
//!
//! Everything this product renders has, until now, traced to something the code could prove: a
//! chain observation, an indexed row, a compiler output. A display name does not. It arrives
//! from a request body, it is stored, and it is shown beside an address and beside money. So it
//! is treated the way this repository already treats a covenant pack: as hostile input, parsed
//! into a narrow accepted shape or refused, never "cleaned up" into something acceptable.
//!
//! THE POLICY IS DELIBERATELY THE STRICTEST ONE THAT IS STILL USEFUL, because relaxing a
//! character policy later is a one-line change with a test, and tightening one after names
//! exist means telling people their name is no longer allowed. The accepted set is:
//!
//!   * ASCII letters and digits, space, hyphen, underscore, full stop. Nothing else.
//!   * 1 to MAX_DISPLAY_NAME_CHARS characters after trimming the ends.
//!   * at least one letter or digit, so a name cannot be punctuation alone.
//!   * no run of two or more spaces, so a name cannot pad itself into visual prominence.
//!   * not a name this product keeps for itself (RESERVED_KEYS, below), and not one the
//!     operator has denied.
//!   * not ending in `.kas`, the suffix of an ATTESTED name. Both kinds are rendered on the
//!     same page; a self-chosen one may not wear the other's shape.
//!
//! What that set buys, by construction rather than by filtering:
//!   * every character of every planted XSS vector is outside it (`<`, `>`, `"`, `'`, `&`, `/`
//!     and `=` are all rejected), so a script tag or an event-handler attribute cannot be
//!     stored in the first place;
//!   * `:` is outside it, so a name can never be read as a scheme and can never be mistaken
//!     for an address, which always carries one;
//!   * every non-ASCII code point is outside it, which excludes in one stroke the bidi
//!     overrides that reverse rendered text, the zero-width characters that hide content, the
//!     combining marks that stack into other rows, and the confusable letter forms that are how
//!     impersonation is actually done.
//!
//! A NAME HAS A KEY, AND THE KEY IS WHAT IS UNIQUE (profile track, phase 4). Names are public
//! by address, and a public name is only worth having if nobody else can wear a copy of it. So
//! two names that differ only in letter case, spaces, full stops, hyphens or underscores are
//! the SAME name: `Alice`, `alice`, `a.l.i.c.e` and `A_L-I C E` all fold to the key `alice`,
//! and migration 0013 holds one address per key with a unique index over exactly that fold.
//! `name_key` below is the Rust side of that fold and MUST stay byte for byte equivalent to the
//! SQL expression `translate(lower(display_name), ' ._-', '')`; a database test compares the
//! two over a corpus so they cannot drift apart. The stored name is still what the person
//! typed: the key is a comparison form, never a display form.
//!
//! RESERVED NAMES are the impersonation surface a character policy cannot close: `Covex
//! Support` is made of allowed characters and is exactly the name a scammer wants. The list is
//! short and exact (this product's own name and the usual roles somebody would borrow), plus
//! every key that CONTAINS this product's name ANYWHERE, and it is compared after one more fold
//! that reads the digits people use as letters (0 as o, 3 as e, 5 as s) and treats `i`, `l` and
//! `1` as one upright stroke, so `C0VEX 5upport` and `Adm1n` are refused for the same reason
//! `Covex Support` and `Admin` are. The fold is applied to BOTH sides of the comparison, and it
//! is small on purpose: it catches the substitutions that are actually made, and it is
//! documented here so nobody mistakes it for a confusables table.
//!
//! THE PRODUCT NAME IS A SUBSTRING RULE, NOT A PREFIX RULE (hostile critic, 2026-09-07, G1).
//! It was a prefix rule until then, which meant `Official Covex Support`, `Support Covex` and
//! `The Covex Team` were all accepted: the impersonating word was simply not first. A name that
//! carries this product's name anywhere reads as this product wherever it is rendered, so the
//! test is `contains`, and the cost is stated rather than hidden: `my covex` and `not-covex`
//! are refused too. That is the intended trade. Nobody needs a display name with this
//! product's name inside it, and every one of them is a name somebody could be fooled by.
//!
//! THIS FILE READS NO ENVIRONMENT AND TOUCHES NO DATABASE. The operator's deny list is read
//! once at boot by main.rs and handed in as a predicate over the key
//! (`validate_display_name_with`), so every rule here is a pure function a test can drive with
//! a literal.
//!
//! ESCAPING IS STILL APPLIED ON THE WAY OUT, and that is not redundancy for its own sake. This
//! validator governs names typed here; it does not govern the resolver-attested names phase 2
//! reads over the network, and it must not become the only thing standing between a relaxed
//! policy and a stored-XSS. The escaper is the invariant; this is the narrow door.

/// The cap, in characters (Unicode scalar values), not bytes. A name sits beside an address on
/// a page about money: long enough to be a handle, short enough that it cannot crowd out the
/// identifier that is actually canonical.
pub const MAX_DISPLAY_NAME_CHARS: usize = 32;

/// The characters a name's key ignores. This is the second argument of the `translate` in
/// migration 0013, character for character; change one without the other and uniqueness and
/// the reserved check stop describing the same names.
pub const KEY_IGNORED_CHARS: &[char] = &[' ', '.', '_', '-'];

/// Keys nobody may hold. Stored in their plain spelling and folded by `is_reserved` before the
/// comparison, exactly as the candidate is, so every spelling that folds to one of these is
/// refused: `Admin`, `a.d.m.i.n`, `0fficial`, `ADM1N` and `OfficiaI` all are (see
/// `fold_lookalikes`). Only `4` and `7` shaped substitutions escape, which a test states.
pub const RESERVED_KEYS: &[&str] = &[
    "covex",
    "covexstudio",
    "covexteam",
    "covexsupport",
    "covexadmin",
    "covexofficial",
    "admin",
    "administrator",
    "official",
    "support",
    "staff",
    "team",
    "moderator",
    "mod",
    "treasury",
    "system",
    "root",
    "owner",
    "security",
    "help",
    "verified",
    "bot",
    "kaspa",
    "kaspafoundation",
    "kns",
];

/// Any key that CONTAINS this is reserved, wherever it sits. `covexhelp`, `covex2` and
/// `covex-official-support` carry it at the front; `Official Covex Support`, `Support Covex`
/// and `The Covex Team` carry it in the middle or at the end, and every one of them reads as
/// this product to somebody looking at a page about money. It was a prefix rule until the
/// hostile critic of 2026-09-07 (G1) showed that the three names above passed.
pub const RESERVED_PRODUCT: &str = "covex";

/// Why a candidate name was refused. The variants are precise so the server log says what
/// happened; `public_message` is what a caller is told, and it describes only the caller's own
/// input, never anything about the service.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisplayNameError {
    /// Nothing but whitespace, or nothing at all.
    Empty,
    /// Longer than the cap after trimming.
    TooLong { chars: usize },
    /// A character outside the accepted set. Carries the offending character for the log.
    DisallowedCharacter { found: char },
    /// Punctuation and spaces only, with no letter or digit anywhere.
    NoAlphanumeric,
    /// Two or more spaces in a row.
    RepeatedSpace,
    /// Folds to a key this product keeps for itself, or to one the operator has denied. The
    /// two are deliberately one variant with one message: telling a caller WHICH list refused
    /// them is a hint about the operator's list that nobody needs.
    Reserved,
    /// Ends in `.kas`, the shape of an ATTESTED name. Those come from the domain resolver and
    /// are re-read on every request; a self-chosen one is a label nobody vouches for. A typed
    /// `.kas` would wear the shape of the attested kind without anything behind it, and the two
    /// kinds sit next to each other on the same page. Its own variant, not `Reserved`, because
    /// it says something true about the caller's own input and leaks nothing about any list.
    KasSuffix,
}

impl DisplayNameError {
    /// What the caller is told. Precise about their input, silent about the service.
    pub fn public_message(&self) -> String {
        match self {
            DisplayNameError::Empty => "A display name cannot be blank.".to_string(),
            DisplayNameError::TooLong { .. } => format!(
                "A display name can be at most {MAX_DISPLAY_NAME_CHARS} characters."
            ),
            DisplayNameError::DisallowedCharacter { .. } => {
                "A display name can use letters, digits, spaces, hyphens, underscores and full stops."
                    .to_string()
            }
            DisplayNameError::NoAlphanumeric => {
                "A display name needs at least one letter or digit.".to_string()
            }
            DisplayNameError::RepeatedSpace => {
                "A display name cannot contain two spaces in a row.".to_string()
            }
            DisplayNameError::Reserved => "That name is reserved.".to_string(),
            DisplayNameError::KasSuffix => {
                format!("A display name cannot end in {KAS_SUFFIX}. A name of that shape is the kind this service asks the resolver about, and this one nobody has asked about.")
            }
        }
    }
}

/// The suffix of an attested name. A self-chosen name may not end in it (hostile critic,
/// 2026-09-07, G4): the two kinds of name are rendered side by side, one with a chip saying
/// nobody vouches for it, and a self-chosen name wearing this suffix borrows the other's shape.
/// Compared against the lowercased trimmed name, so `.KAS` is the same suffix; NOT against the
/// key, which drops the full stop and would refuse every name merely ending in the letters
/// (`Lukas` is an ordinary name).
pub const KAS_SUFFIX: &str = ".kas";

/// True for the characters this product accepts in a display name. Deliberately an allow list:
/// a deny list is a promise to have thought of everything, and Unicode is not a set anyone
/// finishes enumerating.
fn is_allowed(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.')
}

/// The key of a name: the form uniqueness is decided on. Lowercase, with every character in
/// `KEY_IGNORED_CHARS` removed. This is `translate(lower(display_name), ' ._-', '')` from
/// migration 0013, in Rust, and it is only meaningful for strings that passed the character
/// policy (ASCII), where `lower` and `to_ascii_lowercase` agree. Never store or render a key.
pub fn name_key(name: &str) -> String {
    name.chars()
        .filter(|c| !KEY_IGNORED_CHARS.contains(c))
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

/// The lookalike fold the reserved check reads through: three digit-for-letter swaps (0 for o,
/// 3 for e, 5 for s) and ONE CLASS of three characters that render as the same upright stroke,
/// `i`, `l` and `1`, all folded to `l`. They are the substitutions that turn `Covex Support`
/// into an allowed string without changing what a reader sees. Applied to the KEY, never to the
/// stored name, and never to the uniqueness index: two people may hold `l33t` and `leet`, but
/// neither may hold `0fficial`.
///
/// THE STROKE CLASS IS SYMMETRIC, AND THAT IS THE WHOLE POINT (hostile critic, 2026-09-07, G3).
/// Until then `1` folded to `l` and nothing else did, so the fold ran one way only: `Adm1n`
/// became `admln`, the reserved key `admin` stayed `admin`, and the two never met. `Adm1n`,
/// `Off1cial`, `Ver1fied`, `Secur1ty` and `OfficiaI` (a capital I, which `name_key` lowercases
/// to `i`) were all accepted. Because BOTH sides now go through this function
/// (`is_reserved` folds every entry of `RESERVED_KEYS` before comparing), `admin`, `adm1n` and
/// `admln` are one key, in either direction.
fn fold_lookalikes(key: &str) -> String {
    key.chars()
        .map(|c| match c {
            '0' => 'o',
            '3' => 'e',
            '5' => 's',
            // One class: the upright stroke. Folded to `l` arbitrarily; what matters is that
            // every member lands on the same character, on both sides of the comparison.
            'i' | 'l' | '1' => 'l',
            other => other,
        })
        .collect()
}

/// The form a candidate is compared in against `RESERVED_KEYS`, `RESERVED_PRODUCT` and the
/// operator's deny list: its key, with the lookalike fold applied. The deny list's own entries
/// go through this same function at boot, so an operator who writes `Bad Name` denies `badname`
/// and `bad-name`; `b4d name` is NOT denied (4 is not folded), which is the documented limit.
pub fn reserved_key_form(name: &str) -> String {
    fold_lookalikes(&name_key(name))
}

/// True when a folded key IS one of the reserved keys. Both sides go through
/// `fold_lookalikes`, so `admin`, `adm1n`, `AdmIn` and `admln` are one key.
/// Exact, not a substring: a list that swallowed `supporter` would be switched off in a week.
fn is_reserved_key(folded: &str) -> bool {
    RESERVED_KEYS
        .iter()
        .any(|reserved| fold_lookalikes(reserved) == folded)
}

/// True when a name folds to something this product keeps for itself.
///
/// Three independent rules, all over the folded form:
///   * the key CONTAINS this product's name anywhere (`RESERVED_PRODUCT`, itself folded so the
///     comparison is symmetric);
///   * the key IS one of `RESERVED_KEYS` exactly, after both sides are folded;
///   * ANY separator-split TOKEN of the name is one of `RESERVED_KEYS` exactly.
///
/// The token rule is the hostile critic's G2 (2026-09-07). Without it the role words matched
/// the whole key only, so `Support Team`, `Treasury Wallet` and `Admin 1` all passed: the
/// reserved word was there for a reader to see, just not alone. Splitting on
/// `KEY_IGNORED_CHARS` (the same characters uniqueness ignores) and demanding an EXACT match
/// per token keeps the trade narrow, because a token still has to BE the reserved word:
/// `supporter`, `owners club` and `staffordshire` are untouched. What it does cost is stated
/// rather than hidden: a name whose own words include a role word, such as `security-minded`,
/// is refused now.
///
/// The operator's deny list is deliberately NOT split this way. It is compared on the whole
/// key, as the owner runbook documents, so adding one name to it cannot silently refuse every
/// name that happens to contain that word.
pub fn is_reserved(name: &str) -> bool {
    let key = reserved_key_form(name);
    if key.contains(&fold_lookalikes(RESERVED_PRODUCT)) || is_reserved_key(&key) {
        return true;
    }
    name.split(|c| KEY_IGNORED_CHARS.contains(&c))
        .filter(|token| !token.is_empty())
        .any(|token| is_reserved_key(&reserved_key_form(token)))
}

/// Parse a candidate display name into the stored form, or refuse it, consulting `denied` for
/// the operator's list. `denied` receives the candidate's `reserved_key_form` and answers
/// whether the operator has denied that key; it is a predicate rather than a set so this file
/// stays free of any boot-time state.
///
/// The only normalisation performed is trimming ASCII whitespace from the ends, because a
/// trailing space is a typing artefact rather than an intention. Nothing else is rewritten:
/// this function never returns a string the caller did not type, so what is stored is always
/// something they can recognise as their own. The key is computed for comparison and thrown
/// away.
pub fn validate_display_name_with(
    raw: &str,
    denied: impl Fn(&str) -> bool,
) -> Result<String, DisplayNameError> {
    let trimmed = raw.trim_matches(|c: char| c.is_ascii_whitespace());

    if trimmed.is_empty() {
        return Err(DisplayNameError::Empty);
    }

    // Count characters, not bytes. The cap is about what a person sees, and it must be checked
    // before anything else walks the string so a very long input is rejected cheaply.
    let char_count = trimmed.chars().count();
    if char_count > MAX_DISPLAY_NAME_CHARS {
        return Err(DisplayNameError::TooLong { chars: char_count });
    }

    let mut has_alphanumeric = false;
    let mut previous_was_space = false;
    for c in trimmed.chars() {
        if !is_allowed(c) {
            return Err(DisplayNameError::DisallowedCharacter { found: c });
        }
        if c == ' ' {
            if previous_was_space {
                return Err(DisplayNameError::RepeatedSpace);
            }
            previous_was_space = true;
        } else {
            previous_was_space = false;
            if c.is_ascii_alphanumeric() {
                has_alphanumeric = true;
            }
        }
    }

    if !has_alphanumeric {
        return Err(DisplayNameError::NoAlphanumeric);
    }

    // A name that ends in the attested suffix is refused before the lists are consulted: it is
    // a fact about the shape of the input, and it needs no fold and no list to decide.
    if trimmed.to_ascii_lowercase().ends_with(KAS_SUFFIX) {
        return Err(DisplayNameError::KasSuffix);
    }

    // Last, and only on a string the character policy has already accepted, so the fold is
    // computed over ASCII and the reserved list is never asked about markup.
    if is_reserved(trimmed) || denied(&reserved_key_form(trimmed)) {
        return Err(DisplayNameError::Reserved);
    }

    Ok(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The built-in policy alone, with no operator list: what every test here that is not
    /// about the deny predicate drives. Production has exactly one entry point,
    /// `validate_display_name_with`, and the handlers always hand it the operator's list, so
    /// this shorthand lives in the test module and nowhere else.
    fn validate_display_name(raw: &str) -> Result<String, DisplayNameError> {
        validate_display_name_with(raw, |_| false)
    }

    #[test]
    fn accepts_ordinary_names() {
        for name in [
            "alice",
            "Alice",
            "alice_2",
            "alice-in-covenants",
            "A.B. Cooper",
            "node 7",
            "x",
            "0",
        ] {
            assert_eq!(
                validate_display_name(name),
                Ok(name.to_string()),
                "{name} should be accepted unchanged"
            );
        }
    }

    #[test]
    fn trims_the_ends_and_stores_what_is_left() {
        assert_eq!(validate_display_name("  alice  "), Ok("alice".to_string()));
        assert_eq!(validate_display_name("\talice\n"), Ok("alice".to_string()));
    }

    /// The planted vectors the phase oracle names, at the storage boundary. Every one of them
    /// is refused; none can reach the database at all.
    #[test]
    fn refuses_every_planted_xss_vector() {
        let cases = [
            "<script>alert(1)</script>",
            "<img src=x onerror=alert(1)>",
            "\" onmouseover=\"alert(1)",
            "javascript:alert(1)",
            "<a href='http://example.invalid'>x</a>",
            "'; DROP TABLE app.address_profiles; --",
            "{{constructor.constructor('alert(1)')()}}",
        ];
        for case in cases {
            assert!(
                validate_display_name(case).is_err(),
                "{case:?} must be refused"
            );
        }
    }

    /// The cap must not be what does the work. Every vector below is SHORTER than the cap, so
    /// the only thing that can refuse it is the character policy, and the assertion names that
    /// reason exactly. Without this test, raising the cap could quietly admit markup.
    #[test]
    fn short_vectors_are_refused_by_the_character_policy_not_by_length() {
        let cases = [
            "<script>",
            "<img src=x>",
            "\" onerror=x",
            "javascript:x",
            "<a href=x>y",
            "a'; DROP--",
            "{{x}}",
            "a&amp;b",
            "a/b",
            "a=b",
        ];
        for case in cases {
            assert!(
                case.chars().count() <= MAX_DISPLAY_NAME_CHARS,
                "{case:?} must be under the cap for this test to prove anything"
            );
            let result = validate_display_name(case);
            assert!(
                matches!(result, Err(DisplayNameError::DisallowedCharacter { .. })),
                "{case:?} must be refused for a disallowed character, got {result:?}"
            );
        }
    }

    /// A name may never be mistakable for an address. Every Kaspa address carries a scheme
    /// separator, and that character is outside the accepted set.
    #[test]
    fn a_name_can_never_look_like_an_address() {
        for case in ["kaspa:qpclk9jd", "kaspatest:qpclk9jd", "kaspa:qyp0abc"] {
            assert_eq!(
                validate_display_name(case),
                Err(DisplayNameError::DisallowedCharacter { found: ':' }),
                "{case} must be refused: a name that carries a scheme could be read as a destination"
            );
        }
    }

    /// The impersonation surface that a deny list always misses. None of these are ASCII, so
    /// none of them can be stored, and the reason is structural rather than enumerated.
    #[test]
    fn refuses_the_unicode_impersonation_surface() {
        let cases = [
            ("bidi override", "alice\u{202E}ecila"),
            ("zero width space", "al\u{200B}ice"),
            ("zero width joiner", "al\u{200D}ice"),
            ("cyrillic lookalike", "\u{0430}lice"),
            ("fullwidth latin", "\u{FF41}lice"),
            ("combining mark", "alice\u{0301}"),
            ("non breaking space", "alice\u{00A0}b"),
            ("right to left mark", "alice\u{200F}"),
        ];
        for (why, case) in cases {
            assert!(
                matches!(
                    validate_display_name(case),
                    Err(DisplayNameError::DisallowedCharacter { .. })
                ),
                "{why} ({case:?}) must be refused"
            );
        }
    }

    #[test]
    fn refuses_control_characters_including_the_ones_that_look_like_nothing() {
        for c in ['\u{0}', '\u{1}', '\u{7}', '\u{1B}', '\u{7F}'] {
            let case = format!("al{c}ice");
            assert!(
                matches!(
                    validate_display_name(&case),
                    Err(DisplayNameError::DisallowedCharacter { .. })
                ),
                "control character {c:?} must be refused"
            );
        }
        // A newline inside the name is refused; a newline at the end is trimmed, not refused.
        assert!(matches!(
            validate_display_name("al\nice"),
            Err(DisplayNameError::DisallowedCharacter { .. })
        ));
    }

    #[test]
    fn enforces_the_cap_in_characters() {
        let at_cap = "a".repeat(MAX_DISPLAY_NAME_CHARS);
        assert_eq!(validate_display_name(&at_cap), Ok(at_cap.clone()));

        let over_cap = "a".repeat(MAX_DISPLAY_NAME_CHARS + 1);
        assert_eq!(
            validate_display_name(&over_cap),
            Err(DisplayNameError::TooLong {
                chars: MAX_DISPLAY_NAME_CHARS + 1
            })
        );
    }

    /// The cap is checked before the character walk, so a megabyte of input is refused without
    /// the loop ever running over it.
    #[test]
    fn an_enormous_input_is_refused_by_length_not_by_content() {
        let huge = "a".repeat(1_000_000);
        assert!(matches!(
            validate_display_name(&huge),
            Err(DisplayNameError::TooLong { .. })
        ));
    }

    #[test]
    fn refuses_blank_and_whitespace_only() {
        for case in ["", " ", "   ", "\t", "\n", " \t\n "] {
            assert_eq!(
                validate_display_name(case),
                Err(DisplayNameError::Empty),
                "{case:?} must be refused as empty"
            );
        }
    }

    #[test]
    fn refuses_punctuation_only_and_repeated_spaces() {
        for case in ["---", "...", "_", ". - _"] {
            assert_eq!(
                validate_display_name(case),
                Err(DisplayNameError::NoAlphanumeric),
                "{case:?} has no letter or digit"
            );
        }
        assert_eq!(
            validate_display_name("a  b"),
            Err(DisplayNameError::RepeatedSpace)
        );
        assert_eq!(
            validate_display_name("a   b"),
            Err(DisplayNameError::RepeatedSpace)
        );
    }

    /// The property that matters most: whatever comes back is safe to put through the escaper
    /// and cannot carry a character that means anything in HTML, in a URL, or in an address.
    /// Walks the whole of Unicode's lower planes rather than a list somebody thought of.
    #[test]
    fn every_accepted_name_is_inert_by_construction() {
        for code in 0u32..0x3000 {
            let Some(c) = char::from_u32(code) else {
                continue;
            };
            let candidate = format!("a{c}b");
            if let Ok(stored) = validate_display_name(&candidate) {
                for stored_char in stored.chars() {
                    assert!(
                        is_allowed(stored_char),
                        "accepted {stored:?} contains {stored_char:?}, which is outside the policy"
                    );
                    assert!(
                        !matches!(
                            stored_char,
                            '<' | '>' | '"' | '\'' | '&' | '/' | '\\' | ':' | '=' | '(' | ')' | '{' | '}'
                        ),
                        "accepted {stored:?} contains {stored_char:?}, which means something in HTML or a URL"
                    );
                    assert!(
                        stored_char.is_ascii(),
                        "accepted {stored:?} contains a non-ASCII character"
                    );
                }
            }
        }
    }

    /// Validation never invents content: what is stored is always a substring of what was sent.
    #[test]
    fn validation_never_returns_something_the_caller_did_not_type() {
        for candidate in ["alice", "  alice  ", "A.B. Cooper", "node 7", "x-1_2.3"] {
            if let Ok(stored) = validate_display_name(candidate) {
                assert!(
                    candidate.contains(&stored),
                    "stored {stored:?} is not a substring of the input {candidate:?}"
                );
            }
        }
    }

    /// Running the parser twice over its own output changes nothing.
    #[test]
    fn validation_is_idempotent() {
        for candidate in ["alice", "  alice  ", "A.B. Cooper", "node 7"] {
            if let Ok(once) = validate_display_name(candidate) {
                assert_eq!(validate_display_name(&once), Ok(once.clone()));
            }
        }
    }

    /// Every refusal explains itself to the caller without naming anything internal.
    #[test]
    fn public_messages_say_something_useful_and_leak_nothing() {
        let errors = [
            DisplayNameError::Empty,
            DisplayNameError::TooLong { chars: 99 },
            DisplayNameError::DisallowedCharacter { found: '<' },
            DisplayNameError::NoAlphanumeric,
            DisplayNameError::RepeatedSpace,
            DisplayNameError::Reserved,
            DisplayNameError::KasSuffix,
        ];
        for e in errors {
            let message = e.public_message();
            assert!(!message.is_empty(), "{e:?} has no message");
            for leak in ["app.", "sql", "SELECT", "postgres", "panic", "backend/src"] {
                assert!(
                    !message.to_lowercase().contains(&leak.to_lowercase()),
                    "{e:?} message leaks {leak:?}: {message}"
                );
            }
        }
        assert_eq!(
            DisplayNameError::Reserved.public_message(),
            "That name is reserved."
        );
    }

    // ── the key (phase 4) ──────────────────────────────────────────────────────────────────

    /// The fold, spelled out. The database test in db.rs compares this function against the
    /// SQL expression itself over the same corpus; this one pins what the fold MEANS so a
    /// change to either side has to change a literal here too.
    #[test]
    fn the_key_ignores_case_spaces_and_the_three_punctuation_marks() {
        for (name, key) in [
            ("alice", "alice"),
            ("Alice", "alice"),
            ("ALICE", "alice"),
            ("a l i c e", "alice"),
            ("a.l.i.c.e", "alice"),
            ("a_l_i_c_e", "alice"),
            ("a-l-i-c-e", "alice"),
            ("A_L-I.C E", "alice"),
            ("A.B. Cooper", "abcooper"),
            ("node 7", "node7"),
            ("x-1_2.3", "x123"),
            ("l33t", "l33t"),
        ] {
            assert_eq!(name_key(name), key, "{name:?}");
        }
    }

    /// Every spelling of one name shares one key, and different names do not. This is the
    /// whole claim behind "one holder per name".
    #[test]
    fn spellings_of_one_name_share_a_key_and_different_names_do_not() {
        let spellings = [
            "Alice",
            "alice",
            "a l i c e",
            "A.L.I.C.E",
            "a_l-i.c e",
            "ALICE",
        ];
        for s in spellings {
            assert_eq!(name_key(s), "alice", "{s:?}");
        }
        assert_ne!(name_key("alice"), name_key("alicia"));
        assert_ne!(name_key("alice"), name_key("alice2"));
        assert_ne!(
            name_key("l33t"),
            name_key("leet"),
            "the KEY does not fold digits"
        );
    }

    /// The key is never empty for an accepted name, because an accepted name carries at least
    /// one letter or digit and the key keeps every one of them.
    #[test]
    fn an_accepted_name_always_has_a_non_empty_key() {
        for candidate in ["a", "0", "x-1_2.3", "A.B. Cooper", ". a ."] {
            if let Ok(stored) = validate_display_name(candidate) {
                assert!(!name_key(&stored).is_empty(), "{candidate:?}");
            }
        }
    }

    // ── reserved names (phase 4) ───────────────────────────────────────────────────────────

    /// Every reserved key, in its plain spelling, is refused with the reserved message and no
    /// other, and the list in this file is the exact list the owner decided.
    #[test]
    fn every_reserved_key_is_refused_in_its_plain_spelling() {
        let decided: &[&str] = &[
            "covex",
            "covexstudio",
            "covexteam",
            "covexsupport",
            "covexadmin",
            "covexofficial",
            "admin",
            "administrator",
            "official",
            "support",
            "staff",
            "team",
            "moderator",
            "mod",
            "treasury",
            "system",
            "root",
            "owner",
            "security",
            "help",
            "verified",
            "bot",
            "kaspa",
            "kaspafoundation",
            "kns",
        ];
        assert_eq!(
            RESERVED_KEYS, decided,
            "the reserved list drifted from the decision"
        );
        for key in RESERVED_KEYS {
            assert_eq!(
                validate_display_name(key),
                Err(DisplayNameError::Reserved),
                "{key:?} must be refused as reserved"
            );
        }
    }

    /// Several spellings of each reserved name: case, spacing, punctuation and the four digit
    /// swaps. All of them are the same word to a reader and all of them are refused.
    #[test]
    fn reserved_names_are_refused_in_every_spelling_the_folds_cover() {
        let cases = [
            "Covex",
            "COVEX",
            "C o v e x",
            "c.o.v.e.x",
            "c_o-v.e x",
            "C0vex",
            "c0v3x",
            "C0V3X",
            "Covex Studio",
            "covex-studio",
            "Covex Team",
            "Covex Support",
            "COVEX_SUPPORT",
            "c0vex 5upport",
            "Covex Admin",
            "Covex Official",
            "Admin",
            "ADMIN",
            "a.d.m.i.n",
            "Administrator",
            "Official",
            "0fficial",
            "0FFICIAL",
            "Support",
            "5upport",
            "Supp0rt",
            "5upp0rt",
            "Staff",
            "5taff",
            "Team",
            "T3am",
            "Moderator",
            "M0derator",
            "Mod",
            "M0d",
            "Treasury",
            "Tr3asury",
            "System",
            "5y5t3m",
            "Root",
            "R00t",
            "Owner",
            "0wner",
            "Security",
            "5ecurity",
            "Help",
            "He1p",
            "H3lp",
            "Verified",
            "V3rified",
            "Bot",
            "B0t",
            "Kaspa",
            "KASPA",
            "Ka5pa",
            "Kaspa Foundation",
            "kaspa.foundation",
            "KNS",
            "k.n.s",
            " covex ",
        ];
        for case in cases {
            assert_eq!(
                validate_display_name(case),
                Err(DisplayNameError::Reserved),
                "{case:?} must be refused as reserved"
            );
        }
    }

    /// Anything whose key CONTAINS this product's name is reserved, wherever it sits.
    #[test]
    fn the_product_name_is_reserved_wherever_it_appears_in_the_key() {
        for case in [
            // at the front, which was already refused before the critic's G1
            "covexhelp",
            "Covex Help Desk",
            "covex2",
            "covex-official-support",
            "C0vex Labs",
            "covexplorer",
            "COVEX.",
            // NOT at the front. Every one of these was ACCEPTED until 2026-09-07; the first
            // three are the critic's own strings.
            "Official Covex Support",
            "Support Covex",
            "The Covex Team",
            "my covex",
            "not-covex",
            "the real covex",
            "ask C0VEX",
            "x.covex",
        ] {
            assert_eq!(
                validate_display_name(case),
                Err(DisplayNameError::Reserved),
                "{case:?} carries the product name and must be refused"
            );
        }
    }

    /// The role list is exact, not a substring match: a name that merely CONTAINS a reserved
    /// word inside a longer word is allowed. Only the product name is a substring rule. This is
    /// what keeps ordinary names ordinary; a reserved list that swallowed "supporter" would be
    /// switched off in a week.
    ///
    /// `my covex` and `not-covex` were in this list until 2026-09-07 and are now refused: they
    /// carry the product name, which is the one substring rule (G1, above). `security-minded`
    /// left it the same day: `security` is one of its separator-split tokens (G2, below).
    #[test]
    fn names_that_merely_contain_a_reserved_word_are_allowed() {
        for case in [
            "supporter",
            "teamwork",
            "admiral",
            "modest",
            "rootbeer",
            "kaspanaut",
            "helpful",
            "bottle",
            "systematic",
            "owners club",
            "staffordshire",
            "knsfan",
        ] {
            assert_eq!(
                validate_display_name(case),
                Ok(case.to_string()),
                "{case:?} is not reserved and must be accepted unchanged"
            );
        }
    }

    /// A self-chosen name may not wear the shape of an attested one. `.kas` is the suffix the
    /// resolver answers about; a typed one is a label nobody has asked anybody about, and the
    /// two kinds are rendered on the same page (hostile critic, 2026-09-07, G4).
    #[test]
    fn a_self_chosen_name_may_not_end_in_the_attested_suffix() {
        for case in [
            "alice.kas",
            "ALICE.KAS",
            "Alice.Kas",
            "a.l.i.c.e.kas",
            "  bob.kas  ",
            "x.kas",
            ".kas",
            "my wallet .kas",
        ] {
            assert_eq!(
                validate_display_name(case),
                Err(DisplayNameError::KasSuffix),
                "{case:?} ends in the attested suffix and must be refused"
            );
        }
        // The suffix is the four characters, not the three letters: a name that merely ENDS in
        // those letters, or carries the suffix somewhere other than the end, is ordinary.
        for legitimate in ["Lukas", "kaskas", "alice.kasp", "alice.kas.b", "kas"] {
            assert_eq!(
                validate_display_name(legitimate),
                Ok(legitimate.to_string()),
                "{legitimate:?} does not end in the attested suffix and must be accepted"
            );
        }
    }

    /// A reserved word as one WORD of a longer name is still that word to a reader. The first
    /// three strings are the hostile critic's own (2026-09-07, G2); every one of them was
    /// accepted until then, because the role list matched the whole key only.
    #[test]
    fn a_separator_split_token_that_is_a_reserved_word_is_refused() {
        for case in [
            "Support Team",
            "Treasury Wallet",
            "Admin 1",
            "The Team",
            "team-work",
            "root beers",
            "alice the admin",
            "kaspa fan",
            "help_desk",
            "the-owner",
            "5upport desk",
            "Adm1n 2",
            "security-minded",
        ] {
            assert_eq!(
                validate_display_name(case),
                Err(DisplayNameError::Reserved),
                "{case:?} carries a reserved word as a whole token and must be refused"
            );
        }
    }

    /// The token rule is an EXACT match per token, not a substring one, so a longer word that
    /// merely starts or ends with a reserved word is still an ordinary name. Without this the
    /// rule would swallow half the dictionary and be switched off in a week.
    #[test]
    fn a_token_that_merely_resembles_a_reserved_word_is_still_accepted() {
        for case in [
            "supporter one",
            "owners club",
            "teamwork now",
            "the admiral",
            "rootbeer float",
            "helpful person",
            "kaspanaut 7",
            "modest node",
            "A.B. Cooper",
            "node 7",
            "alice-in-covenants",
        ] {
            assert_eq!(
                validate_display_name(case),
                Ok(case.to_string()),
                "{case:?} contains no reserved token and must be accepted unchanged"
            );
        }
    }

    /// The fold is three digit swaps plus one stroke class, and it is SYMMETRIC: a spelling and
    /// the reserved word it imitates land on the same key. What the fold does not cover is
    /// documented by this test rather than left to be discovered: 4 and 7 are not folded.
    #[test]
    fn the_lookalike_fold_is_symmetric_and_covers_the_documented_swaps() {
        for (spelling, plain) in [
            ("0fficial", "official"),
            ("He1p", "help"),
            ("T3am", "team"),
            ("5upport", "support"),
            ("c0v3x 5tudi0", "covexstudio"),
            ("adm1n", "admin"),
            ("AdmIn", "admin"),
            ("Off1cial", "official"),
            ("OfficiaI", "official"),
            ("Ver1fied", "verified"),
            ("Secur1ty", "security"),
        ] {
            assert_eq!(
                reserved_key_form(spelling),
                reserved_key_form(plain),
                "{spelling:?} and {plain:?} must fold to one key"
            );
        }
        // The stroke class lands on `l`, which is what makes both directions meet.
        assert_eq!(reserved_key_form("adm1n"), "admln");
        assert_eq!(reserved_key_form("admin"), "admln");
        // Not folded, and therefore allowed. Stated so nobody believes the fold is a table.
        assert_eq!(reserved_key_form("k4spa"), "k4spa");
        assert!(validate_display_name("k4spa").is_ok());
        assert!(validate_display_name("supp7rt").is_ok());
    }

    /// The exact spellings the hostile critic of 2026-09-07 (G3) demonstrated were ACCEPTED
    /// because the fold read `1` as `l` only, and never as `i`, and never folded a capital `I`.
    /// Every one of them must now be refused, and a legitimate name that merely contains the
    /// same characters must still be accepted.
    #[test]
    fn the_stroke_class_refuses_the_spellings_the_critic_walked_in_with() {
        for case in [
            "Adm1n", "adm1n", "Off1cial", "0ff1cial", "Ver1fied", "Secur1ty", "OfficiaI", "AdmiN",
            "supp0rt", "Kn5", "M0d", "b0t", "5taff", "Tr3asury", "5ecur1ty", "root",
        ] {
            assert_eq!(
                validate_display_name(case),
                Err(DisplayNameError::Reserved),
                "{case:?} must be refused as reserved"
            );
        }
        for legitimate in [
            "Alicia",
            "Milan",
            "l33t",
            "admiral",
            "Officer Dibble",
            "verifier one",
            "securities",
        ] {
            assert_eq!(
                validate_display_name(legitimate),
                Ok(legitimate.to_string()),
                "{legitimate:?} is an ordinary name and must still be accepted"
            );
        }
    }

    /// The operator's deny list is consulted through the predicate, on the reserved key form,
    /// and a refusal from it is indistinguishable from a built-in reservation.
    #[test]
    fn the_operator_predicate_refuses_on_the_folded_key_and_only_then() {
        let denied = |key: &str| key == "badname";
        assert_eq!(
            validate_display_name_with("Bad Name", denied),
            Err(DisplayNameError::Reserved)
        );
        assert_eq!(
            validate_display_name_with("b.a.d_n-a m3", denied),
            Err(DisplayNameError::Reserved),
            "3 folds to e, so this is the denied key"
        );
        assert_eq!(
            validate_display_name_with("badnames", denied),
            Ok("badnames".to_string()),
            "the predicate sees the whole key, not a prefix"
        );
        assert_eq!(
            validate_display_name_with("alice", denied),
            Ok("alice".to_string())
        );
        // The predicate is never asked about a string the character policy refused.
        let asked = std::cell::Cell::new(false);
        let spy = |_: &str| {
            asked.set(true);
            true
        };
        assert!(matches!(
            validate_display_name_with("<b>badname</b>", spy),
            Err(DisplayNameError::DisallowedCharacter { .. })
        ));
        assert!(!asked.get(), "the deny predicate ran over unparsed input");
    }
}
