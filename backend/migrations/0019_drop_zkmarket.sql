-- Retire the two ZK Market tables (app.zkmarket_jobs, app.zkmarket_proofs).
--
-- WHY. The proving-job service that owned them was removed on 2026-08-22 (commit eb1326d) and
-- the on-chain proof covenant kinds that fed them were deleted on 2026-09-07. Since then no code
-- path has read or written either table: the admin console exposure budget declared them dead
-- and its scan of backend/src corroborated that on every run. A landed migration is never
-- edited, so 0007_zkmarket.sql stays as history and this migration retires what it created.
--
-- Idempotent (IF EXISTS), because the #[sqlx::test] harness applies every file twice per test
-- database. Every object is app.-qualified, per the rule in 0001_schema.sql. The proofs table
-- goes first: it keyed on the jobs table by convention (job_id), so the dependent side leaves
-- before the side it depended on, even though no foreign key was ever declared between them.
DROP TABLE IF EXISTS app.zkmarket_proofs;
DROP TABLE IF EXISTS app.zkmarket_jobs;
