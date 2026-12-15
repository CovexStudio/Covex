# Tier credit invariant

Each verified treasury payment produces exactly one attributable entitlement effect.

- No payment row and no chain fact is `missing_evidence`. That is not a completed credit.
- A chain fact without a `tier_window` effect is `pending`, including a `pending` payment after the fact is stored and before the effect posts (the crash window).
- `payments.status = confirmed` without a chain fact and without an effect is `pending`.
- `payments.status = confirmed` with a chain fact and the matching `internal_effects` row is `credited`.
- `payments.status = refused` and no effect is `refused`. That is not a credit.
- Confirmed without a chain fact but with an effect, an effect with no payment and no fact, or a fact plus effect with no payment row is `contradictory`. Display as pending and repair only with an explicit confirm.
- Retries use `ON CONFLICT (effect_kind, effect_key) DO NOTHING` and `is_payment_confirmed`.
- Repair is `scripts/reconcile-tier-credits.sh`. Default is read-only. `--repair` requires `TIER_CREDIT_REPAIR=I_CONFIRM`. This build still writes no effect.

Do not run this against live payments as part of ordinary development.
