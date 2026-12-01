import { resolveCurrentWorkspaceScope } from './workspace-scope';

/**
 * Extra headers the business (cloud) build contributes to every lambda call.
 *
 * Self-hosted builds had no workspace context at all, so every request ran in
 * the personal scope and workspace-scoped procedures never saw a
 * `X-Workspace-Id`. The minimal scope fix is one header: the workspace the
 * current URL points at, resolved from the slug through the membership list and
 * sent on every request. Personal routes send nothing, which keeps the server's
 * "no header → personal context" contract.
 *
 * The server validates membership again (403 `NOT_A_WORKSPACE_MEMBER`), so this
 * header is a scope hint, never an authorization claim.
 */
export const getBusinessTrpcHeaders = async (): Promise<Record<string, string>> => {
  const workspaceId = resolveCurrentWorkspaceScope().workspaceId;

  return workspaceId ? { 'X-Workspace-Id': workspaceId } : {};
};
