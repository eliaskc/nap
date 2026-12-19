ALTER TABLE sites ADD COLUMN everyone_can_edit INTEGER NOT NULL DEFAULT 0 CHECK (everyone_can_edit IN (0, 1));
ALTER TABLE site_viewers ADD COLUMN role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'editor'));

-- Keep collaborations without undoing a later removal or making a private nap visible.
UPDATE site_viewers SET role = 'editor'
WHERE EXISTS (
  SELECT 1 FROM versions v JOIN sites s ON s.slug = v.site_slug
  WHERE v.site_slug = site_viewers.site_slug AND s.visibility <> 'private'
    AND lower(v.uploaded_by_email) = lower(site_viewers.email)
    AND lower(v.uploaded_by_email) <> lower(s.created_by_email)
);
INSERT INTO site_viewers (site_slug, email, role)
SELECT DISTINCT s.slug, lower(v.uploaded_by_email), 'editor'
FROM sites s JOIN versions v ON v.site_slug = s.slug
WHERE s.visibility = 'everyone' AND lower(v.uploaded_by_email) <> lower(s.created_by_email)
  AND NOT EXISTS (SELECT 1 FROM site_viewers i
                  WHERE i.site_slug = s.slug AND lower(i.email) = lower(v.uploaded_by_email));

-- A backfill is not a new invitation. Do not send old collaborators a DM on the next save.
INSERT OR IGNORE INTO share_notices (site_slug, email)
SELECT site_slug, lower(email) FROM site_viewers WHERE role = 'editor';
