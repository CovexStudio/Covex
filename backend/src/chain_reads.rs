//! Shared read-only chain observations for published projects and their coins.
//! Keep the node cache and covenant record reader independent of any event kind.

use std::collections::HashMap;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use kaspa_wrpc_client::KaspaRpcClient;

use crate::broadcast::ChainNode;

pub type BoxFut<'a, T> = Pin<Box<dyn std::future::Future<Output = T> + Send + 'a>>;

pub(crate) fn is_hex32(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn p2sh_address(redeem: &[u8]) -> String {
    crate::covenant_builder::p2sh_address(
        redeem,
        crate::covenant_builder::prefix_for_network("mainnet"),
    )
    .map(|a| a.to_string())
    .unwrap_or_default()
}

#[derive(Clone, Debug, PartialEq)]
pub struct Utxo {
    pub tx_id: String,
    pub index: u32,
    pub amount: u64,
}

/// Node observations and outpoint bindings, with no transaction submission methods.
pub trait ChainRead: Send + Sync {
    fn utxos<'a>(&'a self, address: &'a str) -> BoxFut<'a, Result<Vec<Utxo>, String>>;
    /// (tx_id, index) -> covenant id for the coins at this address, or None when unreadable.
    fn covenant_ids<'a>(
        &'a self,
        address: &'a str,
    ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>>;
}

pub struct NodeChain(pub Arc<KaspaRpcClient>);

impl ChainRead for NodeChain {
    fn utxos<'a>(&'a self, address: &'a str) -> BoxFut<'a, Result<Vec<Utxo>, String>> {
        Box::pin(async move {
            // shared with every other reader of this address for 1.5 s (scale_cache.rs).
            let rows = crate::scale_cache::utxos(address, || async {
                let addr =
                    kaspa_addresses::Address::try_from(address).map_err(|e| e.to_string())?;
                let node: &dyn ChainNode = self.0.as_ref();
                if !node.connected() {
                    return Err("The Kaspa node is not connected.".to_string());
                }
                let rows = tokio::time::timeout(Duration::from_secs(10), node.utxos(addr))
                    .await
                    .map_err(|_| "The Kaspa node timed out.".to_string())??;
                Ok(rows
                    .into_iter()
                    .map(crate::scale_cache::ObservedUtxo::from)
                    .collect())
            })
            .await?;
            Ok(rows
                .iter()
                .map(|u| Utxo {
                    tx_id: u.tx_id.clone(),
                    index: u.index,
                    amount: u.amount,
                })
                .collect())
        })
    }
    fn covenant_ids<'a>(
        &'a self,
        address: &'a str,
    ) -> BoxFut<'a, Option<HashMap<(String, u32), String>>> {
        Box::pin(async move {
            let lines = crate::broadcast::covenant_id_lines(address).await?;
            Some(parse_covenant_lines(&lines))
        })
    }
}

pub fn parse_covenant_lines(lines: &str) -> HashMap<(String, u32), String> {
    let mut out = HashMap::new();
    for line in lines.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 3 || parts.len() > 4 {
            continue;
        }
        let (Some(index), true, true) = (
            parts[1].parse::<u32>().ok(),
            is_hex32(parts[0]),
            is_hex32(parts[2]),
        ) else {
            continue;
        };
        out.insert(
            (parts[0].to_ascii_lowercase(), index),
            parts[2].to_ascii_lowercase(),
        );
    }
    out
}
