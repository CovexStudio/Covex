-- Aggregate age from creation, so retries cannot reset a stuck item's clock.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '2s';
SELECT json_build_object(
    'observed_at', floor(extract(epoch FROM statement_timestamp()))::bigint,
    'worker_backlog', count(*),
    'reconcile_required', count(*) FILTER (WHERE status = 'reconcile_required'),
    'oldest_pending_seconds', coalesce(floor(extract(epoch FROM statement_timestamp() - min(created_at)))::bigint, 0)
)
FROM app.market_settlement_outbox
WHERE status <> 'finalized';
COMMIT;
