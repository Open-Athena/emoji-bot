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

- **The plan:** `EXPLAIN QUERY PLAN` for `scanThreads`'s query shows `USING INDEX threads_pending`, with no bare `SCAN threads`. (SQLite words an index scan `SCAN threads USING INDEX threads_pending`.)
- **Rows read:** for that query, `meta.rows_read` is about the number of pending threads, not the table size. Check this in a test with a fixture of a few thousand threads, a handful pending, asserting the rows read.
- **In production:** `hccs-emoji-bot-usage` reads under 5M rows a day (`wrangler d1 insights hccs-emoji-bot-usage --timePeriod 1d`). Today it's about 45M.

## Outcome

Done on 2026-12-23 in the HCCS clone.

- **Migration** `migrations/usage/0004_threads_pending.sql` adds the partial index as specified. The planner uses it without `ANALYZE`, which D1 doesn't run on its own:
  - `scanThreads`'s query plans as `SCAN threads USING INDEX threads_pending`.
  - `status()`'s count plans as `SCAN threads USING COVERING INDEX threads_pending`.
  - The `pending` column fallback wasn't needed.
- **One predicate.** `src/collector.ts` now builds both queries from a single `PENDING_THREAD` string and exports them as `PENDING_THREADS` and `PENDING_THREAD_COUNT`, so the queries and the index can't drift apart and the tests run exactly what production runs.
- **Tests** (`tests/collector.test.ts`) use a fixture of 3,000 threads, 5 of them pending (3 never scanned, 2 with newer replies):
  - The plans, the 5 results in newest-reply order, and `status().pendingThreads` are asserted exactly.
  - Rows read are asserted with SQLite's `fullscanStep` counter, through node:sqlite's `StatementSync#stat`. A scan of n rows steps n - 1 times, so the test expects 4 steps with the index and 2,999 after dropping it.
  - `stat` exists in Node 26 but not in Node 22, which CI runs, so CI skips that one test and still checks the plan.
  - Both tests fail without the migration.
- **Checked against a real D1 once.** A local D1 (Miniflare) with the same shape, 5,000 threads and 5 pending, reported `meta.rows_read` 5,005 without the index and 5 with it. That run takes about a minute, too slow for the suite.
- **The other per-minute queries are left as they were.** In the 7-day insights, `scanThreads` read 339M of about 341M rows, roughly 17.7k per run. The refresh `due` query read 122 rows per run. `jobGaps` wasn't in the top 8. Every other query read under 400 rows per run.
- **Production** is pending. The criterion is checked after `pnpm workspace usage-migrate` and a deploy, on each deployment. The index works with old or new code, so the order doesn't matter.
