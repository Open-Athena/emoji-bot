# Event-driven emoji refresh, and an OAuth-only distributable mode

Status: proposal, not implemented. Drafted 2026-10-23 in the HCCS clone; shared code, so it gets cherry-picked between `~/c/oa/emoji` and `~/c/hccs/emoji` like any other change. Part A is the near-term work. Part B is an optional later mode that nobody needs yet.

## Current behavior

The cron (`deployments/<ws>.json` `cron`, currently hourly at `:07`) calls the `DigestCoordinator` Durable Object's `/run`. The run:

1. Checks that the bot token and the session credentials both belong to `SLACK_TEAM_ID`.
2. Fetches the full `emoji.adminList` table, every page at 100 per page, with no `stopBefore`.
3. Writes a dated snapshot to KV.
4. Calls `syncDigest`, which posts or edits the weekly thread and its per-day replies.

`syncDigest` needs the complete table. It marks a stored emoji `deleted` when its name is no longer live, and `replaced` when the name is live under a different `created:name` key. Almost every hourly run finds nothing new and spends about one `adminList` call per 100 emoji.

## Part A: `emoji_changed` triggers the refresh

### Slack contract

- [`emoji_changed`] is a workspace-level Events API event that needs only the existing bot scope `emoji:read`. The bot doesn't have to be in any channel.
- **Subtypes:**
  - `add`: carries `name` and `value`, where `value` is an image URL or `alias:<target>`.
  - `remove`: carries `names`, an array that includes aliases removed alongside their target.
  - `rename`: carries `old_name`, `new_name` and `value`. Slack documents it, but verify it still fires.
- **Not in the payload:** the actor who made the change. The event says *what* changed, not *who*, so attribution still comes from `adminList`.
- **Delivery:**
  - The app must answer with a 2xx within 3 seconds. Otherwise Slack retries up to 3 times, adding `X-Slack-Retry-Num` and `X-Slack-Retry-Reason` headers.
  - If failures persist, Slack disables event delivery for the app. Events are therefore a latency improvement, not a guarantee.
- **Authentication:** each request carries `X-Slack-Signature` and `X-Slack-Request-Timestamp`. Verify them with HMAC-SHA256 over `v0:<ts>:<raw body>`, keyed by the app's signing secret. Reject requests whose timestamp is more than 5 minutes off.
- **URL verification:** when the request URL is saved, Slack sends a `url_verification` challenge. The Worker must already be deployed with its signing secret before the manifest is updated.

### Design

1. **New route `POST /slack/events`:**
   - It sits outside the `TRIGGER_KEY` gate in `src/index.ts` and is authenticated by the Slack signature instead.
   - It answers `url_verification` with the challenge.
   - For `event_callback` / `emoji_changed`, it forwards a small "dirty" notice to the coordinator and returns `200` right away.
   - It ignores other event types with a `200`, and logs them.
2. **Debounce in the coordinator:**
   - On a dirty notice, the Durable Object records the event in storage: subtype, names and receive time. If no alarm is set, it sets one for `now + EVENT_DEBOUNCE_S` (default 60s).
   - The alarm runs the same serialized `/run` path as the cron.
   - Bulk uploads (someone adding 20 emoji in a minute) therefore produce one refresh and one set of Slack edits, not 20.
   - Retried deliveries are harmless because the work is "refresh", not "apply delta".
3. **Cron becomes reconciliation:** default it to daily (for example `7 9 * * *`) instead of hourly. It is still needed:
   - to catch missed or disabled event delivery;
   - to notice a dead session cookie when nobody is adding emoji;
   - to keep the daily KV snapshot cadence.

   Removing the cron entirely isn't recommended. The fallback alert (DM to `ADMIN_USER_ID`) only fires from a run, and a quiet workspace would never trigger one.
4. **Manifest:**
   - Add `event_subscriptions.request_url` = `<workerUrl>/slack/events` and `bot_events: ["emoji_changed"]`.
   - The request URL is per deployment, so the CLI should render the manifest from `deployments/<ws>.json`: a `pnpm manage -w <ws> manifest` subcommand that writes it to stdout, rather than committing a workspace URL.
   - The committed `manifest.json` stays as a template with no `event_subscriptions`, or with a placeholder that the subcommand replaces.
5. **New secret:** `SLACK_SIGNING_SECRET` in `.dev.vars.<ws>`, synced with the other Worker secrets. Without it, `/slack/events` returns `404`, so deployments that haven't enabled events behave as they do today.

### Targeted lookups: optional, phase A2

A full table scan per debounced event is probably fine at OA and HCCS sizes, a few thousand emoji at most. Do A2 only if the scan cost shows up in Worker CPU time or Slack rate limits.

- **`add`:**
  - Use `adminList(creds, stopBefore = <max created in last snapshot>)`. It is already sorted `created desc` and stops on the first page in the common case.
  - Patch the new rows into the last snapshot rather than refetching everything.
- **`remove`:** no Slack call at all. Drop `names` from the last snapshot. `syncDigest` then marks them `deleted`, or `replaced` if a later `add` re-uses the name.
- **`rename`:** treat as remove of `old_name` plus add of `new_name`, after checking how `adminList` reports `created` for a renamed emoji.
- **Reconciliation:** the daily cron still does a full scan and overwrites the patched snapshot, so drift self-heals within a day.
- **Not needed:** `emoji.list` diffing. The event payload already names what changed. `emoji.list` stays only as the no-session fallback.
- **Unverified:** whether `emoji.adminList` accepts a name filter (the `/customize/emoji` search box suggests something like a `queries` parameter). If it does, `add` could fetch exactly the named rows. Verify against a live session before relying on it, since the endpoint is undocumented.

### Tests

- Signature verification:
  - a good signature passes;
  - a bad signature, a timestamp more than 5 minutes off, or a missing header each return `401`;
  - the raw body is what gets signed.
- `url_verification` echoes the challenge.
- Debounce:
  - N dirty notices inside the window produce exactly one `/run`;
  - a notice arriving during a run schedules exactly one follow-up.
- With A2, snapshot patching for each subtype: assert the exact resulting table, not membership.

## Part B: OAuth-only distributable mode (later)

Goal: a build that any workspace can install from a public distribution link with no session cookie, accepting reduced features. Publishing via "Manage Distribution" needs no Slack review; only a [Slack Marketplace] listing does, and Marketplace forbids undocumented endpoints and session tokens anyway.

### Features by credential

| Feature | Bot OAuth only | With session cookie (sq) |
| --- | --- | --- |
| New emoji feed | Yes, from `emoji_changed` `add` | Yes |
| Added date | Event receive time, going forward only | `created` from `adminList` |
| Added by | No | Yes |
| Deletions / renames | Yes, from events | Yes |
| History backfill | No; `emoji.list` has no dates | Yes |
| Leaderboard / contributor stats | No | Yes |
| Avatar emoji upload / CRUD | No | Yes (`emoji.add` / `emoji.remove`) |
| Enterprise Grid | `admin.emoji.list` gives creator and date with an org-admin token; out of scope | — |

### Shape

- **Multi-tenant install:** the OAuth v2 install flow (`/slack/install`, `/slack/oauth_redirect`) stores per-team bot tokens. Today's design is one Worker per workspace with secrets in `.dev.vars.<ws>`. Multi-tenant means a team-keyed token store, with Durable Objects keyed by team ID rather than channel, plus per-team config (channel, week start, presentation) set through a slash command or App Home instead of `deployments/<ws>.json`.
- **Session as an optional per-team upgrade:** a team whose operator supplies a `d` cookie gets the right-hand column. Collecting browser cookies through a hosted multi-tenant app is a much heavier trust and security ask than self-hosting. It probably stays self-host-only, which makes B a separate deployment flavor rather than one app with a toggle.
- **Data model:** without `created` and `user_id`, rows are `{name, value, first_seen}`. `syncDigest` and the formats in `src/formats.ts` need a variant that renders without contributor grouping.

### Recommendation

Do A now; it benefits both existing deployments. Defer B until there's a workspace that wants the bot without self-hosting. Even then, consider just documenting the self-host path (this repo plus `deployments/<ws>.json`) first, since it keeps attribution.

[`emoji_changed`]: https://docs.slack.dev/reference/events/emoji_changed
[Slack Marketplace]: https://docs.slack.dev/slack-marketplace/slack-marketplace-app-guidelines-and-requirements
