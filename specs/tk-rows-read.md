# Count D1 rows read per cron run and request in production, with `tk-cfw`

**Update from the tk session, 2026-12-27:** the pin below is now `f61e2c3`, the newest `dist`. Pin every tk package at that one commit. `tk-cfw` is unchanged from `e66c310`.

From the tk session, 2026-12-27.

## Context

`specs/done/threads-pending-index.md` cut the usage database's reads from ~45M rows a day to ~0.3M. The pending-threads scan had been reading 17,713 rows every minute. The plan test now holds that query to its index. But nothing in production would notice the next query to go that way: a new one, or a plan that changes as the tables grow.

tk now has a shared meter for this, [`tk-cfw`'s `rows-read`][readme], lifted from crashes:

- `meterCronRowsRead(scheduled, { bindings, budget })`: a cron run over its budget is logged as one line of JSON, with each query's SQL and count. Work deferred with `ctx.waitUntil` counts too. `budget` gets the controller, so the usage collector's cron can have its own;
- `meterRowsRead(fetch, { bindings, budget })`: the same per request, plus an `X-D1-Rows-Read` header on every response;
- an optional binding the env lacks (`USAGE?`) is skipped;
- a result without `meta` counts as 0 rows. That's `tests/d1.ts`'s `node:sqlite` D1, so tests that go through a metered handler keep working.

The Durable Object (`DigestCoordinator`) keeps its state in Durable Object storage, not D1, so there's nothing to meter there.

## Steps

1. At the repo root:
   ```bash
   pnpm add "https://github.com/hudcostreets/tk#f61e2c36805da86604c382e7e1805ce69ff23e44&path:/js/packages/tk-cfw"
   ```
   `f61e2c3` was the newest `dist` (2026-12-27); `tk-cfw` is the same in later ones bar a README line. The code is shared with OA's deployment, which gets the meter on its next deploy from `main`.
2. In `src/index.ts`, turn the default export's `scheduled` and `fetch` into named functions, `handleScheduled` and `handleFetch` (unchanged inside; not `fetch`, which would shadow the global), and wrap them:
   ```ts
   import { meterCronRowsRead, meterRowsRead } from 'tk-cfw'

   /** Rows one usage-collector run may read. Since the threads index, a run reads ~225 rows on average (the refresh `due`
    *  join ~120, the users upsert most of the rest); the old thread scan read 17,713. */
   const USAGE_TICK_BUDGET = 2_000

   export default {
     scheduled: meterCronRowsRead(handleScheduled, {
       bindings: ['USAGE'],
       budget: ({ cron }) => (cron === USAGE_CRON ? USAGE_TICK_BUDGET : 50_000),
     }),
     fetch: meterRowsRead(handleFetch, { bindings: ['USAGE'] }),
   } satisfies ExportedHandler<Env>
   ```
   *Done:* the budget lives beside `USAGE_CRON` in `src/collector.ts`, as `USAGE_TICK_BUDGET` and `cronRowsBudget`, so tests use production's numbers (Node can't load `src/index.ts`: it imports `cloudflare:workers` and a `.wasm`). The inner handlers aren't exported. `fetch` allows `/usage/status` 400k (`fetchRowsBudget`): it counts every channel's messages, ~134k on HCCS (found by oa-emoji).

   Collector backfills (`/usage/run`, a job with `rescan`) read more by design, as do jobs enqueued by `/usage/jobs`. They run in the same minutely cron. If a backfill trips the budget, raise it only while a job is queued. Or pass `over` a callback that skips the log when the run reports backfill progress. Pick whichever is simpler once you see one.
3. `site/worker/index.ts`: `export default { fetch: meterRowsRead(handler, { bindings: ['AUTH_DB', 'USAGE'] }) }`, where `handler` is today's `fetch`, with its `try`/`catch`. Measure before setting a budget. Deploy with the default 50k, load the usage page over its widest range, read `X-D1-Rows-Read` in DevTools, and set the budget at about 3× that.
   *Done:* wrapped (`handleFetch`). Measured on HCCS, 2026-12-31, signed in (`X-D1-Rows-Read`):

   | Request | Rows read |
   |---|---:|
   | `/api/data` | 1 |
   | `/api/users` | 1,750 |
   | `/api/usage` (all time: the usage page's default) | 312,368, then 178,963 |
   | `/api/usage?since=2026-12-01` | 90,673 |
   | `/api/usage/messages?emoji=heart` | 178,604 |

   The first `/api/usage` was over the 50k default, and its log line gave each query's count: reactions ⋈ messages 153,514; the collector status's per-channel `COUNT(*)` of messages 133,643; inline emoji ⋈ messages 24,202; the rest under 1k. The site never showed those message counts, so `status(db, { messageCounts: false })` now leaves them out for it (`/usage/status` keeps them). The rest is the usage report itself: it reads every reaction and inline emoji in its range, and the range doesn't narrow the scan much (a month still reads half). Budget: 600k for `/api/usage*`, 10k for everything else (`rowsBudget`).
4. **Workers Logs:** check that both Workers' wrangler configs have `[observability] enabled = true`, so the over-budget lines are kept. Add it if not.
   *Done:* the bot's config already had it; `cli/site.ts` now writes it into the site's.
5. **Tests:** add one that runs a collector tick through the metered `scheduled`, with the `tests/d1.ts` database, and checks that no over-budget report fires. Pass `over` to collect reports instead of logging. The fake reports no `rows_read` (0 rows), so this checks the wiring, not the counts. Counts stay with the existing plan tests (`plan`, `scan`).
   *Done:* `tests/collector.test.ts`, "a run through `tk-cfw`'s rows-read meter…": a job fill and an hourly refresh, through `meterCronRowsRead` with `cronRowsBudget`, write the same rows and make the same Slack calls as unmetered runs, and report nothing.
6. Type check, `pnpm test`, deploy (HCCS, and OA's when it next deploys). Look at a day of logs: expect no `d1 rows read over budget` lines.

## Open

- `/api/usage*` reads ~179k rows per page view, filter change or emoji drilldown (each is a new request). The collector reads ~250k a day. Options: an index on `ts` for `reactions` and `inline_emoji`, so a range reads only its rows; an isolate memo of the range's rows, like `latestCatalog`'s, so filter changes reuse them; per-day rollups, so all-time reads days × emoji, not every reaction.

## Acceptance criteria

- The bot's `scheduled` and `fetch` and the site Worker's `fetch` are metered.
- A day in production with no over-budget log lines, or each cause found and noted here.
- This spec moved to `specs/done/`.

[readme]: https://github.com/hudcostreets/tk/tree/main/js/packages/tk-cfw#rows-read
