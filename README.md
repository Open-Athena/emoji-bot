# Emoji Bot

Self-hosted Slack custom emoji digests, avatar emoji, and a live contributor leaderboard, running on Cloudflare Workers. Polls hourly by default: one weekly channel post accumulates additions, with one daily reply inside its thread. Later polls edit those messages. Plain contributor names avoid explicit mentions; optional avatar emoji replace bullets. A configured pinned leaderboard updates in place.

See the [synthetic Slack-style preview][demo]. Names and content are fictional; per-creator reply senders are a format proposal, not the deployed daily format.

An authenticated workspace app is being built under [site/][site], with Feed, Usage, and Catalog views. Run `pnpm site:dev` and open `http://localhost:6140/demo` for synthetic data. Production provisioning and browser verification are not complete.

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

`init` starts from now without historical posts and refuses to overwrite existing state. Until initialization or backfill bootstrap, scheduled posting fails closed. Session failures pause the job and alert the administrator at most daily.

Each workspace has separate configuration, secrets, Worker, KV, and Durable Object state. Commands require `-w NAME` or `EMOJI_WORKSPACE`; ambient Slack credentials never replace the selected file. Bot and session identities must match the configured Slack team before writes.

## Commands

```bash
pnpm digest -w my-team -f weekly -d 7
pnpm digest -w my-team -f daily -p -c CSTAGING
pnpm headshots -w my-team -a
pnpm headshots -w my-team -n -u alice
pnpm headshots -w my-team -m -u alice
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

Each week is a [thrds-ts] slotted thread (`syncSlots`): the Durable Object keeps every thread's message IDs and content hashes beside the emoji history, and each post carries its week and day in Slack message metadata. A post's intent is saved first; if a run dies mid-post, the next one searches the channel for the tagged message and adopts it, posting again only if it never landed. Edits are resumable. A week message deleted by hand pauses the job and alerts the administrator, rather than being reposted out of order. Quiet polls read inventory and make no Slack calls.

`pnpm dev -w my-team` uses port 6132 and local storage, but real credentials can still write real Slack messages when triggered. Use an isolated test workspace.

## Usage Tracking (Experimental)

The initial reaction backfill is a local, read-only Slack importer. It requires explicit joined, non-shared public channels and `channels:read` plus `channels:history` access. No scopes are added automatically; ask your administrator to approve any changes. It uses the selected bot token only, never the user-session cookie.

```bash
pnpm usage backfill -w my-team -c CPUBLIC -s 2026-10-01 -u 2026-10-20
pnpm usage report -w my-team --exclude-channel CEXCLUDED
pnpm usage report -w my-team --include-user UALICE
pnpm usage report -w my-team --exclude-user UEMOJIBOT --exclude-author UEMOJIBOT
```

Private JSON archives default to `tmp/WORKSPACE-usage.json`; use `-f` for another private path. Do not run concurrent imports into one archive. Reports include reaction leaderboards, known reactors, message links, and first-observed times. Ingestion retains all users and bots, including Emoji Bot, within the explicitly authorized public channels. No identity has a hardcoded exclusion. View filters never discard stored data: omit them for an unfiltered report. `--include-user`/`--exclude-user` filter reacting actors; `--include-author`/`--exclude-author` filter target message authors (user IDs or `bot:BOT_ID`). Incomplete actor lists produce explicitly labeled lower-bound filtered counts. Channel IDs passed via `-c` select collection scope for backfill; `--exclude-channel` affects only the resulting view, not ingestion.

Backfill covers surviving top-level messages only, not thread replies or deleted messages. Message dates are not reaction dates. Re-scans replace snapshots rather than adding counts. The CLI has no live listener, inline parser, dashboard, or automatic collection yet. Archives are pruned to a 90-day message window on import; no background cleanup runs while the CLI is idle. Treat local archives as sensitive and do not publish them.

## Future Work

The remaining [usage analytics design][usage] and a [credential-free transcript renderer / curated emoji feed][renderer] are not shipped services. Public examples must use synthetic or explicitly approved content, never automatic exports of private workspace data.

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
