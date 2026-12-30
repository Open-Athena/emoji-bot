# Emoji Workspace Site

A separate authenticated Worker serves Feed, Usage and Catalog views. The Slack poster remains unchanged. Development frontend: `pnpm site:dev` at `http://localhost:6140`; synthetic fixture view: `/demo`. Private API requests proxy to port 6141, where a configured site Worker must run. The demo never fetches private APIs or Slack image URLs.

Copy `examples/site.json` to ignored `deployments/WORKSPACE.site.json`. Provision a dedicated D1 database and Google OAuth client; register `https://YOUR_HOST/api/auth/google/callback` and the required local origins/callbacks. Do not reuse another application's client secret. The public Google client ID goes in site config and `VITE_GOOGLE_CLIENT_ID` for the frontend build. Add a fresh random `SESSION_SECRET` and `GOOGLE_CLIENT_SECRET` to that workspace's private secrets file. The existing bot `TRIGGER_KEY` authorizes only its service-binding read.

```bash
pnpm site -w WORKSPACE config
pnpm site -w WORKSPACE create-db
pnpm site -w WORKSPACE deploy -n
pnpm site -w WORKSPACE migrate -n
pnpm site -w WORKSPACE migrate
pnpm site -w WORKSPACE sync-secrets
pnpm site -w WORKSPACE deploy
```

Cloudflare provisioning requires D1/KV access, permission to deploy the site Worker and bind the bot service, and custom-domain permissions for the target zone. A token scoped only to the existing bot is insufficient. No global Wrangler login fallback is used.

OA auth is pinned to its published dist SHA. Sessions are the site's own (its D1 and cookie); the ways in are Google (redirect and One Tap) and, optionally, the org's sign-in broker. Email sign-in is not enabled.

### Sign in with the org's broker

With `oaLogin` in the site config (`{ "issuer": "https://login.oa.dev", "clientId": "oa-emoji", "name": "OA" }`), the sign-in page leads with "Sign in with OA" (`/auth/oa`, via [`@open-athena/auth/oa-login`][oa-login]), and Google becomes "Guests: continue with Google", for allowlisted people outside the org's domain, whom the broker refuses. The site's own policy still decides admission (`authDomains`, then the allowlist), and a broker sign-in that fails comes back to `/?error=oa:<reason>`, shown under the button. Without `oaLogin` nothing changes. A deployment may also drop Google: `deploy` needs `SESSION_SECRET` and either the Google pair or `oaLogin`.

Register the site with the broker (in the broker's repo, with its Cloudflare token; `oa/auth`'s `broker/README.md`), piping the client secret straight into this Worker:

```bash
direnv exec . scripts/oa-client.mjs create oa-emoji --name 'Emoji Workspace' --callback https://emoji.oa.dev/auth/oa/callback \
  | pnpm --dir ~/c/oa/emoji site -w oa put-secret OA_LOGIN_CLIENT_SECRET
```

The callback has to be under the broker's `CLIENT_REDIRECT_DOMAIN` (`oa.dev` for login.oa.dev, `hccs.dev` for login.hccs.dev). `put-secret KEY` takes one line on stdin; `-n` shows its length only.

`create-db` records the new database ID in the site config. `deploy` rebuilds the frontend with `googleClientId` as `VITE_GOOGLE_CLIENT_ID` and `oaLogin.name` as `VITE_OA_LOGIN_NAME`. Updating `@open-athena/auth` can add migrations: run `migrate` before deploying it. All private JSON and emoji-image routes require the `internal` scope. Missing gate configuration returns 503, anonymous requests return 401, insufficient scope returns 403. Authenticated images are proxied only by catalog name, never an arbitrary URL.

### Icon

`favicon` in the site config is an SVG's path from the project root (e.g. `"favicon": "assets/favicon/oa.svg"`); `deploy` ships it as the site's `/favicon.svg`. Without it, and in `site:dev`, the site uses the smiley in `site/public/`. `assets/avatar/` has the matching bot avatars: upload an org's PNG as its Slack app's icon, which Slack shows on every bot message not sent under a person's own photo or emoji.

[oa-login]: https://github.com/Open-Athena/auth/blob/main/src/adapters/oa-login.ts
