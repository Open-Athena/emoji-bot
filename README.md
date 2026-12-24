# Emoji Bot

Self-hosted Slack custom emoji digests, avatar emoji, and a live contributor leaderboard, running on Cloudflare Workers. Polls hourly by default: one weekly channel post accumulates additions, with one daily reply inside its thread. Later polls edit those messages. Plain contributor names avoid explicit mentions; optional avatar emoji replace bullets. A configured pinned leaderboard updates in place.

See the [synthetic Slack-style preview][demo]. Names and content are fictional; its per-creator reply senders are the `presentation.threadReplies: "person-day"` option.

A separate authenticated workspace app under [site/][site] serves Feed, Usage, and Catalog views. Run `pnpm site:dev` and open `http://localhost:6140/demo` for synthetic data.

## Workflow

Find emoji through [Slackmoji] or [Slackmojis], or prepare your own logo with the included [/slack-emoji skill][skill]. Upload to Slack, then let the bot collect additions into readable weekly threads. Avatar backfill is a separate, explicit CLI operation.

Observed uploads remain in stored history after deletion. Slack rollups show each shortcode once per message, using its current image, without replacement/deletion tombstones. Deleted names are omitted and headers count displayed unique entries, including aliases. An older day's reply keeps a replaced shortcode rendered normally, while the weekly OP collapses repeated uploads of that name. The live leaderboard counts currently existing entries. This is not a deletion audit log: uploads deleted between polls can be missed.

## API Limitations

Official [emoji.list] provides names and URLs without upload dates or creators. Rich inventory and avatar uploads use undocumented browser-session endpoints (`emoji.adminList`, `emoji.add`, `emoji.remove`). They require a sensitive user-session cookie that can expire. Review workspace policies before use.

The software is publicly distributable and self-hostable, but rich history and CRUD are not a turnkey bot-OAuth-only installation. Enterprise Grid offers separate [admin emoji APIs][admin]. No Slack affiliation is implied.

## Setup

Requires Node 22+, pnpm, a Slack app, and Cloudflare Workers with KV and SQLite Durable Objects.

1. Install an app using [manifest.json][manifest] and invite it to the target channel. History scopes (`channels:history` for a public channel, `groups:history` for a private one) let a run find a post that was interrupted mid-flight, and support thread workshopping; `chat:write.customize` supports date-based sender names.
2. Copy [examples/workspace.json][config] to `deployments/my-team.json`. Configure its name, Slack team/domain/channel, administrator ID, Worker name/URL, Cloudflare account, and KV namespace ID.
3. Copy [.dev.vars.example][secrets] to `.dev.vars.my-team`, matching the config's `secretsFile`. Fill in the bot token, authorized user's Slack `d` cookie, random trigger key, and project Cloudflare API token. Never commit these. The session token is derived from the cookie.
4. Create the KV namespace using Wrangler, then use the explicit workspace commands below. Deployment uses the selected project's API token, not a global Wrangler login.

```bash
pnpm install --frozen-lockfile
pnpm workspace doctor -w my-team
pnpm run deploy -w my-team -n
pnpm workspace sync-secrets -w my-team
pnpm run deploy -w my-team
pnpm worker -w my-team init
pnpm worker -w my-team status
```

`init` starts from now without historical posts and refuses to overwrite existing state. Until initialization or backfill bootstrap, scheduled posting fails closed. A failed run pauses the job and DMs the administrator one alert per outage. The alert is edited as failures continue, each new error and a daily reminder are threaded under it, and the next successful run marks it resolved.

The session cookie expires when Slack ends the browser session. To replace it, copy the `d` cookie's value from a browser signed in to the workspace (DevTools → Application → Cookies → `https://app.slack.com`), then:

```bash
pbpaste | pnpm workspace set-cookie -w my-team  # checks it signs in to the configured team, then saves it to the secrets file
pnpm workspace sync-secrets -w my-team
```

Each workspace has separate configuration, secrets, Worker, KV, and Durable Object state. Commands require `-w NAME` or `EMOJI_WORKSPACE`; ambient Slack credentials never replace the selected file. Bot and session identities must match the configured Slack team before writes.

## Commands

```bash
pnpm digest -w my-team -f weekly -d 7
pnpm digest -w my-team -f daily -p -c CSTAGING
pnpm headshots -w my-team -a
pnpm headshots -w my-team -n -u alice
pnpm headshots -w my-team -m -u alice
pnpm headshots -w my-team -u alice -i alice.jpg  # a prepared square photo instead of alice's Slack avatar
pnpm short-headshots -w my-team -n
pnpm worker -w my-team run
pnpm worker -w my-team status
pnpm worker -w my-team repost -n 2026-12-04 2026-12-11
pnpm typecheck
pnpm test
```

Headshot conflicts owned by others are never removed. Review names and avatar consent before uploading. Workspace presentation mappings control verified avatar bullets, labels, and short aliases. `presentation.threadReplies: "person-day"` posts one thread reply per contributor per day, under their name and Slack photo with a robot badge folded into the corner ([thrds-ts] `avatar`), instead of one reply per day. The Worker renders each badged photo once and serves it publicly, for Slack to fetch, at an unguessable `/avatars/<sha256>.png`; if that fails, the contributor's `avatarEmoji` is used. Slack fixes a message's sender at post time, so days already posted keep their single reply.

`weekStartsOn` (0 Sunday … 6 Saturday; default 5) and `timeZone` (IANA name; default UTC) set when a week and its daily replies roll over. Changing them affects new weeks only: posted weeks keep their label and day split. `worker repost WEEK...` refiles posted weeks (named by start date, as in `status`) under the current settings by **deleting** their threads and posting new ones, which loses reactions and human replies; `-n` previews the exact Slack writes. If interrupted, the next run resumes it.

Backfill and thread workshopping use [thrds]. Generate a dated snapshot with `pnpm backfill -w my-team -s YYYY-MM-DD -o tmp/backfill.md`, stage privately, review and publish, then bootstrap from the recorded message IDs. Keep snapshots, thread clones, and Gist mirrors private. Do not republish stale drafts over Worker-maintained messages.

Backfill threads are weekly by default. For sparse history, a workspace `history` schedule posts one thread per year or month instead, e.g. yearly before 2026 and monthly after:

```json
"history": [{ "start": "2022-01-01", "every": "year" }, { "start": "2026-01-01", "every": "month" }]
```

Each segment runs until the next one starts. A segment's start has to begin a period of its own interval (`year`, `month`, or a configured `week`) and also of the previous segment's interval, so no thread covers only part of its period. The one exception is the last thread, which stops where live tracking begins. `historyStart: DATE` is short for weekly from `DATE`, and `-s` starts the configured schedule later. Only periods with an emoji get a thread. Years and months have no daily replies. The Worker keeps their message current as emoji are replaced or deleted, but never adds to them. A backfill can also join a `worker init` state after weeks have been posted live, if it ends exactly where tracking began. Those earlier weeks stay above it in the channel until `worker repost` moves them below.

Each week is a [thrds-ts] slotted thread (`syncSlots`): the Durable Object keeps every thread's message IDs and content hashes beside the emoji history, and each post carries its week and day in Slack message metadata. A post's intent is saved first; if a run dies mid-post, the next one searches the channel for the tagged message and adopts it, posting again only if it never landed. Edits are resumable. A week message deleted by hand pauses the job and alerts the administrator, rather than being reposted out of order. Quiet polls read inventory and make no Slack calls.

`pnpm dev -w my-team` uses port 6132 and local storage, but real credentials can still write real Slack messages when triggered. Use an isolated test workspace.

## Usage Tracking (Experimental)

With a D1 database and a Slack *user* token (`SLACK_USER_TOKEN`), the bot Worker records custom emoji use in public channels, including Slack Connect channels: reactions and emoji typed in messages, in top-level messages and thread replies, with authors and times but no message text. It reads with the user token (the manifest's `channels:read`, `channels:history` and `users:read` user scopes), so the bot never joins channels. A per-minute cron spends a small call budget: hourly it lists channels and members and re-scans each channel's last 7 days, and it fills requested history ranges newest first, each span exactly once. A rate limit pauses collection until Slack's `Retry-After`. The [site]'s Usage view reads this data.

```bash
pnpm workspace usage-db -w my-team      # create the D1 database and record its ID
pnpm workspace usage-migrate -w my-team
pnpm workspace sync-secrets -w my-team  # after adding SLACK_USER_TOKEN to the secrets file
pnpm run deploy -w my-team
pnpm usage -w my-team enqueue -b 90d    # or -o DATE [-l DATE]; -c CHANNEL... to limit; -r re-reads covered spans
pnpm usage -w my-team status
pnpm usage -w my-team run               # one collection round now
```

Coverage is whatever has been enqueued and collected so far (`status` shows it per channel), so counts are lower bounds until history is filled. Data stays in the workspace's Cloudflare account; treat it as sensitive.

## Future Work

The authenticated feed, usage and catalog site is shipped ([site/README.md][site]); the rest of the [usage analytics design][usage] and a [credential-free transcript renderer][renderer] are not. Public examples must use synthetic or explicitly approved content, never automatic exports of private workspace data.

[demo]: docs/demo.html
[skill]: skills/slack-emoji/SKILL.md
[Slackmoji]: https://slackmoji.com/
[Slackmojis]: https://slackmojis.com/
[emoji.list]: https://docs.slack.dev/reference/methods/emoji.list/
[admin]: https://docs.slack.dev/reference/methods/admin.emoji.add/
[manifest]: manifest.json
[config]: examples/workspace.json
[secrets]: .dev.vars.example
[thrds]: https://github.com/runsascoded/thrds
[thrds-ts]: https://github.com/Open-Athena/thrds
[usage]: specs/emoji-usage.md
[renderer]: specs/slack-transcript-renderer.md
[site]: site/README.md
