/**
 * Where a workspace row in the settings directory lands.
 *
 * The workspace device page is the surface a member actually needs: devices an
 * administrator shared to the workspace are only listed inside the workspace
 * scope, so linking there is what makes the entry useful.
 */
export const workspaceDevicesPath = (slug: string): string => `/${slug}/settings/devices`;
