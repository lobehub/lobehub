import { useClientDataSWR } from '@/libs/swr';
import { adminConsoleService } from '@/services/adminConsole';

export const ADMIN_CONSOLE_WORKSPACES_KEY = 'admin-console-workspaces';
export const ADMIN_CONSOLE_WORKSPACE_MEMBERS_KEY = 'admin-console-workspace-members';
export const ADMIN_CONSOLE_WORKSPACE_CANDIDATES_KEY = 'admin-console-workspace-candidates';

export const useAdminWorkspaces = (params: { page?: number; q?: string }) =>
  useClientDataSWR([ADMIN_CONSOLE_WORKSPACES_KEY, params.page ?? 1, params.q ?? ''], () =>
    adminConsoleService.listWorkspaces(params),
  );

export const useAdminWorkspaceMembers = (workspaceId: string | null) =>
  useClientDataSWR(workspaceId ? [ADMIN_CONSOLE_WORKSPACE_MEMBERS_KEY, workspaceId] : null, () =>
    adminConsoleService.listWorkspaceMembers(workspaceId!),
  );

/**
 * Accounts the member picker can add. The key carries the debounced keyword, so
 * every distinct query is its own cache entry and going back to a previous
 * keyword is instant.
 */
export const useAdminWorkspaceMemberCandidates = (
  workspaceId: string | null,
  params: { q?: string } = {},
) => {
  const q = params.q?.trim() ?? '';
  return useClientDataSWR(
    workspaceId ? [ADMIN_CONSOLE_WORKSPACE_CANDIDATES_KEY, workspaceId, q] : null,
    () => adminConsoleService.searchWorkspaceMemberCandidates({ q, workspaceId: workspaceId! }),
  );
};
