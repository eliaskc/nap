-- What extensions (nap.amplitude, nap.bigquery …) did for each nap, counted per hour (UTC):
-- requests from its page, calls to the service behind the extension, and their cost in the
-- service's unit. `label` is what in the service (an endpoint, an account), `outcome` how the
-- request was answered (cached, fetched …). Shown on /usage; rows older than 90 days go.
CREATE TABLE extension_usage (
  hour TEXT NOT NULL, -- YYYY-MM-DDTHH:00:00Z
  extension TEXT NOT NULL,
  site_slug TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT '',
  requests INTEGER NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, extension, site_slug, label, outcome)
);
