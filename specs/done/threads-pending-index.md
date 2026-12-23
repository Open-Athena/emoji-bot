# A partial index for pending threads, so the per-minute collector stops reading the whole `threads` table

From the tk session (`~/c/hccs/tk`), 2026-12-23, while tracing HCCS's Cloudflare bill. The 7-day D1 insights are in `~/c/hccs/tk/tmp/cf-spend/emoji-usage-insights-7d.json`.

## Context

HCCS's `hccs-emoji-bot-usage` database read 1.4B rows in 30 days, from 1.35M queries.

Most of it is `scanThreads` (`src/collector.ts:293`, since `e1886cb`), on the per-minute cron:

```sql
SELECT channel, thread_ts FROM threads WHERE scanned_reply IS NULL OR scanned_reply < latest_reply
ORDER BY latest_reply DESC LIMIT 100
```

No index serves a comparison between two columns, so each run reads every row of `threads` (about 18k) to find the few pending ones. `status()` (`collector.ts:392`) counts the same predicate, on request.

The code is shared with OA's deployment (remotes `l` and `o`), so the fix helps both.

## Requirements

- **Add a migration, `migrations/usage/0004_threads_pending.sql`,** with a partial index whose `WHERE` is the queries' predicate, written identically:

  ```sql
  CREATE INDEX threads_pending ON threads (latest_reply DESC)
    WHERE scanned_reply IS NULL OR scanned_reply < latest_reply;
  ```

  - SQLite uses a partial index only when the query's `WHERE` implies the index's. A term written the same way does.
  - Rows leave the index when `scanThread` sets `scanned_reply = latest_reply` (`collector.ts:217`), so it holds only pending threads.
  - If the planner won't use it, fall back to a `pending INTEGER` column kept up to date by the two writes (`:130` and `:217`), with an index on `(pending, latest_reply)`.
- **Look at the other per-minute queries while there:**
  - the refresh `due` query, which joins `channels` and `coverage`;
  - `jobGaps`, which reads every channel and the coverage on each iteration of `runJobs`'s loop.

  Measure their rows read per tick before changing anything.

## Acceptance criteria

- **The plan:** `EXPLAIN QUERY PLAN` for `scanThreads`'s query shows `USING INDEX threads_pending`, with no `SCAN threads`.
- **Rows read:** for that query, `meta.rows_read` is about the number of pending threads, not the table size. Check this in a test with a fixture of a few thousand threads, a handful pending, asserting the rows read.
- **In production:** `hccs-emoji-bot-usage` reads under 5M rows a day (`wrangler d1 insights hccs-emoji-bot-usage --timePeriod 1d`). Today it's about 45M.
