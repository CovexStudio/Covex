# Public metrics

One predicate per name. `/status`, `/stats`, and `/analytics` publish that predicate for the network scope of the request. Counts are integers and must match exactly. KAS fields go through `round_kas` (cent precision, half away from zero) once at the JSON boundary.

A simultaneous pull is `/status` (its `network` field), `/stats?network=<that>`, and `/analytics?network=<that>` with no `creator`. Those three must agree on the keys below. `/analytics?creator=` is that creator's active rows only. It is not this pull.

`/status` answers for `KASPA_NETWORK` (mainnet when unset). `/stats` and `/analytics` without `network`, or with `network=all`, count every network in the table. Pass the same network or the numbers are not a parity check.

## indexed / total

`COUNT(*)` from `covenants` in the network scope. No `is_active` filter.

Keys: `indexed_covenants`, `total_covenants`.

`/stats` summary sets both from that count. `/status` and `/analytics` call `count_indexed_covenants` (`indexed_count_sql`).

The explorer list header `stats.total` is a different number: active rows in the list aggregate (`covenant_stats.total`). The headline indexed figure is `stats.indexed`.

## funded / active, and active with UTXO

These are not the same count.

`funded_covenants` and `active_covenants` are `FUNDED_SQL`: `balance_checked_at > 0 AND current_balance_kas > 0`, inside the network scope. No DAA gate. This is `covenant_liveness_counts().funded` on all three routes.

`active_utxo_covenants` is `is_active = 1` (`active_utxo_count_sql`). The crawler sets that flag on discovery. The archival import sets it from a third-party active-UTXO bit. It does not mean the chain still holds funds. `/stats` also publishes it as `listed_covenants`.

`verified_funded` on the list aggregate and on `/stats` `by_network` is a third count: `visible_funded_sql`. Checked balance above zero, `network` like `mainnet%`, `block_daa_score` at or after `474165565`. That is the explorer caption "verified holding funds right now". It is not `funded_covenants` and not `active_utxo_covenants`.

## tvl_kas

Deploy-time snapshot. `SUM(amount_kaspa)` where `is_active = 1`, then `round_kas`. `amount_kaspa` is the value first seen. It is not reduced when the output is spent.

Keys that are this sum: `tvl_kas`, `funded_at_deploy_kas`, and on `/analytics` also `total_value_kas` and `value_at_deploy_kas`.

`/stats` `by_tier.tvl_kas` and `by_category.tvl_kas` are the same snapshot split by those columns.

The explorer shows "Total funded at deploy" and "KAS, deploy-time snapshot" when this number is the headline. When a live balance is present the headline switches to that balance and the caption says verified live. The deploy figure remains `totalTVL` from `summary.tvl_kas`.

## verified_balance_kas

One live sum: `SUM(current_balance_kas)` filtered by `visible_funded_sql`, then `round_kas`.

Unchecked rows add nothing. A pre-activation row adds nothing. A non-mainnet row adds nothing. `is_active` does not gate this sum. A checked positive balance on an inactive post-activation mainnet row is included.

`/status` copies `liveness.verified_balance_kas`. `/stats` summary copies that same field. `/analytics` and the list `stats` block round `covenant_stats.verified_balance_kas`. Both SQL strings contain `visible_funded_sql()`.

`liveness.currently_funded` stays the wider `FUNDED_SQL` count. It can be larger than the set this sum covers.

A per-address portfolio sums `verified_balance_kas()` on the rows that page returned (checked balance, or nothing when unchecked). The list query already drops pre-activation mainnet rows. It is not the platform headline.

## paid / verified

Paid tier only, and only on an active row: `is_active = 1 AND verified_tier IN ('BUILDER','PRO','MAX')` (`paid_listed_sql`). `EXPLORER` and `FREE` are not paid. An inactive `PRO` row is not paid.

Keys: `paid_covenants`, `verified_covenants`. `/status` and `/analytics` call `count_verified_covenants`. `/stats` summary uses the same string inside `platform_totals_select_sql`.

## Failure shape

`/status` leaves `tvl_kas`, `funded_at_deploy_kas`, `verified_balance_kas`, and the liveness triple null when that query fails. `/analytics` still substitutes `0` for several counts when a query fails. Do not read a zero there as a measured empty corpus. `/stats` puts `{"error": ...}` in `liveness` and null in `summary.verified_balance_kas` when the summary query fails.

## What this file does not claim

No live counter is copied in as an expected constant. The installed site can keep showing older numbers until a human installs this tree.
