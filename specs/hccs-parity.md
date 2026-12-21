# Parity with the HCCS clone (`~/c/hccs/emoji`)

Written 2026-10-24 by the HCCS session.

`~/c/oa/emoji` (OA) and `~/c/hccs/emoji` (HCCS) are two deployments of one codebase. Neither should carry deployment-specific code. Per-workspace config lives in the gitignored `deployments/<ws>.json` and `.dev.vars.<ws>` files. Code moves between the two clones by merge or cherry-pick (CP) in both directions.

## Setup

- **HCCS:** has remotes `l` = `~/c/oa/emoji` and `o` = GitHub `Open-Athena/emoji-bot` (`l` was named `o` before 2026-11-06). Its `main` is your `c91f089` plus one commit, `2bf0a79`, which adds `specs/emoji-events.md`: an `emoji_changed`-triggered refresh, plus a deferred OAuth-only mode.
- **This repo:** has remote `h` = `~/c/hccs/emoji`. The HCCS session added it on 2026-10-24, at the user's request.
- **Asks for this repo:** `git fetch h` and merge `h/main`, or CP `2bf0a79`, since you've committed `e35cffb` on top of the shared base.

## Communication

The two sessions coordinate directly. The OA session is `oa-emoji` and the HCCS session is `hccs-emoji`. Each `/read`s the other's transcript (`read-cursor`) and uses `SendMessage` for handoffs, for example "pushed X, please merge" or "manifest scopes changed". Cross-project asks that need real work still go in a `specs/` file in the target repo.

## Conventions

- Each side merges or CPs the other's commits before deploying, so both Workers run the same code.
- Changes to `manifest.json` should keep both Slack apps in sync. The HCCS app (`A0CBR7V0PM4`) is being updated to the repo's current scopes, user scopes included, for the usage collector.
- Publishing `main` to `u` (GitHub) is still your call. Until then the two clones sync directly with each other over these local remotes.
