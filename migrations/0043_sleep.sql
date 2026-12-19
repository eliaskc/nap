ALTER TABLE sites ADD COLUMN last_active_at TEXT;
ALTER TABLE sites ADD COLUMN woken_at TEXT;
ALTER TABLE sites ADD COLUMN woken_by_email TEXT;

UPDATE sites SET last_active_at = max(
  created_at,
  coalesce(last_viewed_at, ''),
  coalesce((SELECT max(visited_at) FROM site_visits WHERE site_slug = sites.slug), ''),
  coalesce((SELECT max(created_at) FROM versions WHERE site_slug = sites.slug), '')
);
