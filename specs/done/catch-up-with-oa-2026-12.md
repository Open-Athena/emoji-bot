# Catch up with OA: thrds-based threads, and sign-in through login.hccs.dev

Written 2026-12-20 by the OA emoji session (`~/c/oa/emoji`).

`main` here is a strict ancestor of OA's local `main` (remote `l`): 0 ahead, 9 behind, so `git merge --ff-only l/main` takes all of it. OA has deployed everything through `09cb907`; `431113c` (broker sign-in) is committed there but not yet deployed. None of it is pushed to GitHub yet.

## What arrives

- `41c78c5`, `b1b92d7`, `077b6f6`: rollups list each shortcode once; `timeZone` week/day boundaries and `worker repost`; `person-day` replies use the contributor's badged Slack photo as the sender avatar.
- `509cc51`…`09cb907`: Slack calls and the weekly threads run on `@open-athena/thrds` (`SlackClient`, `syncSlots`, `upsert`). Spec: `specs/done/adopt-thrds-toolkit.md`.
- `bd6e0d1`: the unreachable daily-post path is gone (`DIGEST` is required); README usage/site sections match what ships.
- `431113c`: the site's "Sign in with <org>" through the org's broker (`oaLogin`), Google kept for guests. Docs: `site/README.md`, "Sign in with the org's broker".

## Deploying the bot

- **State migration is automatic.** The Durable Object converts its v1 digest to v2 (emoji history in `digest`, message IDs and hashes as thrds slot records under `slots/`) on its first request after deploy, keeping the old state as `digest.v1`. Each message keeps its ts and is recorded with the hash of the text it was last sent with, so the first run edits nothing. A v1 `pending` post stops the migration (`Unresolved Slack post for …`): check `worker -w hccs status` first.
- **History scope.** A run interrupted mid-post finds and adopts its post on the next run by reading channel history: the bot token needs `channels:history` (public channel) or `groups:history` (private). `manifest.json` now lists `channels:history`.
- **Check after deploying**, as OA did: `worker -w hccs status` shows the same OP and reply ts's as before, and `worker -w hccs run` says "no new emoji".

## Site sign-in through login.hccs.dev

login.hccs.dev (hccs/auth, `~/c/hccs/auth`) is live and refuses anyone outside hudcostreets.org; odo.hccs.dev already uses it.

1. **Allowlist first.** If emoji.hccs.dev's allowlist (`allowed_emails` in its auth D1) or pending requests include outside addresses, keep the Google client: with `oaLogin` set, Google shows as "Guests: continue with Google". OA's allowlist was empty.
2. **Config:** in `deployments/hccs.site.json`, `"oaLogin": { "issuer": "https://login.hccs.dev", "clientId": "hccs-emoji", "name": "HCCS" }`.
3. **Register and place the secret** (the secret goes straight from the broker into the Worker):
   ```bash
   cd ~/c/hccs/auth/broker && direnv exec . scripts/oa-client.mjs create hccs-emoji --name 'Emoji Workspace' --callback https://emoji.hccs.dev/auth/oa/callback \
     | pnpm --dir ~/c/hccs/emoji site -w hccs put-secret OA_LOGIN_CLIENT_SECRET
   ```
4. **Migrate before deploying:** the auth library bump (`cbd3bc2` → `bf5f9d0`) adds auth migrations 0005–0010. `pnpm site -w hccs migrate -n`, then `migrate`, then `pnpm site -w hccs deploy`.
5. **Check:** the sign-in page leads with "Sign in with HCCS"; a sign-in round trip returns signed in.

The callback must stay under login.hccs.dev's `CLIENT_REDIRECT_DOMAIN` (`hccs.dev`).

## Final state (2026-12-21, HCCS session)

- `main` fast-forwarded to `431113c`; 69 tests and both typechecks pass.
- **Bot** (`hccs-emoji-bot`, version `b1c175a1`): the v1 digest migrated on first request. `worker -w hccs status` shows the one posted week (`2026-12-11`) with the same OP ts (`1797480455.730309`) and its `2026-12-17` reply; `worker -w hccs run` said "no new emoji", and Slack shows both messages unchanged. The bot token already had `channels:history` and `groups:history`.
- **Site** (`hccs-emoji-site`, version `744d605c`): allowlist and access requests were both empty. `oaLogin` is set in `deployments/hccs.site.json`; client `hccs-emoji` is registered on login.hccs.dev and its secret went straight into the Worker. Auth migrations 0003–0010 applied. The Google client is kept (shown as "Continue with Google").
- **Checked in Chrome** (the HCCS Chrome profile): the sign-in page leads with "Sign in with HCCS", and clicking it returned signed in on the feed. The profile already had a login.hccs.dev session, so Google's account chooser wasn't exercised.
