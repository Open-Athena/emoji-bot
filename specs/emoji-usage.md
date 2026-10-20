# Public-channel custom emoji usage

Status: optional future proposal, not implemented. Official Slack documentation checked live on 2026-10-16. This spec authorizes no collection, token/scope changes, channel joins, or deployment. Cloudflare token handoff is separate work.

## Existing system

The Worker currently inventories custom emoji and publishes daily/weekly addition digests. `src/index.ts` exposes authenticated operator routes; it has no Slack event receiver. `src/bot.ts` wraps official bot APIs; `src/coordinator.ts` serializes digest state in a Durable Object, while KV holds snapshots/session state. `manifest.json` has `emoji:read`, `users:read`, posting scopes, and DM scopes, but no public-channel history/read or reaction-read scopes and no event subscriptions. Existing leaderboard code concerns emoji contributors, not usage. Keep these features and their state independent.

## Recommended first implementation

Build a forward-only OA pilot for at most five explicitly approved public channels, with manual bot invitations and a recorded start time per channel. Collect human-authored inline custom emoji and human reactions on eligible human messages, including new thread replies delivered as events. Exclude all bot-authored target messages initially. Offer authenticated read-only JSON/CSV reports and a local CLI, not a new public dashboard or automatic Slack stats posts. Retain 90 days of normalized usage and detail; show the exact retention and coverage window. Leave HCCS, workspace-wide enrollment, historical imports, rendered-size classification, and automated leaderboards for separate approval.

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

- Inline occurrences: number of recognized custom emoji tokens in the latest accepted version of a human message. `:foo: :foo:` means two occurrences, one message use, and one distinct author for `foo`. Also expose distinct messages and distinct actors; never label occurrence totals simply as users or messages.
- Reactions present: one active reaction per `(team, channel, message_ts, delivered_reaction_name, actor)`. Count the reacting actor, not the target author. Keep this separate from inline occurrences; no default combined score.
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

Exclude our bot by stable bot user/app/bot IDs, not customized sender names: `postMessage` deliberately varies `username`. Include imported weekly OPs, daily replies, historical backfill posts, and any future statistics posts in an explicit `(team, channel, ts)` exclusion registry seeded from digest state and reviewed backfill metadata. Reject their inline tokens and all reactions targeting them, even reactions by humans. The pilot's broader all-bot-target exclusion provides defense in depth; never exclude the entire public digest channel, where ordinary human usage is still eligible. Resolve unknown target identity before counting, and retract any provisional counts if later identified as excluded.

## History is a separate product

No backfill in the pilot. A later bounded import would have an explicit channel/date range, dry run, resumable checkpoints, provenance `historical_snapshot`, and a fixed live/import boundary to prevent double counting. [`conversations.history`] provides surviving accessible messages, not deleted content or prior revisions; verify thread access separately. Rate limits depend on app distribution class, so inspect current method contracts before estimating import cost.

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
