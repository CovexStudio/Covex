//! creator_hide.rs: a creator may take their own event off Explore,
//! and put it back, but only while nobody else has put KAS into it.
//!
//! This replaces the 2026-12-09 rule "no event can be hidden" only under that limit:
//! - only the wallet that published the event (its owner_xonly) can do it, with one Covex Wallet
//!   message signature (purpose "hide" or "show", target the event id, digest the record it signed
//!   last). No funds move and no coin is touched;
//! - the event leaves Explore (the public project list, kinds); its own page, Details, share card
//!   and every coin stay reachable at its link, so everything can still settle, refund and claim;
//! - restore ("show") is always allowed for that same wallet.
//!
//! "Nobody else has put money in" is decided from the chain facts Covex already indexes for the
//! event (site_history: every transaction that made or spent a coin of the event's covenants, with
//! input and output addresses and amounts):
//! - a transaction ADDS KAS to the event when the KAS in its event outputs (followed coins and child
//!   coins such as ticket stubs and entry deposits) is larger than the KAS in its event inputs;
//! - in such a transaction each address outside the event pays in its net: what it put in minus
//!   what it got back outside the event (change);
//! - the creator is the owner_address that signed the Studio publish. Its own funding never counts;
//! - any other address with a positive net in a transaction that adds KAS (players, joiners,
//!   entrants, ticket buyers, bettors, a second wallet of the same person) is "somebody else", and
//!   the KAS counted for them is min(added, their net), shared in proportion.
//!   Strict on purpose: money that somebody else put in and later got back still counts, and the hide
//!   is refused while the history is still being read, while a coin Covex follows has a transaction
//!   the history has not read, or while any unspent coin at one of the event's addresses came from a
//!   transaction the history does not hold (a direct transfer, or a deposit not read yet).
//!   If somebody else pays in after the hide (through the event's own page), the event is back on
//!   Explore by itself (platform::creator_hidden_now).
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashSet};

fn sompi(v: &Value) -> i128 {
    v.as_str()
        .and_then(|s| s.parse::<i128>().ok())
        .or_else(|| v.as_i64().map(|x| x as i128))
        .or_else(|| v.as_u64().map(|x| x as i128))
        .unwrap_or(0)
}

#[derive(Clone, Debug, PartialEq)]
pub struct Outside {
    pub txid: String,
    pub address: String,
    pub sompi: u128,
}

/// The KAS that addresses other than the creator put into the event, per transaction and address.
pub fn outside_money(owner_address: &str, items: &[Value]) -> Vec<Outside> {
    let owner = owner_address.trim();
    let mut out = vec![];
    for e in items {
        if crate::site_history::incomplete_amounts(e) {
            continue;
        }
        let txid = e["txid"].as_str().unwrap_or("").to_string();
        let mut ev_in: i128 = 0;
        let mut ev_out: i128 = 0;
        let mut put: BTreeMap<String, i128> = BTreeMap::new();
        let mut got: BTreeMap<String, i128> = BTreeMap::new();
        for i in e["inputs"].as_array().into_iter().flatten() {
            let v = sompi(&i["sompi"]);
            if i["event"].as_bool() == Some(true) {
                ev_in += v;
            } else {
                // An input whose address the index could not name is somebody else, never the creator.
                *put.entry(i["address"].as_str().unwrap_or("").to_string())
                    .or_default() += v;
            }
        }
        for o in e["outputs"].as_array().into_iter().flatten() {
            let v = sompi(&o["sompi"]);
            if o["event"].as_bool() == Some(true) {
                ev_out += v;
            } else {
                *got.entry(o["address"].as_str().unwrap_or("").to_string())
                    .or_default() += v;
            }
        }
        let added = ev_out - ev_in;
        if added <= 0 {
            continue;
        }
        let mut rows: Vec<(String, i128)> = vec![];
        for (a, p) in &put {
            if !owner.is_empty() && a == owner {
                continue;
            }
            let net = p - got.get(a).copied().unwrap_or(0);
            if net > 0 {
                rows.push((a.clone(), net));
            }
        }
        let others: i128 = rows.iter().map(|(_, n)| n).sum();
        if others <= 0 {
            continue;
        }
        let counted = others.min(added);
        for (a, net) in rows {
            let share = (counted * net / others).max(1) as u128;
            out.push(Outside {
                txid: txid.clone(),
                address: a,
                sompi: share,
            });
        }
    }
    out
}

/// Whether the history holds every transaction Covex knows for the event's followed coins.
pub fn coverage(items: &[Value], coin_rows: &[Value], indexing: bool) -> Result<(), String> {
    if indexing {
        return Err(
            "Covex is still reading this event's history on Kaspa. Try again in a minute.".into(),
        );
    }
    if items.iter().any(crate::site_history::incomplete_amounts) {
        return Err(
            "Some transaction amounts are unavailable. Covex cannot verify who funded this event."
                .into(),
        );
    }
    if !items.iter().any(|e| e["kind"].as_str() == Some("start")) {
        return Err("The transaction that first funded this event is not in its history yet. Try again in a minute.".into());
    }
    let seen: HashSet<String> = items
        .iter()
        .filter_map(|e| e["txid"].as_str().map(|s| s.to_ascii_lowercase()))
        .collect();
    for c in coin_rows {
        let mut txs: Vec<String> = c["history"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|h| h["txid"].as_str().map(|s| s.to_ascii_lowercase()))
            .collect();
        if let Some(t) = c["txid"].as_str() {
            txs.push(t.to_ascii_lowercase());
        }
        if txs.iter().any(|t| t.len() == 64 && !seen.contains(t)) {
            return Err(
                "A transaction of this event is not in its history yet. Try again in a minute."
                    .into(),
            );
        }
    }
    Ok(())
}

/// Every address that holds or held a coin of the event (followed coins and child coins).
pub fn event_addresses(items: &[Value], coin_rows: &[Value]) -> BTreeSet<String> {
    let mut a: BTreeSet<String> = coin_rows
        .iter()
        .filter_map(|c| c["address"].as_str().map(String::from))
        .collect();
    for e in items {
        for o in e["outputs"].as_array().into_iter().flatten() {
            if o["event"].as_bool() == Some(true) {
                if let Some(s) = o["address"].as_str() {
                    a.insert(s.to_string());
                }
            }
        }
    }
    a
}

pub const MAX_ADDRS: usize = 64;

/// The answer of GET /platform/projects/:id/hide-check (and the check a hide runs).
pub async fn check(chain: &dyn crate::platform::PlatformChain, p: &Value) -> Value {
    let pid = p["id"].as_str().unwrap_or("").to_string();
    let owner = p["owner_address"].as_str().unwrap_or("").to_string();
    let rows = crate::platform::event_coin_rows(&pid);
    let (items, indexing) = crate::site_history::entries_for_children(&pid);
    let outside = outside_money(&owner, &items);
    let outside_sompi: u128 = outside.iter().map(|o| o.sompi).sum();
    let outside_addrs: BTreeSet<&str> = outside.iter().map(|o| o.address.as_str()).collect();
    let base = |can: bool, reason: &str, checked: bool| {
        json!({
            "ok": true,
            "project": pid,
            "hidden": crate::platform::creator_hidden_now(p),
            "can_hide": can,
            "checked": checked,
            "reason": reason,
            "outside_sompi": outside_sompi.to_string(),
            "outside_addresses": outside_addrs.len(),
            "outside_transactions": outside.iter().map(|o| o.txid.clone()).collect::<BTreeSet<_>>().len(),
            "transactions_read": items.len(),
            "rule": "A creator can take an event off Explore only while nobody else has put KAS into it. Every transaction that added KAS to the event's coins was paid only by the wallet that published it.",
        })
    };
    if !outside.is_empty() {
        return base(
            false,
            "Other people have put KAS into this event, so it stays on Explore.",
            true,
        );
    }
    if let Err(m) = coverage(&items, &rows, indexing) {
        return base(false, &m, false);
    }
    let seen: HashSet<String> = items
        .iter()
        .filter_map(|e| e["txid"].as_str().map(|s| s.to_ascii_lowercase()))
        .collect();
    let addrs = event_addresses(&items, &rows);
    if addrs.len() > MAX_ADDRS {
        return base(
            false,
            "This event has too many coin addresses to check at once.",
            false,
        );
    }
    for a in &addrs {
        match chain.utxos(a).await {
            Ok(us) => {
                if us
                    .iter()
                    .any(|u| !seen.contains(&u.tx_id.to_ascii_lowercase()))
                {
                    return base(false, "One of this event's addresses holds KAS from a transaction Covex has not read yet. Try again in a minute.", false);
                }
            }
            Err(_) => {
                return base(
                    false,
                    "The Kaspa node did not answer. Try again in a minute.",
                    false,
                )
            }
        }
    }
    base(
        true,
        "Only the wallet that published this event has put KAS into it.",
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(
        txid: &str,
        kind: &str,
        ins: Vec<(&str, u64, bool)>,
        outs: Vec<(&str, u64, bool)>,
    ) -> Value {
        json!({
            "txid": txid, "kind": kind,
            "inputs": ins.iter().map(|(a, v, e)| json!({"address": a, "sompi": v.to_string(), "event": e})).collect::<Vec<_>>(),
            "outputs": outs.iter().enumerate().map(|(i, (a, v, e))| json!({"index": i, "address": a, "sompi": v.to_string(), "event": e})).collect::<Vec<_>>(),
        })
    }

    #[test]
    fn missing_amount_evidence_cannot_authorize_hiding() {
        let history =
            vec![json!({"kind":"start", "txid":"a".repeat(64), "amounts_complete":false})];
        assert!(coverage(&history, &[], false)
            .unwrap_err()
            .contains("amounts"));
    }

    #[test]
    fn creator_only_funding_is_nobody_else() {
        let items = vec![
            entry(
                "a1",
                "start",
                vec![("kaspa:qowner", 1_007_000_000, false)],
                vec![
                    ("kaspa:pcoin", 305_000_000, true),
                    ("kaspa:qowner", 700_312_000, false),
                ],
            ),
            // The creator tops the coin up again later: still only the creator.
            entry(
                "a2",
                "move",
                vec![
                    ("kaspa:pcoin", 305_000_000, true),
                    ("kaspa:qowner", 500_000_000, false),
                ],
                vec![
                    ("kaspa:pcoin2", 705_000_000, true),
                    ("kaspa:qowner", 99_000_000, false),
                ],
            ),
        ];
        assert!(outside_money("kaspa:qowner", &items).is_empty());
    }

    #[test]
    fn a_joiner_or_ticket_buyer_is_somebody_else() {
        let items = vec![
            entry(
                "s",
                "start",
                vec![("kaspa:qowner", 525_000, false)],
                vec![
                    ("kaspa:pgame", 250_000, true),
                    ("kaspa:qowner", 267_520, false),
                ],
            ),
            // A player joins: puts 0.30563 KAS, the coin grows by 0.25 KAS (the rest is fee).
            entry(
                "j",
                "move",
                vec![
                    ("kaspa:pgame", 250_000, true),
                    ("kaspa:qplayer", 305_630, false),
                ],
                vec![("kaspa:pgame2", 500_000, true)],
            ),
        ];
        let o = outside_money("kaspa:qowner", &items);
        assert_eq!(
            o,
            vec![Outside {
                txid: "j".into(),
                address: "kaspa:qplayer".into(),
                sompi: 250_000
            }]
        );
        // A ticket stub (a child coin) is an event output too.
        let raffle = vec![entry(
            "t",
            "move",
            vec![("kaspa:praffle", 50, true), ("kaspa:qbuyer", 300, false)],
            vec![
                ("kaspa:praffle2", 150, true),
                ("kaspa:pstub", 50, true),
                ("kaspa:qbuyer", 90, false),
            ],
        )];
        assert_eq!(outside_money("kaspa:qowner", &raffle)[0].sompi, 150);
    }

    #[test]
    fn a_move_that_adds_nothing_and_a_pass_through_input_do_not_count() {
        // A player pays only the fee for a move: the event's KAS does not grow.
        let mv = vec![entry(
            "m",
            "move",
            vec![
                ("kaspa:pa", 1_150_000_000, true),
                ("kaspa:qplayer", 106_900_000, false),
            ],
            vec![
                ("kaspa:pb", 1_150_000_000, true),
                ("kaspa:qplayer", 97_200_000, false),
            ],
        )];
        assert!(outside_money("kaspa:qowner", &mv).is_empty());
        // An address that gets back exactly what it put in (a pass-through input) put nothing in.
        let pass = vec![entry(
            "p",
            "start",
            vec![
                ("kaspa:qowner", 688_122_000, false),
                ("kaspa:pother", 20_000_000, false),
            ],
            vec![
                ("kaspa:pcoin", 200_000_000, true),
                ("kaspa:pother", 20_000_000, false),
                ("kaspa:qowner", 485_622_000, false),
            ],
        )];
        assert!(outside_money("kaspa:qowner", &pass).is_empty());
    }

    #[test]
    fn money_paid_back_later_still_counts_and_unknown_inputs_are_somebody_else() {
        let items = vec![
            entry(
                "in",
                "move",
                vec![("kaspa:pa", 100, true), ("kaspa:qp", 500, false)],
                vec![("kaspa:pb", 500, true)],
            ),
            entry(
                "out",
                "end",
                vec![("kaspa:pb", 500, true)],
                vec![("kaspa:qp", 495, false)],
            ),
        ];
        assert_eq!(outside_money("kaspa:qowner", &items).len(), 1);
        let unknown = vec![
            json!({"txid": "u", "kind": "move", "inputs": [{"sompi": "300", "event": false}], "outputs": [{"address": "kaspa:pc", "sompi": "200", "event": true}]}),
        ];
        assert_eq!(outside_money("kaspa:qowner", &unknown)[0].sompi, 200);
    }

    #[test]
    fn coverage_needs_the_start_every_coin_transaction_and_no_reading() {
        let items = vec![entry("aa".repeat(32).as_str(), "start", vec![], vec![])];
        let rows = vec![json!({"txid": "aa".repeat(32), "history": [{"txid": "aa".repeat(32)}]})];
        assert!(coverage(&items, &rows, false).is_ok());
        assert!(coverage(&items, &rows, true).is_err());
        let later = vec![
            json!({"txid": "bb".repeat(32), "history": [{"txid": "aa".repeat(32)}, {"txid": "bb".repeat(32)}]}),
        ];
        assert!(coverage(&items, &later, false).is_err());
        assert!(
            coverage(&[], &[], false).is_err(),
            "no start, nothing proven"
        );
    }
}
