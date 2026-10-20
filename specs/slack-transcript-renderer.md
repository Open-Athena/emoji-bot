# Reusable Slack-Style Transcript Renderer

Status: proposal only. The static synthetic preview in `docs/demo.html` is not this library and is not connected to a workspace. No new repository, hosted service, Slack export, authentication integration, or public emoji corpus is authorized by this spec.

## Goal

Render a vetted message/emoji dataset as an accessible, responsive Slack-like channel and thread view. Keep the renderer independent of Slack credentials, ingestion, hosting, and the emoji bot. It should serve three uses: README/demo snapshots, a deliberately public curated emoji feed, and private transcripts behind an application's own access controls.

## Scope

Build the smallest useful display package first: messages, sender avatars/names, an explicit bot badge, timestamps, inline emoji, alias tooltips, thread summaries/replies, reactions, and light/dark themes. Support static HTML export and an optional React adapter. Do not clone Slack navigation, copy private Slack frontend bundles, depend on undocumented internal component APIs, or imply affiliation with Slack. Use public visual behavior as reference, not proprietary source/assets. No messaging, search, notifications, account switching, or workspace administration in the first renderer.

Input is normalized JSON, not raw arbitrary Slack payloads: stable message ID, sender, timestamp, text nodes, emoji references, optional thread/reaction metadata. Emoji assets carry canonical name, aliases, local asset reference, attribution/license, consent status, and public/private classification. Schema validation and a pure render model precede UI. Parse mrkdwn through a proven parser; escape unsafe HTML, restrict URL schemes, and never evaluate message content.

## Access Boundary

Authorization belongs to the host application. A future integration with OA's authentication should be specified with that project's maintainers rather than baked into the renderer. Fetch private data and assets only after authorization; do not embed them in a public bundle, public screenshot, source map, static export, or shared cache. Protect asset requests as well as transcript JSON. Redact inaccessible messages, senders, and attachments consistently. The renderer must work with synthetic fixtures without any authentication provider.

## Curated Emoji Feed

Publication is an explicit allowlist and editorial review, never a mirror of a public or private Slack channel. Include only assets cleared for public redistribution, with attribution and provenance. Exclude coworker portraits and third-party art unless consent/license is documented. Keep private channel IDs, user IDs, message links, reactions, and uploader identities out of the public manifest. A download action must download a vetted local asset, not fetch through a stored Slack session. No automatic upload into visitors' workspaces in the initial feature.

The feed can expose a small catalog of personally created or approved emoji and links to upstream sources. This is not a new Slackmojis-scale catalog project: no crawling, bulk republishing, marketplace, or user uploads. A future bot export command should default to dry run, require an allowlist, and produce a separate publication directory plus a machine-readable review report. Public artifacts must be reproducible from that vetted directory, without workspace credentials.

## Acceptance

Use synthetic fixtures to test Unicode/custom emoji, aliases, animated-image reduced-motion fallbacks, unknown/missing assets, long names and text, code/link escaping, deleted messages, threads, and bot senders. Verify desktop/mobile screenshots and keyboard access; ensure no text overflow. Separate the security tests for HTML/URL injection and unauthorized asset exposure from screenshot tests. A private-host example and a public-static example must use the same renderer without mixing their data. Extract a library only after the demo and a second consumer establish the actual interface.
