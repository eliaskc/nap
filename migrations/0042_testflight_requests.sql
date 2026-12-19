-- Each Apple Account address a person asked Nap to invite, so one person cannot have Apple
-- email invites to many addresses (testflight-testers.ts). Rows older than a day do not count.
CREATE TABLE testflight_requests (
  email TEXT NOT NULL,
  apple_email TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX testflight_requests_by_email ON testflight_requests (email, created_at);
