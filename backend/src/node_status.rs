//! Live per-network node sync registry. Each network's crawler reports the
//! result of its periodic get_block_dag_info call here; the /status endpoint
//! reads a snapshot. This replaces a previously hardcoded `node_connected:true`
//! with a real signal: whether each Kaspa node is serving wRPC, its tip DAA,
//! and how far the indexer has scanned. A node mid-sync (IBD) does not serve
//! dag_info, so it shows connected=false with the last error until it catches
//! up, at which point the crawler resumes and tip_daa starts advancing.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Default)]
pub struct NetStat {
    pub connected: bool,
    advancing: bool,
    pub tip_daa: u64,
    pub scanned_daa: u64,
    pub last_ok: i64,
    pub last_error: String,
    pub updated: i64,
    /// Watchdog (GATE 1): the last time tip_daa / scanned_daa actually CHANGED, so a
    /// node that answers dag_info but has a frozen tip, or an indexer stuck while the
    /// chain advances, is detected instead of reading "healthy while frozen".
    pub tip_changed_at: i64,
    pub scanned_changed_at: i64,
}

// A healthy Kaspa node advances its tip ~10x/second, so a tip unchanged this long while
// the node still answers means the node is frozen (the deterministic TN10/TN12 failure).
const NODE_STALL_SECS: i64 = 600;
// The crawler advances scanned_daa every cycle; if the tip keeps moving but scanned is
// stuck this long with a real gap, the INDEXER is frozen (not the node).
const INDEXER_STALL_SECS: i64 = 300;
const INDEXER_STALL_BEHIND: u64 = 2_000;

static REG: OnceLock<Mutex<HashMap<String, NetStat>>> = OnceLock::new();

fn reg() -> &'static Mutex<HashMap<String, NetStat>> {
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// The last-known virtual DAA tip for a network, if the crawler has reported one.
/// Used to compute live confirmation depth / finality for indexed covenants without
/// storing a stale per-row value. Returns None when no node has reported yet (so
/// callers can honestly say "unknown" rather than fabricate a confirmation count).
pub fn tip_daa(network: &str) -> Option<u64> {
    let m = reg().lock().unwrap();
    m.get(network).map(|s| s.tip_daa).filter(|&d| d > 0)
}

const FRESH_SECS: i64 = 180;
const MAX_WRITE_LAG_DAA: u64 = 20_000;

/// Connected only describes the transport. A restart, rollback or connection
/// loss also needs a second successful sample with an advancing tip.
impl NetStat {
    fn connected_at(&self, at: i64) -> bool {
        self.connected && self.last_ok > 0 && (0..FRESH_SECS).contains(&(at - self.last_ok))
    }

    fn stall_reason(&self, at: i64) -> &'static str {
        if !self.connected_at(at) {
            "disconnected"
        } else if self.tip_daa == 0
            || self.tip_changed_at <= 0
            || !(0..=NODE_STALL_SECS).contains(&(at - self.tip_changed_at))
        {
            "node_tip_frozen"
        } else if self.tip_daa.saturating_sub(self.scanned_daa) > INDEXER_STALL_BEHIND
            && (self.scanned_changed_at <= 0
                || !(0..=INDEXER_STALL_SECS).contains(&(at - self.scanned_changed_at)))
        {
            "indexer_frozen"
        } else {
            ""
        }
    }

    fn ready_at(&self, at: i64) -> bool {
        self.advancing
            && self.stall_reason(at).is_empty()
            && self.scanned_daa > 0
            && self.scanned_daa <= self.tip_daa
            && self.tip_daa - self.scanned_daa <= MAX_WRITE_LAG_DAA
    }

    fn can_submit(&self, network: &str, paired: bool, at: i64) -> bool {
        network == "mainnet" && paired && self.ready_at(at)
    }

    fn observe(&mut self, tip_daa: u64, scanned_daa: u64, t: i64) {
        let previous = self.connected_at(t) && self.tip_daa > 0;
        self.advancing =
            previous && (tip_daa > self.tip_daa || (tip_daa == self.tip_daa && self.advancing));
        self.connected = true;
        if tip_daa != self.tip_daa || self.tip_changed_at == 0 {
            self.tip_changed_at = t;
        }
        if scanned_daa != self.scanned_daa || self.scanned_changed_at == 0 {
            self.scanned_changed_at = t;
        }
        self.tip_daa = tip_daa;
        self.scanned_daa = scanned_daa;
        self.last_ok = t;
        self.updated = t;
        self.last_error.clear();
    }
}

pub(crate) fn submission_ready() -> bool {
    let network = crate::covenant_builder::default_network();
    let paired = crate::runtime_pair::ready();
    reg().lock().ok().is_some_and(|m| {
        m.get(&network)
            .is_some_and(|s| s.can_submit(&network, paired, now()))
    })
}

/// Keep this narrow refusal in sync with all three strict reply parsers.
/// It is valid only BEFORE dispatch. Timeouts still have an unknown outcome.
pub(crate) const FRESHNESS_REFUSAL: &str =
    "Chain freshness could not be verified. No transaction submitted. Refresh chain status before another attempt.";

pub(crate) fn freshness_refusal() -> serde_json::Value {
    serde_json::json!({
        "error": FRESHNESS_REFUSAL, "submitted": false, "accepted": false, "success": false
    })
}

/// A successful dag_info: the node is serving and we know the tip + scan point.
pub fn report_ok(network: &str, tip_daa: u64, scanned_daa: u64) {
    let mut m = reg().lock().unwrap();
    m.entry(network.to_string())
        .or_default()
        .observe(tip_daa, scanned_daa, now());
}

/// The node is not serving wRPC yet (syncing / down / timed out).
pub fn report_err(network: &str, err: &str) {
    let mut m = reg().lock().unwrap();
    let e = m.entry(network.to_string()).or_default();
    e.connected = false;
    e.advancing = false;
    // Never copy an RPC error, URL, account or credential into public status.
    e.last_error = match err {
        "node wRPC not connected (syncing or down)" => "node not connected",
        "dag_info timeout (node likely mid-sync)" => "node read timed out",
        _ => "node read failed",
    }
    .to_owned();
    e.updated = now();
}

/// JSON snapshot of every network that has reported, for /status.
pub fn snapshot() -> serde_json::Value {
    let m = reg().lock().unwrap();
    let now_ts = now();
    let paired = crate::runtime_pair::ready();
    let mut out = serde_json::Map::new();
    for (net, s) in m.iter() {
        let connected = s.connected_at(now_ts);
        let behind = s.tip_daa.saturating_sub(s.scanned_daa);
        let tip_age = if s.tip_changed_at > 0 {
            now_ts - s.tip_changed_at
        } else {
            -1
        };
        let scanned_age = if s.scanned_changed_at > 0 {
            now_ts - s.scanned_changed_at
        } else {
            -1
        };
        let stall_reason = s.stall_reason(now_ts);
        out.insert(
            net.clone(),
            serde_json::json!({
                "connected": connected,
                "tip_daa": s.tip_daa,
                "scanned_daa": s.scanned_daa,
                "behind_daa": behind,
                "last_ok_age_secs": if s.last_ok > 0 { now_ts - s.last_ok } else { -1 },
                "tip_unchanged_secs": tip_age,
                "scanned_unchanged_secs": scanned_age,
                "stalled": !stall_reason.is_empty(),
                "chain_ready": s.ready_at(now_ts),
                "submit_ready": s.can_submit(net, paired, now_ts),
                "submit_policy": "covex.chain-observation.v1",
                "stall_reason": stall_reason,
                "last_error": s.last_error,
            }),
        );
    }
    serde_json::Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b1_unreviewed_pair_keeps_read_access_but_denies_submission() {
        let key = "test-runtime-unconfigured";
        report_ok(key, 5_000, 4_999);
        report_ok(key, 5_001, 5_000);
        let sample = snapshot();
        assert_eq!(sample[key]["connected"], true);
        assert_eq!(tip_daa(key), Some(5_001));
        assert_eq!(sample[key]["chain_ready"], true);
        assert_eq!(sample[key]["submit_ready"], false);
        reg().lock().unwrap().remove(key);
    }

    #[test]
    fn b1_mainnet_needs_both_chain_progress_and_reviewed_pair() {
        let mut state = NetStat::default();
        state.observe(5_000, 4_999, 100);
        assert!(!state.can_submit("mainnet", true, 100));
        state.observe(5_001, 5_000, 101);
        assert!(!state.can_submit("mainnet", false, 101));
        assert!(!state.can_submit("mainnet-other", true, 101));
        assert!(state.can_submit("mainnet", true, 101));
        assert!(!state.can_submit("mainnet", true, 281));
    }

    #[test]
    fn b4_excess_lag_stops_submission_even_with_progress() {
        let mut s = NetStat::default();
        s.observe(30_000, 10_000, 5_000);
        s.observe(30_001, 10_001, 5_001);
        assert!(s.ready_at(5_001));
        s.observe(30_003, 10_002, 5_002);
        assert!(!s.ready_at(5_002));
        s.observe(30_004, 30_003, 5_003);
        assert!(s.ready_at(5_003));
    }

    #[test]
    fn o3_freshness_requires_advancing_samples_and_coherent_clock() {
        let mut s = NetStat::default();
        assert!(!s.ready_at(1_000));
        s.observe(3_000, 2_999, 1_000);
        s.observe(3_000, 2_999, 1_000);
        assert!(!s.ready_at(1_000));
        s.observe(3_001, 3_000, 1_060);
        assert!(s.ready_at(1_239));
        assert!(!s.ready_at(1_059));
        assert!(!s.ready_at(1_240));
        s.observe(3_002, 3_000, 1_240);
        assert!(!s.ready_at(1_240));
        s.observe(3_003, 3_000, 1_241);
        for at in (1_341..=1_841).step_by(100) {
            s.observe(3_003, 3_000, at);
        }
        assert!(s.ready_at(1_841));
        assert_eq!(s.stall_reason(1_842), "node_tip_frozen");
        assert!(!s.ready_at(1_842));
        s.observe(5_001, 3_000, 1_843);
        assert_eq!(s.stall_reason(1_843), "indexer_frozen");
        assert!(!s.ready_at(1_843));
        s.observe(5_002, 5_001, 1_844);
        assert!(s.ready_at(1_844));
    }

    #[test]
    fn o3_status_restoration_requires_tip_progress_after_an_outage() {
        let key = "test-o3";
        report_ok(key, 5_000, 4_999);
        report_err(key, "fixture://private-url?key=redaction-marker");
        let s = snapshot();
        assert_eq!(s[key]["connected"], false);
        assert!(!s.to_string().contains("redaction-marker"));
        report_ok(key, 5_000, 4_999);
        let s = snapshot();
        assert_eq!(s[key]["connected"], true);
        assert_eq!(s[key]["submit_ready"], false);
        report_ok(key, 5_001, 5_000);
        assert_eq!(snapshot()[key]["chain_ready"], true);
        assert_eq!(snapshot()[key]["submit_ready"], false);
        report_ok(key, 4_000, 4_000);
        assert_eq!(snapshot()[key]["submit_ready"], false);
        reg().lock().unwrap().remove(key);
    }
}
