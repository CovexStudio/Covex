use crate::covenant_types::UiGenerationConfig;

/// Minimal HTML/attribute escaping for every config-derived value interpolated into a
/// generated UI document (same five replacements as the OG escaper in main.rs, plus
/// newline collapse). Generated pages are served as HTML, so an unescaped covenant
/// name, category, id or creator address is a stored-XSS vector.
fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
        .replace(['\n', '\r'], " ")
}

/// Basic UI for FREE/EXPLORER tier covenants: a read-only fact sheet rendered from the
/// indexed covenant record, plus a link to the canonical covenant page.
///
/// Two deliberate absences, both honesty constraints:
/// - No input form. At generation time this page has only the indexed record (a wrapper
///   commitment), and a wrapper proves nothing about redeem logic until spend - so no
///   fields are invented HERE. The honest derivation now exists elsewhere: when a redeem
///   script is in hand and the decompiler returns a matched, re-emit-verified decode of a
///   registered kind, frontend/src/components/CovenantActionPanel.jsx renders real typed
///   actions from the curated descriptor registry (shared/covenant-actions/). A
///   wrapper-only record never decodes, so this fact sheet remains its whole story.
/// - No payment control and no destination address. A generated page must never embed
///   a send-to address that is not derived from THIS covenant's own indexed record,
///   and no such derivation exists at generation time. Interaction happens on the
///   canonical covenant page, where the live record is in front of the user.
///
/// Trust banner is ENFORCEMENT-AWARE (mirrors the left-panel banner in
/// CovenantInteractive.jsx, commit 13258e2): a consensus-enforced ("on-chain")
/// covenant is the STRONGEST guarantee Kaspa offers, so it gets the positive banner
/// even on the free tier - the unpaid "verified tier" only adds extra creator
/// disclosure, it is NOT what backs the funds. Only a covenant the chain does not
/// enforce gets the caution banner.
pub fn generate_basic_ui(config: &UiGenerationConfig) -> String {
    let on_chain = config.enforcement_reality == "on-chain";

    let (title_suffix, badge_class, badge_label) = if on_chain {
        ("On-Chain Enforced", "badge-onchain", "On-chain")
    } else {
        ("Unverified", "badge-danger", "Unverified")
    };

    let trust_banner = if on_chain {
        r#"<div class="banner banner-ok">
  <strong>On-chain enforced</strong>
  <p>Kaspa consensus enforces this covenant - the strongest guarantee. Funds lock to a script hash and move only by satisfying it, with no oracle and no trust in Covex. The paid "verified tier" only adds extra creator-published disclosure; it is separate from enforcement.</p>
</div>"#
    } else {
        r#"<div class="banner banner-warn">
  <strong>Metadata only - not consensus-enforced</strong>
  <p>The chain records this covenant but does NOT enforce its stated logic, and disclosure is limited. Review the on-chain facts and the creator before sending funds.</p>
</div>"#
    };

    let disclosure_heading = if on_chain {
        "On-chain facts (consensus-enforced)"
    } else {
        "Limited disclosure (free tier)"
    };

    let disclosure_note = if on_chain {
        r#"<div class="note">
      <p>This covenant is already script-locked on Kaspa - that enforcement is maximal and free. The optional paid tier only unlocks additional creator-published disclosure (logic summary, branding); it does NOT change how the funds are secured.</p>
    </div>"#
    } else {
        r#"<div class="note">
      <p>Full parameter breakdown, receiving addresses, and logic summary are only available for verified (paid) covenants.</p>
      <p>The covenant creator can verify by sending the tier payment from this creator address to the Covex treasury.</p>
    </div>"#
    };

    format!(
        r#"<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>{name} | Covex ({title_suffix})</title>
<style>{css}</style></head><body>
  <main class="panel">
    <div class="header"><h1>{name}</h1>
      <div class="badge-row"><span class="badge">{category}</span><span class="badge {badge_class}">{badge_label}</span></div>
      <div class="script-hash">Script: {shorthash}</div>
    </div>
    {trust_banner}
    <div class="facts">
      <h2>{disclosure_heading}</h2>
      <div class="field-row"><span>TX ID</span><span class="mono">{covenant_id}</span></div>
      <div class="field-row"><span>Category</span><span>{category}</span></div>
      <div class="field-row"><span>Script Hash</span><span class="mono">{script_hash}</span></div>
    </div>
    {disclosure_note}
    <a class="record-link" href="/covenant/{covenant_id}">View the full covenant record</a>
  </main>
  <div class="footer"><p>Generated by Covex from the indexed on-chain record.</p><p>All covenants are immutable on-chain. Covex only indexes them and renders this page.</p><p>This page is read-only: it embeds no payment destination and never requests a transaction.</p></div>
</body></html>"#,
        name = html_escape(&config.covenant_name),
        title_suffix = title_suffix,
        category = html_escape(&config.category),
        badge_class = badge_class,
        badge_label = badge_label,
        shorthash = html_escape(&config.script_hash[..16.min(config.script_hash.len())]),
        trust_banner = trust_banner,
        disclosure_heading = disclosure_heading,
        disclosure_note = disclosure_note,
        covenant_id = html_escape(&config.covenant_id),
        script_hash = html_escape(&config.script_hash),
        css = UI_CSS,
    )
}

/// Enhanced UI for BUILDER/PRO/MAX tier covenants: the same read-only fact sheet as
/// the basic page (same two deliberate absences: no invented form, no embedded payment
/// destination) with the fuller disclosure rows the paid tiers unlock (creator
/// address, oracle attestation note, logic summary) and a tier-colored border.
pub fn generate_enhanced_ui(config: &UiGenerationConfig, verified_tier: &str) -> String {
    let verified_banner = format!(
        r#"<div class="banner banner-ok"><strong>Verified covenant ({tier} tier)</strong><p>Full transparency: creator, logic, and parameters disclosed on the covenant record.</p></div>"#,
        tier = html_escape(verified_tier)
    );
    let tier_color = match verified_tier {
        "MAX" => "#A855F7",
        "PRO" => "#E8AF34",
        _ => "#3B82F6",
    };

    format!(
        r#"<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>{name} | Covex (Verified {tier})</title>
<style>{css}</style></head><body>
  <main class="panel" style="border-color:{tier_color};">
    <div class="header"><h1>{name}</h1>
      <div class="badge-row"><span class="badge">{category}</span><span class="badge badge-verified">{tier}</span></div>
      <div class="script-hash">Script: {shorthash}</div>
    </div>
    {verified_banner}
    <div class="facts">
      <h2>Full disclosure ({tier} tier)</h2>
      <div class="field-row"><span>TX ID</span><span class="mono">{covenant_id}</span></div>
      <div class="field-row"><span>Category</span><span>{category}</span></div>
      <div class="field-row"><span>Script Hash</span><span class="mono">{script_hash}</span></div>
      <div class="field-row"><span>Creator</span><span class="mono">{creator}</span></div>
      <div class="field-row"><span>Oracle Proof / Sig</span><span>If the outcome is oracle-attested, the disclosed resolver co-signs off-chain and that signature is checked on-chain at unlock (not trustless); on-chain covenants need no oracle. See the covenant record for sig + message.</span></div>
      <div class="field-row"><span>Logic Summary</span><span>Verified {tier} covenant. All parameters, payments, and the script itself are public on-chain.</span></div>
      <div class="field-row"><span>Transparency Note</span><span>All on-chain data (script, params, treasury payment, oracle attestation) is disclosed. No hidden settings for regular users.</span></div>
    </div>
    <a class="record-link" href="/covenant/{covenant_id}">View the full covenant record</a>
  </main>
  <div class="footer"><p>Generated by Covex from the indexed on-chain record.</p><p>All covenants are immutable on-chain. Covex only indexes them and renders this page.</p><p>This page is read-only: it embeds no payment destination and never requests a transaction.</p></div>
</body></html>"#,
        name = html_escape(&config.covenant_name),
        tier = html_escape(verified_tier),
        category = html_escape(&config.category),
        shorthash = html_escape(&config.script_hash[..16.min(config.script_hash.len())]),
        verified_banner = verified_banner,
        covenant_id = html_escape(&config.covenant_id),
        script_hash = html_escape(&config.script_hash),
        creator = if config.creator_addr.is_empty() {
            "N/A".to_string()
        } else {
            html_escape(&config.creator_addr)
        },
        tier_color = tier_color,
        css = UI_CSS,
    )
}

/// Flat, restrained styling that mirrors the committed frontend tokens
/// (frontend/src/index.css): surface-base #05050A, text #F3F4F6, brand #49EACB kept
/// to the record link, mono stack with tabular numerals for ids and hashes. No
/// gradients, no translucency, no glow, no animation.
const UI_CSS: &str = r#"*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
body{background:#05050A;color:#F3F4F6;font-family:Inter,system-ui,-apple-system,sans-serif;min-height:100vh;-webkit-font-smoothing:antialiased;display:flex;flex-direction:column;align-items:center;padding:40px 20px}
.panel{background:#0A0C12;border:1px solid #1C202B;border-radius:10px;padding:32px;width:100%;max-width:700px}
.header{margin-bottom:20px}
.header h1{font-size:22px;font-weight:600;color:#F3F4F6}
.badge-row{display:flex;gap:8px;margin:10px 0}
.badge{font-size:12px;font-weight:500;padding:3px 10px;border-radius:6px;border:1px solid #2A2F3B;color:#9CA3AF}
.badge-onchain{border-color:#1E4D3F;color:#34D399}
.badge-danger{border-color:#5B2A2A;color:#F87171}
.badge-verified{border-color:#1E4D3F;color:#34D399}
.script-hash{font-size:12px;font-family:'JetBrains Mono','Fira Code',ui-monospace,monospace;color:#9CA3AF}
.banner{border:1px solid #1C202B;border-radius:8px;padding:14px 16px;margin-bottom:24px}
.banner strong{display:block;font-size:13px;margin-bottom:4px}
.banner p{font-size:12px;line-height:1.55;color:#9CA3AF}
.banner-ok{border-color:#1E4D3F}.banner-ok strong{color:#34D399}
.banner-warn{border-color:#57431C}.banner-warn strong{color:#FBBF24}
.facts{margin-bottom:20px}
.facts h2{font-size:13px;font-weight:600;color:#9CA3AF;margin-bottom:8px}
.field-row{display:flex;justify-content:space-between;gap:16px;padding:8px 0;border-bottom:1px solid #14161E;font-size:13px}
.field-row span:first-child{color:#6B7280;flex-shrink:0}
.field-row span:last-child{color:#D1D5DB}
.mono{font-family:'JetBrains Mono','Fira Code',ui-monospace,monospace;font-variant-numeric:tabular-nums;font-size:12px;overflow-wrap:anywhere}
.note{margin-bottom:20px;padding:12px 14px;border-radius:8px;border:1px solid #1C202B;font-size:12px;line-height:1.55;color:#9CA3AF}
.note p+p{margin-top:6px}
.record-link{display:inline-block;font-size:13px;color:#49EACB;text-decoration:underline;text-underline-offset:3px}
.footer{margin-top:28px;text-align:center;font-size:12px;color:#6B7280;max-width:700px}
.footer p{margin-top:4px}"#;

#[cfg(test)]
mod escape_tests {
    use super::*;
    use crate::covenant_types::UiGenerationConfig;

    fn cfg_with_name(name: &str) -> UiGenerationConfig {
        UiGenerationConfig {
            covenant_id: "tx123".into(),
            covenant_name: name.into(),
            category: "General".into(),
            script_hash: "ab".repeat(32),
            parameters: Vec::new(),
            is_enhanced: false,
            disclosure_level: String::new(),
            creator_addr: String::new(),
            enforcement_reality: "on-chain".into(),
        }
    }

    /// The whole point of the escaper: a hostile label must come back inert.
    #[test]
    fn script_tag_in_name_is_escaped_in_both_generators() {
        let cfg = cfg_with_name("<script>alert(1)</script>");
        let basic = generate_basic_ui(&cfg);
        assert!(!basic.contains("<script>alert(1)</script>"));
        assert!(basic.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
        let enhanced = generate_enhanced_ui(&cfg, "MAX");
        assert!(!enhanced.contains("<script>alert(1)</script>"));
        assert!(enhanced.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
    }

    /// covenant_id lands inside the quoted href of the record link on both pages; an
    /// attribute breakout must come back inert.
    #[test]
    fn attribute_breakout_in_covenant_id_is_escaped() {
        let mut cfg = cfg_with_name("ok");
        cfg.covenant_id = r#""><script>x</script>"#.into();
        for html in [generate_basic_ui(&cfg), generate_enhanced_ui(&cfg, "PRO")] {
            assert!(!html.contains(r#""><script>x</script>"#));
            assert!(html.contains("&quot;&gt;&lt;script&gt;x&lt;/script&gt;"));
        }
    }

    /// creator_addr is only rendered on the enhanced page; it must be escaped too.
    #[test]
    fn creator_addr_is_escaped_on_enhanced_page() {
        let mut cfg = cfg_with_name("ok");
        cfg.creator_addr = "<img src=x onerror=alert(1)>".into();
        let html = generate_enhanced_ui(&cfg, "MAX");
        assert!(!html.contains("<img src=x"));
        assert!(html.contains("&lt;img src=x onerror=alert(1)&gt;"));
    }

    /// The old generator wired every page's send button to one hardcoded testnet
    /// treasury address. No generated page may embed any send-to address, wallet
    /// call, or form, on any tier or enforcement label.
    #[test]
    fn no_embedded_destination_or_wallet_call_in_any_output() {
        let mut cfg = cfg_with_name("plain");
        let mut pages = vec![generate_basic_ui(&cfg), generate_enhanced_ui(&cfg, "MAX")];
        cfg.enforcement_reality = "hybrid".into();
        pages.push(generate_basic_ui(&cfg));
        for html in pages {
            assert!(!html.contains("kaspatest"));
            assert!(!html.contains("kaspa_sendTransaction"));
            assert!(!html.contains("<form"));
        }
    }

    /// Design bar for generated pages: flat surfaces only.
    #[test]
    fn no_template_aesthetic_in_any_output() {
        let cfg = cfg_with_name("plain");
        for html in [generate_basic_ui(&cfg), generate_enhanced_ui(&cfg, "PRO")] {
            assert!(!html.contains("radial-gradient"));
            assert!(!html.contains("backdrop-filter"));
        }
    }
}
