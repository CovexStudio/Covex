// ── Covex Dev Wallet Registry ──────────────────────────────────────────
//
// Public addresses ONLY. The TESTNET dev-deployer PRIVATE keys that the dev-mode
// covenant deploy/spend flows sign with (signer.rs, covenant_builder.rs, and the
// main.rs dev-seed) are NO LONGER stored in source - they live exclusively in the
// service environment and are read via `dev_private_key()` below. These are
// low-value testnet (TN10/TN12) keys.
//
// SECURITY NOTES:
//   * NO private key material lives in this file. Mainnet signing goes through
//     wallet extensions; testnet dev-deployer signing reads keys from env vars.
//     Only the env-var treasury/oracle config is used by the running service for
//     anything that holds real value.
//   * The dev-deployer keys were migrated out of source into env vars and ROTATED
//     (fresh keypairs, old testnet funds swept) on 2026-06-16. The previous keys
//     (and the older mnemonics/treasury keys) had been committed here, so they are
//     COMPROMISED for all time - they remain in git history. Never resurrect them
//     and never reuse any testnet key on mainnet.
//   * The address constants below MUST match the private keys configured in the
//     environment (a key derives exactly one address). If you rotate a dev key you
//     MUST update its address constant here in the same change, or dev-mode signing
//     will produce signatures the node rejects.
//
// Wallet 1 & 2 are testnet dev deployers. Wallet 3 is the treasury (address only;
// the treasury receives tier fees but never signs from source). Every paid-tier
// covenant deployment MUST include Output 1 sending the correct tier fee to the
// treasury address from one of these deployer wallets - verified by the crawler's
// output-position check.
//
// NEVER change these addresses without coordinated redeployment of all covenant
// contracts (and a matching key rotation in the environment).

// ─── TN12 (testnet-12) wallets ────────────────────────────────────────
//
// MAINNET ONLY as of 2026-08-10: the service refuses to boot on a testnet, routes no testnet
// node, and resolves every treasury lookup to mainnet. The testnet constants below are kept
// for exactly one live purpose: validate_mainnet_env uses them as a DENYLIST, refusing to
// start if one of these addresses is ever configured as the mainnet treasury. They are
// known-bad values, not identities anything operates as.

/// Wallet 1 - Primary Dev Deployer (TN12). Private key: env COVEX_DEV_WALLET_1_KEY_TN12.
/// Rotated 2026-06-16 (old key qrh603...549cd5 compromised + funds swept).
pub const DEV_WALLET_1_ADDRESS_TN12: &str =
    "kaspatest:qp8q6ya2txnlzsd8c6qkz9q6ew4he2ny797nejyntzkn3gkdelu270f45cmxa";

/// Wallet 2 - Secondary Dev Deployer (TN12). Private key: env COVEX_DEV_WALLET_2_KEY_TN12.
/// Rotated 2026-06-16 (old key qpw2yx...a6b2f7 compromised + funds swept).
pub const DEV_WALLET_2_ADDRESS_TN12: &str =
    "kaspatest:qqtk7zesmvvm8g35e8s6amjwq3mw6j564zxuehffedz6zp450pdv7splqvmmk";

/// Wallet 3 - Treasury (TN12) - address only; the treasury private key is not
/// stored in source (it was dead code and was removed).
pub const TREASURY_ADDRESS_TN12: &str =
    "kaspatest:qpyfz03k6quxwf2jglwkhczvt758d8xrq99gl37p6h3vsqur27ltjhn68354m";

// ─── TN10 (testnet-10) wallets ────────────────────────────────────────
// TN10 uses the same treasury as TN12 - the private key derives the same address
// on both testnet chains. Backend indexers tag rows with network=testnet-10,
// so data stays fully isolated even though the treasury address is identical.

/// Wallet 1 - Primary Dev Deployer (TN10). Private key: env COVEX_DEV_WALLET_1_KEY_TN10.
/// Same keypair as TN12 (derives the same address on both testnets).
pub const DEV_WALLET_1_ADDRESS_TN10: &str =
    "kaspatest:qp8q6ya2txnlzsd8c6qkz9q6ew4he2ny797nejyntzkn3gkdelu270f45cmxa";

/// Wallet 2 - Secondary Dev Deployer (TN10). Private key: env COVEX_DEV_WALLET_2_KEY_TN10.
/// Same keypair as TN12 (derives the same address on both testnets).
pub const DEV_WALLET_2_ADDRESS_TN10: &str =
    "kaspatest:qqtk7zesmvvm8g35e8s6amjwq3mw6j564zxuehffedz6zp450pdv7splqvmmk";

/// Wallet 3 - Treasury (TN10)
/// Same address as TN12: kaspatest:qpyfz03... - valid on both testnet-10 and testnet-12.
pub const TREASURY_ADDRESS_TN10: &str = TREASURY_ADDRESS_TN12;

// ─── Mainnet wallets ───────────────────────────────────────────────────
// Mainnet treasury address is the only hardcoded value (public, where KAS is sent).
// Private keys are NEVER in source - all mainnet signing goes through wallet extensions.
// Seed addresses are empty: mainnet covenants are discovered via the crawler, not UTXO polling.

/// The mainnet treasury: the address the payment verifier monitors and the address the site
/// displays to paying customers. Those MUST be the same address, so this is deliberately NOT a
/// literal any more. It is `mainnet_treasury.address`, a one-line committed file, embedded at
/// COMPILE time, and the storefront embeds a byte-identical file the same way
/// (frontend/src/config/mainnet-treasury.address, read by frontend/src/config/treasury.js).
///
/// WHY: on 2026-08-05 the site was found to be showing customers one address while the verifier
/// watched a different one, set through `COVENANT_TREASURY_ADDRESS` in the service environment.
/// Payments went to an address nothing was watching and no tier was ever credited, with nothing
/// red anywhere. Two things now make that loud: `scripts/check-treasury-address-agreement.sh`
/// fails CI if the two committed files disagree, and `validate_treasury_matches_storefront` in
/// main.rs refuses to boot the service when the address it is about to monitor is not this one.
///
/// `trim_ascii` only strips the file's trailing newline; the file holds exactly one line.
/// CHANGING THIS DECIDES WHERE CUSTOMER MONEY GOES. Read deploy/TREASURY-ADDRESS-MISMATCH.md
/// before touching either file, and change both together.
pub const TREASURY_ADDRESS_MAINNET: &str = include_str!("mainnet_treasury.address").trim_ascii();

// ─── Mainnet dev wallets ─────────────────────────────────────────────────────
//
// Mainnet is the product. Until 2026-08-10 this file modelled dev wallets for TN12 and TN10 only,
// so on the network that actually holds money the dev identities did not exist in code at all,
// and the only on-chain covenant tests could not name an address to spend from.
//
// ADDRESSES ONLY. These are public: they appear in every transaction these wallets ever make.
// The matching private keys are read from the environment by name and never stored in source.
//
// These are TEST identities. Do not fund them beyond what a failed experiment may lose, and do
// not use them for treasury, payments, or anything a customer touches.

/// Wallet 1 - Primary Dev Deployer (mainnet). Private key: env `COVEX_DEV_WALLET_1_KEY`.
#[allow(dead_code)] // used by the on-chain tests; the bin never names it
pub const DEV_WALLET_1_ADDRESS_MAINNET: &str =
    "kaspa:qpesnkr4hedyj4qedmkpjf8k9pamfywfa249a7ehz05ekhhvw8vfjazlu3q6m";

/// Wallet 2 - Secondary Dev Deployer (mainnet). Private key: env `COVEX_DEV_WALLET_2_KEY`.
#[allow(dead_code)] // used by the on-chain tests; the bin never names it
pub const DEV_WALLET_2_ADDRESS_MAINNET: &str =
    "kaspa:qrc3hfvy38dw9228za3y78hfffqfqmrnc7gc54exadmyl6d2hwrcz6e3spgde";

/// Dev wallet 1 for a given network. An unrecognised string resolves to MAINNET, never to a
/// testnet identity: on this product the wrong answer must not be the cheap-looking one.
#[allow(dead_code)] // used by the on-chain tests; the bin never names it
pub fn dev_wallet_1_for_network(network: &str) -> &'static str {
    if network.starts_with("testnet-10") {
        DEV_WALLET_1_ADDRESS_TN10
    } else if network.starts_with("testnet") {
        DEV_WALLET_1_ADDRESS_TN12
    } else {
        DEV_WALLET_1_ADDRESS_MAINNET
    }
}

// The unqualified DEV_WALLET_{1,2}_ADDRESS aliases were REMOVED 2026-08-10. They resolved to
// TN12 addresses under a network-neutral name, on a mainnet-only product; every caller now
// names its network explicitly (suffixed constant or dev_wallet_1_for_network).

// The unqualified TREASURY_ADDRESS alias was REMOVED 2026-08-10. It resolved to the TN12
// testnet treasury under a network-neutral name on a mainnet-only product - the same defect
// shape as the removed DEV_WALLET aliases, on the address customers pay.

// ─── Network-aware helpers ───────────────────────────────────────────

// `treasury_address_for_network` was REMOVED 2026-09-07 together with the server-side signing
// route, which was its only caller outside its own test. It answered TREASURY_ADDRESS_MAINNET
// for every input and existed as defence in depth for a network-scoped request path; with that
// path deleted there is no request left to defend, and a selector nobody calls is decoration
// rather than depth. Everything that needs the treasury reads TREASURY_ADDRESS_MAINNET
// directly, as main.rs, payer_resolver.rs and payment_verifier.rs already did.

/// Resolve a TESTNET dev-deployer private key (hex, no `0x`) for `wallet` (1 or 2)
/// on `network`, reading it from the service environment.
///
/// Keys are NEVER stored in source. They are configured per wallet per testnet via:
///   - `COVEX_DEV_WALLET_1_KEY_TN12` / `COVEX_DEV_WALLET_1_KEY_TN10`
///   - `COVEX_DEV_WALLET_2_KEY_TN12` / `COVEX_DEV_WALLET_2_KEY_TN10`
///
/// Mirroring how the treasury/oracle config is env-driven (see the covex-backend
/// systemd drop-ins). The configured key MUST derive the matching
/// `DEV_WALLET_*_ADDRESS_*` constant above.
///
/// Hard-fails (returns `Err`) when:
///   - `network` is mainnet - dev-deployer keys are testnet-only and must never be
///     used to move real KAS; or
///   - the env var is unset/blank - so a dev-mode flow fails LOUDLY instead of
///     silently signing with a phantom or stale key.
pub fn dev_private_key(wallet: u8, network: &str) -> Result<String, String> {
    if crate::covenant_builder::is_mainnet(network) {
        return Err(
            "dev-deployer keys are testnet-only and are never available on mainnet; \
             sign with a real wallet extension"
                .to_string(),
        );
    }
    let var = match (wallet, network) {
        (1, "testnet-10") => "COVEX_DEV_WALLET_1_KEY_TN10",
        (2, "testnet-10") => "COVEX_DEV_WALLET_2_KEY_TN10",
        (1, _) => "COVEX_DEV_WALLET_1_KEY_TN12",
        (2, _) => "COVEX_DEV_WALLET_2_KEY_TN12",
        _ => {
            return Err(format!(
                "unknown dev wallet index {wallet} (expected 1 or 2)"
            ))
        }
    };
    match std::env::var(var) {
        Ok(v) if !v.trim().is_empty() => Ok(v.trim().trim_start_matches("0x").to_string()),
        _ => Err(format!(
            "dev wallet key env var {var} is not set; dev-mode testnet signing is disabled. \
             Set it in the covex-backend service environment (see the systemd drop-ins). \
             These keys are never stored in source."
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The case that pinned `treasury_address_for_network` went with the function on 2026-09-07.
    // What it really asserted - that this service names exactly ONE treasury, the mainnet one -
    // is still asserted below against the embedded constant itself, which is what every caller
    // now reads, and by scripts/check-treasury-address-agreement.sh across the whole tree.

    /// The embedded file must hold exactly ONE mainnet address and nothing else. The constant is
    /// `include_str!(...).trim_ascii()`, so a file that grew a comment line, a second address or a
    /// stray blank line would silently become part of the address the verifier monitors.
    #[test]
    fn embedded_treasury_file_holds_exactly_one_mainnet_address() {
        let raw = include_str!("mainnet_treasury.address");
        assert_eq!(
            raw.lines().filter(|l| !l.trim().is_empty()).count(),
            1,
            "backend/src/mainnet_treasury.address must hold exactly one non-empty line; it is \
             embedded verbatim as the treasury the payment verifier monitors"
        );
        assert!(
            TREASURY_ADDRESS_MAINNET.starts_with("kaspa:q"),
            "the embedded mainnet treasury must be a mainnet kaspa: address, read: {TREASURY_ADDRESS_MAINNET}"
        );
        assert!(
            TREASURY_ADDRESS_MAINNET.len() >= 58,
            "the embedded mainnet treasury is too short to be a real address, read: {TREASURY_ADDRESS_MAINNET}"
        );
        assert_eq!(
            TREASURY_ADDRESS_MAINNET.trim(),
            TREASURY_ADDRESS_MAINNET,
            "the embedded address must carry no surrounding whitespace after trim_ascii"
        );
    }

    /// SECOND RED LIGHT for the exact bug this guard exists for. The shell gate
    /// (scripts/check-treasury-address-agreement.sh) compares the two committed address files in
    /// CI; this asserts the same thing from inside `cargo test --release`, so the backend test
    /// suite alone catches a storefront/verifier disagreement even if the gate were unwired.
    ///
    /// Reading the frontend file is deliberate: the address the customer is SHOWN is the fact the
    /// backend has to agree with. A missing file fails the test ("cannot verify") rather than
    /// passing quietly, because a check that cannot find its subject has proven nothing.
    #[test]
    fn backend_treasury_equals_the_address_the_storefront_displays() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../frontend/src/config/mainnet-treasury.address"
        );
        let displayed = std::fs::read_to_string(path).unwrap_or_else(|e| {
            panic!(
                "CANNOT VERIFY: could not read the address the storefront displays at {path}: {e}. \
                 This test compares what customers are shown against what the payment verifier \
                 monitors; without that file it proves nothing, so it fails rather than passes."
            )
        });
        let displayed = displayed.trim();
        assert_eq!(
            TREASURY_ADDRESS_MAINNET, displayed,
            "TREASURY ADDRESS DISAGREEMENT: the site displays {displayed} but this backend embeds \
             {TREASURY_ADDRESS_MAINNET}. Customers would pay an address nobody is watching. \
             Deciding which one is authoritative is an owner decision about funds, not a code \
             edit: see deploy/TREASURY-ADDRESS-MISMATCH.md."
        );
    }
}
