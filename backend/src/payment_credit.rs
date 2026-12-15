//! One verified treasury payment produces exactly one attributable entitlement
//! effect. A missing evidence row is never treated as a completed credit.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntitlementState {
    /// No payment row and no chain fact. Absence is not a credit.
    MissingEvidence,
    /// A fact or payment exists and the entitlement effect has not posted.
    Pending,
    /// Payment confirmed and the matching tier effect exists.
    Credited,
    /// Payment recorded and refused. Not a credit.
    Refused,
    /// Rows disagree. Display as pending and repair only with an explicit confirm.
    Contradictory,
}

impl EntitlementState {
    pub fn is_credited(self) -> bool {
        self == Self::Credited
    }
}

/// Classify stored evidence. A missing payment row cannot be credited.
pub fn classify_entitlement(
    payment_status: Option<&str>,
    has_chain_fact: bool,
    has_effect: bool,
) -> EntitlementState {
    match (payment_status, has_chain_fact, has_effect) {
        (Some("confirmed"), true, true) => EntitlementState::Credited,
        (Some("refused"), _, false) => EntitlementState::Refused,
        (None, false, false) => EntitlementState::MissingEvidence,
        (Some("confirmed"), false, true) | (None, false, true) | (None, true, true) => {
            EntitlementState::Contradictory
        }
        _ => EntitlementState::Pending,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ledger::tier_effect_key;

    #[test]
    fn missing_evidence_is_never_a_credit() {
        assert_eq!(
            classify_entitlement(None, false, false),
            EntitlementState::MissingEvidence
        );
        assert!(!classify_entitlement(None, false, false).is_credited());
    }

    #[test]
    fn a_confirmed_payment_without_an_effect_is_pending() {
        assert_eq!(
            classify_entitlement(Some("confirmed"), true, false),
            EntitlementState::Pending
        );
        assert!(!classify_entitlement(Some("confirmed"), true, false).is_credited());
        assert_eq!(
            classify_entitlement(Some("pending"), true, false),
            EntitlementState::Pending
        );
        assert!(!classify_entitlement(Some("pending"), true, false).is_credited());
    }

    #[test]
    fn a_confirmed_payment_without_a_fact_is_pending() {
        assert_eq!(
            classify_entitlement(Some("confirmed"), false, false),
            EntitlementState::Pending
        );
        assert!(!classify_entitlement(Some("confirmed"), false, false).is_credited());
    }

    #[test]
    fn one_confirmed_fact_and_one_effect_is_the_only_credit() {
        assert_eq!(
            classify_entitlement(Some("confirmed"), true, true),
            EntitlementState::Credited
        );
        assert!(classify_entitlement(Some("confirmed"), true, true).is_credited());
    }

    #[test]
    fn duplicate_or_orphaned_effects_are_contradictory() {
        assert_eq!(
            classify_entitlement(None, false, true),
            EntitlementState::Contradictory
        );
        assert_eq!(
            classify_entitlement(Some("confirmed"), false, true),
            EntitlementState::Contradictory
        );
        assert_eq!(
            classify_entitlement(None, true, true),
            EntitlementState::Contradictory
        );
        assert!(!classify_entitlement(None, false, true).is_credited());
        assert!(!classify_entitlement(Some("confirmed"), false, true).is_credited());
        assert!(!classify_entitlement(None, true, true).is_credited());
    }

    #[test]
    fn refused_payments_are_not_credits() {
        assert_eq!(
            classify_entitlement(Some("refused"), true, false),
            EntitlementState::Refused
        );
        assert!(!classify_entitlement(Some("refused"), true, false).is_credited());
        assert_eq!(
            classify_entitlement(Some("refused"), false, false),
            EntitlementState::Refused
        );
        assert!(!classify_entitlement(Some("refused"), false, false).is_credited());
    }

    #[test]
    fn crash_between_fact_and_effect_stays_pending() {
        // Fact committed, effect write failed: retry posts the same key once.
        let after_crash = classify_entitlement(Some("pending"), true, false);
        assert_eq!(after_crash, EntitlementState::Pending);
        assert!(!after_crash.is_credited());
        let after_retry = classify_entitlement(Some("confirmed"), true, true);
        assert_eq!(after_retry, EntitlementState::Credited);
        assert_ne!(after_crash, after_retry);
    }

    #[test]
    fn a_replayed_duplicate_event_does_not_create_a_second_credit_state() {
        let first = classify_entitlement(Some("confirmed"), true, true);
        let replay = classify_entitlement(Some("confirmed"), true, true);
        assert_eq!(first, replay);
        assert_eq!(tier_effect_key("aa", 0), "tier:aa:0");
    }

    #[test]
    fn non_credit_arms_are_not_credited() {
        let arms: &[(Option<&str>, bool, bool, EntitlementState)] = &[
            (Some("confirmed"), true, true, EntitlementState::Credited),
            (Some("refused"), true, false, EntitlementState::Refused),
            (Some("refused"), false, false, EntitlementState::Refused),
            (None, false, false, EntitlementState::MissingEvidence),
            (
                Some("confirmed"),
                false,
                true,
                EntitlementState::Contradictory,
            ),
            (None, false, true, EntitlementState::Contradictory),
            (None, true, true, EntitlementState::Contradictory),
            (Some("pending"), true, false, EntitlementState::Pending),
            (Some("confirmed"), true, false, EntitlementState::Pending),
            (Some("confirmed"), false, false, EntitlementState::Pending),
        ];
        for (status, has_fact, has_effect, want) in arms {
            let got = classify_entitlement(*status, *has_fact, *has_effect);
            assert_eq!(
                got, *want,
                "status={status:?} fact={has_fact} effect={has_effect}"
            );
            assert_eq!(got.is_credited(), *want == EntitlementState::Credited);
            if *want != EntitlementState::Credited {
                assert!(!got.is_credited());
            }
        }
    }
}
