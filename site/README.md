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
pnpm site -w WORKSPACE import-usage -n
```

Cloudflare provisioning requires D1/KV access, permission to deploy the site Worker and bind the bot service, and custom-domain permissions for the target zone. A token scoped only to the existing bot is insufficient. No global Wrangler login fallback is used.

OA auth is pinned to its published dist SHA. The local auth source currently has newer session-loss/client APIs than that artifact; this adopter uses the published `authenticate` API and clears private in-memory data on sign-out/401. Google redirect and One Tap are wired; email sign-in is not yet enabled. Auth itself remains host-local, not the future OA broker.

`create-db` records the new database ID in the site config. `deploy` rebuilds the frontend with `googleClientId` as `VITE_GOOGLE_CLIENT_ID`. All private JSON and emoji-image routes require the `internal` scope. Missing gate configuration returns 503, anonymous requests return 401, insufficient scope returns 403. Authenticated images are proxied only by catalog name, never an arbitrary URL.
