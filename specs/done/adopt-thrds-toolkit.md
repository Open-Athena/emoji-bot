# Adopt the `@open-athena/thrds` TS toolkit

Status: done (2026-12-11). Emoji-bot's Slack plumbing runs on [`@open-athena/thrds`][thrds] (`ts-dist` `6b342fa` = `0.2.0-dist.5a0cd26`): transport through `SlackClient`, weekly threads through `syncSlots`, the pinned leaderboard through `upsert`, badged sender avatars through `/avatar` + `/kv`. Domain logic (emoji history, `seen`/`since`, rendering, presentation, week rules, reposting) stays here. The thrds session's original proposal is this file's first commit; this version describes what was built. Survey context: [`slack-toolkit-reuse.md`][reuse].

## Mapping (as built)

| Where | Before | Now |
|---|---|---|
| `src/bot.ts` | `botApi` (429/`ratelimited` retry), `postMessage`, `updateMessage`, `deleteMessage`, `botTeamId`, `emojiList`, `userPhoto`, `listUsers` | `slackFor(token, channel?)`: a `SlackClient` with `CLIENT_OPTIONS` (`parse: 'none'`, `linkNames: false`). `botTeamId` = `auth().teamId`; `emojiList` = `api('emoji.list')`; `userPhoto` = `userInfo(id).images`; `listUsers` = `paginate('users.list')`, kept raw (`profile.*`) for the headshot CLIs |
| `src/newEmoji.ts`, `src/weekly.ts`, `cli/digest.ts`, coordinator alert | `postMessage` | `slackFor(…).post(text)` |
| `src/rollup.ts` state | `DigestState` v1: `weeks[k].{op,days}` as `{ts,text}`, `leaderboard`, `pending` | `DigestState` v2 (`version: 2`): `channel`, `since`, `seen`, `weeks[k].{emoji,timeZone?}`, `deleting?`. Message state is thrds `SlotState`, one per thread: `week:<start>` (parent = OP, slots = `<day>` / `<day>/<user id>`), `leaderboard:<ts>` |
| `syncDigest` | OP/day post/edit with a `pending` intent; "inspect before retrying" | one `syncSlots` per week, `render`ed from slot state, `onGone: 'throw'`; leaderboard via `upsert(…, { ts })` |
| `refileWeeks` / `worker repost` | weeks' `{op,days}` ts → `deleting` | the weeks' slot states → `deleting` (replies, then parent); those threads are dropped; refuses a week with a `pending` post |
| `bootstrapConflict` | weeks / `pending` / leaderboard / channel / since | weeks (digest or `week:` slots) / channel / since. A leaderboard record survives a bootstrap, which no longer overwrites it |
| `src/coordinator.ts` | `digest` only | `digest` + `slots/<thread key>` in the Durable Object's storage, via `durableObjectStore(ctx.storage, { prefix: 'slots/' })`; multi-key writes in one `storage.transaction` |
| `/status`, `/bootstrap` | `DigestState` v1 | both use `DigestStatus` = `DigestState` + `slots` (every thread by key), so `worker smoke`'s round trip still holds; `/bootstrap` rejects other shapes (400) |
| `site/worker/index.ts`, `cli/worker.ts` | `week.op.ts`, `week.days` | `slots['week:<k>'].parent.ts` / `.slots`; `worker status` lists `leaderboard`, `pending` (`<thread>/<slot or OP>`) and `deleting` |
| `cli/backfill.ts --bootstrap` | v1 with `op: {ts, text}` | v2 with `postedRecord(thread, null, ts, body)`, so the first run skips backfilled OPs |
| `src/collector.ts` (`userSlack`), `src/session.ts` | | unchanged, as proposed (budgeted throw-on-`ratelimited`; undocumented session host) |

## Design

**Migration.** `migrateDigest(v1) → DigestStatus`, run by the Durable Object at the top of every request until `digest.version === 2`. Each message keeps its ts and is recorded with `postedRecord` = `msgHash(tagSlot(text, thread, slot))` of the text it was last sent with, i.e. the hash `syncSlots` computes (senders are outside the hash), so the first run is all SKIP and touches no message. The v1 state is kept as `digest.v1`, written in the same transaction as the slot records and the v2 digest. A v1 `pending` post stops the migration with the old message (`Unresolved Slack post for <week>/<day|OP>; inspect before retrying`): it carries no slot tag, so it can't be adopted. Old messages stay untagged until their next edit, which tags them; tags are only read to recover a new, tagged post.

**Rendering.** `syncSlots(client, store, { key: 'week:<start>', render })`: `render` runs after crash recovery, so a day whose interrupted post was adopted counts as posted (the "a day already posted as one reply stays one reply" rule, gap G4). A contributor's badged photo (`avatarUrl`) is only made for slots not yet posted. Slot names are the v1 `days` keys, unchanged.

**Leaderboard.** `upsert(client, store, 'leaderboard:<ts>', text, { ts })`: edit-only (G2); a deleted pin throws `message_not_found`. The ts is in the key, so a re-pointed leaderboard gets a fresh record. (Before thrds `5a0cd26`, a stored record for another ts made a `{ ts, msg }` parent edit the old message; reported from here, fixed in `ts-dist` `6b342fa`, which this pins.)

**Recovery and deletion.** Posts are tagged (`thrds_slot` metadata with `thrds_key`, `thrds_slot`, `thrds_hash`). A post that timed out is `pending`; the next run scans (`conversations.history` for an OP, `conversations.replies` for a reply) and ADOPTs it, or posts once more if it never landed. That needs `channels:history` / `groups:history`: the OA bot token has both, and `manifest.json` now lists `channels:history` too. `onGone: 'throw'` keeps the old fail-closed behavior for messages deleted by hand (G3): the run fails and the admin is alerted, rather than an OP being reposted out of week order.

**Client options.** `parse: 'none'`, `linkNames: false`; unfurls off (now also on edits); `retryServerErrors` off; 30 s timeouts. Posts are never retried after a timeout or 5xx (G1).

## Verification

- Tests (68): every v1 call-sequence case kept, over thrds' `fakeChannel` (`tests/rollup.test.ts`); ts values now count the fake channel's posts. New: posts' slot metadata, landed-then-timed-out post ADOPTed (no second post), lost post re-sent once, adopted `<day>` stays one reply under `person-day`, migration golden (exact v2 + slot states, then zero Slack calls), deleted week OP and deleted pin both fail without posting. Mutation checks: forcing `posted = false` fails 3 tests; dropping `onGone: 'throw'` fails the deleted-OP test.
- Live OA state, migrated offline and replayed against the live emoji inventory with a client that refuses every call: `no new emoji`, zero calls, slot state unchanged (18 weeks + leaderboard).
- Local `wrangler dev` (no Slack secrets): v1 code bootstrapped a copy of the live state; v2 code then migrated it in the Durable Object, and `/status` equaled the offline migration and was stable on repeat; `/bootstrap` (v2 over posted weeks → 409, v1 shape → 400) and `/repost` (unknown / empty weeks → 400) behave.

## Risks and behavior changes

- **Metadata on our posts.** Every OP and reply carries `thrds_slot` metadata, including `<day>/<user id>` slot names, readable by workspace apps using `include_all_metadata`.
- **Hash, not text.** `/status` and storage keep content hashes, not the last-sent text; `digest.v1` keeps the pre-migration text. Change detection now depends on thrds' `msgHash` contract (golden-tested there, G8).
- **Rollback.** Restoring `digest.v1` as `digest` and deploying the v1 code works; v1 then edits any message whose text changed since, which is harmless.
- `chat.update` now sends `unfurl_links`/`unfurl_media: false`.

## Toolkit gaps

G1–G11 from the proposal were resolved in thrds `ts` before this landed (2026-11-18). New, found here: an edit-only parent with a stale stored ts edited the stored ts, not the given one. Fixed in thrds `5a0cd26` (its `specs/done/emoji-bot-edit-only-parent-ts.md`); emoji-bot pins `ts-dist` `6b342fa`. The `leaderboard:<ts>` keys stay.

[thrds]: https://github.com/Open-Athena/thrds/tree/ts
[reuse]: https://github.com/Open-Athena/thrds/blob/ts/specs/slack-toolkit-reuse.md
