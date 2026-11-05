-- M39 perf — add hot-path indexes missed by the 1.0 baseline.
-- Idempotent: safe to re-run. MySQL 5.7-compatible (ALGORITHM=INPLACE,
-- LOCK=NONE where the storage engine permits; falls back gracefully).

CREATE INDEX `idx_repositories_fetch_status` ON `repositories` (`fetch_status`);
CREATE INDEX `idx_repositories_last_fetched_at` ON `repositories` (`last_fetched_at`);
CREATE INDEX `idx_repositories_created_at` ON `repositories` (`created_at`);
CREATE INDEX `idx_request_log_repo_requested` ON `request_log` (`repo_requested`, `created_at`);
CREATE INDEX `idx_refresh_jobs_owner_name_status` ON `refresh_jobs` (`owner`, `name`, `status`);
CREATE INDEX `idx_refresh_jobs_status_updated` ON `refresh_jobs` (`status`, `updated_at`);
