-- M35 — ingest diagnostic surface for /admin/ingestion-report.
-- Captures per-query error context that request_log.statusCode alone
-- could not represent (e.g. statusCode=503 could be GitHub 5xx, our
-- cache write failure, pool exhaustion, or per-key rate limit).
--
-- Both columns are NULL by default — existing rows + 2xx/3xx queries
-- remain NULL. error_kind is indexed because the "top error kinds"
-- aggregation groups by it; the WHERE error_kind IS NOT NULL filter
-- is used by the 7-day retention cron (success rows are kept longer).

ALTER TABLE request_log
  ADD COLUMN last_error TEXT NULL,
  ADD COLUMN error_kind VARCHAR(64) NULL;

ALTER TABLE request_log
  ADD INDEX idx_request_log_error_kind (error_kind, created_at);
