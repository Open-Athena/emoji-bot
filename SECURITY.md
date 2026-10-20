# Security

Slack session cookies grant sensitive user-session access. Keep credentials, deployment configs, inventory snapshots, thread clones, and Gist URLs out of public Git history. Secret Gists are unlisted, not access-controlled storage.

Use separate workspace credentials and Cloudflare resources. Rotate exposed credentials immediately; removing a file does not remove its history.

Do not publish real names, avatars, emoji, or message exports without approval. The included preview uses fictional data. Undocumented Slack endpoints can change without notice.

Report security concerns privately to the repository owner; never include credentials or private workspace data in issues.
