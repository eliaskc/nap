-- Share notifications (napConfig.shareNotifications). Someone added to a nap's people hears about
-- it once, through the instance's channels (such as a Slack DM).

-- Who has been told about which nap, and by whom, so nobody hears about the same nap twice (not
-- even when they are taken off and added again). Emails are lowercase.
CREATE TABLE IF NOT EXISTS share_notices (
  site_slug TEXT NOT NULL,
  email TEXT NOT NULL,
  shared_by_email TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (site_slug, email),
  FOREIGN KEY (site_slug) REFERENCES sites(slug) ON DELETE CASCADE
);

-- People already invited count as told, so turning this on does not message all of them.
INSERT OR IGNORE INTO share_notices (site_slug, email)
  SELECT site_slug, lower(email) FROM site_viewers;

-- Notifications a person turned off, by topic ('share'). Emails are lowercase.
CREATE TABLE IF NOT EXISTS notification_mutes (
  email TEXT NOT NULL,
  topic TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (email, topic)
);

-- People who said they would rather get these by email than on Slack: a count of interest, one
-- row per person. Nap sends no email yet.
CREATE TABLE IF NOT EXISTS email_wishes (
  email TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
