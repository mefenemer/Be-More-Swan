-- db/z-audit-logs-goal-optimizer-index.sql — index the goal optimizer's audit rows (goals that correct themselves).
--
-- Why: the nightly optimizer (netlify/functions/autonomous-goal-optimizer.ts, adjustedSince) adjusts an
-- assistant at most once in 20 hours, and finds out by reading its AUTONOMOUS_OPTIMIZE audit row. audit_logs
-- had no index beyond its primary key and is append-only (db/audit-log-immutability.sql), so that check read
-- the whole platform audit table once per off-track assistant, every night, inside a 12-minute budget.
-- Partial: only the optimizer's own rows, so the index stays tiny however large audit_logs grows.
--
-- Run on BOTH databases. Additive and idempotent (IF NOT EXISTS). Until it is applied the check is slow but correct.
--
-- ⚠️ ONE statement, on purpose: CREATE INDEX CONCURRENTLY can't run inside a transaction block, and db-migrate.mjs
-- sends a file as one query (several statements in one query are one implicit transaction). CONCURRENTLY builds the
-- index without locking audit_logs against the inserts every audited action makes. In the Neon SQL editor, run it on
-- its own. If a build is interrupted it can leave an INVALID index of this name. Then run DROP INDEX CONCURRENTLY
-- audit_logs_autonomous_optimize_idx on its own and run this again (IF NOT EXISTS would otherwise skip it).

CREATE INDEX CONCURRENTLY IF NOT EXISTS audit_logs_autonomous_optimize_idx ON audit_logs (resource_id, created_at) WHERE action_type = 'AUTONOMOUS_OPTIMIZE'
