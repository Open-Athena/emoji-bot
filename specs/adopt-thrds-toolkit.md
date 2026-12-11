# Adopt the `@open-athena/thrds` TS toolkit

Status: proposal. Moves emoji-bot's Slack plumbing (`src/bot.ts`, the Slack-message half of `syncDigest`) onto [`@open-athena/thrds`][thrds] v0.2.0. Domain logic (emoji history, `seen`/`since`, rendering, presentation) stays here. Written against `main` plus the uncommitted `formats.ts`/`rollup.ts`/`tests/rollup.test.ts`/`README.md` work, which is the current design. Survey context: [`slack-toolkit-reuse.md`][reuse] (emoji row: "`DigestState` maps onto anchored upsert").

Dependency: `"@open-athena/thrds": "github:Open-Athena/thrds#<ts-dist sha>"` (currently `4f6e8e0` = `0.2.0-dist.59e16e9`), then `^0.2.0` once `ts-v0.2.0` is tagged.

## Mapping

| Where | Today | Becomes | Why |
|---|---|---|---|
| `src/bot.ts:10-44` | `botApi`: 429 + body-`ratelimited` retry | `SlackClient.api` / `slackApi` | toolkit retry was modeled on this; adds 30 s timeout |
| `src/bot.ts:47-67` | `postMessage` (`parse:'none'`, `link_names:false`, unfurls off, per-post sender) | `new SlackClient({ token, channel, parse: 'none', linkNames: false }).post({ text, username, iconEmoji }, threadTs)` | identical body, plus metadata on slot posts |
| `src/bot.ts:69-71` | `updateMessage` | `client.edit(ts, msg)` | now also sends `unfurl_*: false` |
| `src/bot.ts:4-8` | `botTeamId` (`auth.test`) | `client.api('auth.test').team_id` | `botIds()` drops `team_id` (gap G10) |
| `src/bot.ts:74-77` | `emojiList` | `client.api('emoji.list').emoji` | thin |
| `src/bot.ts:79-88` | `listUsers` (raw `SlackUser`) | `collect(client.users())`, map `profile.*` → `displayName`/`realName`/`images['192'\|'512']` | `cli/headshots.ts:27-110`, `cli/short-headshots.ts:11-48` read only those fields |
| `src/rollup.ts:42-56` | `MessageRecord`/`WeekRecord`/`DigestState` with `{ts,text}` and `pending` | `DigestState` v2: domain only; Slack state in `SlotState` per week | see Design |
| `src/rollup.ts:61-64` | `DigestSlack` | `SlackClient` | |
| `src/rollup.ts:88` | `pending` → throw "inspect before retrying" | slot `pending` + ADOPT; legacy `pending` still throws, once | see Design |
| `src/rollup.ts:89-98` | leaderboard edit if ts or text changed | **stays local**, via `client.edit` | `upsert` would post/repost (G2) |
| `src/rollup.ts:99-115` | `seen`/`since`/`added`, `unavailable` marking | stays | domain |
| `src/rollup.ts:116-147` | OP post/edit + day post/edit + `pending` | one `syncSlots` per week | the hand-written `syncSlots` |
| `src/rollup.ts:26-40` | `dayReplies(…, posted, …)` | stays; returns `SlotSpec`s, `posted` read from slot state | sender-fixed rule |
| `src/rollup.ts:70-78` | `bootstrapConflict` | drop the `pending` clause (any pending implies a week entry) | |
| `src/coordinator.ts:40-46` | `ctx.storage` `digest` + `postMessage`/`updateMessage` | `ctx.storage` `digest` + `slots/week:<start>` via `kvStore` shim; one `SlackClient` | DO already serializes runs (`tail`) |
| `src/coordinator.ts:50-57` | alert: "unresolved post intents must be inspected" | alert names the failing week key + last actions | ADOPT handles intents |
| `src/coordinator.ts:28` | `/status` returns `DigestState` | returns `DigestStatus` projection (same `op.ts`/`days[key].ts` shape, no `text`) | `site/worker/index.ts:50-58`, `cli/worker.ts:51-57` read it |
| `src/coordinator.ts:19-25` | `/bootstrap` stores the posted body | accepts the legacy shape, converts via `migrateDigest` | `cli/backfill.ts:54-60` unchanged |
| `src/newEmoji.ts:53,63,78`, `src/weekly.ts:9,15`, `cli/digest.ts:61` | `postMessage` | `client.post` | |
| `src/collector.ts:13-35` | user-token `userSlack`: throw `RateLimited(retryAfter)`, never sleep | **stays** | budgeted per-minute cron needs throw-with-`Retry-After`, not sleep-and-retry (G9) |
| `src/session.ts` | `emoji.adminList`/`add`/`remove`, xoxc + `d` cookie | **stays** | undocumented host/auth; no `baseUrl` in transport (G11) |

## Design

**Store.** Digest state lives in the `DigestCoordinator` Durable Object's storage (`ctx.storage`, key `digest`), not KV or D1. Slot state goes beside it, one key per week, `slots/week:<start>` (e.g. `slots/week:2026-10-09`), through `kvStore` over a 3-line `KVLike` shim: `{ get: k => storage.get<string>(k).then(v => v ?? null), put: (k, v) => storage.put(k, v) }`, `{ prefix: 'slots/' }`. No leases: the DO's `tail` promise already serializes `/run` and `/bootstrap` per channel. `d1Store` is unnecessary (no D1 bound to the bot's digest), and real KV would be wrong (eventually consistent).

**State split.**

```ts
interface DigestState {           // v2, key `digest`
  version: 2
  channel: string; since: number; seen: string[]
  weeks: Record<string, { emoji: AdminEmoji[] }>
  leaderboard?: { ts: string, text: string }   // unchanged, local
}
// key `slots/week:<start>`: thrds `SlotState` { parent?: {ts,hash}, slots: { [day | day/user]: {ts,hash} }, pending? }
```

**`syncDigest` per week** (after the unchanged `added`/`unavailable` passes):

```ts
const key = `week:${start}`
const parent = { text: rollupBody(week.emoji, presentation), username: weekSender(Date.parse(start) / 1000) }
let slot = await slots.get(key)
if (slot?.pending) { await syncSlots(client, slots, { key, parent }); slot = await slots.get(key) }  // G4 workaround
const replies = days.flatMap(day => dayReplies(emojiOn(day), day, !!slot?.slots[day], presentation))
const r = await syncSlots(client, slots, { key, parent,
  slots: replies.map(r => ({ slot: r.key, msg: { text: r.text, username: r.username, ...(r.iconEmoji ? { iconEmoji: r.iconEmoji } : {}) } })) })
actions.push(...r.actions)
```

Order of Slack writes is unchanged: weeks sorted, OP before its days, days sorted, contributors in `byUser` order. A no-op run makes zero Slack calls and zero store writes (`syncSlots` saves only around writes).

**"A day already posted as one reply stays one reply."** Preserved: slot names are exactly today's `days` keys (`<day>` or `<day>/<user id>`), and `posted` becomes `!!slot.slots[day]`. Senders are excluded from `msgHash`, so a later `contributorNames`/`avatarEmoji` change doesn't trigger edits (same as today's text compare). The one new hole: `syncSlots` resolves `pending` internally, after the caller has computed `slots`, so a crashed `<day>` post followed by a switch to `person-day` would adopt `<day>` and also post `<day>/<user>` replies. The parent-only pre-call above closes it (G4). Pre-existing and out of scope: reverting `person-day` → `day` posts a `<day>` reply next to existing `<day>/<user>` ones, today and after.

**State migration (one-time, in the DO).** `migrateDigest(legacy) → { state: DigestState v2, slots: Record<key, SlotState> }`:
- `legacy.pending` set → throw `Unresolved Slack post for <week>/<day|OP>; inspect before retrying`. Legacy posts carry no metadata, so ADOPT can't find them. This is the old stop, kept for this one case.
- per week: `parent = op && { ts: op.ts, hash: msgHash(tagSlot(op.text, key, null)) }`, and per `days[k]`: `{ ts, hash: msgHash(tagSlot(text, key, k)) }`. Hash the **tagged** message: that's what `syncSlots` compares (`tagSlot` adds `{event_type:'thrds_slot', event_payload:{thrds_key, thrds_slot}}` and `msgHash` covers metadata, not senders). Hashing bare `text` would re-edit every message once.
- write `digest.v1` (the legacy state, verbatim; for rollback), every `slots/…` key and the v2 `digest` in one `ctx.storage.transaction` (atomic; well under the 128-key multi-put limit). Idempotent: v2 state is left alone.
- Runs at the top of `/run` and `/status`; `/bootstrap` runs the same conversion on its payload.

Already-posted weeks therefore SKIP. Their messages stay untagged until their next edit, which `chat.update` then tags. That's harmless: tags are only read when recovering a `pending` post, and those are always new, tagged posts.

**ADOPT vs "inspect before retrying".** Desirable, given two conditions. (1) The bot can read the channel: recovery calls `conversations.history` (parent) or `conversations.replies` (reply) with `include_all_metadata`. `manifest.json` has `groups:history` and `im:history` but not `channels:history`; if the prod channel (`CEXAMPLE`) is public, add it and reinstall. Without the scope, recovery throws `missing_scope` and `pending` stays, which is the old stop with a worse message (G5). (2) Metadata survives a post with a `username`/`icon_emoji` override (verified in step 5). ADOPT falls back to re-posting only when the tagged message is provably absent from the thread or window, which is the case where the old flow needed a human to check and re-post anyway.

**Formatting flags.** `parse: 'none'`, `linkNames: false` on the client. `suppressUnfurls` defaults on and now covers edits too. Keep `retryServerErrors` **off** (G1).

**Leaderboard.** Stays hand-rolled (≈8 lines): edit `leaderboardTs` when `ts` or `text` differs, via `client.edit`. All five leaderboard tests stay verbatim. Move it to `upsert` only after G2 lands.

## Steps (one commit each)

0. **Prereq, outside this spec:** commit and deploy the pending `displayEmoji` work. It intentionally edits many stored messages. Wait for two consecutive cron runs with no edits, so migration starts from a quiescent state. Add `channels:history` to `manifest.json` if needed; check the bot token's `x-oauth-scopes`.
1. **Transport.** Add the dep. Re-implement `bot.ts` exports as thin wrappers over one `slackFor(token, channel)` factory (`SlackClient` with `parse`/`linkNames`). Update `tests/bot.test.ts` deliberately: its exact `chat.update` body gains `unfurl_links: false, unfurl_media: false`. Add one exact-equality retry test (a `{ok:false,error:'ratelimited'}` reply, then ok, with an injected `sleep`): `waits` deep-equals `[30000]`. Verify: `pnpm test`, `pnpm typecheck`, `wrangler deploy --dry-run`.
2. **Harness, no behavior change.** `syncDigest` takes a `SlackClient` instead of `DigestSlack`, logic untouched. Add a fetch-level fake in `tests/slack.ts`, modeled on thrds' internal `tests/helpers.ts` `fakeSlack` (not exported, G6). It records calls and projects them to today's tuples: `chat.postMessage` → `['post', text, thread_ts, username]`, `chat.update` → `['edit', ts, text]`, with `ts-${n}` numbering over those projected calls. **Every existing `tests/rollup.test.ts` call-sequence expectation is kept verbatim**; that is this commit's proof of no regression.
3. **Slots.** `DigestState` v2, `migrateDigest`, the DO shim, per-week `syncSlots`, `DigestStatus` projection for `/status` (`site/worker/index.ts` and `cli/worker.ts` switch to that type, logic unchanged; `pending` becomes the list of week keys whose slot state has one). Call-sequence expectations stay verbatim. Deliberate test updates:
   - `.days[…].text` / `.op.text` state assertions → `slots['week:…']` deep-equals `{ parent: rec(body, key, null), slots: { '2026-10-09': rec(text, key, '2026-10-09') } }` with `rec = (t, k, s) => ({ ts, hash: msgHash(tagSlot(t, k, s)) })` (tests: cross-day, deleted-emoji, person-day).
   - `uncertain new post…` becomes three tests. **Landed:** the fake stores the post, then throws. The next run's calls deep-equal `[auth.test, conversations.history, …]` plus the remaining posts, with no second OP post, and `actions[0]` is `{ type: 'ADOPT', slot: null, ts: 'ts-1' }`. **Lost:** exactly one re-post. **Legacy `pending`:** the migration rejects with the exact message above.
   - `bootstrapConflict` table: remove the `pending` row.
   - New: **migration golden.** A legacy state with OP plus `<day>` and `<day>/<user>` records → exact v2 + slot states. A following `syncDigest` with the same emoji makes `calls` deep-equal `[]`. A second migration is a no-op.
   - New: **G4 workaround.** A pending `<day>` + `person-day` presentation → `posts` deep-equals `[]` and the slot keys equal `['2026-10-09']`.
4. **Call sites.** `newEmoji.ts`, `weekly.ts`, `cli/digest.ts`, `cli/headshots.ts`, `cli/short-headshots.ts`, `cli/creds.ts`, `cli/manage.ts` move onto the client. Delete the `bot.ts` wrappers that have no callers left.
5. **Staging, then prod.** In staging (`STAGE=1`, DM channel): `worker smoke`, a fresh `worker init`, one post. `conversations.replies` with `include_all_metadata` must show `thrds_key`/`thrds_slot`/`thrds_hash` on a `username`-override reply. Kill a run mid-post (a fake 1 ms `timeoutMs` build) and confirm the next run ADOPTs. Prod: deploy, `/run`; log an action tally (`SKIP=n`) beside the unchanged return string. The first run must be all-SKIP, and `/status` `op`/`days` ts values must be unchanged from before the deploy.

## Risks and behavior changes

- **Metadata on our posts.** Every OP and day reply carries `thrds_slot` metadata, including `thrds_slot: "<day>/<user id>"`, so user IDs become readable by any workspace app using `include_all_metadata`. They were already visible as authors and in rosters, but this is a new surface.
- **Hash, not text.** `/status` and storage lose the last-sent text, so debugging means reading Slack. Change detection is now coupled to the toolkit's hash contract (G8).
- **Self-healing replaces fail-closed.** A human-deleted OP or reply that later needs an edit is **re-posted** (an OP as a new top-level message, out of week order, followed by all its days). Today the run fails and the admin gets a DM every day. Decide before step 3 whether that's acceptable for OPs (G3).
- **Timeouts.** Calls now time out at 30 s; a timed-out post becomes `pending` and is ADOPTed next run. A 429 without `Retry-After` waits 1 s, not 30 s (Slack normally sends the header).
- **Rollback is one-way without `digest.v1`.** Hashes can't be turned back into text. Rollback restores `digest.v1`; old code then edits any message whose text changed since, which is harmless.
- `chat.update` now sends `unfurl_*: false`. That's intended, but it changes the request body.

## Gaps (toolkit)

- **G1 (bug, doc).** `api.ts` says `syncSlots`' `pending` record makes `retryServerErrors` safe. It doesn't. The retry happens inside a single `client.post`, before `syncSlots` can record anything, so a timed-out post that landed is re-sent immediately and only the second ts is stored. Fix: never auto-retry `chat.postMessage`/`chat.postEphemeral` on timeout or 5xx (method-aware retry), and correct the doc.
- **G2.** `upsert` can't manage a known, externally posted message in edit-only mode. With no record it POSTs, and on `message_not_found` it REPOSTs. emoji's pinned leaderboard ("never posts a replacement") needs `upsert(…, { ts, repost: false })` or a managed `parent: { ts, msg }`.
- **G3.** There's no parent-gone policy. A deleted parent is always re-posted, with all its slots. Wanted: `onGone: 'repost' | 'throw'` per thread (emoji wants `throw` for week OPs).
- **G4.** Desired slots can't depend on recovered state. `pending` is resolved inside `syncSlots`, after `slots` was computed from a pre-read. Wanted: `slots` as `(state: SlotState) => SlotSpec[]`, or an exported `recover(client, store, key)`.
- **G5.** ADOPT needs history read scopes (`channels:history`/`groups:history`/`im:history`) and `include_all_metadata`, which isn't documented. A missing scope surfaces as a raw `missing_scope`, and only during recovery. Wanted: README note and a startup check (`canRecover()` over `scopes()`).
- **G6.** `syncSlots`/`threadStore` take the concrete `SlackClient` class, and the fetch fakes (`fakeSlack`/`fakeChannel`) are test-internal, so every adopter rewrites a Slack fake. Wanted: a narrow exported `SlotClient` interface and an `@open-athena/thrds/testing` subpath.
- **G7.** There's no Durable Object storage adapter. DO storage is strongly consistent and single-writer, unlike the KV that `kvStore` documents. It works through a `KVLike` shim, but deserves a `doStore(storage)` (atomic multi-key `put`) or a README line.
- **G8.** Slot hashes are an unversioned contract. `msgHash` covers `hash53`, `stableStringify` and `tagSlot`'s `event_type` and payload names, so changing any of them re-edits every stored message on the next run (emoji reconciles all weeks every run). Wanted: golden-hash tests pinning `msgHash(tagSlot(…))`, and a hash version in `SlotRecord`.
- **G9.** `SlackApiError` doesn't carry `Retry-After`. With `retries: 0`, a budgeted caller like `collector.ts` can't compute its pause, so `userSlack` stays. Wanted: `retryAfterS` on the error.
- **G10.** `botIds()` caches `auth.test` but drops `team_id`, and `scopes()` makes a second `auth.test`. Wanted: one cached `auth()` returning `{ userId, botId, teamId, scopes }`.
- **G11 (low).** The transport has no `baseUrl` or cookie header option, so `session.ts`'s `<team>.slack.com/api/emoji.*` (xoxc + `d` cookie) can't reuse its retry and timeout. Fine to leave.

[thrds]: https://github.com/Open-Athena/thrds/tree/ts
[reuse]: https://github.com/Open-Athena/thrds/blob/ts/specs/slack-toolkit-reuse.md

## Toolkit status (2026-11-18)

Gaps above, as resolved in thrds `ts` (`b1a1731`, `a6a190c`). Pin `"github:Open-Athena/thrds#30c4ecf"` (`ts-dist` = `0.2.0-dist.0d6869f`) or later, or `@open-athena/thrds@^0.2.0` once tagged. The `4f6e8e0` build cited above predates these fixes.

| # | Status |
|---|---|
| G1 | **Fixed:** retries are method-aware, so a 5xx/timeout never retries `chat.postMessage` / `chat.postEphemeral` (`NON_IDEMPOTENT`). The doc is corrected. |
| G2 | Done: `upsert(client, store, "leaderboard", text, { ts })`, or `parent: { ts, msg }`, edits that message and never posts. A gone one throws `message_not_found`. |
| G3 | Done: `onGone: "repost" \| "forget" \| "throw"`. Use `throw` to keep today's fail-closed behaviour for week OPs, which settles the "decision needed before step 3". |
| G4 | Done: pass `{ key, render: (state) => ({ parent, slots }) }`. It's called after the lease and after crash recovery, so the day replies can depend on recovered slot state. |
| G5 | The README documents the scopes. `recover: "scan"` throws an error naming `channels:history` / `groups:history`, and `recover: "scan-or-post"` is there if you'd rather post. There's no `canRecover()`; check `await client.scopes()`. |
| G6 | Done: `syncSlots` takes a narrow `SlotClient` interface. The fakes are exported as `@open-athena/thrds/testing`. |
| G7 | Done: `durableObjectStore(ctx.storage, { prefix })` in `/kv`. It stores structured values, with no leases (the object is single-writer). |
| G8 | Done: golden-hash tests pin `msgHash` of plain, rich and `tagSlot`-tagged messages. A change is treated as breaking. There's no version field. |
| G9 | Done: `SlackApiError.retryAfterS`. |
| G10 | Done: one cached `client.auth()` → `{ userId, botId, teamId, scopes }`. |
| G11 | Done: `TransportOptions.baseUrl` and `headers`, if you ever want `session.ts` on the shared retry/timeout. |

## While migrating: toolkit gaps go back to thrds

Work against the pinned dist SHA; `@open-athena/thrds@^0.2.0` on npm comes only after every consumer runs on a dist SHA. If the toolkit is missing something or gets something wrong, don't patch `node_modules` or fork its code here. Write `specs/<this-project>-<topic>.md` in the thrds TS worktree (`~/c/thrds/wt/ts/specs/`) with the case and a repro (a `fakeChannel` test is ideal); the thrds session fixes it and pushes a new `ts-dist` SHA to bump to. A small local workaround meanwhile is fine; list it in this spec so it gets removed later.
