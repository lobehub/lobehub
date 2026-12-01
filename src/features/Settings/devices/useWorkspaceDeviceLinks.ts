import { useMemo } from 'react';

import { useWorkspaces } from '@/business/client/hooks/useWorkspaces';
import { workspaceDevicesPath } from '@/features/Workspace/workspaceDirectoryPath';

export interface WorkspaceDeviceLink {
  id: string;
  name: string;
  /** Settings path of the workspace's device page. */
  path: string;
}

/**
 * The workspaces the caller belongs to, each resolved to its device page.
 *
 * Kept out of the component so the mapping (name fallback + slug → path) is
 * unit-testable without rendering; an empty list means "no workspace to point
 * at", which is what hides the personal-page hint.
 */
export const useWorkspaceDeviceLinks = (): WorkspaceDeviceLink[] => {
  const workspaces = useWorkspaces();

  return useMemo(
    () =>
      workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name || workspace.slug,
        path: workspaceDevicesPath(workspace.slug),
      })),
    [workspaces],
  );
};
