-- Rescan jobs re-read their whole range regardless of coverage, tracking their own per-channel progress.
ALTER TABLE jobs ADD COLUMN rescan INTEGER NOT NULL DEFAULT 0;
CREATE TABLE job_progress (
  job_id INTEGER NOT NULL,
  channel TEXT NOT NULL,
  low TEXT NOT NULL,
  PRIMARY KEY (job_id, channel)
);
