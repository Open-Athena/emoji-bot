# Public-channel custom emoji usage

Status: collector redesign in progress 2026-10-23 (see Collector below). The earlier local `pnpm usage backfill` (bot token, joined channels, JSON archive) is superseded. Decisions: read with a user token (no bot joins or announcements), cover all public channels including Slack Connect channels hosted by any org, include thread replies and inline emoji, and support arbitrary history lookback. Not to be advertised until coverage includes all messages.

## Collector

Runs inside the bot Worker on a per-minute cron; no laptop or GitHub Actions involvement, and data never leaves Cloudflare. Storage is a dedicated D1 database (`USAGE` binding), later bound read-only into the site Worker.

- **Auth**: a Slack user token (`SLACK_USER_TOKEN`, user scopes `channels:read`, `channels:history`, `users:read`, `team:read`). User tokens read any public channel without membership; bot tokens require joining, which announces the bot. Never request private-channel/DM user scopes.
- **Channels**: all public channels from `conversations.list` (including archived and Slack Connect), refreshed hourly. Store name, shared flags and host team; external authors/reactors are attributed to their team.
- **Coverage intervals**: per channel, a merged set of scanned `[oldest, latest]` message-ts intervals. Work requests are `(channels | all, latest, oldest)` jobs; the planner scans only the uncovered parts of each job's range, newest first, recording coverage after every history page. Interrupted runs resume where they stopped; extending lookback (another job further back, or a subset of channels) never re-fetches covered ranges.
- **Head and refresh**: each run extends every channel's coverage up to now, and hourly re-scans the trailing 3 days so recent reaction changes and deletions are picked up.
- **Threads**: a parent's `reply_count`/`latest_reply` queues the thread; `conversations.replies` re-runs only when `latest_reply` advances (or during refresh).
- **Rows**: messages (channel, ts, thread, author, author team, bot ID, subtype; no text), reactions (name, count, known users, first/last observed), inline emoji (name, count, parsed from rich-text blocks, falling back to `:name:` tokens). Identity resolution against the catalog happens at report time.
- **Budget**: about 40 Slack calls per run (Tier 3 is about 50 per minute); a 429 pauses collection until `Retry-After`.
- **Rescan**: `--rescan` jobs re-read their whole range regardless of coverage (picking up reaction/edit/deletion changes in older history), tracking their own per-channel progress so they are equally resumable.
- **Reporting**: the site Worker binds `USAGE` read-only-in-practice and serves `/api/usage` (report + per-channel coverage + collection progress) and `/api/usage/messages?emoji=` with per-request date/channel/actor/author filters; identities resolve against the current catalog (aliases fold into their target; emoji deleted from the catalog are not counted).
- **Control**: `pnpm usage -w WS enqueue [-c CHANNEL...] [-l LATEST] (-o OLDEST|all | -b DURATION) [-r]`, `status`, `run`, through the bot's bearer-protected `/usage/*` routes.

## Existing system

The Worker inventories custom emoji and publishes addition digests. `src/index.ts` has no Slack event receiver. Digest state remains separate from the new local usage archive. The app manifest already includes `channels:history` for thread workshopping, but not `channels:read` or `reactions:read` or event subscriptions. The snapshot importer uses history's embedded reaction summaries; live reaction events and richer reaction reads will require further configuration. Existing deployed leaderboards count contributors, not usage.

## Recommended first implementation

Build a bounded OA pilot with explicit public-channel selection and manual invitations. Ingest eligible human and bot usage, including Emoji Bot; no identity-specific exclusion belongs in the pipeline. Support per-view include/exclude controls for channels, actors, and target authors, with exclusions taking precedence. Actor filters apply to reactors for reactions and authors for inline use. A future authenticated `emoji.oa.dev` page should expose these controls and coverage information. Collection authorization remains separate from report filters: changing a view must not auto-join or collect another channel, and report exclusions must not discard collected data. Start with a local reaction snapshot CLI, then bounded thread/inline imports and live events. Retain 90 days of normalized detail; no automatic public dashboard or usage posts yet.

Never subscribe to or fetch private channels, DMs, or group DMs. The existing bot's DM permissions for staging/alerts do not authorize this collector to use them. Exclude Slack Connect/external shared channels in the pilot even when public; widening that boundary needs explicit review. Store no message bodies or snippets in the usage database or logs. Public-channel membership is not a reason to publish actor-level data publicly: reports stay operator-authenticated.

## Verified Slack contracts and coverage

| Purpose | Proposed official contract | Permission and limitation |
| --- | --- | --- |
| Inline creates and lifecycle | [`message.channels`] with `message_changed` and `message_deleted` subtypes | Bot `channels:history`; subscribe to the message event, not separately to its subtypes. |
| Reaction lifecycle | [`reaction_added`] and [`reaction_removed`] | Bot `reactions:read`; accept only message items. Actor is `event.user`, not the original item's author (`item_user`). |
| Public-channel validation/discovery | [`conversations.info`] and [`conversations.list`] with `types=public_channel` | Bot `channels:read`; listing a channel does not enroll the bot or grant its history. |
| Emoji catalog | [`emoji.list`] | Existing `emoji:read`; name-to-URL map includes `alias:target` values. |
| Reverse links | [`chat.getPermalink`] | Authenticated token required, no additional scope documented; supply channel and message timestamp, including for replies. |
| Optional later snapshots | [`conversations.history`] and [`reactions.get`] | Public history needs `channels:history`; reaction reads need `reactions:read`. Neither is an event audit log. |

Bot subscriptions are perspectival, not a workspace-wide firehose. Treat joined, approved public channels as the coverage boundary. The [Events API] permission model limits visibility to the authorizing identity; the history method explicitly restricts bot tokens to conversations the bot belongs to. A user token with public history access can read all public conversations, but that is a different authorization model, not a shortcut to enable here. No reuse of the inventory feature's undocumented user-session endpoints/cookies for usage collection.

An eventual all-public bot rollout would require explicit enrollment of every eligible channel, handling new channels and membership loss, and ongoing discovery/reconciliation. Do not claim full coverage based on scopes alone. Do not auto-join in the pilot or request join permissions. Reports include approved/joined channels, collection intervals, excluded channels, outages, and unresolved items. A gap is unknown, never a zero. Revalidate channel privacy/membership periodically and before serving details; pause on uncertain classification or access loss and suppress affected details. On conversion to private, purge that channel's retained usage and aggregates rather than continuing collection.

Historical thread coverage must be tested independently: [`conversations.replies`] documents thread pagination, but its live page does not provide a clear public-thread bot-token coverage guarantee. Do not promise a complete threaded import or introduce a user token to resolve that uncertainty in this phase.

## Metric definitions

- Inline occurrences: number of recognized custom emoji tokens in the latest accepted version of an eligible human or bot message. `:foo: :foo:` means two occurrences, one message use, and one distinct author for `foo`. Also expose distinct messages and distinct actors; never label occurrence totals simply as users or messages. Inline parsing is not yet implemented.
- Reactions present: one active reaction per `(team, channel, message_ts, delivered_reaction_name, actor)`. Count the reacting actor, not the target author. Keep this separate from inline occurrences; no default combined score.
- Clicks per message: per emoji, a histogram of messages by that emoji's reaction tally (aliases on one message summed; bot reactors dropped when bots are hidden). Slack exposes only current tallies and actor lists, never when each reaction was added, so this is a snapshot shape, not a timeline; per-reaction timing needs live `reaction_added` events.
- Reaction activity: observed adds and observed removals by their event time, with re-adds representing new activity. These are not the same as reactions currently present. Unknown pre-pilot state remains unknown; an unmatched remove does not create a negative current count or a fabricated add.
- Inline time series: latest-version occurrences grouped by original message creation day in UTC. Edits restate the original bucket; deletions remove it. This is a restatable content series, not an immutable record of typing activity. Do not attribute an edit's added token to the edit day under this metric.
- Reaction time series: separate observed add/remove daily series, plus current-present totals. Never date a reaction using its target message's creation timestamp.
- Optional solo classification: an inline message containing only emoji tokens and whitespace, versus mixed text, with a documented parser definition. Defer it initially. "Big emoji" is client rendering behavior, not a reliable event field; do not infer a measured display size from token count.

Use a tested Slack-content parser, not a regex over serialized payload JSON. For the pilot, parse top-level message `text` outside code spans/blocks and links, recognizing only catalog-backed custom shortcodes. Do not traverse fallback text, unfurls, attachments, or blocks as additional copies of the same content. Declare rich-text-only/unsupported payloads as a coverage limitation and count/report them diagnostically without retaining their bodies. Unicode emoji are out of scope.

## Aliases and catalog changes

Retain the shortcode Slack delivered, a canonical resolved target, and the catalog snapshot/version used for classification. Resolve alias chains with cycle/missing-target detection; unresolved names remain pending/unknown, not silently canonicalized. Refresh the catalog on a bounded schedule and on unknown names with throttling. Preserve old snapshots so deleted names and renamed/replaced assets do not rewrite past attribution. Names are not stable asset IDs: record catalog generations and do not silently merge a deleted/recreated name. Aliases resolving to standard Unicode remain distinguishable from custom-image usage and are excluded from the default custom-image leaderboard.

Default emoji leaderboards group by canonical identity within its recorded generation; an alias breakdown is available without adding aliases twice. Slack may normalize an alias before delivery, so the delivered name is not proof of the exact shortcode the person originally typed. Reaction state keys use the delivered name; uncertain alias spelling transitions require reconciliation, not blind decrements of a different key.

## Ingestion and persistence proposal

Use a separate usage coordinator/storage boundary rather than extending the digest's serialized blob. A proposed workspace-scoped SQLite-backed Durable Object keeps the pilot bounded and transactionally updates normalized state; this is an architecture proposal, not a binding/migration change in this task. KV is not the authoritative counter or deduplication store.

Proposed tables:

- `coverage`: team/channel IDs, public/shared classification, membership, approval, start/end intervals, last validation, and gap reason.
- `events`: unique `(team_id, event_id)`, event kind/time, received time, processing status, and normalized identifiers only; no raw message text. Keep deduplication records for the full detail window.
- `messages`: primary key `(team_id, channel_id, message_ts)` with author, thread timestamp, version timestamp, deletion/exclusion flags, parser version, normalized emoji multiset, and optional cached permalink.
- `reactions`: primary key `(team_id, channel_id, message_ts, delivered_name, actor_id)` with latest transition time/state, canonical identity, and observation provenance. Keep inactive tombstones for the retained window.
- `catalog`: versioned name/target/image mappings; `daily_usage` is a rebuildable materialization keyed by date, channel, emoji identity, actor, and metric. Index message/reaction tables for emoji-to-message reverse lookup.

Add a future `/slack/events` route before the current operator bearer gate, with independent Slack signature verification, expected app/team validation, and signed URL verification. Follow [Slack request verification]: verify the raw body, HMAC signature, timestamp freshness, and use a constant-time comparison. Do not expose existing operator routes through this exception. Secrets and request bodies must not appear in logs.

Validate public allowlist eligibility before retaining normalized usage. Reaction references may arrive before their target message: hold identifiers only, then resolve target eligibility through an allowed public-channel read; do not publish counts while author/bot status is unknown. Drop unsupported file/file-comment reaction items. Unknown channels are discarded, not fetched speculatively.

Persist an accepted normalized event durably before acknowledging within Slack's three-second deadline; background processing must resume after crashes. Failed persistence returns an error so Slack can retry. Standard [Events API] retries can duplicate deliveries and are finite; delivery is best-effort, not guaranteed complete. Deduplicate by event ID, not retry headers, and update event status, entity state, and aggregate deltas in one transaction. Monitor delivery lag, queue depth, retries, failures, gaps, and `app_rate_limited` signals; do not interpret a quiet receiver as proof of zero usage.

## Mutation and ordering rules

For [`message_changed`], update the entity identified by nested `message.ts`, not the edit wrapper timestamp. Compare message revision timestamps and atomically replace the stored multiset, applying only the exact aggregate difference. Keep author attribution from the message, not an editor. A repeated edit with no token changes has no count effect. For [`message_deleted`], use `deleted_ts`, remove inline contributions and active reaction contributions, suppress reverse links, and retain a minimal tombstone so a late create/edit cannot resurrect the message. Purge deleted actor-linked activity detail; rebuild affected activity buckets and describe the resulting series as restated.

For reactions, reduce adds/removes by event timestamp per reaction key, not delivery order. An older add cannot overwrite a newer removal; removal-before-add leaves an inactive tombstone. A genuinely newer re-add activates the key again. Activity rows are event-deduplicated separately from current state. Compare Slack timestamps without floating-point precision loss; ties or conflicting payloads mark an item uncertain and schedule a bounded reconciliation rather than guessing. Entity tombstones dominate late reaction events on deleted messages.

Do not increment totals directly from every callback. Replays and crash recovery must produce the same normalized rows and totals. Current-state reconciliation can correct snapshots but cannot reconstruct missing reaction activity or edit history. Honor HTTP 429 `Retry-After`, paginate with returned cursors, check `ok`, and bound retries with backoff. Permission/access errors pause collection and create a visible coverage gap, not an infinite retry loop.

## Prevent digest feedback

Prevent digest feedback in a view, not by dropping evidence during ingestion. A saved view may exclude Emoji Bot's actor and target-author identities, or exclude the digest channel; another view may include all of them. Use stable user/bot IDs, never customized sender names. CLI reports are unfiltered by default; exclusions are explicit and reusable across identities, not a special case for this app. Actor filters do not implicitly exclude reactions by eligible actors on someone else's messages; target-author filters are independent. Future web controls must preserve this distinction and keep collection scope separate. Unknown attribution remains unknown, never assigned to the target author.

## History is a separate product

Reaction snapshot backfill is the first implemented milestone. It requires explicit public channel IDs and a date range within the last 90 days (default last 30), records provenance `historical_snapshot`, and replaces each observed message's reaction snapshot rather than adding counts again. A complete scan removes missing messages within its scanned range; failed scans do not overwrite the archive. Writes use a private temporary file and atomic rename. Concurrent imports into one archive are not supported. Current imports cover top-level history only and explicitly report threads as not imported. Resumable page checkpoints and event/import reconciliation remain future work. [`conversations.history`] supplies surviving accessible messages, not deleted content or earlier revisions.

Keep three clocks distinct: target message creation time, `firstObservedAt`/`observedAt` for our snapshot, and actual reaction event time when live events are added. A graph grouped by message creation date is valid if clearly labeled as reactions currently present on messages from that date; it is not reaction activity on that date. First-observed time is an upper bound on when an already-present reaction was added, not its creation timestamp. The first milestone stores this per message/delivered reaction name and image identity, not yet per reacting actor. Replacements use the catalog asset identity available at observation; an old message does not prove the historical asset used when the reaction was added.

Historical [`reactions.get`] results contain counts and user IDs, but the users array may be incomplete even when the count is larger; `full=true` is not a guarantee of complete actor attribution. The response has no per-reaction add timestamps. Store snapshot totals separately from known actor subsets, with observation time and unknown event dates. Never invent missing users, build a complete historical actor leaderboard from that subset, or put historical reactions into daily buckets using message dates. Retention/access restrictions and missed removals further limit reconstruction.

## Reports and acceptance

Proposed CLI commands are `usage summary`, `usage series`, `usage leaderboard`, and `usage messages`, each requiring workspace, date range, metric, and optional channel/emoji/actor filters. JSON is the canonical report shape; CSV is an export. Emoji rankings and actor rankings show counts, distinct messages/actors where applicable, metric definition, coverage intervals, gaps, and snapshot/live provenance. Default ranking window is the last seven complete UTC days; ties sort by stable identity. No user tags in rendered Slack output if posting is added later.

Reverse lookup returns paginated message references with channel, actor, delivered/canonical emoji, count or reaction state, event/creation time as appropriate, and cached [`chat.getPermalink`] URLs. Deleted/inaccessible items show unavailable status rather than promising a working link. Display names are optional cached `users:read` enrichment, never identity keys. Purge expired detail, events, tombstones, links, and derived aggregates together after 90 days; do not advertise all-time totals beyond retained evidence. Actor erasure must also rebuild affected aggregates.

Before enabling a future pilot, require exact-state reducer tests for repeated callbacks, retry/crash replay, edit deltas, deletion-before-create, removal-before-add, newer re-adds, alias chains/cycles/recreation, unknown names, thread replies, repeated inline tokens, code/link exclusion, bot digest posts with customized names, human reactions to digest posts, private/DM/shared/unknown channel rejection, and expired data. Verify report fixtures by exact structured equality and prove aggregate rebuild equals incremental state. Test signed ingress rejection and durable acknowledgment failure. Use an explicitly approved public test channel to verify actual subscribed payloads and target resolution before expanding; no private staging DM collection.

Implementation requires a separate approval checkpoint for the proposed `channels:read`, `channels:history`, and `reactions:read` grants, app reinstall, signing secret, event subscriptions, storage migration, retention policy, and deployment. This documentation change performs none of those actions.

[`message.channels`]: https://docs.slack.dev/reference/events/message.channels/
[`reaction_added`]: https://docs.slack.dev/reference/events/reaction_added/
[`reaction_removed`]: https://docs.slack.dev/reference/events/reaction_removed/
[`message_changed`]: https://docs.slack.dev/reference/events/message/message_changed/
[`message_deleted`]: https://docs.slack.dev/reference/events/message/message_deleted/
[`conversations.info`]: https://docs.slack.dev/reference/methods/conversations.info/
[`conversations.list`]: https://docs.slack.dev/reference/methods/conversations.list/
[`conversations.history`]: https://docs.slack.dev/reference/methods/conversations.history/
[`conversations.replies`]: https://docs.slack.dev/reference/methods/conversations.replies/
[`reactions.get`]: https://docs.slack.dev/reference/methods/reactions.get/
[`emoji.list`]: https://docs.slack.dev/reference/methods/emoji.list/
[`chat.getPermalink`]: https://docs.slack.dev/reference/methods/chat.getPermalink/
[Events API]: https://docs.slack.dev/apis/events-api/
[Slack request verification]: https://docs.slack.dev/authentication/verifying-requests-from-slack/
