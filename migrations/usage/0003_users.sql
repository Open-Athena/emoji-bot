-- Workspace members from `users.list` (hourly): names for display, `is_bot` for bot filtering.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  real_name TEXT,
  display_name TEXT,
  is_bot INTEGER NOT NULL,
  deleted INTEGER NOT NULL,
  team TEXT,
  listed_at TEXT NOT NULL
);
