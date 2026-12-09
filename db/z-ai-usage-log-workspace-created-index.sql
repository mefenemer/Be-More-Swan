-- db/z-ai-usage-log-workspace-created-index.sql — index ai_usage_log (workspace_id, created_at).
--
-- Why: Admin → Workspaces → one workspace totals the workspace's AI cost for the last 30 days
-- (src/utils/admin-workspace-detail.ts: WHERE workspace_id = $1 AND created_at >= now() - 30 days, PR #1086).
-- ai_usage_log's only index is on session_id, so every open of a workspace read the whole table, which grows
-- with every AI call. Any other per-workspace, date-bounded read of ai_usage_log uses it too.
--
-- Run on BOTH databases. Additive and idempotent (IF NOT EXISTS). Partial: rows with no workspace are never
-- looked up by workspace.
--
-- ⚠️ ONE statement, on purpose: CREATE INDEX CONCURRENTLY can't run inside a transaction block, and db-migrate.mjs
-- sends a file as one query (several statements in one query are one implicit transaction). CONCURRENTLY builds the
-- index without locking ai_usage_log against the inserts every AI call makes. In the Neon SQL editor, run it on its own.
-- If a build is interrupted it can leave an INVALID index of this name. Then run DROP INDEX CONCURRENTLY
-- ai_usage_log_workspace_created_idx on its own and run this again (IF NOT EXISTS would otherwise skip it).

CREATE INDEX CONCURRENTLY IF NOT EXISTS ai_usage_log_workspace_created_idx ON ai_usage_log (workspace_id, created_at) WHERE workspace_id IS NOT NULL
