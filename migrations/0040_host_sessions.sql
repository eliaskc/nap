-- Naps on their own host are shown at <root>/<name> now: Nap's page frames <name>.<content>, the
-- nap's own origin. The frame cannot use the Access cookie (on a separate content domain it is a
-- third-party cookie), so Access lets content hosts through and the Worker checks a session of
-- its own there (src/lib/host-sessions.ts).
--
-- host_entries: one-time tokens that the Access-protected page at <root>/<name> makes for the
-- person viewing it. The page hands one to <name>.<content>/_nap/enter, which spends it.
-- host_sessions: what /_nap/enter gives in return, a cookie for that one host.
-- Only the SHA-256 hash of a token is stored.
CREATE TABLE IF NOT EXISTS host_entries (
  token_hash TEXT PRIMARY KEY,
  site_slug TEXT NOT NULL,
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_host_entries_expires_at ON host_entries(expires_at);

CREATE TABLE IF NOT EXISTS host_sessions (
  token_hash TEXT PRIMARY KEY,
  site_slug TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_host_sessions_expires_at ON host_sessions(expires_at);
