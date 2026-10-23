# Emoji Workspace

Status: deployed 2026-10-23 at `emoji.oa.dev` (`oa-emoji-site` Worker, `oa-emoji-auth` D1, dedicated Google client in the org's auth GCP project). Sign-in is limited to `openathena.ai` plus the D1 allowlist. Usage import, email sign-in and an end-to-end signed-in check remain. Watchy's compact feed, actor drilldowns, URL-backed filters and explicit public/private boundary are references; do not copy its credentials or OAuth client.

## Architecture

A separate site Worker serves Vite/React assets and authorized API routes. OA auth uses a dedicated D1 store and host-only cookie, domain policy plus an email allowlist, Google/One Tap, and optional emailed codes. Missing configuration fails closed. This adopts the existing auth library, not the still-proposed cross-service login broker.

The bot stays independent. A service binding reads its bearer-protected inventory/history endpoint. Never return its trigger key, session tokens, pending intents, or complete operational state. Emoji asset requests pass the same authorization gate and accept only assets explicitly referenced by the current dataset. Private responses are no-store. The public frontend bundle contains only application code and synthetic demo content.

Usage imports remain explicitly scoped to enrolled public channels. Store a normalized usage archive in a private binding; no browser Slack tokens and no inferred workspace-wide coverage. Reports apply per-view channel/reactor/target-author filters, leaving ingestion general. Date labels distinguish message time, observation time and actual live event time. No fabricated sample counts on authenticated real-data routes.

## Views

- Feed: weekly rollups and daily thread details from retained bot records, contributor filters and emoji drilldowns.
- Usage: reaction rankings, message-date series, actor/channel filters and reverse message links; empty coverage remains visibly empty until imported.
- Catalog: searchable custom emoji and aliases, creator/date metadata and links back to feed/usage.
- Synthetic demo: isolated from private endpoints, clearly labeled, useful for layout verification before provisioning.

Use a compact neutral interface with fine separators, teal active states and restrained warm accents. System sans for message text, monospace shortcodes, stable emoji tiles and a responsive detail pane; no marketing hero. Filters live in URLs so a view can be bookmarked or shared inside the gate. Clear private query data on identity loss.

## Provisioning And Verification

Provision a distinct D1 database, Worker service binding, domain route, session secret, Google client registered for the exact production/local callback, and optional email sender. Existing bot-only Cloudflare tokens may not authorize those resources; do not silently fall back to system-wide login. Keep real deployment identifiers and secrets in ignored workspace config.

Require negative authorization tests for feed, usage and asset routes, allowed-host checks for image proxying, filter tests, a production build, and desktop/mobile rendering. Provision with `pnpm site -w WORKSPACE create-db|migrate|deploy|sync-secrets`; `deploy` builds the frontend with the workspace's Google client ID.
