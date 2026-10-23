-- Normalized public-channel emoji usage. No message text is stored.
CREATE TABLE channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created INTEGER NOT NULL,
  is_archived INTEGER NOT NULL,
  is_ext_shared INTEGER NOT NULL,
  host_team TEXT,
  -- Hourly refresh: the round last completed, and progress (oldest ts reached) within round `refresh_of`.
  refreshed_at TEXT,
  refresh_of TEXT,
  refresh_low TEXT,
  listed_at TEXT NOT NULL
);
-- Merged, inclusive [oldest, latest] message-ts ranges whose history has been scanned.
CREATE TABLE coverage (
  channel TEXT NOT NULL,
  oldest TEXT NOT NULL,
  latest TEXT NOT NULL,
  scanned_at TEXT NOT NULL,
  PRIMARY KEY (channel, oldest)
);
-- Requests to cover [oldest, latest]; `channels` is a JSON array, or NULL for every public channel.
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channels TEXT,
  oldest TEXT NOT NULL,
  latest TEXT NOT NULL,
  created_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE TABLE messages (
  channel TEXT NOT NULL,
  ts TEXT NOT NULL,
  thread_ts TEXT,
  author TEXT,
  author_team TEXT,
  bot_id TEXT,
  subtype TEXT,
  reply_count INTEGER,
  latest_reply TEXT,
  observed_at TEXT NOT NULL,
  PRIMARY KEY (channel, ts)
);
CREATE INDEX messages_thread ON messages (channel, thread_ts);
CREATE TABLE reactions (
  channel TEXT NOT NULL,
  ts TEXT NOT NULL,
  name TEXT NOT NULL,
  count INTEGER NOT NULL,
  users TEXT NOT NULL,
  first_observed_at TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  PRIMARY KEY (channel, ts, name)
);
CREATE TABLE inline_emoji (
  channel TEXT NOT NULL,
  ts TEXT NOT NULL,
  name TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (channel, ts, name)
);
-- Threads whose replies need (re)scanning: `scanned_reply` lags `latest_reply`.
CREATE TABLE threads (
  channel TEXT NOT NULL,
  thread_ts TEXT NOT NULL,
  latest_reply TEXT NOT NULL,
  scanned_reply TEXT,
  PRIMARY KEY (channel, thread_ts)
);
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
