-- Threads with replies not yet scanned, newest first. `scanThreads` and `status` filter with this exact predicate, which
-- SQLite needs in order to use a partial index; a scanned thread (`scanned_reply = latest_reply`) drops out of it.
CREATE INDEX threads_pending ON threads (latest_reply DESC)
  WHERE scanned_reply IS NULL OR scanned_reply < latest_reply;
