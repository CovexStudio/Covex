//! Direct-only Kaspa wRPC client construction. There is deliberately NO failover
//! here: each network's client is pinned to the one node it was configured with.
//! If that node dies, the crawler stalls, /status says stalled, and the alarms
//! fire. The previous resolver_failover module - which silently switched the
//! client to a public Kaspa node and back - was deleted by owner decision
//! (2026-08-10): it hid dead infrastructure behind borrowed data, and no surface
//! reported which node the numbers were coming from. Die fast, loudly, on OUR node.

use std::sync::Arc;

use kaspa_wrpc_client::prelude::{ConnectOptions, ConnectStrategy};
use kaspa_wrpc_client::{KaspaRpcClient, WrpcEncoding};
use tracing::{info, warn};

/// wRPC URL for `network`. Two owner directives from 2026-08-10 meet here:
///
/// MAINNET ONLY: this service holds a route to exactly one network, and any
/// non-mainnet label is REFUSED rather than routed. The refusal replaces a
/// fallthrough that once sent unknown labels (including plain typos) to a
/// TESTNET endpoint on the path that broadcasts signed transactions. Wrong
/// chain must never be the cheap answer.
///
/// NO DEFAULTS (die-fast): the URL comes from EXPLICIT environment only, with
/// mainnet precedence KASPA_WRPC_URL_MAINNET then the global KASPA_WRPC_URL the
/// box's unit configures. There is no port default at the end of the chain: the
/// old chain ended in "a sane local default", which is how the indexer once
/// spent hours pointed at a dead port while looking healthy. A missing variable
/// is an error that names exactly what to set.
pub fn url_for_network(network: &str) -> Result<String, String> {
    fn get(var: &str) -> Option<String> {
        std::env::var(var).ok().filter(|v| !v.trim().is_empty())
    }
    if !crate::covenant_builder::is_mainnet(network) {
        return Err(format!(
            "this service is mainnet-only; network '{network}' is not served"
        ));
    }
    get("KASPA_WRPC_URL_MAINNET")
        .or_else(|| get("KASPA_WRPC_URL"))
        .ok_or_else(|| {
            "neither KASPA_WRPC_URL_MAINNET nor KASPA_WRPC_URL is set (no default; refusing to \
             guess a node for mainnet)"
                .to_string()
        })
}

/// Build a wRPC client pinned to `direct_url`. No resolver is attached, so every
/// reconnect - including the client's own background Retry loop and the indexer's
/// `connect(None)` - can only ever target this URL.
pub fn direct_client(direct_url: &str) -> Result<Arc<KaspaRpcClient>, String> {
    KaspaRpcClient::new(WrpcEncoding::Borsh, Some(direct_url), None, None, None)
        .map(Arc::new)
        .map_err(|e| e.to_string())
}

/// Non-blocking initial connect to the pinned node. Returns immediately; the
/// client retries toward the same URL in the background, so a down node never
/// wedges startup - it just shows up as disconnected in /status until it returns.
pub async fn connect_direct(client: &KaspaRpcClient, network: &str, direct_url: &str) {
    let opts = ConnectOptions {
        block_async_connect: false,
        strategy: ConnectStrategy::Retry,
        url: Some(direct_url.to_string()),
        connect_timeout: None,
        retry_interval: None,
    };
    match client.connect(Some(opts)).await {
        Ok(_) => info!(
            "{} wRPC connect initiated (direct node {}, non-blocking)",
            network, direct_url
        ),
        Err(e) => warn!(
            "{} wRPC connect failed (will retry in background): {}",
            network, e
        ),
    }
}

fn mainnet_info_ready(network: &str, synced: bool, indexed: bool) -> bool {
    network == "mainnet" && synced && indexed
}

/// Sample the endpoint used by this connection. Indexing only requires the
/// first result. Each dispatch needs both, plus independent chain progress.
async fn probe_mainnet(client: &KaspaRpcClient) -> (bool, bool) {
    use kaspa_rpc_core::api::rpc::RpcApi;
    let Ok(Ok(info)) =
        tokio::time::timeout(std::time::Duration::from_secs(5), client.get_server_info()).await
    else {
        crate::runtime_pair::clear();
        return (false, false);
    };
    if !client.is_connected()
        || !mainnet_info_ready(
            &info.network_id.to_string(),
            info.is_synced,
            info.has_utxo_index,
        )
    {
        crate::runtime_pair::clear();
        return (false, false);
    }
    let paired = crate::runtime_pair::observe(
        info.server_version,
        info.rpc_api_version,
        info.rpc_api_revision,
    )
    .await;
    (client.is_connected(), paired)
}

pub(crate) async fn verified_mainnet(client: &KaspaRpcClient) -> bool {
    probe_mainnet(client).await.0
}

pub(crate) async fn paired_mainnet(client: &KaspaRpcClient) -> bool {
    client.is_connected()
        && crate::node_status::submission_ready()
        && probe_mainnet(client).await == (true, true)
        && crate::node_status::submission_ready()
}

#[test]
fn b4_require_synced_indexed_mainnet() {
    assert!(mainnet_info_ready("mainnet", true, true));
    assert!(!mainnet_info_ready("mainnet", false, true));
    assert!(!mainnet_info_ready("mainnet", true, false));
    assert!(!mainnet_info_ready("testnet-12", true, true));
    assert!(!mainnet_info_ready("mainnet-other", true, true));
}

#[cfg(test)]
mod tests {
    use super::url_for_network;

    // url_for_network reads process-global env vars, so these tests must not run
    // concurrently. Serialize under one mutex and snapshot/restore every var touched.
    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    struct EnvGuard {
        saved: Vec<(&'static str, Option<String>)>,
    }
    impl EnvGuard {
        fn capture(keys: &[&'static str]) -> Self {
            let saved = keys.iter().map(|k| (*k, std::env::var(k).ok())).collect();
            for k in keys {
                std::env::remove_var(k);
            }
            EnvGuard { saved }
        }
    }
    impl Drop for EnvGuard {
        fn drop(&mut self) {
            for (k, v) in &self.saved {
                match v {
                    Some(val) => std::env::set_var(k, val),
                    None => std::env::remove_var(k),
                }
            }
        }
    }

    const ALL_KEYS: &[&str] = &["KASPA_WRPC_URL_MAINNET", "KASPA_WRPC_URL"];

    /// The point of the mainnet-only selector: every non-mainnet label is REFUSED,
    /// never routed. The old fallthrough sent unknown labels (including plain typos)
    /// to a testnet endpoint on the path that broadcasts signed transactions.
    #[test]
    fn non_mainnet_networks_are_refused_not_routed() {
        let _lock = ENV_LOCK.lock().unwrap();
        let _g = EnvGuard::capture(ALL_KEYS);

        for net in ["testnet-10", "testnet-12", "anything-else", "miannet", ""] {
            let err = url_for_network(net)
                .expect_err(&format!("network '{net}' must be refused, not routed"));
            assert!(
                err.contains("mainnet-only"),
                "the refusal must say why: {err}"
            );
        }
    }

    /// The die-fast contract: with nothing configured, mainnet is an error that
    /// names the variables to set - never a guessed localhost port.
    #[test]
    fn mainnet_no_env_means_error_never_a_default() {
        let _lock = ENV_LOCK.lock().unwrap();
        let _g = EnvGuard::capture(ALL_KEYS);

        for net in ["mainnet", "mainnet-1"] {
            let e = url_for_network(net).expect_err("must not invent a URL");
            assert!(
                e.contains("KASPA_WRPC_URL"),
                "error must name the env var: {e}"
            );
            assert!(
                !e.contains("127.0.0.1"),
                "error must not smuggle a default: {e}"
            );
        }
    }

    /// Mainnet precedence: the per-net var wins, then the global KASPA_WRPC_URL the
    /// deployed unit actually sets. The chain ends in an error, never a port guess,
    /// so this test doubles as the pin on "no default" surviving refactors.
    #[test]
    fn mainnet_precedence_chain() {
        let _lock = ENV_LOCK.lock().unwrap();
        let _g = EnvGuard::capture(ALL_KEYS);

        // Only the global var: mainnet follows it.
        std::env::set_var("KASPA_WRPC_URL", "ws://global.example:9");
        assert_eq!(url_for_network("mainnet").unwrap(), "ws://global.example:9");

        // Per-net var wins over the global var when both are present.
        std::env::set_var("KASPA_WRPC_URL_MAINNET", "ws://mainnet.example:2");
        assert_eq!(
            url_for_network("mainnet").unwrap(),
            "ws://mainnet.example:2"
        );
    }
}
