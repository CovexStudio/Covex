//! wallet_storage.rs: per-wallet reusable storage quotas and exact-byte enforcement.
//!
//! Tier quotas (exact decimal bytes, 1 MB = 1,000,000 bytes; paid replaces Free 5 MB):
//!   Free (EXPLORER):   5,000,000 bytes (5 MB)
//!   Builder (BUILDER): 25,000,000 bytes (25 MB)
//!   PRO:               125,000,000 bytes (125 MB)
//!   MAX:               500,000,000 bytes (500 MB)
//!
//! Billable bytes per wallet:
//!   - Count each active (non-spent) event's current live site version + current cover + current
//!     custom card HTML.
//!   - Exclude old site versions, local drafts, and internal backups.
//!   - Deduplicate identical content hashes (sha256) once per wallet across all active events.
//!   - Automatic reusable storage return: an event's unique bytes return automatically ONLY when
//!     it is proven finished, holds 0 KAS with settlement confirmed, and is off Covex (in
//!     `spent_ids`). Merely unlisting/hiding or plan expiry never frees storage.
//!   - Over-quota behavior on expiry/downgrade: existing live events stay online; new publishes and
//!     growing uploads are rejected with exact byte counts; shrinking or storage-neutral edits on
//!     an existing event remain allowed.

use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

pub const STORAGE_BYTES_FREE: u64 = 5_000_000;
pub const STORAGE_BYTES_BUILDER: u64 = 25_000_000;
pub const STORAGE_BYTES_PRO: u64 = 125_000_000;
pub const STORAGE_BYTES_MAX: u64 = 500_000_000;

/// Canonical tier label for storage accounting.
pub fn canonical_tier_name(tier: Option<&str>) -> &'static str {
    match tier.map(|t| t.trim().to_ascii_uppercase()).as_deref() {
        Some("MAX") => "MAX",
        Some("PRO") => "PRO",
        Some("BUILDER") => "BUILDER",
        _ => "FREE",
    }
}

/// Exact decimal-byte quota for a wallet's effective tier. Paid tiers replace Free 5 MB.
pub fn quota_bytes_for_tier(tier: Option<&str>) -> u64 {
    match canonical_tier_name(tier) {
        "MAX" => STORAGE_BYTES_MAX,
        "PRO" => STORAGE_BYTES_PRO,
        "BUILDER" => STORAGE_BYTES_BUILDER,
        _ => STORAGE_BYTES_FREE,
    }
}

/// Decimal units, preserving the last byte even at a plan boundary.
pub fn format_bytes_human(bytes: u64) -> String {
    let (unit, digits, label) = match bytes {
        1 => return "1 byte".into(),
        0..=999 => return format!("{bytes} bytes"),
        1_000..=999_999 => (1_000, 3, "KB"),
        _ => (1_000_000, 6, "MB"),
    };
    let whole = bytes / unit;
    let remainder = bytes % unit;
    if remainder == 0 {
        return format!("{whole} {label}");
    }
    let fraction = format!("{remainder:0digits$}");
    format!("{whole}.{} {label}", fraction.trim_end_matches('0'))
}

/// One billable asset reference: content-addressed key (sha256 or fallback key) and exact byte size.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AssetRef {
    pub key: String,
    pub size: u64,
}

/// Per-event breakdown returned by the wallet storage API.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EventStorageRow {
    pub project_id: String,
    pub name: String,
    pub site_bytes: u64,
    pub cover_bytes: u64,
    pub card_bytes: u64,
    pub total_bytes: u64,
    pub billable_bytes: u64,
    pub returned: bool,
}

/// Complete wallet storage snapshot.
#[derive(Clone, Debug)]
pub struct WalletStorageSummary {
    pub tier: &'static str,
    pub used_bytes: u64,
    pub quota_bytes: u64,
    pub available_bytes: u64,
    pub reserved_bytes: u64,
    pub over_quota: bool,
    pub bytes_over: u64,
    pub per_event_breakdown: Vec<EventStorageRow>,
}

/// Structured quota rejection payload returned on HTTP 413.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QuotaExceeded {
    pub tier: &'static str,
    pub used_bytes: u64,
    pub reserved_bytes: u64,
    pub projected_bytes: u64,
    pub quota_bytes: u64,
    pub available_bytes: u64,
    pub bytes_over: u64,
    pub bytes_to_free: u64,
    pub message: String,
}

impl QuotaExceeded {
    pub fn to_json(&self) -> Value {
        json!({
            "ok": false,
            "error": "quota_exceeded",
            "message": self.message,
            "tier": self.tier,
            "used_bytes": self.used_bytes,
            "reserved_bytes": self.reserved_bytes,
            "projected_bytes": self.projected_bytes,
            "quota_bytes": self.quota_bytes,
            "available_bytes": self.available_bytes,
            "bytes_over": self.bytes_over,
            "bytes_to_free": self.bytes_to_free,
        })
    }
}

/// Successful quota check result.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QuotaCheckOk {
    pub tier: &'static str,
    pub current_used_bytes: u64,
    pub projected_used_bytes: u64,
    pub quota_bytes: u64,
    pub shrinking_while_over_quota: bool,
}

fn project_matches_owner(p: &Value, owner_address: &str, owner_xonly: Option<&str>) -> bool {
    let addr_norm = owner_address.trim().to_ascii_lowercase();
    if !addr_norm.is_empty() {
        if let Some(a) = p["owner_address"].as_str() {
            if a.trim().to_ascii_lowercase() == addr_norm {
                return true;
            }
        }
    }
    if let Some(x) = owner_xonly.filter(|s| !s.is_empty()) {
        if let Some(px) = p["owner_xonly"].as_str() {
            if px.eq_ignore_ascii_case(x) {
                return true;
            }
        }
    }
    false
}

/// Read the current live site version's file references from `manifest.json` on disk,
/// falling back to the project's `site.versions` size metadata if the manifest file is absent.
pub fn live_site_assets(p: &Value, project_id: &str, platform_dir: &str) -> (Vec<AssetRef>, u64) {
    let Some(live_ver) = p["site"]["live"].as_u64() else {
        return (Vec::new(), 0);
    };
    let manifest_path = format!("{platform_dir}/sites/{project_id}/{live_ver}/manifest.json");
    if let Ok(raw) = std::fs::read(&manifest_path) {
        if let Ok(manifest) = serde_json::from_slice::<Value>(&raw) {
            if let Some(files) = manifest["files"].as_array() {
                let mut refs = Vec::with_capacity(files.len());
                let mut sum = 0u64;
                for f in files {
                    let size = f["size"].as_u64().unwrap_or(0);
                    let sha = f["sha256"]
                        .as_str()
                        .unwrap_or("")
                        .trim()
                        .to_ascii_lowercase();
                    let key = if sha.len() == 64 {
                        sha
                    } else {
                        let path = f["path"].as_str().unwrap_or("");
                        format!("site:{project_id}:{live_ver}:{path}")
                    };
                    if size > 0 {
                        sum = sum.saturating_add(size);
                        refs.push(AssetRef { key, size });
                    }
                }
                return (refs, sum);
            }
        }
    }
    // Fallback to stored version entry in projects.json (e.g., in unit tests without manifest files).
    if let Some(versions) = p["site"]["versions"].as_array() {
        if let Some(v) = versions
            .iter()
            .find(|v| v["version"].as_u64() == Some(live_ver))
        {
            let size = v["size"].as_u64().unwrap_or(0);
            if size > 0 {
                let digest = v["digest"]
                    .as_str()
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                let key = if digest.len() == 64 {
                    format!("site-digest:{digest}")
                } else {
                    format!("site:{project_id}:{live_ver}")
                };
                return (vec![AssetRef { key, size }], size);
            }
        }
    }
    (Vec::new(), 0)
}

/// Current cover asset reference (if passed review and non-zero size).
pub fn live_cover_asset(p: &Value, project_id: &str) -> (Option<AssetRef>, u64) {
    let review = p["cover"]["review"].as_str().unwrap_or("");
    if review == "rejected" || review == "none" {
        return (None, 0);
    }
    let size = p["cover"]["size"].as_u64().unwrap_or(0);
    if size == 0 {
        return (None, 0);
    }
    let sha = p["cover"]["sha256"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let key = if sha.len() == 64 {
        sha
    } else {
        format!("cover:{project_id}")
    };
    (Some(AssetRef { key, size }), size)
}

/// Current custom card HTML asset reference (if passed review and non-zero size).
pub fn live_card_asset(p: &Value, project_id: &str) -> (Option<AssetRef>, u64) {
    let review = p["card_code"]["review"].as_str().unwrap_or("");
    if review != "passed" {
        return (None, 0);
    }
    let size = p["card_code"]["size"].as_u64().unwrap_or(0);
    if size == 0 {
        return (None, 0);
    }
    let sha = p["card_code"]["sha256"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let key = if sha.len() == 64 {
        sha
    } else {
        format!("card:{project_id}")
    };
    (Some(AssetRef { key, size }), size)
}

/// All current live billable asset references for one project: live site + cover + card HTML.
pub fn project_billable_assets(
    p: &Value,
    project_id: &str,
    platform_dir: &str,
) -> (Vec<AssetRef>, u64, u64, u64) {
    let (mut refs, site_bytes) = live_site_assets(p, project_id, platform_dir);
    let (cov, cover_bytes) = live_cover_asset(p, project_id);
    if let Some(c) = cov {
        refs.push(c);
    }
    let (card, card_bytes) = live_card_asset(p, project_id);
    if let Some(c) = card {
        refs.push(c);
    }
    (refs, site_bytes, cover_bytes, card_bytes)
}

/// Compute distinct billable byte total for a set of assets (deduplicated once per wallet).
fn sum_distinct(assets: impl Iterator<Item = AssetRef>) -> u64 {
    let mut distinct: HashMap<String, u64> = HashMap::new();
    for a in assets {
        distinct
            .entry(a.key)
            .and_modify(|s| {
                if a.size > *s {
                    *s = a.size;
                }
            })
            .or_insert(a.size);
    }
    distinct.values().copied().fold(0u64, u64::saturating_add)
}

/// Compute the full storage summary for a wallet.
pub fn summarize_wallet(
    projects: &BTreeMap<String, Value>,
    platform_dir: &str,
    owner_address: &str,
    owner_xonly: Option<&str>,
    tier: Option<&str>,
    spent_ids: &HashSet<String>,
    reserved_bytes: u64,
) -> WalletStorageSummary {
    let canon_tier = canonical_tier_name(tier);
    let quota_bytes = quota_bytes_for_tier(Some(canon_tier));
    let mut all_active_refs: Vec<AssetRef> = Vec::new();
    let mut rows: Vec<EventStorageRow> = Vec::new();

    for (pid, p) in projects {
        if !project_matches_owner(p, owner_address, owner_xonly) {
            continue;
        }
        let name = p["record"]["name"]
            .as_str()
            .unwrap_or("Untitled event")
            .to_string();
        let (refs, site_bytes, cover_bytes, card_bytes) =
            project_billable_assets(p, pid, platform_dir);
        let total_bytes = site_bytes
            .saturating_add(cover_bytes)
            .saturating_add(card_bytes);
        let returned = spent_ids.contains(pid);
        let billable_bytes = if returned {
            0
        } else {
            let event_distinct = sum_distinct(refs.iter().cloned());
            all_active_refs.extend(refs);
            event_distinct
        };
        rows.push(EventStorageRow {
            project_id: pid.clone(),
            name,
            site_bytes,
            cover_bytes,
            card_bytes,
            total_bytes,
            billable_bytes,
            returned,
        });
    }

    // Sort live events largest-first, then returned events.
    rows.sort_by(|a, b| {
        a.returned
            .cmp(&b.returned)
            .then_with(|| b.billable_bytes.cmp(&a.billable_bytes))
            .then_with(|| a.project_id.cmp(&b.project_id))
    });

    let used_bytes = sum_distinct(all_active_refs.into_iter());
    let total_committed = used_bytes.saturating_add(reserved_bytes);
    let available_bytes = quota_bytes.saturating_sub(total_committed);
    let over_quota = used_bytes > quota_bytes;
    let bytes_over = used_bytes.saturating_sub(quota_bytes);

    WalletStorageSummary {
        tier: canon_tier,
        used_bytes,
        quota_bytes,
        available_bytes,
        reserved_bytes,
        over_quota,
        bytes_over,
        per_event_breakdown: rows,
    }
}

/// Exact-byte quota check for any upload, edit, or publish operation.
///
/// - `proposed_assets`: the complete billable asset list for `target_project_id` AFTER the
///   proposed operation commits.
/// - `other_reservations`: bytes reserved by OTHER in-flight uploads belonging to this wallet.
/// - If `projected_used_bytes <= quota_bytes`: allowed.
/// - If `projected_used_bytes > quota_bytes`:
///   - If `target_project_id` already exists AND `projected_used_bytes <= current_used_bytes`
///     (shrinking or storage-neutral edit while over quota): ALLOWED.
///   - Otherwise: REJECTED with exact byte counts.
#[allow(clippy::too_many_arguments)]
pub fn check_quota_for_update(
    projects: &BTreeMap<String, Value>,
    platform_dir: &str,
    owner_address: &str,
    owner_xonly: Option<&str>,
    tier: Option<&str>,
    spent_ids: &HashSet<String>,
    target_project_id: &str,
    proposed_assets: Vec<AssetRef>,
    other_reservations: u64,
) -> Result<QuotaCheckOk, QuotaExceeded> {
    let canon_tier = canonical_tier_name(tier);
    let quota_bytes = quota_bytes_for_tier(Some(canon_tier));
    let target_exists = projects.contains_key(target_project_id);

    let mut current_refs: Vec<AssetRef> = Vec::new();
    let mut other_refs: Vec<AssetRef> = Vec::new();

    for (pid, p) in projects {
        if !project_matches_owner(p, owner_address, owner_xonly) {
            continue;
        }
        if spent_ids.contains(pid) {
            continue;
        }
        let (refs, _, _, _) = project_billable_assets(p, pid, platform_dir);
        current_refs.extend(refs.iter().cloned());
        if pid != target_project_id {
            other_refs.extend(refs);
        }
    }

    let current_used_bytes = sum_distinct(current_refs.into_iter());
    let mut projected_refs = other_refs;
    projected_refs.extend(proposed_assets);
    let projected_used_bytes =
        sum_distinct(projected_refs.into_iter()).saturating_add(other_reservations);

    if projected_used_bytes <= quota_bytes {
        return Ok(QuotaCheckOk {
            tier: canon_tier,
            current_used_bytes,
            projected_used_bytes,
            quota_bytes,
            shrinking_while_over_quota: false,
        });
    }

    // Over quota: allow shrinking or storage-neutral edits on an existing event.
    if target_exists && projected_used_bytes <= current_used_bytes {
        return Ok(QuotaCheckOk {
            tier: canon_tier,
            current_used_bytes,
            projected_used_bytes,
            quota_bytes,
            shrinking_while_over_quota: true,
        });
    }

    let bytes_over = projected_used_bytes.saturating_sub(quota_bytes);
    let available_bytes =
        quota_bytes.saturating_sub(current_used_bytes.saturating_add(other_reservations));
    let tier_label = match canon_tier {
        "FREE" => "Free",
        "BUILDER" => "Builder",
        "PRO" => "PRO",
        "MAX" => "MAX",
        _ => "Free",
    };
    let action = if other_reservations > 0 {
        "Other uploads have reserved space. Wait for them to finish or reduce the update."
    } else if canon_tier == "MAX" {
        "Reduce the update or free space before trying again."
    } else {
        "Reduce the update, free space or upgrade your plan."
    };
    let message = format!(
        "This update exceeds your {tier_label} storage limit ({}) by {}. {action} Your draft is preserved.",
        format_bytes_human(quota_bytes),
        format_bytes_human(bytes_over),
    );

    Err(QuotaExceeded {
        tier: canon_tier,
        used_bytes: current_used_bytes,
        reserved_bytes: other_reservations,
        projected_bytes: projected_used_bytes,
        quota_bytes,
        available_bytes,
        bytes_over,
        bytes_to_free: bytes_over,
        message,
    })
}

/// Build JSON payload for `GET /api/platform/storage`.
pub fn summary_to_json(
    address: &str,
    network: &str,
    paid_status: &str,
    expires_at: Option<i64>,
    s: &WalletStorageSummary,
) -> Value {
    json!({
        "ok": true,
        "address": address,
        "network": network,
        "tier": s.tier,
        "paid_status": paid_status,
        "expires_at": expires_at,
        "used_bytes": s.used_bytes,
        "quota_bytes": s.quota_bytes,
        "available_bytes": s.available_bytes,
        "reserved_bytes": s.reserved_bytes,
        "over_quota": s.over_quota,
        "bytes_over": s.bytes_over,
        "per_event_breakdown": s.per_event_breakdown.iter().map(|r| json!({
            "project_id": r.project_id,
            "name": r.name,
            "site_bytes": r.site_bytes,
            "cover_bytes": r.cover_bytes,
            "card_bytes": r.card_bytes,
            "total_bytes": r.total_bytes,
            "billable_bytes": r.billable_bytes,
            "returned": r.returned,
            "status": if r.returned { "returned" } else { "live" },
        })).collect::<Vec<_>>(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_project(
        id: &str,
        owner: &str,
        name: &str,
        site_ver: Option<(u64, u64, &str)>,
        old_versions: &[(u64, u64)],
        cover: Option<(u64, &str)>,
        card: Option<(u64, &str)>,
        hidden: bool,
    ) -> Value {
        let mut versions: Vec<Value> = old_versions
            .iter()
            .map(|(v, sz)| json!({ "version": v, "size": sz, "digest": format!("{:064x}", v) }))
            .collect();
        let live = if let Some((v, sz, digest)) = site_ver {
            versions.push(json!({ "version": v, "size": sz, "digest": digest }));
            json!(v)
        } else {
            Value::Null
        };
        let cov = match cover {
            Some((sz, sha)) => json!({ "review": "passed", "size": sz, "sha256": sha }),
            None => Value::Null,
        };
        let crd = match card {
            Some((sz, sha)) => json!({ "review": "passed", "size": sz, "sha256": sha }),
            None => Value::Null,
        };
        json!({
            "id": id,
            "owner_address": owner,
            "owner_xonly": "aa".repeat(32),
            "record": { "name": name },
            "site": { "live": live, "versions": versions },
            "cover": cov,
            "card_code": crd,
            "hidden": hidden,
            "unlisted": if hidden { json!({"at": 1}) } else { Value::Null },
        })
    }

    #[test]
    fn exact_decimal_size_never_rounds_a_constrained_upload() {
        for (size, label) in [
            (0, "0 bytes"),
            (1, "1 byte"),
            (999, "999 bytes"),
            (1_000, "1 KB"),
            (1_001, "1.001 KB"),
            (999_999, "999.999 KB"),
            (1_000_000, "1 MB"),
            (5_000_001, "5.000001 MB"),
            (124_999_999, "124.999999 MB"),
            (u64::MAX, "18446744073709.551615 MB"),
        ] {
            assert_eq!(format_bytes_human(size), label);
        }
    }

    #[test]
    fn quota_rejection_reports_remaining_room_after_other_uploads() {
        let projects = BTreeMap::new();
        let spent = HashSet::new();
        let check = |tier, reserved, size| {
            check_quota_for_update(
                &projects,
                "/nonexistent",
                "owner",
                None,
                Some(tier),
                &spent,
                "new",
                vec![AssetRef {
                    key: "ab".repeat(32),
                    size,
                }],
                reserved,
            )
        };
        assert!(check("FREE", 250_001, 4_749_999).is_ok());
        let err = check("FREE", 250_001, 4_750_000).unwrap_err();
        assert_eq!(err.available_bytes, 4_749_999);
        assert_eq!(err.to_json()["available_bytes"], 4_749_999);
        assert_eq!(err.to_json()["reserved_bytes"], 250_001);
        assert_eq!(err.bytes_to_free, 1);
        assert!(err.message.contains("by 1 byte."));
        assert!(!err.message.contains("1 bytes"));
        let max = check("MAX", 500_000_001, 5_000_000).unwrap_err();
        assert_eq!(max.available_bytes, 0);
        assert!(max.message.contains("5.000001 MB"));
        assert!(!max.message.contains("upgrade"));
    }

    #[test]
    fn tier_quotas_are_exact_decimal_bytes_and_paid_replaces_free() {
        assert_eq!(quota_bytes_for_tier(None), 5_000_000);
        assert_eq!(quota_bytes_for_tier(Some("FREE")), 5_000_000);
        assert_eq!(quota_bytes_for_tier(Some("EXPLORER")), 5_000_000);
        assert_eq!(quota_bytes_for_tier(Some("BUILDER")), 25_000_000);
        assert_eq!(quota_bytes_for_tier(Some("PRO")), 125_000_000);
        assert_eq!(quota_bytes_for_tier(Some("MAX")), 500_000_000);
    }

    #[test]
    fn exact_boundary_minus_one_exact_and_plus_one_byte() {
        let projects = BTreeMap::new();
        let spent = HashSet::new();
        let owner = "kaspa:qtestowner";

        for (tier, cap) in [
            (None, 5_000_000u64),
            (Some("BUILDER"), 25_000_000u64),
            (Some("PRO"), 125_000_000u64),
            (Some("MAX"), 500_000_000u64),
        ] {
            let under = vec![AssetRef {
                key: "a".repeat(64),
                size: cap - 1,
            }];
            assert!(check_quota_for_update(
                &projects,
                "/nonexistent",
                owner,
                None,
                tier,
                &spent,
                "p1",
                under,
                0
            )
            .is_ok());

            let exact = vec![AssetRef {
                key: "a".repeat(64),
                size: cap,
            }];
            let ok = check_quota_for_update(
                &projects,
                "/nonexistent",
                owner,
                None,
                tier,
                &spent,
                "p1",
                exact,
                0,
            )
            .unwrap();
            assert_eq!(ok.projected_used_bytes, cap);

            let over = vec![AssetRef {
                key: "a".repeat(64),
                size: cap + 1,
            }];
            let err = check_quota_for_update(
                &projects,
                "/nonexistent",
                owner,
                None,
                tier,
                &spent,
                "p1",
                over,
                0,
            )
            .unwrap_err();
            assert_eq!(err.bytes_over, 1);
            assert_eq!(err.bytes_to_free, 1);
            assert_eq!(err.quota_bytes, cap);
            assert!(err.message.contains("by 1 byte."));
            assert!(!err.message.contains("1 bytes"));
            assert!(err.message.contains("Your draft is preserved."));
        }
    }

    #[test]
    fn excludes_old_versions_and_deduplicates_shared_assets_once_per_wallet() {
        let owner = "kaspa:qowner1";
        let shared_cover = "11".repeat(32);
        let mut projects = BTreeMap::new();
        projects.insert(
            "p1".into(),
            mk_project(
                "p1",
                owner,
                "Event One",
                Some((3, 2_000_000, &"22".repeat(32))),
                &[(1, 4_000_000), (2, 3_000_000)], // old versions MUST NOT count
                Some((500_000, &shared_cover)),
                Some((100_000, &"33".repeat(32))),
                false,
            ),
        );
        projects.insert(
            "p2".into(),
            mk_project(
                "p2",
                owner,
                "Event Two",
                Some((1, 1_500_000, &"44".repeat(32))),
                &[],
                Some((500_000, &shared_cover)), // same cover sha256 -> counted once!
                None,
                false,
            ),
        );
        let summary = summarize_wallet(
            &projects,
            "/nonexistent",
            owner,
            None,
            Some("FREE"),
            &HashSet::new(),
            0,
        );
        // 2,000,000 + 500,000 + 100,000 + 1,500,000 = 4,100,000 (shared 500k counted once!)
        assert_eq!(summary.used_bytes, 4_100_000);
        assert_eq!(summary.available_bytes, 900_000);
        assert!(!summary.over_quota);
    }

    #[test]
    fn reusable_storage_returns_only_when_spent_and_off_covex_not_when_unlisted() {
        let owner = "kaspa:qowner2";
        let shared_cover = "aa".repeat(32);
        let mut projects = BTreeMap::new();
        projects.insert(
            "p_live".into(),
            mk_project(
                "p_live",
                owner,
                "Weekly Draw",
                Some((1, 1_000_000, &"bb".repeat(32))),
                &[],
                Some((200_000, &shared_cover)),
                None,
                false,
            ),
        );
        projects.insert(
            "p_hidden".into(),
            mk_project(
                "p_hidden",
                owner,
                "Unlisted Still Funded",
                Some((1, 2_000_000, &"cc".repeat(32))),
                &[],
                None,
                None,
                true,
            ),
        );
        projects.insert(
            "p_spent".into(),
            mk_project(
                "p_spent",
                owner,
                "Finished Game",
                Some((1, 3_000_000, &"dd".repeat(32))),
                &[],
                Some((200_000, &shared_cover)),
                None,
                false,
            ),
        );

        // Before p_spent finishes: all three count (6.2M > 5M Free)
        let before = summarize_wallet(
            &projects,
            "/nonexistent",
            owner,
            None,
            Some("FREE"),
            &HashSet::new(),
            0,
        );
        assert_eq!(before.used_bytes, 6_200_000);
        assert!(before.over_quota);

        // Once p_spent is proven spent (0 KAS + off Covex): its unique 3 MB returns; shared 200 KB stays counted once for p_live;
        // p_hidden is merely unlisted (NOT in spent_ids) so its 2 MB does NOT return!
        let spent: HashSet<String> = ["p_spent".to_string()].into_iter().collect();
        let after = summarize_wallet(
            &projects,
            "/nonexistent",
            owner,
            None,
            Some("FREE"),
            &spent,
            0,
        );
        assert_eq!(after.used_bytes, 3_200_000);
        assert_eq!(after.available_bytes, 1_800_000);
        assert!(!after.over_quota);
        let spent_row = after
            .per_event_breakdown
            .iter()
            .find(|r| r.project_id == "p_spent")
            .unwrap();
        assert!(spent_row.returned);
        assert_eq!(spent_row.billable_bytes, 0);
    }

    #[test]
    fn expired_plan_over_quota_blocks_growth_and_new_publishes_but_allows_shrinking_edits() {
        let owner = "kaspa:qexpired";
        let mut projects = BTreeMap::new();
        // Wallet used to be Builder (15 MB used), now expired to Free (5 MB limit)
        projects.insert(
            "p_big".into(),
            mk_project(
                "p_big",
                owner,
                "Big Event",
                Some((1, 15_000_000, &"ee".repeat(32))),
                &[],
                None,
                None,
                false,
            ),
        );
        let spent = HashSet::new();

        // Growing edit on existing event (15 MB -> 16 MB): BLOCKED
        let grow = vec![AssetRef {
            key: "ff".repeat(32),
            size: 16_000_000,
        }];
        let err = check_quota_for_update(
            &projects,
            "/nonexistent",
            owner,
            None,
            Some("FREE"),
            &spent,
            "p_big",
            grow,
            0,
        )
        .unwrap_err();
        assert_eq!(err.used_bytes, 15_000_000);
        assert_eq!(err.projected_bytes, 16_000_000);
        assert_eq!(err.bytes_to_free, 11_000_000);

        // New publish while over quota (even 100 KB): BLOCKED
        let new_pub = vec![AssetRef {
            key: "01".repeat(32),
            size: 100_000,
        }];
        let err2 = check_quota_for_update(
            &projects,
            "/nonexistent",
            owner,
            None,
            Some("FREE"),
            &spent,
            "p_new",
            new_pub,
            0,
        )
        .unwrap_err();
        assert_eq!(err2.projected_bytes, 15_100_000);
        assert_eq!(err2.bytes_to_free, 10_100_000);

        // Shrinking edit on existing event (15 MB -> 10 MB, still over 5 MB): ALLOWED!
        let shrink = vec![AssetRef {
            key: "02".repeat(32),
            size: 10_000_000,
        }];
        let ok = check_quota_for_update(
            &projects,
            "/nonexistent",
            owner,
            None,
            Some("FREE"),
            &spent,
            "p_big",
            shrink,
            0,
        )
        .unwrap();
        assert!(ok.shrinking_while_over_quota);
        assert_eq!(ok.projected_used_bytes, 10_000_000);
    }
}
