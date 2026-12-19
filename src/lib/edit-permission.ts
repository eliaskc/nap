// Also used in the final UPDATE: an invitation can be revoked while files are uploading.
export const editPermission = (email: string) => `(
  lower(sites.created_by_email) = lower(${email})
  OR (sites.visibility = 'everyone' AND sites.everyone_can_edit = 1)
  OR (sites.visibility <> 'private' AND EXISTS (
    SELECT 1 FROM site_viewers WHERE site_slug = sites.slug
    AND lower(email) = lower(${email}) AND role = 'editor'))
)`;
