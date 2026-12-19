//! Canonical event identity and server-computed lifecycle projection.
//!
//! Event ACTIVE status is never derived from an address balance. Funding is a
//! separate field. Missing, stale, malformed, or unverifiable inputs disable
//! buy actions and remove the event from public discovery.

use serde::Serialize;
use serde_json::{json, Value};

/// DAA horizon: about two years at roughly one DAA per second.
pub const MAX_FUTURE_DEADLINE_DAA: u64 = 63_072_000;
/// A publishable event must remain open for at least one hour of DAA.
pub const MIN_FUTURE_DEADLINE_DAA: u64 = 3_600;

const LABELS: &[(&str, &str)] = &[
    ("open", "Open for tickets"),
    ("admission_paused", "Ticket admission paused"),
    (
        "attestor_unavailable",
        "Attestor unavailable, tickets paused",
    ),
    ("recovery_only", "View only, ticket funding paused"),
    ("awaiting_resolution", "Awaiting resolution"),
    ("resolution_overdue", "Resolution overdue"),
    ("resolved", "Resolved"),
    ("resolved_unusable", "Resolved without a usable result"),
    (
        "resolved_recovery_only",
        "Resolved, recovery or settlement needed",
    ),
    ("refund_path_retained", "Refund path retained"),
    ("closed_without_result", "Closed without a usable result"),
    ("attestation_quarantined", "Quarantined"),
    ("attestation_invalid", "Attestation invalid"),
    ("recovery_status_unverified", "Ticket status unavailable"),
    ("closed_unresolved", "Closed, outcome unavailable"),
    ("settled", "Settled on-chain"),
    ("dummy_deadline", "Invalid dummy deadline"),
    ("unavailable", "Status unavailable"),
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct EventProjection {
    pub event_id: String,
    pub market_id: Option<String>,
    pub funding_state: &'static str,
    pub event_lifecycle: &'static str,
    pub attestor_status: String,
    pub ticket_chain_status: &'static str,
    pub recovery_available: bool,
    pub settlement_state: &'static str,
    pub publication_eligibility: &'static str,
    pub publication_section: &'static str,
    pub lifecycle_reason: String,
    pub observed_daa: Option<u64>,
    pub deadline_daa: Option<i64>,
    pub deadline_kind: &'static str,
    pub buy_actions_enabled: bool,
}

impl EventProjection {
    pub fn to_json(&self) -> Value {
        json!({
            "event_id": self.event_id,
            "market_id": self.market_id,
            "funding_state": self.funding_state,
            "event_lifecycle": self.event_lifecycle,
            "attestor_status": self.attestor_status,
            "ticket_chain_status": self.ticket_chain_status,
            "recovery_available": self.recovery_available,
            "settlement_state": self.settlement_state,
            "publication_eligibility": self.publication_eligibility,
            "publication_section": self.publication_section,
            "lifecycle_reason": self.lifecycle_reason,
            "observed_daa": self.observed_daa,
            "deadline_daa": self.deadline_daa,
            "deadline_kind": self.deadline_kind,
            "buy_actions_enabled": self.buy_actions_enabled,
            "label": if self.event_lifecycle == "settled" && self.settlement_state != "settled_on_chain" {
                "Settlement recorded, confirmation unavailable"
            } else {
                lifecycle_label(self.event_lifecycle)
            },
        })
    }
}

pub fn lifecycle_label(code: &str) -> &'static str {
    LABELS
        .iter()
        .find(|(key, _)| *key == code)
        .map(|(_, label)| *label)
        .unwrap_or("Status unavailable")
}

pub fn classify_deadline(deadline_daa: Option<i64>, observed_daa: Option<u64>) -> &'static str {
    match deadline_daa {
        None => "missing",
        Some(value) if value <= 1 => "catalog_sentinel",
        Some(value) if value < 0 => "invalid",
        Some(deadline) => match observed_daa {
            None => "unverified",
            Some(observed) => {
                let deadline = deadline as u64;
                if observed >= deadline {
                    "past_daa"
                } else if deadline.saturating_sub(observed) > MAX_FUTURE_DEADLINE_DAA {
                    "implausibly_distant"
                } else {
                    "future_daa"
                }
            }
        },
    }
}

/// Reject missing, sentinel, past, or implausibly distant DAA deadlines.
pub fn validate_publishable_deadline(
    deadline_daa: Option<i64>,
    observed_daa: Option<u64>,
) -> Result<i64, String> {
    let Some(observed) = observed_daa else {
        return Err(
            "event publication is paused because the mainnet DAA tip is unavailable".into(),
        );
    };
    let Some(deadline) = deadline_daa else {
        return Err(
            "event publication requires a valid future resolution_deadline_daa from the attestor booking"
                .into(),
        );
    };
    if deadline <= 1 {
        return Err(
            "catalog-sentinel and dummy deadlines cannot be published as live events".into(),
        );
    }
    let Ok(deadline_u) = u64::try_from(deadline) else {
        return Err("resolution_deadline_daa is invalid".into());
    };
    if deadline_u <= observed {
        return Err(
            "resolution_deadline_daa must be strictly after the current mainnet DAA".into(),
        );
    }
    let remaining = deadline_u - observed;
    if remaining < MIN_FUTURE_DEADLINE_DAA {
        return Err(
            "resolution_deadline_daa is too close to the current DAA to publish as a live event"
                .into(),
        );
    }
    if remaining > MAX_FUTURE_DEADLINE_DAA {
        return Err(
            "resolution_deadline_daa is implausibly distant and cannot be published".into(),
        );
    }
    Ok(deadline)
}

#[allow(clippy::too_many_arguments)]
pub fn lifecycle_from_market_state(
    state: &str,
    attestor_status: &str,
    funding_enabled: bool,
    admission_open: bool,
    has_locked_tickets: bool,
    deadline_daa: Option<i64>,
    current_daa: Option<u64>,
    attestor_waiting: bool,
) -> &'static str {
    let resolution_overdue = !attestor_waiting
        && deadline_daa
            .and_then(|deadline| u64::try_from(deadline).ok())
            .zip(current_daa)
            .is_some_and(|(deadline, current)| current >= deadline);
    match state {
        // Preserve the record of a past transaction. The public projection
        // separately checks the observation and the finalized outbox receipt.
        "settled" => "settled",
        _ if attestor_status == "quarantined" => "attestation_quarantined",
        _ if attestor_status == "invalid" => "attestation_invalid",
        "expired" if attestor_status == "usable" && has_locked_tickets => "resolved_recovery_only",
        "expired" if attestor_status == "usable" => "resolved",
        "expired" if attestor_status == "closed_unusable" && has_locked_tickets => {
            "refund_path_retained"
        }
        "expired" if attestor_status == "closed_unusable" => "closed_without_result",
        _ if resolution_overdue && matches!(attestor_status, "pending" | "unavailable") => {
            "resolution_overdue"
        }
        "expired" => "closed_unresolved",
        "frozen" | "funded" => "awaiting_resolution",
        "joining" if !funding_enabled => "recovery_only",
        "joining" if !admission_open => "admission_paused",
        "joining" if attestor_status == "pending" => "open",
        "joining" => "attestor_unavailable",
        _ => "unavailable",
    }
}

// A receipt is supplied by the caller only for a matching, finalized outbox
// row. The market state alone is a historical record, not chain evidence.
fn settlement_state(lifecycle: &str, receipt: Option<&str>) -> &'static str {
    let confirmed = receipt.is_some_and(|id| {
        id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()) && id.bytes().any(|b| b != b'0')
    });
    match lifecycle {
        "attestation_quarantined" | "attestation_invalid" | "dummy_deadline" => {
            "settlement_forbidden"
        }
        "resolved" | "resolved_recovery_only" | "refund_path_retained" => "awaiting_settlement",
        "open" | "admission_paused" | "attestor_unavailable" | "recovery_only" => "not_due",
        "awaiting_resolution" | "resolution_overdue" => "awaiting_result",
        "settled" if confirmed => "settled_on_chain",
        "settled" => "unverified",
        "unavailable" | "recovery_status_unverified" => "unverified",
        _ => "not_settleable",
    }
}

fn publication_for(
    lifecycle: &str,
    funding_enabled: bool,
    admission_open: bool,
    deadline_kind: &str,
    remaining_locked: bool,
) -> (&'static str, &'static str, bool) {
    if matches!(deadline_kind, "catalog_sentinel" | "invalid") {
        let section = if remaining_locked {
            "recovery_or_settlement"
        } else {
            "quarantined"
        };
        return ("hidden", section, false);
    }
    let buy =
        lifecycle == "open" && funding_enabled && admission_open && deadline_kind == "future_daa";
    let (eligibility, section) = match lifecycle {
        "open" if buy => ("eligible", "active"),
        "open" | "admission_paused" | "attestor_unavailable" | "recovery_only" => {
            ("hidden", "awaiting_resolution")
        }
        "awaiting_resolution" => ("hidden", "awaiting_resolution"),
        "resolved_recovery_only" | "refund_path_retained" => ("hidden", "recovery_or_settlement"),
        "resolved" if remaining_locked => ("hidden", "recovery_or_settlement"),
        "settled" if remaining_locked => ("hidden", "recovery_or_settlement"),
        "settled" | "resolved" | "closed_without_result" | "closed_unresolved" => {
            ("audit_only", "history")
        }
        "attestation_quarantined" | "attestation_invalid" | "dummy_deadline" => {
            ("hidden", "quarantined")
        }
        "resolution_overdue" => ("hidden", "recovery_or_settlement"),
        "unavailable" | "recovery_status_unverified" => ("unavailable", "unavailable"),
        _ => ("hidden", "quarantined"),
    };
    (eligibility, section, buy)
}

pub struct MarketSnapshot<'a> {
    pub event_id: &'a str,
    pub market_id: Option<&'a str>,
    pub state: &'a str,
    pub attestor_status: &'a str,
    pub funding_enabled: bool,
    pub admission_open: bool,
    pub has_locked_tickets: bool,
    pub ticket_chain_verified: bool,
    pub deadline_daa: Option<i64>,
    pub observed_daa: Option<u64>,
    /// Only the ID bound to a finalized confirmation record, never a submission ID.
    pub settle_tx_id: Option<&'a str>,
    pub remaining_locked: bool,
    pub attestor_waiting: bool,
    pub dummy_deadline: bool,
}

pub fn project_market(snapshot: MarketSnapshot<'_>) -> EventProjection {
    let deadline_kind = if snapshot.dummy_deadline {
        "catalog_sentinel"
    } else {
        classify_deadline(snapshot.deadline_daa, snapshot.observed_daa)
    };
    let lifecycle = if snapshot.attestor_status == "quarantined" {
        "attestation_quarantined"
    } else if snapshot.attestor_status == "invalid" {
        "attestation_invalid"
    } else if snapshot.dummy_deadline {
        if snapshot.remaining_locked {
            "resolved_recovery_only"
        } else {
            "dummy_deadline"
        }
    } else if !snapshot.ticket_chain_verified {
        "recovery_status_unverified"
    } else {
        lifecycle_from_market_state(
            snapshot.state,
            snapshot.attestor_status,
            snapshot.funding_enabled,
            snapshot.admission_open,
            snapshot.has_locked_tickets,
            snapshot.deadline_daa,
            snapshot.observed_daa,
            snapshot.attestor_waiting,
        )
    };
    let (eligibility, section, buy) = publication_for(
        lifecycle,
        snapshot.funding_enabled,
        snapshot.admission_open,
        deadline_kind,
        snapshot.remaining_locked,
    );
    let funding_state = if !snapshot.ticket_chain_verified {
        "unverified"
    } else if snapshot.remaining_locked {
        "funded"
    } else {
        "empty"
    };
    let recovery_available = matches!(
        lifecycle,
        "resolved_recovery_only"
            | "refund_path_retained"
            | "recovery_only"
            | "attestation_quarantined"
            | "resolution_overdue"
    ) && snapshot.ticket_chain_verified
        && snapshot.has_locked_tickets
        && snapshot.remaining_locked;
    let settlement = settlement_state(lifecycle, snapshot.settle_tx_id);
    let reason = match lifecycle {
        "open" if !buy => {
            "Ticket admission is closed because funding is disabled or the deadline is not a valid future DAA."
                .to_string()
        }
        "dummy_deadline" | "resolved_recovery_only" if snapshot.dummy_deadline => {
            "This listing used a catalog-sentinel deadline and is not a valid future-deadline event."
                .to_string()
        }
        "attestation_quarantined" => {
            "The result is quarantined. Settlement is disabled until the original evidence is verified."
                .to_string()
        }
        "unavailable" | "recovery_status_unverified" => {
            "Ticket status could not be verified. Refresh before taking any action.".to_string()
        }
        "attestation_invalid" => "The provider did not return valid evidence for this event. Settlement is disabled.".into(),
        "settled" if settlement != "settled_on_chain" => "A historical settlement was recorded. Check its transaction independently before relying on it.".into(),
        "settled" if snapshot.remaining_locked => "Settlement was confirmed. Check the remaining locked tickets separately.".into(),
        "settled" => "The settlement transaction was confirmed.".into(),
        "resolved" => "The event has a result. There are no remaining locked tickets.".into(),
        "resolution_overdue" => "The deadline has passed and a usable result is still missing.".into(),
        "resolved_recovery_only" => "The event has a result. Check the recovery terms for each remaining ticket.".into(),
        "refund_path_retained" => "Check each locked ticket for its refund conditions and delay.".into(),
        "closed_without_result" | "closed_unresolved" => "This event closed without a usable result.".into(),
        "attestor_unavailable" => "The result provider is unavailable. New tickets are paused.".into(),
        "recovery_only" | "admission_paused" => "New tickets are closed. Existing tickets remain available for review.".into(),
        "awaiting_resolution" => "Waiting for a result that meets the event conditions.".into(),
        "open" => "The admission window is open.".into(),
        _ => "Review the event conditions before continuing.".into(),
    };
    EventProjection {
        event_id: snapshot.event_id.to_string(),
        market_id: snapshot.market_id.map(str::to_string),
        funding_state,
        event_lifecycle: lifecycle,
        attestor_status: snapshot.attestor_status.to_string(),
        ticket_chain_status: if snapshot.ticket_chain_verified {
            "verified"
        } else {
            "unverified"
        },
        recovery_available,
        settlement_state: settlement,
        publication_eligibility: eligibility,
        publication_section: section,
        lifecycle_reason: reason,
        observed_daa: snapshot.observed_daa,
        deadline_daa: snapshot.deadline_daa,
        deadline_kind,
        buy_actions_enabled: buy,
    }
}

#[allow(dead_code)]
pub fn unavailable_projection(event_id: &str, reason: &str) -> EventProjection {
    EventProjection {
        event_id: event_id.to_string(),
        market_id: None,
        funding_state: "unverified",
        event_lifecycle: "unavailable",
        attestor_status: "unavailable".into(),
        ticket_chain_status: "unverified",
        recovery_available: false,
        settlement_state: "unverified",
        publication_eligibility: "unavailable",
        publication_section: "unavailable",
        lifecycle_reason: reason.to_string(),
        observed_daa: None,
        deadline_daa: None,
        deadline_kind: "missing",
        buy_actions_enabled: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn market(
        lifecycle_state: &'static str,
        attestor: &'static str,
        locked: bool,
    ) -> MarketSnapshot<'static> {
        MarketSnapshot {
            event_id: "11111111-1111-4111-8111-111111111111",
            market_id: Some("11111111-1111-4111-8111-111111111111"),
            state: lifecycle_state,
            attestor_status: attestor,
            funding_enabled: true,
            admission_open: true,
            has_locked_tickets: locked,
            ticket_chain_verified: true,
            deadline_daa: Some(200),
            observed_daa: Some(100),
            settle_tx_id: None,
            remaining_locked: locked,
            attestor_waiting: false,
            dummy_deadline: false,
        }
    }

    #[test]
    fn ether_2500_resolved_with_remaining_balance_is_never_active() {
        let projection = project_market(MarketSnapshot {
            event_id: "09bc6331-634a-4ebb-886c-810da8482735",
            market_id: None,
            state: "expired",
            attestor_status: "usable",
            funding_enabled: false,
            admission_open: true,
            has_locked_tickets: true,
            ticket_chain_verified: true,
            deadline_daa: Some(0),
            observed_daa: Some(545_608_175),
            settle_tx_id: None,
            remaining_locked: true,
            attestor_waiting: false,
            dummy_deadline: true,
        });
        assert_eq!(projection.event_lifecycle, "resolved_recovery_only");
        assert_eq!(projection.publication_section, "recovery_or_settlement");
        assert!(!projection.buy_actions_enabled);
        assert_ne!(projection.event_lifecycle, "open");
        assert_eq!(projection.deadline_kind, "catalog_sentinel");
        assert_eq!(projection.funding_state, "funded");
    }

    #[test]
    fn kaspa_ath_2026_is_awaiting_without_buy() {
        let projection = project_market(MarketSnapshot {
            event_id: "b296139e-539a-4987-a613-1ca983470af4",
            market_id: None,
            state: "frozen",
            attestor_status: "pending",
            funding_enabled: false,
            admission_open: false,
            has_locked_tickets: true,
            ticket_chain_verified: true,
            deadline_daa: None,
            observed_daa: Some(545_608_175),
            settle_tx_id: None,
            remaining_locked: true,
            attestor_waiting: false,
            dummy_deadline: false,
        });
        assert_eq!(projection.event_lifecycle, "awaiting_resolution");
        assert_eq!(projection.publication_section, "awaiting_resolution");
        assert!(!projection.buy_actions_enabled);
        assert_eq!(projection.deadline_kind, "missing");
    }

    #[test]
    fn a_past_daa_number_is_not_overdue_while_the_attestor_is_still_waiting() {
        let waiting = project_market(MarketSnapshot {
            state: "funded",
            attestor_status: "pending",
            deadline_daa: Some(100),
            observed_daa: Some(200),
            attestor_waiting: true,
            ..market("funded", "pending", true)
        });
        assert_eq!(waiting.event_lifecycle, "awaiting_resolution");
        assert_eq!(waiting.publication_section, "awaiting_resolution");

        let overdue = project_market(MarketSnapshot {
            state: "funded",
            attestor_status: "pending",
            deadline_daa: Some(100),
            observed_daa: Some(200),
            attestor_waiting: false,
            ..market("funded", "pending", true)
        });
        assert_eq!(overdue.event_lifecycle, "resolution_overdue");
    }

    #[test]
    fn bitcoin_fomc_settled_history() {
        let projection = project_market(MarketSnapshot {
            event_id: "1c4e1c3f-7a5c-473d-98e6-b13fb7616f17",
            market_id: None,
            state: "settled",
            attestor_status: "usable",
            funding_enabled: false,
            admission_open: false,
            has_locked_tickets: false,
            ticket_chain_verified: true,
            deadline_daa: Some(541_630_843),
            observed_daa: Some(545_608_175),
            settle_tx_id: Some("1c4e1c3f7a5c673d98e6b13fb7616f17da2cb08b44458c2f75e340041e54b929"),
            remaining_locked: false,
            attestor_waiting: false,
            dummy_deadline: false,
        });
        assert_eq!(projection.event_lifecycle, "settled");
        assert_eq!(projection.publication_section, "history");
        assert!(!projection.buy_actions_enabled);
        assert_eq!(projection.settlement_state, "settled_on_chain");
    }

    #[test]
    fn bitcoin_80k_premature_result_is_quarantined() {
        let projection = project_market(MarketSnapshot {
            attestor_waiting: false,
            dummy_deadline: false,
            remaining_locked: false,
            settle_tx_id: None,
            deadline_daa: Some(543_333_862),
            observed_daa: Some(545_608_175),
            ..market("expired", "quarantined", false)
        });
        assert_eq!(projection.event_lifecycle, "attestation_quarantined");
        assert_eq!(projection.publication_section, "quarantined");
        assert!(!projection.buy_actions_enabled);
        assert_eq!(projection.settlement_state, "settlement_forbidden");
    }

    #[test]
    fn kaspa_4_cents_premature_result_is_quarantined() {
        let projection = project_market(MarketSnapshot {
            event_id: "60ff025d-7039-48d1-b2b4-1cf55b92c6ac",
            market_id: Some("60ff025d-7039-48d1-b2b4-1cf55b92c6ac"),
            state: "expired",
            attestor_status: "quarantined",
            funding_enabled: false,
            admission_open: false,
            has_locked_tickets: false,
            ticket_chain_verified: true,
            deadline_daa: Some(543_333_862),
            observed_daa: Some(545_608_175),
            settle_tx_id: None,
            remaining_locked: false,
            attestor_waiting: false,
            dummy_deadline: false,
        });
        assert_eq!(projection.event_lifecycle, "attestation_quarantined");
        assert_eq!(projection.publication_section, "quarantined");
        assert!(!projection.buy_actions_enabled);
    }

    #[test]
    fn settled_event_with_settle_tx_id_is_history() {
        let projection = project_market(MarketSnapshot {
            state: "settled",
            attestor_status: "pending",
            settle_tx_id: Some("c78e3f3b2092647740768d2f5c211b7ec223adc97d7e94af7ecf833658de848c"),
            remaining_locked: false,
            has_locked_tickets: false,
            funding_enabled: false,
            ..market("settled", "pending", false)
        });
        assert_eq!(projection.event_lifecycle, "settled");
        assert_eq!(projection.publication_section, "history");
        assert!(!projection.buy_actions_enabled);
    }

    #[test]
    fn quarantined_event_with_no_outcome_resolved_at_never_opens() {
        let projection = project_market(MarketSnapshot {
            state: "expired",
            attestor_status: "quarantined",
            remaining_locked: false,
            has_locked_tickets: false,
            ..market("expired", "quarantined", false)
        });
        assert_eq!(projection.event_lifecycle, "attestation_quarantined");
        assert_ne!(projection.event_lifecycle, "open");
        assert!(!projection.buy_actions_enabled);
    }

    #[test]
    fn malformed_or_outage_lifecycle_is_unavailable() {
        let projection =
            unavailable_projection("missing", "market catalogue response is not verified");
        assert_eq!(projection.event_lifecycle, "unavailable");
        assert_eq!(projection.publication_section, "unavailable");
        assert!(!projection.buy_actions_enabled);
        let unknown = project_market(market("future_state", "pending", false));
        assert_eq!(unknown.event_lifecycle, "unavailable");
        assert!(!unknown.buy_actions_enabled);
    }

    #[test]
    fn legacy_event_without_market_id_still_projects() {
        let projection = project_market(MarketSnapshot {
            event_id: "09bc6331-634a-4ebb-886c-810da8482735",
            market_id: None,
            attestor_waiting: false,
            dummy_deadline: true,
            remaining_locked: true,
            has_locked_tickets: true,
            deadline_daa: None,
            ..market("expired", "usable", true)
        });
        assert!(projection.market_id.is_none());
        assert_eq!(projection.publication_section, "recovery_or_settlement");
        assert!(!projection.buy_actions_enabled);
    }

    #[test]
    fn no_resolved_settled_or_quarantined_event_can_buy() {
        for snapshot in [
            MarketSnapshot {
                attestor_waiting: false,
                dummy_deadline: true,
                remaining_locked: true,
                ..market("expired", "usable", true)
            },
            MarketSnapshot {
                settle_tx_id: Some("aa"),
                remaining_locked: false,
                ..market("settled", "pending", false)
            },
            MarketSnapshot {
                remaining_locked: false,
                ..market("expired", "quarantined", false)
            },
        ] {
            let projection = project_market(snapshot);
            assert!(
                !projection.buy_actions_enabled,
                "{}",
                projection.event_lifecycle
            );
            assert_ne!(projection.event_lifecycle, "open");
            assert_ne!(projection.publication_section, "active");
        }
    }

    #[test]
    fn publishable_deadline_rejects_sentinel_past_and_distant() {
        assert!(validate_publishable_deadline(None, Some(100)).is_err());
        assert!(validate_publishable_deadline(Some(0), Some(100)).is_err());
        assert!(validate_publishable_deadline(Some(1), Some(100)).is_err());
        assert!(validate_publishable_deadline(Some(100), Some(100)).is_err());
        assert!(validate_publishable_deadline(Some(101), None).is_err());
        assert!(validate_publishable_deadline(Some(200), Some(100)).is_err());
        let ok =
            validate_publishable_deadline(Some(100 + MIN_FUTURE_DEADLINE_DAA as i64), Some(100));
        assert_eq!(ok.unwrap(), 100 + MIN_FUTURE_DEADLINE_DAA as i64);
        assert!(validate_publishable_deadline(
            Some(100 + MAX_FUTURE_DEADLINE_DAA as i64 + 1),
            Some(100)
        )
        .is_err());
    }

    #[test]
    fn remaining_locked_settled_event_needs_recovery_attention() {
        let projection = project_market(MarketSnapshot {
            remaining_locked: true,
            settle_tx_id: Some("aa"),
            has_locked_tickets: true,
            ..market("settled", "pending", true)
        });
        assert_eq!(projection.event_lifecycle, "settled");
        assert_eq!(projection.publication_section, "recovery_or_settlement");
        assert!(!projection.buy_actions_enabled);
    }
    #[test]
    fn settlement_receipt_needs_the_completed_workflow_and_verified_ticket_status() {
        let tx = "0123456789abcdef".repeat(4);
        for id in [
            None,
            Some("aa"),
            Some(&"0".repeat(64)),
            Some(&"g".repeat(64)),
        ] {
            let item = project_market(MarketSnapshot {
                settle_tx_id: id,
                ..market("settled", "pending", false)
            });
            assert_eq!(item.settlement_state, "unverified");
            assert_eq!(item.publication_section, "history");
            assert_ne!(item.to_json()["label"], "Settled on-chain");
        }
        let conflict = project_market(MarketSnapshot {
            settle_tx_id: Some(&tx),
            ..market("expired", "quarantined", false)
        });
        assert_eq!(conflict.settlement_state, "settlement_forbidden");
        assert!(!conflict
            .lifecycle_reason
            .contains("before the request deadline"));
        for attestor in ["invalid", "quarantined"] {
            let contradictory = project_market(MarketSnapshot {
                settle_tx_id: Some(&tx),
                ..market("settled", attestor, false)
            });
            assert_eq!(contradictory.settlement_state, "settlement_forbidden");
            assert_ne!(contradictory.publication_section, "history");
        }
        let stale = project_market(MarketSnapshot {
            settle_tx_id: Some(&tx),
            ticket_chain_verified: false,
            ..market("settled", "pending", true)
        });
        assert_ne!(stale.settlement_state, "settled_on_chain");
        assert!(!stale.recovery_available);
    }

    #[test]
    fn stale_ticket_flags_are_never_evidence_of_funding_or_refund_eligibility() {
        for dummy_deadline in [false, true] {
            let projection = project_market(MarketSnapshot {
                dummy_deadline,
                ticket_chain_verified: false,
                ..market("expired", "usable", true)
            });
            assert_eq!(projection.funding_state, "unverified");
            assert!(!projection.recovery_available);
            assert!(!projection.buy_actions_enabled);
        }
    }
}
